import { createHash } from 'node:crypto'
import { and, asc, eq, ne, or } from 'drizzle-orm'
import { openChannelCredential, schema, sealChannelCredential, type ChannelCredential, type ChannelRow } from '@aris/db'
import type { ChannelAdapter, InboundSink, OutMessage, ThreadRef } from '../adapters/types.ts'
import type { Deps } from '../deps.ts'
import { enrichAudioLater } from '../guest-media.ts'
import { ingest } from '../ingest.ts'
import { loadChannel } from '../store.ts'

/** Nối lại sau 5 giây, 15 giây, 1 phút, 5 phút, rồi 15 phút mỗi lần. */
export const RECONNECT_MS = [5_000, 15_000, 60_000, 300_000, 900_000]
/** Hỏng liên tiếp chừng này lần thì kênh "Mất kết nối" và báo người nối (vẫn thử tiếp). */
export const LOST_AFTER = 4
export const SYNC_MS = 30_000
export const CRED_CHECK_MS = 30 * 60_000
const DROP_TOMBSTONE_MS = 120_000
/** Câu lệnh trên kết nối khoá treo quá chừng này: coi như mất kết nối. */
export const LOCK_QUERY_MS = 5_000

export interface LockClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
  release(err?: Error | boolean): void
  on(event: 'error' | 'end', fn: (e?: Error) => void): unknown
  /** Gỡ listener trước khi trả kết nối về pool (pool dùng lại kết nối). */
  removeListener?(event: 'error' | 'end', fn: (e?: Error) => void): unknown
}
export type Schedule = (fn: () => void, ms: number) => () => void
const defaultSchedule: Schedule = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t) }
const defaultSleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.() })

export type LiveKind = 'zalo_personal' | 'slack' | 'lark' | 'email'
/** Lý do kết nối đóng: mạng (nối lại giãn dần), bị đá (Zalo: kicked, chờ lượt quét), token/phiên hỏng (theo driver.onAuth, không nối lại). */
export type LiveClose = { kind: 'network'; code: number | string } | { kind: 'kicked'; code: number } | { kind: 'auth' }
export interface LiveHandlers { sink: InboundSink; ready(): void; closed(c: LiveClose): void }
export interface LiveSession {
  /** Bộ nối của kênh khi đang giữ (gửi/rời nhóm/hỏi email/trả lời nút). */
  readonly adapter: ChannelAdapter
  stop(): Promise<void>
  /** Chỉ Zalo: phiên hiện tại (cookie đổi thì hub ghi lại phiên mã hoá). */
  credentials?(): ChannelCredential
}
export interface LiveDriver {
  readonly kind: LiveKind
  readonly lockClass: number
  readonly startGapMs: number
  /** Token/phiên hỏng: Zalo → kicked/expired; Slack/Lark → disconnected/auth. */
  readonly onAuth: { status: 'kicked'; detail: 'expired' } | { status: 'disconnected'; detail: 'auth' }
  errorKind(e: unknown): 'auth' | 'network'
  /** Mở kết nối và trả phiên ĐÃ bắt đầu nghe (sự kiện vào qua h.sink; ready/closed có thể tới trước khi hàm này trả về). */
  open(ch: ChannelRow, cred: ChannelCredential, h: LiveHandlers): Promise<LiveSession>
}
/** Kênh đang giữ kết nối ở tiến trình này. */
export interface LiveSet {
  /** Bộ nối của kênh đang giữ; `stop()` của nó là nhả kênh (dừng, mở khoá, quên). null nếu không giữ ở đây. */
  adapter(channelId: string): ChannelAdapter | null
  drop(channelId: string): Promise<void>
  held(): string[]
}
export interface HubOptions {
  /** Kết nối Postgres riêng giữ khoá advisory (theo phiên). */
  connect(): Promise<LockClient>
  schedule?: Schedule
  /** Chờ giữa hai lượt mở lúc khởi động (test tiêm đồng hồ giả). */
  sleep?: (ms: number) => Promise<void>
  /** Trần số kênh giữ ở tiến trình này; đủ trần thì không lấy khoá kênh mới. */
  max: number
  /** Ngẫu nhiên [0,1) cho jitter ±20% của lịch nối lại (test tiêm 0.5 = không lệch). */
  random?: () => number
  /** Hạn mỗi câu lệnh trên kết nối khoá (mặc định LOCK_QUERY_MS); test đặt ngắn. */
  lockTimeoutMs?: number
}

/**
 * sealed: cột credential lúc mở kết nối này (chỉ ghi phiên khi DB chưa đổi, để kết nối cũ không đè phiên vừa quét).
 * kickPending: bị đá (mã) trong lúc đang có lượt quét mã: chờ lượt xong mới quyết.
 * opening/closedEarly: đang chờ driver.open; kết nối đóng trong lúc đó thì ghi lại, open trả về xong mới xử lý.
 */
interface Entry {
  session: LiveSession | null; attempts: number; cancel: (() => void) | null; credHash: string; credAt: number; sealed: string; kickPending: number | null
  opening: boolean; closedEarly: LiveClose | null
}
const DEAD = new Error('kết nối khoá không dùng được')
/** Băm phiên để biết có đổi không. Zalo: đúng ba trường như 6D2 (cookie, imei, userAgent). */
const hashCred = (c: ChannelCredential) =>
  createHash('sha256').update(JSON.stringify(c.kind === 'zalo_personal' ? [c.cookie, c.imei, c.userAgent] : c)).digest('hex')
const errTag = (e: unknown) => (e as Error)?.name ?? 'Error'
/** Kênh cần giữ kết nối: đã nối, hoặc mất kết nối vì mạng (đang nối lại). */
const wanted = or(eq(schema.channel.status, 'connected'), and(eq(schema.channel.status, 'disconnected'), eq(schema.channel.statusDetail, 'network')))
/** Tên trong log (Zalo cá nhân giữ đúng chữ của 6D2). */
const TAG: Record<LiveKind, string> = { zalo_personal: 'zalo', slack: 'slack', lark: 'lark', email: 'email' }
const LABEL: Record<LiveKind, string> = { zalo_personal: 'Zalo', slack: 'Slack', lark: 'Lark', email: 'Email' }

/**
 * Giữ kết nối mọi kênh một loại cần giữ (connected, hoặc disconnected vì mạng). Mỗi kênh một nơi giữ: khoá advisory (lớp của loại, hashtext(id kênh))
 * trên một kết nối Postgres riêng (khoá theo phiên, tái nhập trong cùng phiên nên mỗi kênh chỉ khoá một lần ở đây, nhờ `entries`).
 * Bị đá ra (Zalo) → kicked, không nối lại. Token hỏng → theo driver.onAuth, không nối lại. Mất mạng → RECONNECT_MS (riêng từng kênh).
 * Phiên đổi (Zalo: cookie) → ghi lại phiên mã hoá. Khởi động: mở tuần tự cách driver.startGapMs; lỗi một kênh không chặn kênh sau.
 * Đủ trần `max` thì để tiến trình khác giữ.
 */
export class LiveHub implements LiveSet {
  private lock: LockClient | null = null
  private lockP: Promise<LockClient> | null = null
  private onLockError: ((e?: Error) => void) | null = null
  private entries = new Map<string, Entry>()
  private dropped = new Map<string, number>()
  private reserved = new Set<string>()
  private confirmings = 0
  private timer: NodeJS.Timeout | null = null
  private syncing: Promise<void> | null = null
  private closing = false
  private atCapacity = false
  constructor(protected readonly deps: Deps, private readonly driver: LiveDriver, private readonly o: HubOptions) {}
  private get d() { return this.deps }
  private get schedule() { return this.o.schedule ?? defaultSchedule }
  private get max() { return this.o.max }
  private get tag() { return TAG[this.driver.kind] }
  private get label() { return LABEL[this.driver.kind] }
  private now() { return this.d.now().getTime() }

  async start(syncMs = SYNC_MS) {
    await this.sync()
    if (this.closing) return
    this.timer = setInterval(() => { void this.sync() }, syncMs)
    this.timer.unref?.()
  }
  async stop() {
    this.closing = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.syncing
    for (const id of [...this.entries.keys()]) await this.release(id, true)
    await this.lockP?.catch(() => null)
    if (this.lock && this.onLockError) { this.lock.removeListener?.('error', this.onLockError); this.lock.removeListener?.('end', this.onLockError) }
    // Huỷ hẳn kết nối (không trả về pool): kết nối mang statement_timeout riêng của kết nối khoá.
    this.lock?.release(true); this.lock = null; this.lockP = null
  }
  held(): string[] { return [...this.entries].filter(([, e]) => e.session).map(([id]) => id) }

  adapter(channelId: string): ChannelAdapter | null {
    const s = this.entries.get(channelId)?.session
    if (!s) return null
    const a = s.adapter
    // Bọc: stop() là nhả kênh (dừng, mở khoá, quên); còn lại đi thẳng xuống bộ nối.
    return {
      kind: this.driver.kind, verify: () => a.verify(), start: (sink) => a.start(sink), send: (t, m) => a.send(t, m), leave: (t) => a.leave(t), stop: () => this.drop(channelId),
      ...(a.update ? { update: (t: ThreadRef, id: string, m: OutMessage) => a.update!(t, id, m) } : {}),
      ...(a.userEmail ? { userEmail: (u: string) => a.userEmail!(u) } : {}),
      ...(a.answerAction ? { answerAction: (x: { thread: ThreadRef; from: { externalId: string } }, text: string) => a.answerAction!(x, text) } : {}),
    }
  }
  /** Nối lại bằng thông tin mới (token/secret vừa đổi): nhả kết nối đang giữ (không chặn mở lại) rồi chạy sync để mở bằng credential mới trong DB. */
  async refresh(channelId: string) { await this.release(channelId, false); await this.sync() }
  /** Xoá kênh: nhả ngay, không mở lại trong 2 phút (DB xoá dòng ngay sau đó). */
  async drop(channelId: string) { this.dropped.set(channelId, this.now()); await this.release(channelId, false) }
  /** Lượt quét mã đang tạo/cập nhật kênh này: sync không tự mở trong lúc đó; kết nối cũ bị đá trong lúc đó thì chờ adopt, không đánh kicked. */
  reserve(id: string): () => void {
    this.reserved.add(id)
    let done = false
    return () => { if (done) return; done = true; this.reserved.delete(id); this.settleKicks() }
  }
  /**
   * Có lượt quét mã đã quét/đang xác nhận trên điện thoại (chưa biết là kênh nào; login.ts giữ từ lúc scanned tới khi lượt xong).
   * Zalo đá phiên cũ của cùng số ngay lúc đăng nhập mới, trước khi lượt kịp reserve(id): kết nối bị đá trong lúc này cũng chờ lượt xong mới quyết.
   */
  confirming(): () => void {
    this.confirmings++
    let done = false
    return () => { if (done) return; done = true; this.confirmings--; this.settleKicks() }
  }
  private settleKicks() { for (const [id, e] of [...this.entries]) if (e.kickPending !== null) void this.kicked(id, e) }

  /** Một kết nối giữ khoá; lời gọi đồng thời dùng chung một lần kết nối. */
  private lockClient(): Promise<LockClient> {
    if (this.lock) return Promise.resolve(this.lock)
    this.lockP ??= (async () => {
      try {
        const c = await this.o.connect()
        // Hạn phía Postgres cho câu lệnh trên kết nối khoá (lỗi thì bỏ qua: hạn phía Node vẫn có).
        await this.inTime(c.query(`set statement_timeout = ${Math.max(1, Math.round(this.o.lockTimeoutMs ?? LOCK_QUERY_MS))}`)).catch(() => {})
        const onDead = (e?: Error) => this.dropLock(c, e ?? DEAD)
        this.onLockError = onDead
        c.on('error', onDead)
        c.on('end', onDead)
        this.lock = c
        return c
      } finally { this.lockP = null }
    })()
    return this.lockP
  }
  /**
   * Mất kết nối giữ khoá (lỗi, đóng, câu lệnh hỏng, ping không trả lời): khoá đã nhả phía Postgres, không còn chắc chỉ mình giữ.
   * Đóng hết phiên; lượt sync sau lấy lại khoá.
   */
  private dropLock(c: LockClient, e: Error) {
    if (this.lock !== c) return
    console.error(`[channels] kết nối khoá ${this.label} lỗi (${errTag(e)})`)
    this.lock = null
    if (this.onLockError) { c.removeListener?.('error', this.onLockError); c.removeListener?.('end', this.onLockError) }
    try { c.release(e) } catch { /* đã trả */ }
    for (const id of [...this.entries.keys()]) void this.release(id, false, false)
  }
  /** Mọi câu trên kết nối khoá chạy đua với hạn: treo (mạng chết im lặng) thì bỏ kết nối khoá, đóng hết phiên, ném lỗi. */
  private async lockQuery(sqlText: string, values: unknown[]) {
    const c = await this.lockClient()
    try { return await this.inTime(c.query(sqlText, values)) } catch (e) { this.dropLock(c, e as Error); throw e }
  }
  private async inTime<T>(p: Promise<T>): Promise<T> {
    let t: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('kết nối khoá không trả lời'), { name: 'TimeoutError' })), this.o.lockTimeoutMs ?? LOCK_QUERY_MS); t.unref?.() })
    try { return await Promise.race([p, timeout]) } finally { clearTimeout(t) }
  }
  /** Khoá advisory hai số int4: (lớp của loại kênh, hashtext(id kênh)), không đụng khoá một số của chỗ khác, mỗi loại một lớp riêng. */
  private async tryLock(id: string) { const r = await this.lockQuery('select pg_try_advisory_lock($1::int4, hashtext($2)) as ok', [this.driver.lockClass, id]); return r.rows[0]?.ok === true }
  private async unlock(id: string) { if (!this.lock) return; try { await this.lockQuery('select pg_advisory_unlock($1::int4, hashtext($2))', [this.driver.lockClass, id]) } catch { /* kết nối khoá đã mất: khoá tự nhả */ } }
  /** Kết nối khoá chết im lặng (mạng treo): mỗi lượt sync hỏi thử, lỗi thì như mất kết nối. */
  private async pingLock() { if (this.lock) await this.lockQuery('select 1', []).catch(() => {}) }

  private async release(id: string, saveCred: boolean, unlock = true) {
    const e = this.entries.get(id)
    if (!e) return
    this.entries.delete(id)
    e.cancel?.()
    if (e.session && saveCred) await this.saveCred(id, e).catch(() => {})
    await e.session?.stop().catch(() => {})
    if (unlock) await this.unlock(id)
  }

  async sync(): Promise<void> {
    if (this.closing) return
    if (this.syncing) return this.syncing
    this.syncing = (async () => {
      try {
        await this.pingLock()
        const c = schema.channel
        const all = await this.d.sys.select().from(c).where(and(eq(c.kind, this.driver.kind), wanted)).orderBy(asc(c.createdAt), asc(c.id))
        // Công ty tắt Chăm sóc khách: coi như kênh không cần giữ (nhả kết nối đang giữ); bật lại thì lượt sync kế nối lại.
        const rows: ChannelRow[] = []
        for (const r of all) if (await this.d.features.on(r.orgId, 'customer_care')) rows.push(r)
        const want = new Set(rows.map((r) => r.id))
        for (const id of [...this.entries.keys()]) if (!want.has(id) && !this.reserved.has(id)) await this.release(id, false)
        const now = this.now()
        for (const [id, at] of this.dropped) if (now - at > DROP_TOMBSTONE_MS) this.dropped.delete(id)
        let logins = 0
        for (const ch of rows) {
          if (this.closing) break
          const e = this.entries.get(ch.id)
          if (e) { if (e.session && now - e.credAt >= CRED_CHECK_MS) await this.saveCred(ch.id, e).catch(() => {}); continue }
          if (this.dropped.has(ch.id) || this.reserved.has(ch.id)) continue
          if (this.entries.size >= this.max) {
            if (!this.atCapacity) console.warn(`[channels] ${this.tag}.capacity: tiến trình đang giữ ${this.entries.size} kênh (trần ${this.max}), để tiến trình khác giữ kênh còn lại`)
            this.atCapacity = true
            continue
          }
          let fresh: ChannelRow | null
          try {
            if (!(await this.tryLock(ch.id))) continue
            // Trong lúc chờ khoá: adopt/lượt quét đã lấy kênh, hoặc kênh đã bị xoá/đăng xuất ở nơi khác → nhả ngay.
            if (this.entries.has(ch.id) || this.reserved.has(ch.id)) { await this.unlock(ch.id); continue }
            const [row] = await this.d.sys.select().from(c).where(and(eq(c.id, ch.id), eq(c.kind, this.driver.kind), wanted))
            fresh = row ?? null
            if (!fresh) { await this.unlock(ch.id); continue }
          } catch (err) {
            console.error(`[channels] lấy khoá kênh ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`)
            continue
          }
          const entry = this.newEntry(now, '', '')
          this.entries.set(ch.id, entry)
          try {
            // Tuần tự, cách nhau startGapMs: tránh nhiều lượt mở cùng lúc từ một IP.
            if (logins++ > 0) await (this.o.sleep ?? defaultSleep)(this.driver.startGapMs)
            if (this.closing) { await this.release(ch.id, false); break }
            await this.open(fresh, entry)
          } catch (err) {
            // Cô lập lỗi: kênh này hỏng (giải mã, DB…) không chặn kênh sau.
            console.error(`[channels] mở kênh ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`)
            await this.stopSession(entry)
            this.retryLater(ch.id, entry)
          }
        }
        if (this.entries.size < this.max) this.atCapacity = false
      } catch (e) { console.error(`[channels] đồng bộ kênh ${this.label} lỗi (${errTag(e)})`) }
    })()
    try { await this.syncing } finally { this.syncing = null }
  }

  private newEntry(now: number, credHash: string, sealed: string): Entry {
    return { session: null, attempts: 0, cancel: null, credHash, credAt: now, sealed, kickPending: null, opening: false, closedEarly: null }
  }

  private handlers(id: string, e: Entry): LiveHandlers {
    return {
      sink: async (ev) => { enrichAudioLater(this.d, id, ev, await ingest(this.d, id, ev)) },
      // Chỉ khi kết nối đã sẵn sàng mới coi là nối được (mở xong rồi đóng ngay thì vẫn giãn dần, vẫn tới Mất kết nối).
      ready: () => { void this.ready(id, e) },
      closed: (c) => { void this.closed(id, e, c) },
    }
  }

  /** Gọi mở phiên (driver hoặc kết nối có sẵn), đặt phiên vào entry; kết nối đóng trong lúc mở thì xử lý sau khi mở xong. */
  private async attach(id: string, e: Entry, open: (h: LiveHandlers) => Promise<LiveSession>): Promise<boolean> {
    e.opening = true
    e.closedEarly = null
    let session: LiveSession
    try { session = await open(this.handlers(id, e)) } finally { e.opening = false }
    if (this.entries.get(id) !== e) { await session.stop().catch(() => {}); e.closedEarly = null; return false }
    e.session = session
    if (e.closedEarly) { const c = e.closedEarly; e.closedEarly = null; await this.closed(id, e, c); return false }
    return true
  }

  private async open(ch: ChannelRow, e: Entry) {
    // Chỉ phiên hỏng (giải mã lỗi, sai loại) mới là "Mất kết nối" open_failed; lỗi khác (DB tạm…) thì nối lại giãn dần.
    let cred: ChannelCredential
    try { cred = openChannelCredential(this.d.master, ch) } catch (err) { await this.openFailed(ch, err); return }
    if (cred.kind !== this.driver.kind) { await this.openFailed(ch, Object.assign(new Error('sai loại phiên'), { name: 'BadCredential' })); return }
    e.credHash = hashCred(cred)
    e.sealed = ch.credential
    let ok: boolean
    try { ok = await this.attach(ch.id, e, (h) => this.driver.open(ch, cred, h)) } catch (err) {
      if (this.entries.get(ch.id) !== e) return
      if (this.driver.errorKind(err) === 'auth') { await this.authFailed(ch, e); return }
      console.error(`[channels] mở kênh ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`)
      this.retryLater(ch.id, e)
      return
    }
    if (!ok) return
    await this.saveCred(ch.id, e).catch((err) => console.error(`[channels] lưu phiên ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`))
  }

  private async ready(id: string, e: Entry) {
    if (this.entries.get(id) !== e) return
    e.attempts = 0
    const c = schema.channel
    await this.d.sys.update(c).set({ status: 'connected', statusDetail: null }).where(and(eq(c.id, id), eq(c.status, 'disconnected'), eq(c.statusDetail, 'network')))
      .catch((err) => console.error(`[channels] cập nhật trạng thái ${this.label} lỗi: kênh ${id} (${errTag(err)})`))
  }

  /** Mở kênh hỏng không phải do mạng (giải mã phiên, DB…): nhả, kênh "Mất kết nối" và báo người nối (tin trong hàng sẽ failed thay vì kẹt). */
  private async openFailed(ch: ChannelRow, err: unknown) {
    console.error(`[channels] mở kênh ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`)
    await this.release(ch.id, false)
    const c = schema.channel
    try {
      const moved = await this.d.sys.update(c).set({ status: 'disconnected', statusDetail: 'open_failed' }).where(and(eq(c.id, ch.id), ne(c.status, 'kicked'))).returning({ id: c.id })
      if (moved.length) await this.d.notifier.channel({ channel: ch, kind: 'disconnected' }).catch(() => {})
    } catch { /* DB lỗi: lượt sync sau thử lại */ }
  }

  private async closed(id: string, e: Entry, c: LiveClose) {
    if (this.entries.get(id) !== e) return
    // Đang chờ driver.open: ghi lại, open trả về thì dừng phiên vừa mở rồi xử lý.
    if (e.opening) { e.closedEarly = c; return }
    // Dừng phiên cũ (không nhận thêm sự kiện từ kết nối đã đóng).
    await this.stopSession(e)
    if (c.kind === 'kicked') { e.kickPending = c.code; await this.kicked(id, e); return }
    if (c.kind === 'auth') {
      let ch: ChannelRow | null
      // DB lỗi tạm: chưa biết kênh còn không — hẹn mở lại (không nhả như kênh đã xoá).
      try { ch = await loadChannel(this.d.sys, id) } catch (err) {
        console.error(`[channels] đọc kênh ${this.label} lỗi: kênh ${id} (${errTag(err)})`)
        this.retryLater(id, e); return
      }
      if (this.entries.get(id) !== e) return
      if (!ch) { await this.release(id, false); return }
      await this.authFailed(ch, e)
      return
    }
    // Slack đóng socket im lặng quá lâu (`stale`): việc thường khi workspace yên lặng, log mức thường.
    if (c.code === 'stale') console.log(`[channels] ${this.tag} socket im lâu, mở lại: kênh ${id}`)
    else console.error(`[channels] ${this.tag} mất kết nối: kênh ${id} mã ${c.code}`)
    this.retryLater(id, e)
  }

  /**
   * Bị đá (Zalo 3000/3003). Đang có lượt quét mã (số này, hoặc lượt vừa xác nhận chưa rõ số): có thể chính lượt đó đá phiên cũ, chờ lượt xong
   * (adopt thay entry thì thôi). Phiên trong DB đã đổi từ lúc mở (quét lại ở tiến trình khác): mở lại bằng phiên mới. Còn lại: kicked.
   */
  private async kicked(id: string, e: Entry) {
    if (this.closing || this.entries.get(id) !== e || e.kickPending === null) return
    if (this.reserved.has(id) || this.confirmings > 0) return
    let ch: ChannelRow | null
    try { ch = await loadChannel(this.d.sys, id) } catch { ch = null }
    if (this.entries.get(id) !== e || e.kickPending === null) return
    if (this.reserved.has(id) || this.confirmings > 0) return
    e.kickPending = null
    if (!ch) { await this.release(id, false); return }
    if (ch.status !== 'kicked' && e.sealed && ch.credential !== e.sealed) {
      console.error(`[channels] ${this.tag} phiên cũ bị đá sau khi quét lại: kênh ${id}, mở bằng phiên mới`)
      e.attempts = 0
      await this.reopen(id, e)
      return
    }
    await this.markKicked(ch, 'kicked')
  }

  private retryLater(id: string, e: Entry) {
    if (this.closing || this.entries.get(id) !== e) return
    const base = RECONNECT_MS[Math.min(e.attempts, RECONNECT_MS.length - 1)]!
    // ±20%: nhiều kênh rớt cùng lúc không nối lại cùng một giây.
    const ms = Math.round(base * (0.8 + 0.4 * (this.o.random ?? Math.random)()))
    e.attempts++
    if (e.attempts === LOST_AFTER) void this.markLost(id)
    e.cancel = this.schedule(() => { e.cancel = null; void this.reopen(id, e) }, ms)
  }

  private async stopSession(e: Entry) { const s = e.session; e.session = null; await s?.stop().catch(() => {}) }

  private async reopen(id: string, e: Entry) {
    if (this.entries.get(id) !== e || this.closing) return
    let ch: ChannelRow | null
    try { ch = await loadChannel(this.d.sys, id) } catch { this.retryLater(id, e); return }
    if (!ch || ch.status === 'kicked') { await this.release(id, false); return }
    try { await this.open(ch, e) } catch (err) {
      console.error(`[channels] mở lại kênh ${this.label} lỗi: kênh ${id} (${errTag(err)})`)
      await this.stopSession(e)
      this.retryLater(id, e)
    }
  }

  /**
   * Token/phiên hỏng: theo driver.onAuth. Zalo → kicked/expired (6D2); Slack/Lark → disconnected/auth. Không nối lại; báo người nối một lần.
   * Slack/Lark: chỉ ghi khi credential trong DB vẫn là credential lúc mở (`e.sealed`). Đã đổi (nối lại bằng token mới, có khi ở tiến trình khác)
   * thì token cũ hỏng là đúng: mở lại bằng credential mới, không đánh "Mất kết nối".
   */
  private async authFailed(ch: ChannelRow, e?: Entry) {
    const on = this.driver.onAuth
    if (on.status === 'kicked') { await this.markKicked(ch, on.detail); return }
    // Ghi trước rồi mới nhả khoá: tiến trình khác lấy được khoá thì đọc lại dòng, thấy disconnected/auth (không thuộc `wanted`), không mở lại.
    const c = schema.channel
    const sealed = e?.sealed || ch.credential
    let moved: Array<{ id: string }> = []
    try {
      moved = await this.d.sys.update(c).set({ status: 'disconnected', statusDetail: 'auth' })
        .where(and(eq(c.id, ch.id), ne(c.status, 'kicked'), eq(c.credential, sealed))).returning({ id: c.id })
    } catch (err) {
      // DB lỗi: không nuốt lỗi rồi nhả khoá (kênh kẹt "Đã nối" mà không ai giữ). Giữ khoá, hẹn mở lại: token còn hỏng thì lần sau ghi lại.
      console.error(`[channels] cập nhật trạng thái ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`)
      if (e && this.entries.get(ch.id) === e && !this.closing) { await this.stopSession(e); this.retryLater(ch.id, e); return }
    }
    if (!moved.length && e && this.entries.get(ch.id) === e && !this.closing) {
      const fresh = await loadChannel(this.d.sys, ch.id).catch(() => null)
      if (fresh && fresh.status !== 'kicked' && fresh.credential !== sealed && this.entries.get(ch.id) === e) {
        console.log(`[channels] ${this.tag} token cũ hỏng sau khi nối lại: kênh ${ch.id}, mở bằng token mới`)
        e.attempts = 0
        await this.stopSession(e)
        await this.reopen(ch.id, e)
        return
      }
    }
    await this.release(ch.id, false)
    if (!moved.length) return
    console.error(`[channels] ${this.tag} token hỏng: kênh ${ch.id}`)
    await this.d.notifier.channel({ channel: ch, kind: 'disconnected' }).catch(() => {})
  }

  private async markKicked(ch: ChannelRow, detail: 'kicked' | 'expired') {
    // Ghi kicked trước rồi mới nhả khoá: tiến trình khác lấy được khoá thì đọc lại dòng, thấy kicked, không mở lại.
    const c = schema.channel
    const moved = await this.d.sys.update(c).set({ status: 'kicked', statusDetail: detail }).where(and(eq(c.id, ch.id), ne(c.status, 'kicked'))).returning({ id: c.id })
      .finally(() => this.release(ch.id, false))
    console.error(`[channels] ${this.tag} bị đăng xuất: kênh ${ch.id} (${detail})`)
    if (moved.length) await this.d.notifier.channel({ channel: ch, kind: 'kicked' }).catch(() => {})
  }

  private async markLost(id: string) {
    const c = schema.channel
    const ch = await loadChannel(this.d.sys, id).catch(() => null)
    if (!ch) return
    const moved = await this.d.sys.update(c).set({ status: 'disconnected', statusDetail: 'network' }).where(and(eq(c.id, id), eq(c.status, 'connected'))).returning({ id: c.id })
    if (moved.length) await this.d.notifier.channel({ channel: ch, kind: 'disconnected' }).catch(() => {})
  }

  private async saveCred(id: string, e: Entry) {
    const cred = e.session?.credentials?.()
    if (!cred) return
    const h = hashCred(cred)
    e.credAt = this.now()
    if (h === e.credHash) return
    // Chỉ ghi khi phiên trong DB vẫn là phiên lúc mở kết nối này: vừa có người quét lại thì không đè phiên mới bằng phiên cũ.
    const sealed = sealChannelCredential(this.d.master, id, cred)
    const c = schema.channel
    const upd = await this.d.sys.update(c).set({ credential: sealed }).where(and(eq(c.id, id), eq(c.credential, e.sealed))).returning({ id: c.id })
    if (!upd.length) { console.error(`[channels] ${this.tag} phiên trong DB đã đổi, không ghi phiên của kết nối cũ: kênh ${id}`); return }
    e.sealed = sealed
    e.credHash = h
  }

  /**
   * Cho lớp con (Zalo): kênh vừa quét mã (mới hoặc quét lại) dùng luôn kết nối đã mở (không mở lần hai). false nếu tiến trình khác giữ khoá.
   * Không xét trần `max`: người dùng vừa quét ở tiến trình này, bỏ kết nối thì phải quét lại. `cred`: phiên của kết nối đó (để biết sau này có đổi).
   */
  protected async adoptSession(ch: ChannelRow, open: (h: LiveHandlers) => Promise<LiveSession>, cred?: ChannelCredential): Promise<boolean> {
    if (this.closing) return false
    this.dropped.delete(ch.id)
    if (!this.entries.has(ch.id)) {
      if (!(await this.tryLock(ch.id))) return false
      if (this.closing) { await this.unlock(ch.id); return false }
      // Khoá tái nhập: nếu trong lúc chờ đã có entry (đã giữ khoá) thì trả lại lần khoá thừa.
      if (this.entries.has(ch.id)) await this.unlock(ch.id)
    }
    const old = this.entries.get(ch.id)
    if (old) { this.entries.delete(ch.id); old.cancel?.(); await old.session?.stop().catch(() => {}) } // vẫn giữ khoá
    const e = this.newEntry(this.now(), cred ? hashCred(cred) : '', ch.credential)
    this.entries.set(ch.id, e)
    if (!(await this.attach(ch.id, e, open))) return true
    await this.saveCred(ch.id, e).catch((err) => console.error(`[channels] lưu phiên ${this.label} lỗi: kênh ${ch.id} (${errTag(err)})`))
    return true
  }
}
