import { KeyedLock } from './file-guard.ts'
import { HandError } from './hub.ts'
import { realBot, type SessionKey } from '../session-key.ts'

const WAIT_MS = 60_000
const MAX_IDLE_MS = 10 * 60_000

export interface ScreenEnter {
  /** Lượt việc nền (GĐ 4): giữ màn hình nhưng nhường cho phiên khác giữa hai lời gọi. */
  yields?: boolean
  /** Thao tác trên thứ đang hiện: bị từ chối sau khi mất màn hình, tới khi đọc lại. */
  blind?: boolean
  /** Lời gọi đọc lại trang hay màn hình. */
  reads?: boolean
}
/** Phần của ScreenOwners mà lời gọi tool cần; bản giả trong test không phải trả hàm báo xong. */
export interface Screens { enter(botId: string, session: SessionKey, signal?: AbortSignal, o?: ScreenEnter): Promise<unknown> }
interface Held { session: SessionKey; release(): void; timer: NodeJS.Timeout; yields: boolean; active: number; idle: Set<() => void> }

/**
 * Một Chromium mỗi bot: phiên đầu dùng màn hình giữ tới hết lượt, phiên khác chờ rồi báo bận. Riêng phiên việc nền (`yields`) thì phiên thường
 * chỉ chờ hết lời gọi đang chạy rồi lấy.
 * Khoá theo từng lời gọi không đủ: phiên kia điều hướng giữa hai lời gọi của phiên này là hỏng trang.
 * Phiên giữ mà không nhả là kẹt cả bot, nên mọi đường kết thúc lượt phải tới `leave` (xem Supervisor.onTurnEnd).
 */
export class ScreenOwners {
  private lock = new KeyedLock()
  private held = new Map<string, Held>()
  /** Lời gọi đang đi lấy màn hình, theo phiên: lời gọi đồng thời của cùng phiên đi theo, không tự xếp hàng sau chính phiên mình. */
  private entering = new Map<SessionKey, Promise<void>>()
  /** Phiên việc nền vừa bị lấy màn hình, chưa đọc lại. */
  private lost = new Set<SessionKey>()
  /** Phiên thường đang xếp hàng chờ khoá, theo bot: phiên việc nền tới lượt giữ thì họ xét lại để lấy màn hình thay vì chờ tới hết việc. */
  private queued = new Map<string, Set<AbortController>>()
  private waitMs: number
  private maxIdleMs: number
  constructor(o: { waitMs?: number; maxIdleMs?: number } = {}) { this.waitMs = o.waitMs ?? WAIT_MS; this.maxIdleMs = o.maxIdleMs ?? MAX_IDLE_MS }

  ownerOf(botId: string): SessionKey | undefined { return this.held.get(botId)?.session }

  /** Lưới cho lỗi kẹt: phiên giữ mà không gọi màn hình quá hạn thì nhả. Đường chính vẫn là leave. */
  private arm(session: SessionKey) {
    const t = setTimeout(() => this.leave(session), this.maxIdleMs)
    t.unref()
    return t
  }

  /** Lấy (hoặc giữ tiếp) màn hình cho một lời gọi; trả hàm báo lời gọi đã xong. */
  async enter(botId: string, session: SessionKey, signal?: AbortSignal, o: ScreenEnter = {}): Promise<() => void> {
    for (;;) {
      const cur = this.held.get(botId)
      if (cur?.session === session) return this.use(cur, o)
      const going = this.entering.get(session)
      if (going) {
        try {
          await going
        } catch (e) {
          // Lời gọi đi trước bị huỷ mà lời gọi này thì không (ví dụ chỉ một agent con bị huỷ): tự đi lấy, đừng nhận lỗi huỷ của người khác.
          if (!(e instanceof HandError && e.code === 'CANCELLED' && !signal?.aborted)) throw e
        }
        continue
      }
      if (cur?.yields && !o.yields) {
        if (cur.active) { await this.idle(cur, signal); continue }
        // Chuyển thẳng khoá cho phiên này, không nhả: phiên đang xếp hàng không chen được vào giữa.
        clearTimeout(cur.timer)
        this.lost.add(cur.session)
        this.held.set(botId, { session, release: cur.release, timer: this.arm(session), yields: false, active: 0, idle: new Set() })
        continue
      }
      const again = new AbortController()
      const waiting = o.yields ? undefined : this.queued.get(botId) ?? new Set<AbortController>()
      if (waiting) this.queued.set(botId, waiting.add(again))
      const p: Promise<void> = this.lock.acquire(`screen:${botId}`, signal ? AbortSignal.any([signal, again.signal]) : again.signal, this.waitMs)
        .then((release) => {
          this.held.set(botId, { session, release, timer: this.arm(session), yields: !!o.yields, active: 0, idle: new Set() })
          if (o.yields) for (const a of this.queued.get(botId) ?? []) a.abort()
        })
        .catch((e) => {
          // Người giữ mới là phiên việc nền: quay lại vòng lặp để lấy màn hình từ nó.
          if (again.signal.aborted && !signal?.aborted) return
          // Thông điệp của KeyedLock nói về tệp: đổi sang nói về màn hình.
          if (e instanceof HandError && e.code === 'BUSY') throw busy()
          if (e instanceof HandError && e.code === 'CANCELLED') throw cancelled()
          throw e
        })
        .finally(() => {
          waiting?.delete(again)
          if (this.entering.get(session) === p) this.entering.delete(session)
        })
      this.entering.set(session, p)
      await p
    }
  }

  private use(h: Held, o: ScreenEnter): () => void {
    // Phiên đang giữ còn gọi thì làm mới hạn.
    clearTimeout(h.timer)
    h.timer = this.arm(h.session)
    if (o.reads) this.lost.delete(h.session)
    else if (o.blind && this.lost.has(h.session)) throw new HandError('SCREEN_LOST', 'Người dùng vừa dùng màn hình. Đọc lại trang rồi làm tiếp')
    h.active++
    let finished = false
    return () => {
      if (finished) return
      finished = true
      if (--h.active === 0) for (const wake of [...h.idle]) wake()
    }
  }

  /** Chờ phiên đang giữ xong lời gọi đang chạy, cùng hạn và cùng lỗi như chờ khoá. */
  private idle(h: Held, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(cancelled())
      const end = (err?: HandError) => {
        clearTimeout(t)
        h.idle.delete(wake)
        signal?.removeEventListener('abort', abort)
        if (err) reject(err); else resolve()
      }
      const wake = () => end(), abort = () => end(cancelled())
      const t = setTimeout(() => end(busy()), this.waitMs)
      h.idle.add(wake)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  /** Phiên hết lượt: nhả màn hình nếu đang giữ. Gọi nhiều lần hay cho phiên không giữ gì đều không sao. */
  leave(session: SessionKey): void {
    this.lost.delete(session)
    const botId = realBot(session), h = this.held.get(botId)
    if (h?.session !== session) return
    this.held.delete(botId)
    clearTimeout(h.timer)
    h.release()
    for (const wake of [...h.idle]) wake()
  }
}

const busy = () => new HandError('BUSY', 'Màn hình của bot đang được dùng ở một cuộc trò chuyện khác của bot. Thử lại sau, hoặc làm việc khác trước.')
const cancelled = () => new HandError('CANCELLED', 'lời gọi màn hình đã bị huỷ khi chưa tới lượt dùng màn hình')
