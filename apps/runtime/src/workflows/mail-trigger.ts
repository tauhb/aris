// NC25b (spec 14): kích hoạt Email tới. Mỗi 5 phút quét Gmail cá nhân của người bật (qua kết nối đã có) tìm thư khớp bộ lọc, mỗi thư một lần chạy.
//
// - Mốc: `workflow.mail_since` (API đặt khi bật, đổi người bật, chuyển sang Email tới). Con trỏ (workflow_mail_cursor) chỉ runtime ghi: mốc đổi thì đặt lại con trỏ
//   từ mốc đó, nên không đọc thư trước lúc bật. Không đọc thư cũ hơn 24 giờ (nối lại sau khi mất kết nối thì quét bù tối đa 24 giờ).
// - Gọi mạng (tìm, đọc thư) nằm ngoài giao dịch. Ghi "đã xử lý" (workflow_mail_seen) trong cùng giao dịch tạo lần chạy (engine.start onCreate): hai lượt quét,
//   hai tiến trình cùng nhận một thư thì bên sau rollback. Thư bị bỏ (không khớp, của mình, tự động, do workflow gửi) cũng ghi đã xử lý để không đọc lại.
// - Mốc của con trỏ chỉ tiến tới thư đã xử lý (thư cũ nhất trước). Mỗi lượt đọc tối đa 20 thư, mỗi giờ 60 lần chạy; thư còn lại chờ lượt sau.
//   Mỗi người gửi tối đa 5 lần chạy mỗi giờ (thư vượt tính là đã xử lý, không chạy).
//   Tìm theo cửa sổ thời gian: kết quả đầy một trang thì thu hẹp cửa sổ (chia đôi) tới khi có trọn nhóm thư cũ nhất, nên nhiều thư (hơn 500) cũng
//   không thư nào bị bỏ qua. Thư không xác định được ngày (cả kết quả tìm lẫn thư đọc về): bỏ, ghi đã xử lý, không làm tiến mốc.
// - Lỗi (mất kết nối, không có công cụ tìm thư, mạng): giữ mốc, lùi 5, 10, 20, 40, 60 phút; báo người bật một lần mỗi chuỗi lỗi
//   (mất kết nối báo ngay, lỗi khác từ lần thứ ba).
// - Bộ lọc người dùng được làm sạch (cleanMailTerm, chung với kiểm đồ) và trích dẫn khi ghép câu tìm (không mở rộng phạm vi bằng OR, in:, ...),
//   rồi kiểm lại bằng mã trên thư đã đọc (người gửi, tiêu đề; nhãn: không biết nhãn của thư thì không khớp). Điều kiện đã điền mà làm sạch ra rỗng: không quét.
// - Thư do workflow gửi (mã thư, Message-ID của mailer, địa chỉ gửi của mailer) và thư trong luồng mà bước Gửi email và chờ trả lời còn đợi: bỏ. Trả lời trong luồng do
//   workflow gửi (Gửi tin) vẫn chạy, nối chuỗi của lần chạy đã gửi (chặn vòng). Người bật rời space: không quét, không báo.
// Phần đọc Gmail chưa kiểm với máy chủ thật (xem đầu gmail.ts).
import { createHash } from 'node:crypto'
import { and, count, eq, gte, isNotNull, isNull } from 'drizzle-orm'
import type { MailHold } from '@aris/contracts/automation-paused'
import { cleanMailTerm, mailTermUnusable, STEP_CONFIG, triggerOf, WORKFLOW_LIMITS, type Graph, type TriggerEmailConfig } from '@aris/contracts/workflows'
import {
  advanceMailCursor, mailCursor, mailOrigin, mailRunsBySender, mailScanFailed, mailScanOk, markMailSeen, notifyIn, schema, seenMail, setMailCursor, WorkflowError,
  type Db, type MailCursor, type Tx,
} from '@aris/db'
import { ConnectorError } from '../connectors/client.ts'
import { addressOf, cutBytes } from './gmail.ts'
import type { WorkflowEngine } from './engine.ts'
import { Limiter } from './pool.ts'
import type { WorkflowGmail } from './types.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** Lùi sau mỗi lần lỗi liên tiếp (phút), tối đa 1 giờ. */
export const MAIL_BACKOFF_MIN = [5, 10, 20, 40, 60] as const
const PAGE = 100
/** Số lần tìm tối đa mỗi lượt khi thu hẹp cửa sổ thời gian. */
/** Trần số lần tìm khi thu hẹp cửa sổ (đủ cho 24 giờ chia tới 1 giây). Mutable để test. */
export const mailTuning = { maxSearches: 40 }
const MAX_TEXT_BYTES = 32 * 1024
const PARALLEL = 3
const STOP_WAIT_MS = 5000
const AUTO_SENDERS = /^(mailer-daemon|postmaster)@/i
const NOT_CONNECTED = 'Gmail của người bật chưa nối hoặc cần nối lại'

const sleep = (ms: number) => new Promise<void>((res) => { setTimeout(res, ms).unref?.() })
const valid = (d: Date | null | undefined): d is Date => !!d && !Number.isNaN(d.getTime())

/** Câu tìm Gmail: mỗi điều kiện khác rỗng (sau cleanMailTerm) là một cụm trích dẫn (`from:"…"`, `subject:"…"`, `label:"…"`), kèm `after:` và `before:` (giây). */
export function mailQuery(c: TriggerEmailConfig, after: Date, before?: Date): string {
  const parts: string[] = []
  for (const [op, v] of [['from', c.from], ['subject', c.subject], ['label', c.label]] as const) { const x = cleanMailTerm(v); if (x) parts.push(`${op}:"${x}"`) }
  parts.push(`after:${Math.floor(after.getTime() / 1000)}`)
  if (before) parts.push(`before:${Math.floor(before.getTime() / 1000)}`)
  return parts.join(' ')
}

const lower = (v: string) => v.toLocaleLowerCase('vi')
/**
 * Kiểm lại bằng mã trên thư đã đọc, theo điều kiện đã làm sạch (như câu tìm): người gửi chứa, tiêu đề chứa (không phân biệt hoa thường);
 * nhãn: thư phải có danh sách nhãn và có nhãn trùng tên (hay id); không biết nhãn của thư thì KHÔNG khớp (đóng khi không biết, tới khi Task 7
 * xác nhận máy chủ trả nhãn): câu tìm lờ `label:` cũng không làm mọi thư chạy.
 */
export function mailMatches(c: TriggerEmailConfig, m: { from: string; subject: string; labels?: string[] }): boolean {
  const has = (hay: string, needle: string) => !needle || lower(hay).includes(lower(needle))
  const label = cleanMailTerm(c.label)
  const labelOk = !label || (!!m.labels && m.labels.some((l) => lower(cleanMailTerm(l)) === lower(label)))
  return has(m.from, cleanMailTerm(c.from)) && has(m.subject, cleanMailTerm(c.subject)) && labelOk
}

interface Wf { id: string; orgId: string; spaceId: string; name: string; runAs: string; mailSince: Date; graph: Graph }
/** onCreate ném: thư đã có bên khác nhận (rollback lần chạy vừa tạo). */
class Taken extends Error {}
/** onCreate ném: người gửi đã đủ 5 lần chạy trong một giờ cho workflow này (thư tính là đã xử lý, không chạy). */
class SenderFull extends Error {}
/** onCreate ném: đủ 60 lần chạy trong một giờ, hay người bật vừa đổi / rời space (rollback, thư chờ lượt sau). */
class Full extends Error {}
/** Lỗi của lượt quét; `connection`: mất kết nối hay thiếu công cụ (báo ngay). Lời không chứa nội dung thư. */
class ScanError extends Error { constructor(message: string, public connection: boolean) { super(message) } }

function scanError(e: unknown): ScanError {
  if (e instanceof ScanError) return e
  if (e instanceof ConnectorError) {
    if (e.code === 'NEEDS_REAUTH' || e.code === 'NOT_FOUND') return new ScanError(NOT_CONNECTED, true)
    if (e.code === 'NO_TOOL' || e.code === 'SELF_UNKNOWN') return new ScanError(e.message, true)
    if (e.code === 'UNPARSEABLE') return new ScanError('Gmail trả kết quả không đọc được', false)
  }
  return new ScanError('Không đọc được Gmail (lỗi mạng hoặc máy chủ)', false)
}

export class MailTrigger {
  private timer: NodeJS.Timeout | null = null
  private current: Promise<number> | null = null
  private stopped = false
  private now: () => Date

  /** `mailerFrom`: địa chỉ gửi của mailer hệ thống (ARIS_MAIL_FROM); thư từ địa chỉ này bị bỏ, phòng khi không đọc được Message-ID. */
  constructor(private o: { db: Db; master: Buffer; engine: Pick<WorkflowEngine, 'start'>; gmail: WorkflowGmail; now?: () => Date; mailerFrom?: string; hold?: MailHold | null }) {
    this.now = o.now ?? (() => new Date())
    this.mailer = o.mailerFrom ? addressOf(o.mailerFrom) : null
  }
  private mailer: string | null

  /** Một lượt quét mọi workflow Email tới đang bật (tối đa 3 workflow cùng lúc). Trả số lần chạy đã tạo. Lượt đang chạy thì bỏ lượt chồng lên. */
  async tick(): Promise<number> {
    if (this.stopped || this.current) return 0
    const p = this.run()
    this.current = p
    try { return await p } finally { this.current = null }
  }

  private async run(): Promise<number> {
    let wfs: Wf[]
    try { wfs = await this.workflows() } catch (e) { console.error('workflow: đọc danh sách Email tới lỗi', e); return 0 }
    const lim = new Limiter(PARALLEL)
    const counts = await Promise.all(wfs.map((w) => lim.run(async () => {
      if (this.stopped) return 0
      try { return await this.one(w) } catch (e) { console.error(`workflow: quét thư của ${w.id} lỗi`, e); return 0 }
    })))
    return counts.reduce((a, b) => a + b, 0)
  }

  private async workflows(): Promise<Wf[]> {
    const W = schema.workflow, V = schema.workflowVersion
    const rows = await this.o.db.select({ id: W.id, orgId: W.orgId, spaceId: W.spaceId, name: W.name, runAs: W.runAs, mailSince: W.mailSince, graph: V.graph })
      .from(W).innerJoin(V, eq(V.id, W.currentVersionId))
      .where(and(eq(W.status, 'on'), isNull(W.archivedAt), isNotNull(W.runAs), isNotNull(W.mailSince)))
    return rows.filter((r) => triggerOf(r.graph as Graph)?.kind === 'trigger.email') as Wf[]
  }

  /** Quét một workflow; trả số lần chạy đã tạo. */
  private async one(w: Wf): Promise<number> {
    const db = this.o.db
    const parsed = STEP_CONFIG['trigger.email'].safeParse(triggerOf(w.graph)!.config)
    if (!parsed.success) return 0
    const cfg = parsed.data
    // Bộ lọc rỗng sau khi làm sạch (lưu thẳng, bỏ qua kiểm đồ): quét sẽ thành "mọi thư", nên không quét.
    if ((!cleanMailTerm(cfg.from) && !cleanMailTerm(cfg.subject) && !cleanMailTerm(cfg.label)) || mailTermUnusable(cfg)) {
      console.warn(`workflow: Email tới ${w.id} có bộ lọc không dùng được, không quét`)
      return 0
    }
    // Người bật rời space: không quét, không báo họ (không còn quyền thấy workflow). Chưa có đường báo riêng cho trường hợp này.
    if (!(await this.member(db, w))) return 0
    // Con trỏ theo mốc hiện tại của workflow: chưa có hay mốc đã đổi (bật lại, đổi người bật) thì tính lại từ mốc.
    let cur = await db.transaction((tx) => mailCursor(tx, w.id))
    if (!cur || cur.startedAt.getTime() !== w.mailSince.getTime()) {
      await db.transaction((tx) => setMailCursor(tx, { workflowId: w.id, orgId: w.orgId, spaceId: w.spaceId, connectionId: null, since: w.mailSince, startedAt: w.mailSince }))
      cur = (await db.transaction((tx) => mailCursor(tx, w.id)))!
    }
    const now = this.now()
    if (cur.retryAt && cur.retryAt.getTime() > now.getTime()) return 0
    const budget = Math.min(WORKFLOW_LIMITS.mailPerScan, WORKFLOW_LIMITS.mailPerHour - await this.runsLastHour(w.id, now))
    if (budget <= 0) return 0
    let created = 0
    try {
      const conn = await this.connection(w)
      const self = addressOf(conn.address)
      if (!/^[^@\s<>]+@[^@\s<>]+$/.test(self)) throw new ScanError('Không biết địa chỉ Gmail của người bật để bỏ thư của chính họ', true)
      // Không đọc thư trước lúc bật, và không quá 24 giờ về trước (nối lại sau khi mất kết nối thì chỉ quét bù 24 giờ).
      const floor = new Date(Math.max(cur.startedAt.getTime(), now.getTime() - DAY))
      const after = new Date(Math.max(cur.since.getTime(), floor.getTime()))
      const found = await this.search(conn.connectionId, cfg, after, now)
      const done = await db.transaction((tx) => seenMail(tx, w.id, found.map((f) => f.id)))
      // Thư cũ nhất trước; mục không có ngày xếp sau cùng (ngày thật đọc ở thư). Chỉ đọc số thư sẽ xử lý trong lượt này.
      const todo = found.filter((f) => !done.has(f.id)).sort((a, b) => (valid(a.at) ? a.at.getTime() : Infinity) - (valid(b.at) ? b.at.getTime() : Infinity))
      let reads = 0
      for (const f of todo) {
        if (reads >= budget || created >= budget || this.stopped) break
        reads++
        const m = await this.o.gmail.message({ connectionId: conn.connectionId, id: f.id })
        const at = valid(m?.at) ? m!.at : valid(f.at) ? f.at : null
        const keep = !!m && !!at && at.getTime() >= floor.getTime() && mailMatches(cfg, m) && !m.auto && !AUTO_SENDERS.test(addressOf(m.from)) && addressOf(m.from) !== self && addressOf(m.from) !== this.mailer
        // Sau khôi phục: thư đến trước lúc bật lại có thể máy cũ đã xử lý, không tự chạy.
        const restored = keep && !!this.o.hold?.(at)
        if (keep && !restored) {
          const r = await this.fire(w, conn.connectionId, f, m!, at!)
          if (r === 'stop') break
          if (r === 'started') created++
        } else {
          // Báo cùng giao dịch đánh dấu đã xử lý: lượt quét đứt giữa chừng cũng không mất thông báo.
          await db.transaction(async (tx) => {
            await markMailSeen(tx, { workflowId: w.id, messageId: f.id, orgId: w.orgId, spaceId: w.spaceId, now })
            if (restored) await notifyIn(tx, {
              orgId: w.orgId, userIds: [w.runAs], type: 'workflow.failing', title: `Quy trình "${w.name}": có thư chờ bạn xem`,
              body: 'Thư đến trong lúc khôi phục máy không tự chạy quy trình (máy cũ có thể đã xử lý). Xem trong Gmail và xử lý tay nếu cần.',
              link: `/app/workflow/${w.id}`, dedupeKey: `workflow-mail-held:${w.id}:${this.o.hold!.until}`, now,
            })
          })
        }
        // Thư không xác định được ngày không làm tiến mốc.
        if (at && at.getTime() >= floor.getTime()) await db.transaction((tx) => advanceMailCursor(tx, { workflowId: w.id, at, now }))
      }
      await db.transaction((tx) => mailScanOk(tx, { workflowId: w.id, connectionId: conn.connectionId, now }))
    } catch (e) {
      await this.failed(w, cur, scanError(e), now)
    }
    return created
  }

  /** Người bật (run_as) còn là thành viên space. */
  private async member(x: Db | Tx, w: { spaceId: string; runAs: string }): Promise<boolean> {
    const [m] = await x.select({ id: schema.spaceMember.userId }).from(schema.spaceMember)
      .where(and(eq(schema.spaceMember.spaceId, w.spaceId), eq(schema.spaceMember.userId, w.runAs)))
    return !!m
  }

  /** Kết nối Gmail cá nhân dùng được của người bật; không có thì lỗi mất kết nối. */
  private async connection(w: Wf): Promise<{ connectionId: string; address: string }> {
    const conn = await this.o.gmail.connectionOf(this.o.db, { orgId: w.orgId, userId: w.runAs })
    if (!conn) throw new ScanError(NOT_CONNECTED, true)
    return conn
  }

  /**
   * Nhóm thư cũ nhất từ `after`, trọn vẹn: Gmail trả thư mới nhất trước, tối đa một trang. Trang đầy thì cửa sổ [lo, hi) còn thiếu thư cũ hơn:
   * chia đôi hi; cửa sổ rỗng thì [lo, hi) không có thư nào, dời lo lên hi rồi tìm tiếp phần trên. Dừng khi một cửa sổ có thư mà chưa đầy trang.
   * Cửa sổ hẹp tới 1 giây mà vẫn đầy (hơn 100 thư trong một giây) thì lấy trang đó.
   */
  private async search(connectionId: string, cfg: TriggerEmailConfig, after: Date, now: Date): Promise<Array<{ id: string; threadId: string; at: Date }>> {
    const sec = (ms: number) => Math.floor(ms / 1000) * 1000
    const top = sec(now.getTime()) + 2000
    let lo = sec(after.getTime()), hi: number | null = null
    for (let i = 0; i < mailTuning.maxSearches; i++) {
      const got = await this.o.gmail.search({ connectionId, query: mailQuery(cfg, new Date(lo), hi === null ? undefined : new Date(hi)), after: new Date(lo), limit: PAGE })
      if (got.length >= PAGE) {
        const end: number = hi ?? top
        if (end - lo <= 1000) return got
        hi = lo + Math.floor((end - lo) / 2000) * 1000
        continue
      }
      if (got.length > 0 || hi === null) return got
      lo = hi; hi = null // [lo, hi) rỗng: thư cũ nhất nằm phía trên
    }
    // Hết lượt tìm mà chưa có trọn nhóm thư cũ nhất: báo lỗi lượt quét (giữ mốc, lùi, báo người bật từ lần thứ ba), không coi như không có thư.
    throw new ScanError('Gmail trả quá nhiều thư, chưa thu hẹp được cửa sổ tìm', false)
  }

  /**
   * Thư khớp: bỏ nếu là thư (hay luồng) do workflow gửi từ hộp thư này (gồm luồng mà Gửi email và chờ trả lời đang đợi), không thì tạo lần chạy.
   * 'stop': đủ trần giờ hay workflow không còn nhận (tắt, đổi kích hoạt, trần 200/giờ của engine): thư chưa đánh dấu, chờ lượt sau.
   */
  private async fire(w: Wf, connectionId: string, f: { id: string; threadId: string }, m: { from: string; subject: string; text: string; attachments: string[]; rfcId?: string; refs?: string[] }, at: Date): Promise<'started' | 'skipped' | 'stop'> {
    const db = this.o.db
    const now = this.now()
    const origin = await db.transaction((tx) => mailOrigin(tx, { orgId: w.orgId, connectionId, messageId: f.id, threadId: f.threadId || null, rfcId: m.rfcId ?? null, refs: m.refs }))
    if (origin.skip) { await db.transaction((tx) => markMailSeen(tx, { workflowId: w.id, messageId: f.id, orgId: w.orgId, spaceId: w.spaceId, now })); return 'skipped' }
    const sender = createHash('sha256').update(addressOf(m.from)).digest('hex')
    const input = { from: m.from, subject: m.subject, text: cutBytes(m.text, MAX_TEXT_BYTES), at: at.toISOString(), attachments: m.attachments }
    try {
      await this.o.engine.start({
        workflowId: w.id, mode: 'real', trigger: 'email', input, tainted: true, runAs: w.runAs, background: true, chain: origin.chain,
        onCreate: async (tx) => {
          // Người bật vừa đổi (xuất bản) hay rời space giữa lúc quét: không chạy dưới người cũ; thư chờ lượt sau (mốc mới).
          const [cur] = await tx.select({ runAs: schema.workflow.runAs }).from(schema.workflow).where(eq(schema.workflow.id, w.id))
          if (cur?.runAs !== w.runAs || !(await this.member(tx, w))) throw new Full()
          // Trong giao dịch tạo lần chạy (engine giữ khoá theo space): hai tiến trình không vượt trần giờ, không nhận trùng thư.
          const R = schema.workflowRun
          const [c] = await tx.select({ n: count() }).from(R).where(and(eq(R.workflowId, w.id), eq(R.trigger, 'email'), eq(R.mode, 'real'), gte(R.createdAt, new Date(now.getTime() - HOUR))))
          if ((c?.n ?? 0) > WORKFLOW_LIMITS.mailPerHour) throw new Full()
          // Trần theo người gửi (máy trả lời tự động không có header mở luồng mới, vòng gửi qua lại): đếm thư đã tạo lần chạy trong một giờ.
          if (await mailRunsBySender(tx, { workflowId: w.id, sender, since: new Date(now.getTime() - HOUR) }) >= WORKFLOW_LIMITS.mailPerSenderHour) throw new SenderFull()
          if (!(await markMailSeen(tx, { workflowId: w.id, messageId: f.id, orgId: w.orgId, spaceId: w.spaceId, sender, now }))) throw new Taken()
        },
      })
      return 'started'
    } catch (e) {
      if (e instanceof Taken) return 'skipped'
      if (e instanceof SenderFull) { await db.transaction((tx) => markMailSeen(tx, { workflowId: w.id, messageId: f.id, orgId: w.orgId, spaceId: w.spaceId, now })); return 'skipped' }
      if (e instanceof Full) return 'stop'
      if (e instanceof WorkflowError) { console.warn(`workflow: thư tới chưa chạy được ${w.id}: ${e.message}`); return 'stop' }
      throw e
    }
  }

  private async runsLastHour(workflowId: string, now: Date): Promise<number> {
    const R = schema.workflowRun
    const [r] = await this.o.db.select({ n: count() }).from(R)
      .where(and(eq(R.workflowId, workflowId), eq(R.trigger, 'email'), eq(R.mode, 'real'), gte(R.createdAt, new Date(now.getTime() - HOUR))))
    return r?.n ?? 0
  }

  /** Lỗi: giữ mốc, lùi dần; báo người bật một lần mỗi chuỗi lỗi (mất kết nối báo ngay, lỗi khác từ lần thứ ba). */
  private async failed(w: Wf, cur: MailCursor, e: ScanError, now: Date): Promise<void> {
    console.warn(`workflow: Email tới ${w.id} quét lỗi (lần ${cur.failCount + 1}): ${e.message}`)
    const fails = cur.failCount + 1
    const retryAt = new Date(now.getTime() + MAIL_BACKOFF_MIN[Math.min(fails, MAIL_BACKOFF_MIN.length) - 1]! * MIN)
    const tell = !cur.errorNotified && (e.connection || fails >= 3)
    try {
      await this.o.db.transaction(async (tx) => {
        await mailScanFailed(tx, { workflowId: w.id, error: e.message, retryAt, notified: cur.errorNotified || tell, now })
        if (tell) {
          await notifyIn(tx, {
            orgId: w.orgId, userIds: [w.runAs], type: 'workflow.failing', title: `Quy trình "${w.name}" chưa đọc được Gmail`,
            body: `${e.message}. Thư tới chưa kích hoạt quy trình; thư không mất, quy trình đọc lại khi Gmail dùng được (tối đa 24 giờ về trước).`,
            link: `/app/workflow/${w.id}`, dedupeKey: `workflow-mail:${w.id}:${now.getTime()}`, now,
          })
        }
      })
    } catch (err) { console.error(`workflow: ghi lỗi quét thư của ${w.id} lỗi`, err) }
  }

  start(ms: number): void {
    if (this.timer) return
    this.stopped = false
    this.timer = setInterval(() => { void this.tick() }, ms)
    this.timer.unref?.()
  }

  /** Dừng hẹn giờ và chờ lượt đang dở, tối đa 5 giây. */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) { clearInterval(this.timer); this.timer = null }
    if (this.current) await Promise.race([this.current.catch(() => 0), sleep(STOP_WAIT_MS)])
  }
}
