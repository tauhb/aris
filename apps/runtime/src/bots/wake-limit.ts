import { sql } from 'drizzle-orm'
import { countSelfWakes, type Tx } from '@aris/db'

/** Lớn hơn trần 12 lượt của một chuỗi: trần này chỉ trúng khi vòng lặp đi qua nhiều chuỗi. */
export const MAX_SELF_WAKES = 20
export const SELF_WAKE_WINDOW_MS = 60 * 60_000
export const WAKE_SKIP_NOTE = 'đã bỏ qua: bot đã tự chạy quá nhiều lượt khi chủ không nhắn gì'

export async function wakeLimitHit(tx: Tx, botId: string, now: Date): Promise<boolean> {
  return (await countSelfWakes(tx, { botId, since: new Date(now.getTime() - SELF_WAKE_WINDOW_MS) })) >= MAX_SELF_WAKES
}

/** Khoá theo bot nhận: giao việc và lịch cùng xếp hàng đây trước khi đếm, nên trần không bị vượt do chạy đua. */
export const lockWake = (tx: Tx, botId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`wake:${botId}`}))`)
