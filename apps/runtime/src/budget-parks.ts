import { and, eq } from 'drizzle-orm'
import { schema, type Db } from '@aris/db'

export const BUDGET_RESUME_TEXT = 'Đã có ngân sách, làm tiếp phần còn dở. Việc đã xong thì không làm lại.'
export const OUTAGE_RESUME_TEXT = 'AI đã hoạt động lại, làm tiếp phần còn dở. Việc đã xong thì không làm lại.'
export const OUTAGE_EXPIRED_NOTE = 'AI gián đoạn quá 24 giờ nên việc này đã dừng. Hãy gửi lại yêu cầu khi AI hoạt động lại.'

/** Lượt khách ('channel'), thử và theo dõi không đỗ: người chờ đã đi, hay vòng sau tự quét lại. */
const NEVER_PARKS = new Set(['channel', 'test', 'watch'])
export const parksForBudget = (run: { trigger: string }) => !NEVER_PARKS.has(run.trigger)
/** Model gián đoạn: thêm bước workflow không đỗ, vì bước có hạn riêng. */
export const parksForOutage = (run: { trigger: string }) => parksForBudget(run) && run.trigger !== 'workflow'

/** Loại lượt dùng để xét đỗ: lượt Theo dõi của routine tính là 'watch'. */
export async function budgetTrigger(db: Db, runId: string): Promise<string | null> {
  const [r] = await db.select({ trigger: schema.run.trigger }).from(schema.run).where(eq(schema.run.id, runId))
  if (!r) return null
  const [w] = await db.select({ id: schema.routineRun.id }).from(schema.routineRun).where(and(eq(schema.routineRun.runId, runId), eq(schema.routineRun.trigger, 'watch'))).limit(1)
  return w ? 'watch' : r.trigger
}

/** Con báo xong rồi, cha chưa mở lượt mới sau chừng này thì coi như không còn lượt đánh thức nào. */
export const CHILD_WAKE_MS = 60_000
/** Trạng thái của dòng "AI gián đoạn" trong chat. */
export type OutageState = 'waiting' | 'retrying' | 'resumed' | 'cancelled' | 'expired' | 'moved' | 'failed'
