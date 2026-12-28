import { createDb } from '@aris/db'

type Pool = ReturnType<typeof createDb>['pool']
/** PoolClient (lấy qua chữ ký callback của `connect`: kiểu Promise bị overload che). */
type Conn = NonNullable<Parameters<Parameters<Pool['connect']>[0]>[1]>

const RETRY_MS = [1_000, 2_000, 5_000, 10_000]

/**
 * Một kết nối LISTEN cho cả tiến trình: `aris_widget` (payload: id channel_thread của hội thoại widget) và `aris_events`
 * (payload: id thread hệ thống). Người nghe đăng ký theo khoá là một trong hai id đó. Rớt kết nối thì tự nối lại (1, 2, 5, 10 giây)
 * và đánh thức mọi người nghe để họ đọc lại phần có thể đã lỡ.
 */
export class WidgetHub {
  private subs = new Map<string, Set<() => void>>()
  private client: Conn | null = null
  private closed = false
  private timer: ReturnType<typeof setTimeout> | null = null

  /** Pool một kết nối riêng (không dùng chung pool truy vấn: kết nối LISTEN không được trả về cho người khác). */
  private constructor(private pool: Pool) {}

  static async start(url: string): Promise<WidgetHub> {
    const h = new WidgetHub(createDb(url, 1).pool)
    h.pool.on('error', () => {}) // lỗi của kết nối rảnh: xử lý qua sự kiện của chính kết nối
    await h.connect()
    return h
  }

  private async connect(): Promise<void> {
    const c = await this.pool.connect()
    ;(c as unknown as { connection?: { stream?: { setKeepAlive?(on: boolean, ms: number): void } } }).connection?.stream?.setKeepAlive?.(true, 30_000)
    c.on('notification', (n) => { if (n.payload) this.emit(n.payload) })
    c.on('error', () => this.lost(c))
    c.on('end', () => this.lost(c))
    try {
      await c.query('LISTEN aris_widget')
      await c.query('LISTEN aris_events')
    } catch (e) { c.release(true); throw e }
    this.client = c
  }

  private lost(c: Conn): void {
    if (this.closed || this.client !== c) return
    this.client = null
    try { c.release(true) } catch { /* đã huỷ */ }
    this.retry(0)
  }

  private retry(attempt: number): void {
    if (this.closed) return
    const ms = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!
    this.timer = setTimeout(() => {
      this.timer = null
      this.connect().then(() => this.wakeAll()).catch((e: unknown) => {
        console.error(`[channels] nối lại LISTEN widget lỗi (${(e as Error)?.name ?? 'Error'})`)
        this.retry(attempt + 1)
      })
    }, ms)
  }

  private emit(key: string): void { for (const fn of [...(this.subs.get(key) ?? [])]) fn() }
  private wakeAll(): void { for (const s of [...this.subs.values()]) for (const fn of [...s]) fn() }

  on(key: string, fn: () => void): () => void {
    let s = this.subs.get(key)
    if (!s) { s = new Set(); this.subs.set(key, s) }
    s.add(fn)
    return () => { const cur = this.subs.get(key); if (!cur) return; cur.delete(fn); if (!cur.size) this.subs.delete(key) }
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    const c = this.client
    this.client = null
    try { c?.release(true) } catch { /* đã huỷ */ }
    await this.pool.end().catch(() => {})
  }
}
