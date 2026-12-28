// GĐ 4 đợt 3: theo dõi lời hứa của bot.
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { approvalDecision, bot, botMessage, issueWork, openWork, routine, run } from './schema/app.ts'
import type { Tx } from './tenant.ts'
import type { Db } from './client.ts'

/**
 * Lượt đã để lại cơ chế thật cho việc làm sau: lịch hay lời nhắc bot tạo cho đúng người, việc giao bot khác, việc nền, lời hứa đã ghi,
 * hoặc người vừa duyệt đổi lịch / chạy workflow. Xét theo dữ liệu đã ghi: tool lỗi không để lại dòng nên không tính.
 */
export async function hasFollowUp(tx: Db | Tx, p: { runId: string; botId: string; userId: string; since: Date }): Promise<boolean> {
  const found = async (q: Promise<unknown[]>) => (await q).length > 0
  return await found(tx.select({ id: botMessage.id }).from(botMessage).where(and(eq(botMessage.fromRunId, p.runId), eq(botMessage.kind, 'ask'))).limit(1))
    || await found(tx.select({ id: openWork.id }).from(openWork).where(and(eq(openWork.runId, p.runId), eq(openWork.state, 'open'), isNotNull(openWork.dueAt))).limit(1))
    || await found(tx.select({ id: routine.id }).from(routine).where(and(eq(routine.botId, p.botId), eq(routine.createdBy, `bot:${p.botId}`), or(eq(routine.userId, p.userId), isNull(routine.userId)), gte(routine.createdAt, p.since))).limit(1))
    || await found(tx.select({ id: issueWork.id }).from(issueWork).where(and(eq(issueWork.botId, p.botId), eq(issueWork.requestedBy, p.userId), gte(issueWork.createdAt, p.since))).limit(1))
    || await found(tx.select({ id: approvalDecision.id }).from(approvalDecision).where(and(eq(approvalDecision.runId, p.runId), inArray(approvalDecision.tool, ['schedule_update', 'run_workflow']), eq(approvalDecision.verdict, 'allow'))).limit(1))
    || await found(tx.select({ id: run.id }).from(run).where(eq(run.nudgeOf, p.runId)).limit(1))
}

export interface DuePromise { id: string; orgId: string; spaceId: string; botId: string; userId: string; runId: string | null; dueAt: Date }
const cols = { id: openWork.id, orgId: openWork.orgId, spaceId: openWork.spaceId, botId: openWork.botId, userId: openWork.userId, runId: openWork.runId, dueAt: openWork.dueAt }
const unchecked = (now: Date) => and(eq(openWork.state, 'open'), lte(openWork.dueAt, now), isNull(openWork.checkRunId), isNull(openWork.notifiedAt), isNotNull(openWork.userId))

/** Cặp bot và người có lời hứa tới hạn chưa đánh thức. */
export async function duePromisePairs(db: Db | Tx, now: Date): Promise<Array<{ botId: string; userId: string }>> {
  const rows = await db.selectDistinct({ botId: openWork.botId, userId: openWork.userId }).from(openWork).where(unchecked(now))
  return rows as Array<{ botId: string; userId: string }>
}

/** Lời hứa tới hạn của một cặp, khoá dòng; vòng quét khác đang giữ thì bỏ qua. */
export async function duePromises(tx: Tx, p: { botId: string; userId: string; now: Date }): Promise<DuePromise[]> {
  const rows = await tx.select(cols).from(openWork).where(and(unchecked(p.now), eq(openWork.botId, p.botId), eq(openWork.userId, p.userId)))
    .orderBy(asc(openWork.dueAt), asc(openWork.id)).for('update', { skipLocked: true })
  return rows as DuePromise[]
}

export async function markWoken(tx: Tx, ids: string[], runId: string): Promise<void> {
  await tx.update(openWork).set({ checkRunId: runId }).where(inArray(openWork.id, ids))
}

/** Việc đã đánh thức mà còn mở và chưa báo, kèm trạng thái lượt đánh thức (null: lượt không còn). */
export async function openAfterCheck(db: Db | Tx): Promise<Array<DuePromise & { checkRunId: string | null; runStatus: string | null }>> {
  const rows = await db.select({ ...cols, checkRunId: openWork.checkRunId, runStatus: run.status }).from(openWork).leftJoin(run, eq(run.id, openWork.checkRunId))
    .where(and(eq(openWork.state, 'open'), isNotNull(openWork.checkRunId), isNull(openWork.notifiedAt), isNotNull(openWork.userId), isNotNull(openWork.dueAt)))
  return rows as Array<DuePromise & { checkRunId: string | null; runStatus: string | null }>
}

/** true: lần này là lần đánh dấu đầu tiên, việc vẫn mở. */
export async function markNotified(tx: Tx, id: string, now: Date): Promise<boolean> {
  return (await tx.update(openWork).set({ notifiedAt: now }).where(and(eq(openWork.id, id), eq(openWork.state, 'open'), isNull(openWork.notifiedAt))).returning({ id: openWork.id })).length > 0
}

/** `gone`: bot đã cất hay người không còn trong space (không làm, không báo); `cli`: bot chạy CLI không nhận lượt tự động. */
export async function promiseBlocker(db: Db | Tx, p: { botId: string; userId: string }): Promise<'gone' | 'cli' | null> {
  const [b] = await db.select({ spaceId: bot.spaceId, engine: bot.engine, archivedAt: bot.archivedAt, deletedAt: bot.deletedAt }).from(bot).where(eq(bot.id, p.botId))
  if (!b || b.archivedAt || b.deletedAt) return 'gone'
  const member = await (db as Db).execute(sql`SELECT 1 FROM space s JOIN member om ON om.organization_id = s.org_id AND om.user_id = ${p.userId} WHERE s.id = ${b.spaceId} AND (s.owner_id = ${p.userId} OR EXISTS (SELECT 1 FROM space_member m WHERE m.space_id = s.id AND m.user_id = ${p.userId}))`)
  if (!member.rows.length) return 'gone'
  return b.engine === 'agent' ? 'cli' : null
}

/** Việc còn mở mà lượt đánh thức này đang lo, theo thứ tự trong lời nhắn. Việc đã đóng, đổi hay bỏ hạn không còn trong đây. */
export async function wokenItems(db: Db | Tx, runId: string): Promise<string[]> {
  return (await db.select({ id: openWork.id }).from(openWork).where(and(eq(openWork.checkRunId, runId), eq(openWork.state, 'open'))).orderBy(asc(openWork.dueAt), asc(openWork.id))).map((r) => r.id)
}
