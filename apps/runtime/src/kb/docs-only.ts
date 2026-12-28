// NC6: điều kiện chung của chế độ "Chỉ trả lời theo tài liệu". Dùng ở memory.*, memory-review eligible() và KbCalls.kbFor (cờ gửi bridge),
// để runtime và bridge không lệch nhau: cờ bật mà bot không còn bộ nào còn hiệu lực thì coi như tắt.
import { botCollections, schema, type Db } from '@aris/db'
import { eq } from 'drizzle-orm'

/** Cờ đã đọc cộng danh sách bộ còn hiệu lực của bot (phiên riêng, không lọc bộ khách). */
export const docsOnlyActive = (flag: boolean | null | undefined, collections: readonly unknown[]): boolean => !!flag && collections.length > 0

/** Bot đang ở chế độ chỉ theo tài liệu: `bot.kbDocsOnly` bật và có ít nhất một bộ còn hiệu lực. `flag` đã đọc sẵn thì truyền vào để khỏi đọc lại. */
export async function botDocsOnly(db: Db, botId: string, flag?: boolean | null): Promise<boolean> {
  if (flag === undefined) [{ flag } = { flag: false }] = await db.select({ flag: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, botId))
  if (!flag) return false
  return docsOnlyActive(flag, await botCollections(db, botId))
}
