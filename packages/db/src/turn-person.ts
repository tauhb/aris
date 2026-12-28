import { eq } from 'drizzle-orm'
import type { Db } from './client.ts'
import { bot, botMessage, routine, routineRun, run, thread } from './schema/app.ts'
import { PERSON_SEP } from './threads.ts'

const GROUP_SEP = '~'

/**
 * Người đứng sau một lượt, để chọn kết nối và quyền theo người:
 * - lượt được giao từ bot khác: origin_user_id của tin giao (người bắt đầu chuỗi);
 * - lượt của lịch: người đặt lịch (routine.user_id khi bot đặt hộ, hay người trong created_by `user:<id>`); lịch bot tự đặt không có người thì đi tiếp theo phiên (chủ bot);
 * - phiên nhóm: run.started_by (người nhắn khởi động lượt); đã có lời người khác vào lượt (run.others_joined) thì null;
 * - phiên riêng: người của thread (khoá `<bot>` là chủ bot, `<bot>+<thread>` là user_id của thread); thread phòng (kind 'room'): null.
 * Lượt đã có lời người khác (run.others_joined) thì null ở mọi nhánh. Không lần ra người thì null. `session` là khoá phiên của runtime.
 */
export async function personOfTurn(db: Db, p: { session: string; runId?: string }): Promise<string | null> {
  if (p.runId) {
    // Cờ trước mọi nhánh: lời người khác đã vào lượt thì không còn người đứng sau, dù tin giao hay lịch có nêu người.
    const [f] = await db.select({ joined: run.othersJoined }).from(run).where(eq(run.id, p.runId))
    if (f?.joined) return null
    const [m] = await db.select({ origin: botMessage.originUserId }).from(botMessage).where(eq(botMessage.toRunId, p.runId)).limit(1)
    if (m?.origin) return m.origin
    const [r] = await db.select({ userId: routine.userId, createdBy: routine.createdBy }).from(routineRun).innerJoin(routine, eq(routine.id, routineRun.routineId)).where(eq(routineRun.runId, p.runId)).limit(1)
    const setBy = r?.userId ?? (r?.createdBy.startsWith('user:') ? r.createdBy.slice('user:'.length) : null)
    if (setBy) return setBy
  }
  if (p.session.includes(GROUP_SEP)) {
    if (!p.runId) return null
    const [r] = await db.select({ startedBy: run.startedBy }).from(run).where(eq(run.id, p.runId))
    return r?.startedBy ?? null
  }
  const [botId, threadId] = p.session.split(PERSON_SEP)
  const [b] = await db.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, botId!))
  if (!b) return null
  if (!threadId) return b.ownerId
  const [th] = await db.select({ userId: thread.userId, kind: thread.kind }).from(thread).where(eq(thread.id, threadId))
  // Thread phòng (GĐ 6E3): lượt do tin nhóm kích hoạt, không lần ra người — không dùng kết nối riêng, không đặt lịch theo chủ phòng.
  if (th?.kind === 'room') return null
  return th?.userId ?? b.ownerId
}
