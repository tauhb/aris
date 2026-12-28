// NC4 Kênh Email: trần thư bot trả lời mỗi giờ mỗi hội thoại (chặn vòng thư qua lại với một hộp thư tự động).
import { and, count, eq, gt } from 'drizzle-orm'
import { EMAIL } from '@aris/contracts/channels'
import { schema, type Db, type Tx } from '@aris/db'

/** Đã có ít nhất EMAIL.capPerHour tin bot gửi ra trong 60 phút qua ở hội thoại này thì lượt kế không chạy. */
export async function mailCapReached(q: Db | Tx, threadId: string, now: Date): Promise<boolean> {
  const m = schema.channelMessage
  const [r] = await q.select({ n: count() }).from(m)
    .where(and(eq(m.threadId, threadId), eq(m.direction, 'out'), eq(m.sender, 'bot'), gt(m.createdAt, new Date(now.getTime() - 3_600_000))))
  return (r?.n ?? 0) >= EMAIL.capPerHour
}
