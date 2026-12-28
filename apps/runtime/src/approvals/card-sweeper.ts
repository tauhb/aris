import { claimReminders, expiredCards, reassignLeavers, type Db, type WaitingCardRow } from '@aris/db'

/** Chu kỳ quét mặc định: hạn thẻ và lời nhắc sai tối đa chừng này. */
export const CARD_SWEEP_MS = 60_000

/**
 * Hạn và lời nhắc của thẻ chờ người, tính từ bảng `waiting_card` nên sống qua restart (thay `setTimeout` trong bộ nhớ).
 * Nhiều sweeper cùng chạy vẫn an toàn: lời nhắc chỉ một nơi nhận được (`claimReminders`), còn hạn thì `expire` phải đóng thẻ (idempotent).
 */
export class CardSweeper {
  private timer: ReturnType<typeof setInterval> | undefined
  private running = false

  constructor(private o: {
    db: Db
    now?: () => Date
    /** Thẻ quá hạn còn mở. Phải đóng thẻ (đặt kết quả hết hạn); thẻ chưa đóng sẽ được gọi lại ở lần quét sau. */
    expire(card: WaitingCardRow): Promise<void>
    remind(card: WaitingCardRow): Promise<void>
    /** Việc định kỳ khác cùng nhịp quét (máy mất kết nối). */
    also?(now: Date): Promise<void>
  }) {}

  async tick(): Promise<void> {
    const now = this.o.now?.() ?? new Date()
    await this.o.db.transaction((tx) => reassignLeavers(tx))
    const each = async (cards: WaitingCardRow[], run: (c: WaitingCardRow) => Promise<void>) => {
      for (const c of cards) try { await run(c) } catch (e) { console.error(`[thẻ chờ] ${c.messageId}:`, (e as Error).message) }
    }
    await each(await this.o.db.transaction((tx) => claimReminders(tx, now)), this.o.remind)
    await each(await this.o.db.transaction((tx) => expiredCards(tx, now)), this.o.expire)
    await this.o.also?.(now)
  }

  start(ms = CARD_SWEEP_MS): void {
    if (this.timer) return
    this.timer = setInterval(() => {
      if (this.running) return
      this.running = true
      void this.tick().catch((e: Error) => console.error('[thẻ chờ] lần quét lỗi:', e.message)).finally(() => { this.running = false })
    }, ms)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}
