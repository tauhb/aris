import { randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { ZALO_MAX_LOGINS_PER_USER, type ZaloLoginT } from '@aris/contracts/channels'
import { schema, sealChannelCredential } from '@aris/db'
import { connectRefused } from '../access.ts'
import type { Deps } from '../deps.ts'
import { InternalError } from '../internal.ts'
import { loadChannel } from '../store.ts'
import { loginErrorKind, type ZaloClient, type ZaloConn, type ZaloQrLogin } from './client.ts'
import type { ZaloManager } from './manager.ts'
import { maskPhone } from './phone.ts'

export const LOGIN_TTL_MS = 5 * 60_000
export const MAX_LOGINS = 20
export const QR_REFRESHES = 2
/** Chờ QR đầu tối đa chừng này (API chờ phản hồi 30 giây). */
export const FIRST_QR_MS = 20_000
/** Không ai hỏi trạng thái quá chừng này (trình duyệt hỏi mỗi vài giây): coi như bỏ, dọn lượt. */
export const ABANDON_MS = 30_000
/** Từ lúc người dùng xác nhận trên điện thoại tới lúc lưu xong kênh: quá thì thất bại, trả chỗ. */
export const CONFIRM_MS = 60_000
/** Mỗi người tối đa chừng này lần bắt đầu quét trong RATE_WINDOW_MS. */
export const RATE_STARTS = 10
export const RATE_WINDOW_MS = 10 * 60_000
const DONE_KEEP_MS = 60_000
const SWEEP_MS = 10_000
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const GONE = 'Lượt quét mã đã hết hạn'
const NO_CHANNEL = 'Không có kênh này'

export type ZaloStartInput = { ownerId: string } & ({ orgId: string; spaceId: string; botId: string } | { channelId: string })
type NewInput = Extract<ZaloStartInput, { botId: string }>
interface Login {
  id: string; input: ZaloStartInput; state: ZaloLoginT; qr: ZaloQrLogin | null; refreshes: number
  createdAt: number; seenAt: number; doneAt: number | null
  /** Người dùng đã xác nhận trên điện thoại, đang lưu kênh: không hết hạn/bỏ giữa chừng (trừ hạn CONFIRM_MS). */
  confirming: boolean
  confirmAt: number
  /** Đã ghi kênh vào DB: từ đây lỗi sau (adopt…) vẫn là confirmed. */
  written: boolean
  /** Kết nối đang lưu (để đóng khi quá hạn CONFIRM_MS). */
  conn: ZaloConn | null
  /**
   * Từ lúc quét (scanned) tới khi lượt xong: báo ZaloManager có lượt sắp/đang xác nhận. Zalo đá phiên cũ của cùng số ngay khi đăng nhập mới,
   * trước khi biết là kênh nào; kết nối bị đá trong lúc này chờ lượt xong mới quyết (chính lượt này đá thì adopt thay, không đánh kicked).
   */
  hold: (() => void) | null
}

const FAIL = { DUPLICATE: 'Số Zalo này đã được nối ở aris', OTHER_ACCOUNT: 'Đây là số Zalo khác. Quét bằng số đã nối kênh này.', ZALO_UPSTREAM: 'Chưa nối được Zalo, thử lại sau', NOT_FOUND: NO_CHANNEL } as const
const fail = (code: keyof typeof FAIL, message: string = FAIL[code]): ZaloLoginT => ({ state: 'failed', code, message })
const isUnique = (e: unknown) => { const x = e as { code?: string; cause?: { code?: string } }; return x?.code === '23505' || x?.cause?.code === '23505' }
const toDataUrl = (image: string) => (image.startsWith('data:image/') ? image : B64_RE.test(image) ? `data:image/png;base64,${image}` : null)
const errTag = (e: unknown) => (e as Error)?.name ?? 'Error'

/**
 * Lượt quét mã Zalo, chỉ trong bộ nhớ (ảnh QR và phiên không vào DB, không vào log cho tới khi người dùng xác nhận).
 * Id ngẫu nhiên; chỉ người bắt đầu hỏi/huỷ được (sai người cũng là "hết hạn", không lộ lượt có tồn tại); hạn 5 phút;
 * mỗi người tối đa ZALO_MAX_LOGINS_PER_USER lượt mở; tối đa MAX_LOGINS lượt cùng lúc; không ai hỏi quá ABANDON_MS thì dọn.
 */
export class ZaloLogins {
  private logins = new Map<string, Login>()
  private starts = new Map<string, number[]>()
  private pending = new Set<Promise<void>>()
  private timer: NodeJS.Timeout
  constructor(private d: Deps, private o: { client: ZaloClient; manager: Pick<ZaloManager, 'adopt' | 'reserve'> & Partial<Pick<ZaloManager, 'confirming'>>; now?: () => number }) {
    this.timer = setInterval(() => this.sweep(), SWEEP_MS)
    this.timer.unref?.()
  }
  private now() { return this.o.now?.() ?? Date.now() }
  /** Chờ các lượt đang lưu kênh xong (test, tắt tiến trình). Lượt treo thì chờ tới khi hết hạn CONFIRM_MS bị dọn. */
  async settled() { await Promise.all([...this.pending]) }
  close() { clearInterval(this.timer); for (const l of this.logins.values()) { l.qr?.abort(); if (!l.confirming) this.unhold(l) } this.logins.clear() }

  private finish(l: Login, s: ZaloLoginT) {
    if (l.doneAt) return
    l.state = s; l.doneAt = this.now()
    if (!l.confirming) this.unhold(l)
    const qr = l.qr
    l.qr = null
    qr?.abort()
  }
  private holdKicks(l: Login) { if (!l.hold) l.hold = this.o.manager.confirming?.() ?? null }
  private unhold(l: Login) { const f = l.hold; l.hold = null; f?.() }
  private open() { return [...this.logins.values()].filter((l) => !l.doneAt) }

  sweep() {
    const t = this.now()
    for (const [id, l] of this.logins) {
      if (!l.doneAt && !l.confirming && (t - l.createdAt > LOGIN_TTL_MS || t - l.seenAt > ABANDON_MS)) this.finish(l, { state: 'expired' })
      // Lưu kênh treo (Zalo/DB không trả lời): thất bại, trả chỗ; confirm thấy doneAt thì đóng kết nối, không ghi.
      if (!l.doneAt && l.confirming && !l.written && t - l.confirmAt > CONFIRM_MS) { l.confirming = false; l.conn?.close(); l.conn = null; this.finish(l, fail('ZALO_UPSTREAM')) }
      if (l.doneAt && t - l.doneAt > DONE_KEEP_MS) this.logins.delete(id)
    }
    for (const [u, xs] of this.starts) { const keep = xs.filter((x) => t - x < RATE_WINDOW_MS); if (keep.length) this.starts.set(u, keep); else this.starts.delete(u) }
  }

  /** `signal`: người gọi (API) bỏ chờ thì huỷ lượt, không tính vào giới hạn. */
  async start(input: ZaloStartInput, signal?: AbortSignal): Promise<{ loginId: string; login: ZaloLoginT }> {
    if ('channelId' in input) {
      const ch = await loadChannel(this.d.sys, input.channelId)
      if (!ch || ch.kind !== 'zalo_personal' || ch.ownerId !== input.ownerId) throw new InternalError('NOT_FOUND', NO_CHANNEL)
    }
    // Kiểm giới hạn và ghi lượt liền nhau, không await ở giữa (hai lần bắt đầu cùng lúc không vượt giới hạn).
    this.sweep()
    const open = this.open()
    if (open.filter((l) => l.input.ownerId === input.ownerId).length >= ZALO_MAX_LOGINS_PER_USER) throw new InternalError('BAD_REQUEST', 'Đang có hai lượt quét mã mở')
    if (open.length >= MAX_LOGINS) throw new InternalError('BUSY', 'Đang có nhiều lượt quét mã, thử lại sau')
    const t = this.now()
    const recent = (this.starts.get(input.ownerId) ?? []).filter((x) => t - x < RATE_WINDOW_MS)
    if (recent.length >= RATE_STARTS) throw new InternalError('BAD_REQUEST', 'Bạn quét mã quá nhiều lần, thử lại sau ít phút')
    recent.push(t); this.starts.set(input.ownerId, recent)
    const l: Login = { id: randomUUID(), input, state: { state: 'expired' }, qr: null, refreshes: 0, createdAt: t, seenAt: t, doneAt: null, confirming: false, confirmAt: 0, written: false, conn: null, hold: null }
    this.logins.set(l.id, l)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, FIRST_QR_MS)
      timer.unref?.()
      const stop = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve() }
      signal?.addEventListener('abort', stop)
      const qr = this.o.client.loginQr((ev) => {
        if (l.doneAt) return
        if (ev.type === 'qr') {
          const image = toDataUrl(ev.image)
          if (!image) this.finish(l, fail('ZALO_UPSTREAM'))
          else l.state = { state: 'qr', image }
          stop()
        } else if (ev.type === 'scanned') { l.state = { state: 'scanned', name: ev.name.slice(0, 100) }; this.holdKicks(l) }
        else if (ev.type === 'expired') {
          // retry() chỉ gọi đồng bộ ngay trong sự kiện expired (zca-js giữ hành động retry trong callback này).
          if (l.refreshes < QR_REFRESHES) { l.refreshes++; this.unhold(l); qr.retry() } else this.finish(l, { state: 'expired' })
        } else if (ev.type === 'declined') this.finish(l, { state: 'declined' })
      })
      l.qr = qr
      const track = (p: Promise<void>) => { this.pending.add(p); void p.finally(() => this.pending.delete(p)) }
      // Chỉ theo dõi bước lưu kênh (lượt đang chờ quét không tính vào settled()).
      void qr.done.then((conn) => { const p = this.confirm(l, conn); track(p); return p }, (e) => {
        if (!l.doneAt) { l.qr = null; this.finish(l, loginErrorKind(e) === 'aborted' ? { state: 'expired' } : fail('ZALO_UPSTREAM')) }
        stop()
      })
      if (signal?.aborted) stop()
    })
    if (signal?.aborted) { this.drop(l); return { loginId: l.id, login: { state: 'expired' } } }
    if (!l.doneAt && l.state.state !== 'qr') this.finish(l, fail('ZALO_UPSTREAM'))
    return { loginId: l.id, login: l.state }
  }

  private mine(loginId: string, userId: string): Login {
    const l = this.logins.get(loginId)
    if (!l || l.input.ownerId !== userId) throw new InternalError('NOT_FOUND', GONE)
    return l
  }

  status(loginId: string, userId: string): ZaloLoginT {
    this.sweep()
    const l = this.mine(loginId, userId)
    l.seenAt = this.now()
    return l.state
  }

  cancel(loginId: string, userId: string) { this.drop(this.mine(loginId, userId)) }

  /** Huỷ và quên lượt. Đang lưu kênh (đã xác nhận trên điện thoại) thì kênh vẫn được tạo. */
  private drop(l: Login) {
    if (!l.confirming) this.finish(l, { state: 'expired' })
    this.logins.delete(l.id)
  }

  /** Lúc xác nhận: bot vẫn dùng được và người bắt đầu vẫn có quyền đặt bot đó trả lời khách (như API kiểm lúc bắt đầu). Trả câu lỗi hoặc null. */
  private newChannelRefused(p: NewInput): Promise<string | null> {
    return connectRefused(this.d, { orgId: p.orgId, spaceId: p.spaceId, userId: p.ownerId, botId: p.botId })
  }

  /** Người dùng đã xác nhận trên điện thoại: đối chiếu số, kiểm lại quyền, lưu phiên mã hoá, giao kết nối cho ZaloManager. */
  private async confirm(l: Login, conn: ZaloConn) {
    if (l.doneAt) { conn.close(); return }
    l.qr = null
    l.confirming = true
    l.confirmAt = this.now()
    l.conn = conn
    let unreserve: (() => void) | null = null
    this.holdKicks(l)
    let adopted = false
    const refuse = (s: ZaloLoginT) => { conn.close(); l.confirming = false; this.finish(l, s) }
    try {
      const acc = await conn.account()
      if (l.doneAt) { conn.close(); return } // quá hạn CONFIRM_MS hoặc bị huỷ
      const cred = { ...conn.credentials(), uid: acc.uid }
      const name = acc.name.trim().slice(0, 100) || 'Zalo'
      const label = maskPhone(acc.phone)
      const c = schema.channel
      let targetId: string | null = null
      if ('channelId' in l.input) {
        // Quét lại: chỉ người nối, chỉ đúng số cũ.
        const ch = await loadChannel(this.d.sys, l.input.channelId)
        if (!ch || ch.kind !== 'zalo_personal' || ch.ownerId !== l.input.ownerId) return refuse(fail('NOT_FOUND'))
        if (ch.externalRef !== acc.uid) return refuse(fail('OTHER_ACCOUNT'))
        targetId = ch.id
      } else {
        const p = l.input
        const why = await this.newChannelRefused(p)
        if (why) return refuse(fail('NOT_FOUND', why))
        const [dup] = await this.d.sys.select({ id: c.id, ownerId: c.ownerId, orgId: c.orgId, spaceId: c.spaceId }).from(c).where(and(eq(c.kind, 'zalo_personal'), eq(c.externalRef, acc.uid)))
        // Cùng người, cùng space bấm "Nối kênh" bằng số đã nối: làm mới kênh cũ. Khác người/công ty/space: không nói ở đâu.
        if (dup && (dup.ownerId !== p.ownerId || dup.orgId !== p.orgId || dup.spaceId !== p.spaceId)) return refuse(fail('DUPLICATE'))
        targetId = dup?.id ?? null
      }
      if (l.doneAt) { conn.close(); return }
      const id = targetId ?? randomUUID()
      unreserve = this.o.manager.reserve(id)
      const sealed = sealChannelCredential(this.d.master, id, { kind: 'zalo_personal', ...cred })
      if (targetId) {
        // Điều kiện ghi lại đúng lúc ghi: kênh còn, vẫn của người này, vẫn đúng số (đổi người nối/xoá giữa chừng thì không ghi).
        // Không đổi tên kênh (người dùng có thể đã đặt tên riêng): tên tài khoản Zalo chỉ dùng khi tạo kênh mới.
        const upd = await this.d.sys.update(c).set({ credential: sealed, status: 'connected', statusDetail: null, ...(label ? { externalLabel: label } : {}) })
          .where(and(eq(c.id, id), eq(c.kind, 'zalo_personal'), eq(c.ownerId, l.input.ownerId), eq(c.externalRef, acc.uid))).returning({ id: c.id })
        if (!upd.length) return refuse(fail('NOT_FOUND'))
      } else {
        const p = l.input as NewInput
        try {
          await this.d.sys.insert(c).values({ id, orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, kind: 'zalo_personal', name, defaultBotId: p.botId, autoReplyStrangers: false,
            credential: sealed, externalRef: acc.uid, externalLabel: label, status: 'connected' })
        } catch (e) {
          if (isUnique(e)) return refuse(fail('DUPLICATE'))
          throw e
        }
      }
      l.written = true
      try {
        const ch = await loadChannel(this.d.sys, id)
        // adopt false = tiến trình khác giữ khoá kênh này: đóng kết nối vừa đăng nhập, phiên mới đã lưu ở DB. Kết nối cũ bên đó không đè được
        // phiên này (saveCred chỉ ghi khi phiên trong DB chưa đổi); khi Zalo đá kết nối cũ, tiến trình đó thấy phiên đã đổi nên mở lại bằng phiên mới.
        // Nếu kết nối cũ không bị đá, tiến trình đó dùng tiếp kết nối cũ tới lần mở lại sau.
        adopted = !!ch && await this.o.manager.adopt(ch, conn)
      } catch (e) {
        // Kênh đã lưu: vẫn confirmed; kênh chưa ai giữ thì ZaloManager mở bằng phiên đã lưu ở lượt sync sau.
        console.error(`[channels] giao kết nối Zalo lỗi: kênh ${id} (${errTag(e)})`)
      }
      if (!adopted) conn.close()
      l.confirming = false
      this.finish(l, { state: 'confirmed', channelId: id })
    } catch (e) {
      // Chỉ tên lỗi: thông điệp lỗi zca-js/DB có thể chứa phiên hoặc dữ liệu.
      console.error(`[channels] nối Zalo lỗi (${errTag(e)})`)
      refuse(fail('ZALO_UPSTREAM'))
    } finally { unreserve?.(); this.unhold(l); l.conn = null }
  }
}
