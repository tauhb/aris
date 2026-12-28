// GĐ 3 đợt 4, trò chuyện mật: hạn tự xoá và xoá hẳn một cuộc.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { approvalDecision, assistantSuggestion, botAgentSession, botMessage, botRating, computerEvent, event, file, kbSearchLog, message, notification, run, thread, watchItem, waitingCard } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

/** Cuộc mật tự xoá sau chừng này ngày không có tin mới. */
export const SEALED_TTL_DAYS = 60
const TTL_MS = SEALED_TTL_DAYS * 86_400_000
/** Lượt còn sống: chưa xoá được cuộc. Lượt đỗ (parked) đi cùng cuộc chat. */
const LIVE_STATUSES = ['waiting', 'queued', 'running'] as const

/** Lúc có hoạt động cuối: tin cuối, chưa có tin thì lúc tạo. */
async function lastActivity(tx: Db | Tx, th: { id: string; createdAt: Date }): Promise<Date> {
  const [last] = await tx.select({ at: message.createdAt }).from(message).where(eq(message.threadId, th.id)).orderBy(desc(message.createdAt)).limit(1)
  return last?.at ?? th.createdAt
}

/** Thời điểm cuộc mật hết hạn. */
export async function sealedExpiresAt(tx: Db | Tx, th: { id: string; createdAt: Date }): Promise<Date> {
  return new Date((await lastActivity(tx, th)).getTime() + TTL_MS)
}

/** Các cuộc mật đã quá hạn (đúng 60 ngày thì chưa). `tx` là kết nối hệ thống. */
export async function staleSealedThreads(tx: Tx, now: Date): Promise<Array<{ threadId: string; botId: string }>> {
  const cutoff = new Date(now.getTime() - TTL_MS).toISOString()
  const rows = await tx.select({ threadId: thread.id, botId: thread.botId }).from(thread)
    .where(and(eq(thread.kind, 'sealed'), sql`coalesce((select max(m.created_at) from message m where m.thread_id = ${thread.id}), ${thread.createdAt}) < ${cutoff}::timestamptz`))
  return rows.map((r) => ({ threadId: r.threadId, botId: r.botId! }))
}

export type SealedDelete = 'deleted' | 'busy' | 'not_found' | 'fresh'

/**
 * Xoá hẳn một cuộc mật trong một giao dịch của kết nối hệ thống (`tx` phải là giao dịch). Khoá dòng thread trước khi xét lượt: tin đang gửi khoá cùng dòng nên
 * hoặc vào trước (kết quả 'busy'), hoặc thấy cuộc đã mất. `staleBefore`: chỉ xoá khi hoạt động cuối cũ hơn mốc này (vòng quét), không thì 'fresh'.
 * Dòng nào không tự xoá theo khoá ngoại mà mang nội dung hay dấu vết của cuộc thì xoá tay ở đây (lưới giữ: test/sealed.test.ts). Sổ dùng (usage_record) giữ lại.
 */
export async function deleteSealedThread(tx: Tx, threadId: string, o: { staleBefore?: Date } = {}): Promise<SealedDelete> {
  const [th] = await tx.select().from(thread).where(and(eq(thread.id, threadId), eq(thread.kind, 'sealed'))).for('update')
  if (!th) return 'not_found'
  if (o.staleBefore && (await lastActivity(tx, th)) >= o.staleBefore) return 'fresh'
  const runs = await tx.select({ id: run.id, status: run.status }).from(run).where(eq(run.threadId, th.id))
  if (runs.some((r) => (LIVE_STATUSES as readonly string[]).includes(r.status))) return 'busy'
  const runIds = runs.map((r) => r.id)
  const messageIds = (await tx.select({ id: message.id }).from(message).where(eq(message.threadId, th.id))).map((r) => r.id)
  const cards = await tx.select({ key: waitingCard.notificationKey, messageId: waitingCard.messageId }).from(waitingCard).where(eq(waitingCard.threadId, th.id))

  // Thông báo (chỉ mang câu chung) của thẻ, lời nhắc và lượt đỗ hết hạn: xoá để không còn thông báo mở hay đường dẫn tới cuộc đã xoá.
  const dedupe = [...cards.flatMap((c) => (c.key ? [c.key, `${c.key}:remind`] : [])), ...runIds.map((id) => `budget-expired:${id}`)]
  const links = cards.map((c) => `/app/waiting?card=${c.messageId}`)
  await tx.delete(notification).where(and(eq(notification.orgId, th.orgId), or(
    dedupe.length ? inArray(notification.dedupeKey, dedupe) : undefined,
    links.length ? inArray(notification.link, links) : undefined,
    sql`strpos(coalesce(${notification.link}, ''), ${`?sealed=${th.id}`}) > 0`)))
  if (runIds.length) {
    // Không khoá ngoại: khoảng trống Kho coi dòng mất thread là được đọc, nên câu tìm phải đi cùng giao dịch.
    await tx.delete(kbSearchLog).where(inArray(kbSearchLog.runId, runIds))
    await tx.delete(botMessage).where(or(inArray(botMessage.fromRunId, runIds), inArray(botMessage.toRunId, runIds), inArray(botMessage.deliveredRunId, runIds)))
    await tx.delete(botRating).where(inArray(botRating.runId, runIds))
    await tx.delete(watchItem).where(inArray(watchItem.runId, runIds))
    await tx.delete(approvalDecision).where(inArray(approvalDecision.runId, runIds))
    await tx.delete(message).where(inArray(message.runId, runIds))
    await tx.delete(event).where(inArray(event.runId, runIds))
    const frames = (await tx.delete(computerEvent).where(inArray(computerEvent.runId, runIds)).returning({ fileId: computerEvent.frameFileId })).flatMap((r) => (r.fileId ? [r.fileId] : []))
    if (frames.length) await tx.delete(file).where(inArray(file.id, frames))
  }
  if (messageIds.length) await tx.delete(assistantSuggestion).where(sql`exists (select 1 from jsonb_array_elements(${assistantSuggestion.evidence}) e where e->>'sourceId' in (${sql.join(messageIds.map((i) => sql`${i}`), sql`, `)}))`)
  await tx.delete(botAgentSession).where(eq(botAgentSession.threadId, th.id))
  await tx.delete(thread).where(eq(thread.id, th.id))
  return 'deleted'
}
