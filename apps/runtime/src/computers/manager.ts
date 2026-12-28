import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { recordBotVersion, recordComputerEvent, schema, type Db } from '@aris/db'
import type { Activity } from './activity.ts'
import type { Approvals } from './approvals.ts'
import { RamBudget, ramFor } from './budget.ts'
import { HandError, type ComputerHub, type Verdict } from './hub.ts'
import type { ComputerProvider } from './provider.ts'
import { personThreadOf, type SessionKey } from '../session-key.ts'
import { isSealedSession } from '../session-thread.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
/** Lệnh cần màn: đi qua ensureScreen (ngân sách RAM) trước khi tới máy. */
const NEEDS_SCREEN = /^(screen\.(open|capture|launch)|browser\.|input\.|teach\.start$)/
export interface RamOptions { totalMb: number; waitMs: number; /** chỉ thu hồi màn rảnh ít nhất chừng này */ minIdleMs: number }
interface ScreenRow { botId: string; display: number; lastActiveMs: number }

export type ComputerKind = 'team' | 'private'
export type OfflineMode = 'wait' | 'sandbox' | 'fail'
/** Lệnh có thể đưa trình duyệt sang trang khác. */
const LANDS = /^(browser\.(navigate|act)|input\.act)$/
/** Origin http(s) của url; khác thì null. */
function originOf(url: unknown): string | null {
  try { const u = new URL(String(url)); return /^https?:$/.test(u.protocol) ? u.origin : null } catch { return null }
}
const MODES: readonly string[] = ['wait', 'sandbox', 'fail']
type BotRow = typeof schema.bot.$inferSelect
/** Máy ngoài bot được dùng: tên để báo lỗi, đang tạm ngắt hay không. */
interface External { id: string; name: string; paused: boolean }
export type StopReason = 'idle' | 'update' | 'reset' | 'restart' | 'admin' | 'lost'

/** Máy tính theo bot: tìm hoặc tạo máy Team của space hoặc máy Private của bot, khởi động khi cần, chuyển lệnh. */
export class ComputerManager {
  /** Khởi động hoặc dừng đang chạy của từng máy; mỗi máy một việc tại một thời điểm. */
  private ops = new Map<string, { kind: 'start' | 'stop'; p: Promise<void> }>()
  private budget?: RamBudget
  /** Số màn đang mở theo máy (theo lần screen.list gần nhất và các lần mở/đóng sau đó). */
  private counts = new Map<string, number>()
  private locks = new Map<string, Promise<unknown>>()
  private external = new Set<string>()
  /** Site (origin http/https) đã được duyệt cho trang hiện tại của bot trên máy ngoài. */
  private sites = new Map<string, string>()
  constructor(private o: { db: Db; hub: ComputerHub; provider: ComputerProvider; hubUrl: string; startTimeoutMs?: number; /** chờ máy ngoài online (chế độ wait), mặc định 5 phút */ offlineWaitMs?: number; /** để ghi sự kiện fallback */ master?: Buffer; activity?: Activity; ram?: RamOptions; /** bộ duyệt lệnh cho máy ngoài */ approvals?: Pick<Approvals, 'check'>; /** máy đang có lease takeover (mặc định đọc DB) */ leased?(computerId: string): Promise<boolean> }) {
    if (o.ram) this.budget = new RamBudget({ totalMb: o.ram.totalMb, waitMs: o.ram.waitMs, reclaim: () => this.reclaim() })
  }

  private closing = false
  /** Runtime đang tắt êm: máy rớt theo là do mình, không phải mất kết nối để báo người. */
  shuttingDown() { this.closing = true }

  ramUsed() { return this.budget?.used() ?? 0 }
  ramTotal() { return this.o.ram?.totalMb ?? 0 }

  async verify(machineId: string, token: string): Promise<Verdict> {
    const [c] = await this.o.db.select({ h: schema.computer.tokenHash, target: schema.computer.target, spaceId: schema.computer.spaceId }).from(schema.computer).where(eq(schema.computer.id, machineId))
    if (!c?.h) return { ok: false, code: 4401 }
    const a = Buffer.from(c.h), b = Buffer.from(sha(token))
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: 4401 }
    if (c.target === 'sandbox') return { ok: true }
    const [d] = await this.o.db.select().from(schema.computerDevice).where(eq(schema.computerDevice.computerId, machineId))
    if (!d || d.revokedAt) return { ok: false, code: 4403 }
    const [p] = await this.o.db.select().from(schema.spaceComputerPolicy).where(eq(schema.spaceComputerPolicy.spaceId, c.spaceId))
    if (d.pausedAt) return { ok: false, code: 4423 }
    if (!(c.target === 'remote' ? p?.allowRemote : p?.allowDevice)) return { ok: false, code: 4424 }
    return { ok: true }
  }

  /** Điều kiện tìm máy theo loại máy bot đang chọn. */
  private where(b: { id: string; spaceId: string; computerKind: string }) {
    const c = schema.computer
    // Chỉ máy sandbox; máy ngoài chọn qua bot.computerId.
    return b.computerKind === 'private' ? and(eq(c.kind, 'private'), eq(c.botId, b.id), eq(c.target, 'sandbox')) : and(eq(c.spaceId, b.spaceId), eq(c.kind, 'team'), eq(c.target, 'sandbox'))
  }

  /** Máy hiện có của bot (không tạo, không khởi động). */
  async computerIdOf(botId: string): Promise<string | null> {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) return null
    const e = await this.externalOf(b)
    if (e) return e.id
    const [c] = await this.o.db.select({ id: schema.computer.id }).from(schema.computer).where(this.where(b))
    return c?.id ?? null
  }

  /**
   * Máy ngoài gán cho bot nếu còn dùng được: chưa thu hồi, space bật loại máy, bot được phép
   * (máy device: chủ máy là chủ bot hoặc bot được chia sẻ; máy remote: cùng space).
   */
  private async externalOf(b: BotRow, id = b.computerId): Promise<External | null> {
    if (!id) return null
    if (await this.unusable(b, id)) return null
    const [d] = await this.o.db.select({ name: schema.computerDevice.name, pausedAt: schema.computerDevice.pausedAt }).from(schema.computerDevice).where(eq(schema.computerDevice.computerId, id))
    this.external.add(id)
    return { id, name: d!.name, paused: !!d!.pausedAt }
  }

  /** Lý do bot không dùng được máy ngoài; null là dùng được. */
  private async unusable(b: BotRow, id: string): Promise<string | null> {
    const [c] = await this.o.db.select().from(schema.computer).where(eq(schema.computer.id, id))
    if (!c || c.spaceId !== b.spaceId || c.provider !== 'external') return 'máy không thuộc space của bot'
    const [d] = await this.o.db.select().from(schema.computerDevice).where(eq(schema.computerDevice.computerId, id))
    if (!d || d.revokedAt !== null) return 'máy đã bị thu hồi'
    const [p] = await this.o.db.select().from(schema.spaceComputerPolicy).where(eq(schema.spaceComputerPolicy.spaceId, c.spaceId))
    if (!(c.target === 'remote' ? p?.allowRemote : p?.allowDevice)) return 'space đang tắt loại máy này'
    if (c.target === 'device' && d.ownerUserId !== b.ownerId && !d.sharedBotIds.includes(b.id)) return 'máy chưa được chia sẻ cho bot này'
    return null
  }

  /** Gán máy ngoài (hoặc bỏ gán khi null) và cách xử lý khi máy offline. */
  async setBotMachine(botId: string, computerId: string | null, offlineMode: OfflineMode, userId?: string) {
    if (!MODES.includes(offlineMode)) throw new HandError('BAD_PARAMS', 'offlineMode phải là wait, sandbox hoặc fail')
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new HandError('NOT_FOUND', 'không có bot')
    if (computerId) {
      const why = await this.unusable(b, computerId)
      if (why) throw new HandError('FORBIDDEN', why)
    }
    await this.o.db.update(schema.bot).set({ computerId, offlineMode }).where(eq(schema.bot.id, botId))
    await this.recordVersion(botId, userId)
  }

  /** NC16: đổi máy của bot ra một phiên bản (db hệ thống, R5). Lỗi ghi phiên bản không làm hỏng lần đổi máy: bản `drift` lần sau sẽ bắt. */
  private async recordVersion(botId: string, userId: string | undefined) {
    if (!this.o.master) return
    await recordBotVersion(this.o.db, this.o.master, { botId, by: userId ? `user:${userId}` : 'system', source: 'panel' })
      .catch((e: Error) => console.warn(`[bot-versions] không ghi được phiên bản khi đổi máy của bot ${botId}: ${e.message}`))
  }

  /**
   * Lời gọi kế tiếp của bot có chạy trên máy ngoài không, theo đúng cách forBot chọn máy:
   * máy ngoài offline với offlineMode sandbox thì rơi về sandbox.
   */
  async usesExternal(botId: string): Promise<boolean> {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    const e = b ? await this.externalOf(b) : null
    if (!e) return false
    return e.paused || this.o.hub.online(e.id) || b!.offlineMode !== 'sandbox'
  }

  /** Máy có phải máy ngoài (theo DB, nhớ lại sau lần đầu). */
  async isExternal(computerId: string): Promise<boolean> {
    if (this.external.has(computerId)) return true
    const [c] = await this.o.db.select({ p: schema.computer.provider }).from(schema.computer).where(eq(schema.computer.id, computerId))
    if (c?.p === 'external') this.external.add(computerId)
    return c?.p === 'external'
  }

  private async sandboxOf(b: BotRow) {
    const [c] = await this.o.db.select().from(schema.computer).where(this.where(b))
    if (c) return c
    const priv = b.computerKind === 'private'
    const [made] = await this.o.db.insert(schema.computer)
      .values({ orgId: b.orgId, spaceId: b.spaceId, kind: priv ? 'private' : 'team', botId: priv ? b.id : null, provider: this.o.provider.name })
      .onConflictDoNothing().returning()
    if (made) return made
    const [again] = await this.o.db.select().from(schema.computer).where(this.where(b))
    return again
  }

  /** Đổi máy Team/Private của bot. Không chuyển dữ liệu; màn của bot trên máy cũ được đóng. */
  async setKind(botId: string, kind: ComputerKind, userId?: string): Promise<{ from: ComputerKind; to: ComputerKind }> {
    const [b] = await this.o.db.select({ k: schema.bot.computerKind }).from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new Error(`không có bot ${botId}`)
    const from = b.k as ComputerKind
    if (from === kind) return { from, to: kind }
    const old = await this.computerIdOf(botId)
    await this.o.db.update(schema.bot).set({ computerKind: kind }).where(eq(schema.bot.id, botId))
    await this.recordVersion(botId, userId)
    if (old && this.o.hub.online(old)) {
      try {
        await this.locked(old, async () => { if ((await this.listScreens(old)).some((s) => s.botId === botId)) await this.closeScreen(old, botId) })
      } catch (e) { console.error(`đóng màn ${botId} trên máy ${old}:`, (e as Error).message) }
    }
    return { from, to: kind }
  }

  /** `again`: lệnh tiếp theo của cùng một lần chuyển tệp, không ghi thêm sự kiện fallback. */
  async forBot(botId: string, again = false): Promise<string> {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, botId))
    if (!b) throw new Error(`không có bot ${botId}`)
    const e = await this.externalOf(b)
    if (!e) { const c = await this.sandboxOf(b); await this.wake(c.id); return c.id }
    // Máy ngoài: runtime không bật hay tắt, chỉ chờ máy online.
    if (e.paused) throw new HandError('DENIED', 'chủ máy đã ngắt máy này')
    if (this.o.hub.online(e.id)) return e.id
    const offline = () => new HandError('MACHINE_OFFLINE', `Máy ${e.name} đang tắt hoặc mất mạng`)
    if (b.offlineMode === 'fail') throw offline()
    if (b.offlineMode === 'sandbox') {
      const c = await this.sandboxOf(b)
      await this.wake(c.id)
      if (this.o.master && !again) {
        try { await this.o.db.transaction((tx) => recordComputerEvent(tx, this.o.master!, { computerId: c.id, botId, kind: 'fallback', data: { from: e.id, name: e.name } })) } catch { /* nhật ký là phụ */ }
      }
      return c.id
    }
    try { await this.o.hub.waitOnline(e.id, this.o.offlineWaitMs ?? 5 * 60_000) } catch { throw offline() }
    return e.id
  }

  private async wake(id: string) {
    for (;;) {
      const op = this.ops.get(id)
      if (op?.kind === 'stop') { await op.p.catch(() => {}); continue }
      if (op) return op.p
      if (this.o.hub.online(id)) return
      const p = this.start(id).finally(() => this.ops.delete(id))
      this.ops.set(id, { kind: 'start', p })
      return p
    }
  }

  private async leased(computerId: string) {
    if (this.o.leased) return this.o.leased(computerId)
    const l = schema.computerLease
    return (await this.o.db.select({ b: l.botId }).from(l).where(and(eq(l.computerId, computerId), gt(l.expiresAt, new Date())))).length > 0
  }

  /** Khởi động lại máy (home vẫn còn). Đang có người takeover thì từ chối. */
  async restart(computerId: string) {
    if (await this.isExternal(computerId)) throw new HandError('DENIED', 'máy ngoài do chủ máy bật tắt')
    if (await this.leased(computerId)) throw new HandError('DENIED', 'máy đang có người điều khiển')
    await this.stopMachine(computerId, 'restart')
    await this.wake(computerId)
  }

  /** Đặt lại: dừng, xoá home (volume), xoá màn. Không xoá nhật ký thao tác hay bí mật. */
  async reset(computerId: string) {
    if (await this.isExternal(computerId)) throw new HandError('DENIED', 'máy ngoài do chủ máy bật tắt')
    if (await this.leased(computerId)) throw new HandError('DENIED', 'máy đang có người điều khiển')
    await this.stopMachine(computerId, 'reset')
    await this.o.provider.destroy(computerId)
    await this.o.db.update(schema.computer).set({ imageId: null }).where(eq(schema.computer.id, computerId))
  }

  /**
   * Dừng máy (home vẫn còn). ifIdle: bỏ qua nếu máy đang dùng; kiểm tra và giữ khoá trong cùng một nhịp
   * nên không đua với call(). Trả true nếu đã dừng.
   */
  async stopMachine(computerId: string, reason: StopReason, ifIdle = false): Promise<boolean> {
    if (await this.isExternal(computerId)) return false
    const prev = this.ops.get(computerId)
    if (prev) await prev.p.catch(() => {})
    if (this.ops.has(computerId) || (ifIdle && this.o.activity?.busy(computerId))) return false
    const p = this.doStop(computerId, reason).finally(() => this.ops.delete(computerId))
    this.ops.set(computerId, { kind: 'stop', p })
    await p
    return true
  }

  private async doStop(computerId: string, reason: StopReason) {
    const c = schema.computer
    await this.o.db.update(c).set({ state: 'stopping' }).where(eq(c.id, computerId))
    await this.o.provider.stop(computerId)
    this.o.hub.disconnect(computerId)
    await this.o.db.update(c).set({ state: 'stopped', stoppedReason: reason, ramMb: null }).where(eq(c.id, computerId))
    this.release(computerId)
    await this.o.db.delete(schema.computerScreen).where(eq(schema.computerScreen.computerId, computerId))
  }

  private async start(computerId: string) {
    // Mỗi lần khởi động cấp token mới; token cũ (nếu lộ) hết giá trị.
    const token = randomBytes(32).toString('base64url')
    await this.o.db.update(schema.computer).set({ tokenHash: sha(token), state: 'starting' }).where(eq(schema.computer.id, computerId))
    try {
      await this.budget?.acquire(computerId, ramFor(0))
      const imageId = await this.o.provider.currentImageId()
      await this.o.provider.start({ computerId, token, hubUrl: this.o.hubUrl })
      await this.o.hub.waitOnline(computerId, this.o.startTimeoutMs ?? 60_000)
      await this.o.db.update(schema.computer).set({ state: 'running', lastActiveAt: new Date(), stoppedReason: null, ramMb: ramFor(0), imageId }).where(eq(schema.computer.id, computerId))
      this.o.activity?.touch(computerId)
    } catch (e) {
      this.release(computerId)
      await this.o.db.update(schema.computer).set({ state: 'error' }).where(eq(schema.computer.id, computerId))
      throw e
    }
  }

  /**
   * opts.asUser: lời gọi từ màn của người dùng (xem tệp), không phải của bot.
   * opts.external: cửa duyệt đã nhường cho bộ duyệt máy ngoài; máy rơi về sandbox thì không chạy.
   * opts.internal: runtime tự hỏi máy để kiểm tra (đường dẫn thật, hash tệp), kết quả không đưa cho model nên không qua bộ duyệt máy ngoài; việc ghi thật vẫn qua bộ duyệt.
   * opts.signal: abort thì lệnh trên máy bị huỷ thật và lời gọi lỗi CANCELLED; kiểm tra ở mỗi chỗ chờ để không chạy tiếp khi đã huỷ.
   */
  async call<T>(botId: string, method: string, params: unknown, timeoutMs: number, opts: { runId?: string; /** Phiên gọi, chỉ để thẻ duyệt máy ngoài đăng đúng thread và bị huỷ đúng phiên. Máy vẫn theo `botId`. */ session?: SessionKey; asUser?: boolean; external?: boolean; internal?: boolean; /** Ghim máy cho chuỗi lệnh chuyển tệp: máy của bot đổi giữa chừng thì lỗi, không chạy sang máy khác. */ computerId?: string; signal?: AbortSignal } = {}): Promise<T> {
    const cancelled = () => { if (opts.signal?.aborted) throw new HandError('CANCELLED', `lệnh ${method} đã bị huỷ trước khi chạy`) }
    for (;;) {
      cancelled()
      const id = await this.forBot(botId, !!opts.computerId)
      if (opts.computerId && id !== opts.computerId) throw new HandError('DENIED', 'Máy của bot vừa đổi giữa lúc chuyển tệp, thử lại.')
      const ext = await this.isExternal(id)
      // Trò chuyện mật: tham số (đường dẫn, mẫu) không được tới máy của người khác. Kể cả lệnh nội bộ, và trước mọi thẻ duyệt.
      if (ext && opts.session && personThreadOf(opts.session) && await isSealedSession(this.o.db, opts.session)) throw new HandError('DENIED', 'Trò chuyện mật không đọc tệp trên máy ngoài.')
      if (opts.external && !ext) throw new HandError('DENIED', 'Máy ngoài vừa tắt nên bot chuyển sang máy dự phòng; thao tác chưa chạy. Gọi lại để được duyệt trên máy dự phòng.')
      if (ext && !opts.internal) await this.approve(id, botId, method, params, opts)
      cancelled()
      const done = this.o.activity?.hold(id, botId, 'call')
      // Máy đang được dừng: chờ dừng xong rồi đánh thức lại.
      if (this.ops.get(id)?.kind === 'stop') { done?.(); continue }
      try {
        await this.o.db.update(schema.computer).set({ lastActiveAt: new Date() }).where(eq(schema.computer.id, id))
        if (NEEDS_SCREEN.test(method)) await this.ensureScreen(botId, id)
        cancelled()
        if (ext && method === 'browser.navigate') { const u = String((params as { url?: string })?.url ?? ''); this.sites.set(`${id}:${botId}`, originOf(u) ?? u) }
        const r = await this.o.hub.call<T>(id, method, params, timeoutMs, opts.signal)
        if (ext && LANDS.test(method)) await this.guardSite(id, botId, r, opts.runId, opts.session)
        return r
      } finally { done?.() }
    }
  }

  /** Máy ngoài: mọi lệnh của bot qua bộ duyệt; thiếu bộ duyệt hoặc root thì từ chối. */
  private async approve(id: string, botId: string, method: string, params: unknown, opts: { runId?: string; session?: SessionKey; asUser?: boolean }) {
    if (opts.asUser) throw new HandError('DENIED', 'chưa hỗ trợ xem tệp máy ngoài từ đây')
    const root = this.o.hub.info(id)?.root
    if (!root || !this.o.approvals) throw new HandError('DENIED', 'máy ngoài chưa sẵn sàng để duyệt lệnh')
    await this.o.approvals.check({ computerId: id, botId, session: opts.session, runId: opts.runId, method, params: (params ?? {}) as Record<string, unknown>, root })
  }

  /**
   * Sau khi bấm, gõ hay mở trang trên máy ngoài: trang có thể đã sang site chưa duyệt (link, chuyển hướng).
   * Hỏi như browser.navigate; từ chối thì đưa trang về about:blank.
   */
  private async guardSite(id: string, botId: string, r: unknown, runId?: string, session?: SessionKey) {
    let url = (r as { url?: unknown } | null)?.url
    if (typeof url !== 'string') url = (await this.o.hub.call<{ url?: string }>(id, 'browser.snapshot', { botId }, 15_000)).url
    if (typeof url !== 'string' || !url || url === 'about:blank') return
    // Site http(s) so theo origin; file:, data: so nguyên url.
    const key = `${id}:${botId}`, site = originOf(url) ?? url
    if (this.sites.get(key) === site) return
    try {
      await this.o.approvals!.check({ computerId: id, botId, session, runId, method: 'browser.navigate', params: { url }, root: this.o.hub.info(id)?.root ?? '/' })
    } catch (e) {
      this.sites.delete(key)
      await this.o.hub.call(id, 'browser.navigate', { botId, url: 'about:blank' }, 15_000).catch(() => {})
      throw e
    }
    this.sites.set(key, site)
  }

  /** Hub báo máy rớt: đánh dấu để lần gọi sau khởi động lại. */
  /** Máy nối vào. Máy ngoài: đánh dấu running để Reaper dọn màn headless rảnh. */
  async markOnline(computerId: string) {
    if (!(await this.isExternal(computerId))) {
      // Máy sandbox rớt rồi tự nối lại, gồm cả khi runtime khởi động lại: container vẫn chạy nên DB phải về running
      // và bộ đếm RAM phải tính lại theo số màn đang mở. Chỉ sửa trạng thái `lost`, không đè máy đang khởi động hay bị tắt có chủ ý.
      const c = schema.computer, s = schema.computerScreen
      const open = await this.o.db.select({ id: s.id }).from(s).where(and(eq(s.computerId, computerId), eq(s.state, 'open')))
      const mb = ramFor(open.length)
      const back = await this.o.db.update(c).set({ state: 'running', lastActiveAt: new Date(), stoppedReason: null, ramMb: mb })
        .where(and(eq(c.id, computerId), eq(c.state, 'stopped'), eq(c.stoppedReason, 'lost'))).returning({ id: c.id })
      const [now] = await this.o.db.select({ state: c.state }).from(c).where(eq(c.id, computerId))
      // Máy đang khởi động thì start() tự giữ chỗ RAM.
      if (now?.state === 'running') {
        this.budget?.set(computerId, mb)
        this.counts.set(computerId, open.length)
        await this.o.db.update(c).set({ ramMb: mb }).where(eq(c.id, computerId))
      }
      if (back.length) this.o.activity?.touch(computerId)
      return
    }
    await this.o.db.update(schema.computer).set({ state: 'running', lastActiveAt: new Date(), stoppedReason: null }).where(eq(schema.computer.id, computerId))
    this.o.activity?.touch(computerId)
  }

  async markOffline(computerId: string) {
    if (this.ops.get(computerId)?.kind === 'stop') return
    this.release(computerId)
    await this.o.db.update(schema.computer).set({ state: 'stopped', stoppedReason: 'lost', lostAt: this.closing ? null : new Date(), ramMb: null }).where(and(eq(schema.computer.id, computerId), eq(schema.computer.state, 'running')))
  }

  private release(computerId: string) { this.budget?.drop(computerId); this.counts.delete(computerId) }

  private locked<T>(computerId: string, f: () => Promise<T>): Promise<T> {
    const p = (this.locks.get(computerId) ?? Promise.resolve()).catch(() => {}).then(f)
    this.locks.set(computerId, p)
    void p.finally(() => { if (this.locks.get(computerId) === p) this.locks.delete(computerId) }).catch(() => {})
    return p
  }

  private async listScreens(computerId: string): Promise<ScreenRow[]> {
    const { screens } = await this.o.hub.call<{ screens: ScreenRow[] }>(computerId, 'screen.list', {}, 5000)
    this.counts.set(computerId, screens.length)
    return screens
  }

  /** Hạ RAM bị từ chối (đang dùng nhiều hơn) thì giữ mức cũ trong ngân sách. */
  private async setRam(computerId: string, mb: number) {
    try { await this.o.provider.setMemory(computerId, mb) } catch (e) {
      console.error(`đổi RAM máy ${computerId}:`, (e as Error).message)
      if (mb < (this.budget?.get(computerId) ?? 0)) return
    }
    this.budget?.set(computerId, mb)
    await this.o.db.update(schema.computer).set({ ramMb: mb }).where(eq(schema.computer.id, computerId))
  }

  /** Đường duy nhất để mở màn: giữ chỗ RAM (thu hồi hoặc chờ), nâng RAM máy, rồi mở. */
  async ensureScreen(botId: string, computerId?: string): Promise<void> {
    const id = computerId ?? await this.forBot(botId)
    await this.locked(id, async () => {
      if ((await this.listScreens(id)).some((s) => s.botId === botId)) return
      if (this.budget && !this.external.has(id)) {
        await this.budget.acquire(id, () => ramFor((this.counts.get(id) ?? 0) + 1))
        await this.setRam(id, this.budget.get(id))
      }
      const { display } = await this.o.hub.call<{ display: number }>(id, 'screen.open', { botId }, 30_000)
      this.counts.set(id, (this.counts.get(id) ?? 0) + 1)
      const [c] = await this.o.db.select({ orgId: schema.computer.orgId }).from(schema.computer).where(eq(schema.computer.id, id))
      if (c) {
        await this.o.db.insert(schema.computerScreen).values({ orgId: c.orgId, computerId: id, botId, display })
          .onConflictDoUpdate({ target: [schema.computerScreen.computerId, schema.computerScreen.botId], set: { display, state: 'open', lastActiveAt: new Date() } })
      }
    })
  }

  /** Đóng màn của bot và hạ RAM máy theo số màn còn lại. */
  async closeScreen(computerId: string, botId: string) {
    await this.o.hub.call(computerId, 'screen.close', { botId }, 10_000)
    await this.o.db.delete(schema.computerScreen).where(and(eq(schema.computerScreen.computerId, computerId), eq(schema.computerScreen.botId, botId)))
    const n = Math.max(0, (this.counts.get(computerId) ?? 1) - 1)
    this.counts.set(computerId, n)
    if (this.budget && !this.external.has(computerId)) await this.setRam(computerId, ramFor(n))
  }

  /** Thu hồi màn rảnh lâu nhất trên mọi máy (không bận, rảnh ít nhất minIdleMs). */
  private async reclaim(): Promise<boolean> {
    const min = this.o.ram?.minIdleMs ?? 60_000
    let best: { id: string; botId: string; ms: number } | undefined
    for (const id of this.budget?.ids() ?? []) {
      if (!this.o.hub.online(id)) continue
      const screens = await this.listScreens(id).catch(() => [])
      for (const s of screens) {
        if (this.o.activity?.busy(id, s.botId)) continue
        const ms = Math.min(s.lastActiveMs, this.o.activity?.idleMs(id, s.botId) ?? Infinity)
        if (ms >= min && (!best || ms > best.ms)) best = { id, botId: s.botId, ms }
      }
    }
    if (!best) return false
    await this.closeScreen(best.id, best.botId)
    return true
  }
}
