/** GĐ 3 đợt 2: người nhận thêm của một thẻ chờ (người được nêu tên, người duyệt thay). */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { delegateOf, isAway } from './approval-delegates.ts'
import { DEFAULT_TIMEZONE, validTimezone } from './schedule.ts'
import { approvalDecision, botMessage, message, routine, routineRun, run, spaceMember, thread, userProfile, waitingCard, waitingCardRecipient } from './schema/app.ts'
import type { Tx } from './tenant.ts'
import { notifyCard } from './waiting-cards.ts'

export type RecipientReason = 'named' | 'delegate'

export async function recipientsOf(tx: Tx, messageId: string): Promise<Array<{ userId: string; reason: RecipientReason; forUserId: string | null }>> {
  const rows = await tx.select().from(waitingCardRecipient).where(eq(waitingCardRecipient.messageId, messageId))
  return rows.map((r) => ({ userId: r.userId, reason: r.reason as RecipientReason, forUserId: r.forUserId }))
}

/** Thêm người nhận cho thẻ còn mở (bỏ assignee và người đã có) và báo họ. Trả người vừa được thêm. */
export async function addRecipients(tx: Tx, p: { messageId: string; userIds: string[]; reason: RecipientReason; forUserId?: string; now?: Date; notify?: boolean }): Promise<string[]> {
  const [c] = await tx.select().from(waitingCard).where(and(eq(waitingCard.messageId, p.messageId), isNull(waitingCard.closedAt)))
  const userIds = [...new Set(p.userIds)].filter((u) => u !== c?.assigneeUserId)
  if (!c || !userIds.length) return []
  const added = await tx.insert(waitingCardRecipient).values(userIds.map((userId) => ({
    messageId: p.messageId, userId, orgId: c.orgId, spaceId: c.spaceId, reason: p.reason, forUserId: p.forUserId ?? null, notificationKey: c.notificationKey,
  }))).onConflictDoNothing().returning({ userId: waitingCardRecipient.userId })
  const ids = added.map((a) => a.userId)
  if (ids.length && p.notify !== false) await notifyCard(tx, { ...c, kind: c.kind as never }, false, p.now ?? new Date(), ids)
  return ids
}

/** Ghi người viết các tin vừa đưa vào lượt; tin của bot thì ghi người đứng sau lượt đã viết nó. Gọi trong giao dịch đọc. */
export async function noteReadAuthors(tx: Tx, runId: string, messageIds: string[]): Promise<void> {
  if (!messageIds.length) return
  const rows = await tx.select({ authorId: message.authorId, role: message.role, runId: message.runId }).from(message).where(inArray(message.id, messageIds))
  const authors = new Set(rows.flatMap((m) => (m.role === 'user' && m.authorId ? [m.authorId] : [])))
  for (const source of new Set(rows.flatMap((m) => (m.role === 'bot' && m.runId && m.runId !== runId ? [m.runId] : [])))) {
    for (const u of await groupTurnAuthors(tx, source)) authors.add(u)
    const [r] = await tx.select({ userId: run.userId, startedBy: run.startedBy }).from(run).where(eq(run.id, source))
    for (const u of [r?.userId, r?.startedBy]) if (u) authors.add(u)
  }
  if (!authors.size) return
  await tx.execute(sql`update ${run} set read_authors = array(
    select unnest(${run.readAuthors}) union select unnest(array[${sql.join([...authors].map((u) => sql`${u}`), sql`, `)}]::text[])
  ) where ${run.id} = ${runId}`)
}

/**
 * Mọi lượt có nội dung chảy vào lượt này: lượt đã giao việc cho nó, lượt nó nhắc lại, và cả nhánh lượt đã trả kết quả về.
 * Lấy rộng hơn cần (nhánh anh em cũng tính): sai về phía này chỉ làm thêm người không được tự duyệt.
 */
async function runBranch(tx: Tx, runId: string): Promise<string[]> {
  const seen = new Set<string>()
  const B = botMessage
  for (let queue = [runId]; queue.length && seen.size < 200;) {
    const id = queue.shift()!
    if (seen.has(id)) continue
    seen.add(id)
    const edges = await tx.select({ from: B.fromRunId, to: B.toRunId, delivered: B.deliveredRunId }).from(B).where(or(eq(B.toRunId, id), eq(B.fromRunId, id), eq(B.deliveredRunId, id)))
    for (const e of edges) {
      if (e.to === id && e.from) queue.push(e.from)
      if (e.delivered === id) queue.push(...[e.from, e.to].filter((x): x is string => !!x))
      // Việc lượt này giao đi mà đã có kết quả trả về: nội dung nhánh đó nằm trong kết quả của lượt này.
      if (e.from === id && e.delivered) queue.push(...[e.to, e.delivered].filter((x): x is string => !!x))
    }
    const [cur] = await tx.select({ nudgeOf: run.nudgeOf }).from(run).where(eq(run.id, id))
    if (cur?.nudgeOf) queue.push(cur.nudgeOf)
  }
  return [...seen]
}

/** Người đã được đưa vào lượt nhóm, dù không gọi bot: cả nhánh giao việc và lượt nhắc. */
export async function groupTurnAuthors(tx: Tx, runId: string): Promise<Set<string>> {
  const rows = await tx.select({ authors: run.readAuthors }).from(run).where(inArray(run.id, await runBranch(tx, runId)))
  return new Set(rows.flatMap((r) => r.authors))
}

/** Lượt có dính tới một cuộc chat qua API (kể cả qua lời giao giữa các bot). */
export async function touchesApiChat(tx: Tx, runId: string): Promise<boolean> {
  const rows = await tx.select({ id: run.id }).from(run).innerJoin(thread, eq(thread.id, run.threadId))
    .where(and(inArray(run.id, await runBranch(tx, runId)), eq(thread.kind, 'api'))).limit(1)
  return rows.length > 0
}

/** Người đã nhắn vào lượt mà không phải người của lượt (người khởi động, người của thread, người đặt routine). */
export async function chimedIn(tx: Tx, runId: string): Promise<Set<string>> {
  const main = await principalsOf(tx, runId)
  return new Set([...(await groupTurnAuthors(tx, runId))].filter((u) => !main.has(u)))
}

/** Mọi người đứng sau lượt: người của thread riêng, người khởi động, người của lượt; lượt routine thêm người đặt routine. */
export async function peopleBehindRun(tx: Tx, runId: string): Promise<Set<string>> {
  return new Set([...(await principalsOf(tx, runId)), ...(await groupTurnAuthors(tx, runId))])
}

async function principalsOf(tx: Tx, runId: string): Promise<Set<string>> {
  const [r] = await tx.select({ userId: run.userId, startedBy: run.startedBy, threadUser: thread.userId }).from(run).innerJoin(thread, eq(thread.id, run.threadId)).where(eq(run.id, runId))
  const rows = await tx.select({ createdBy: routine.createdBy, userId: routine.userId }).from(routineRun).innerJoin(routine, eq(routine.id, routineRun.routineId)).where(eq(routineRun.runId, runId))
  const all = [r?.userId, r?.startedBy, r?.threadUser, ...rows.flatMap((x) => [x.userId, x.createdBy.startsWith('user:') ? x.createdBy.slice(5) : null])]
  return new Set(all.filter((u): u is string => !!u))
}

/** Đã có người khác chen lời vào lượt. DB không lưu là ai, nên nơi cần loại người đứng sau lượt phải coi là không biết hết. */
export async function runHasJoiners(tx: Tx, runId: string): Promise<boolean> {
  const [r] = await tx.select({ joined: run.othersJoined }).from(run).where(eq(run.id, runId))
  return !!r?.joined
}

/**
 * Chuyển thẻ duyệt cho người duyệt thay khi đủ điều kiện. 'created': chỉ khi người nhận đang vắng; 'reminder': thêm cả khi bật "quá 4 giờ".
 * Thẻ quyết định không khai `delegation` thì không bao giờ chuyển. Trả người vừa được thêm.
 */
export async function syncDelegate(tx: Tx, p: { messageId: string; at: 'created' | 'reminder'; now: Date; decisionId?: string }): Promise<string | null> {
  const [c] = await tx.select({ kind: waitingCard.kind, spaceId: waitingCard.spaceId, assignee: waitingCard.assigneeUserId, runId: waitingCard.runId, threadKind: thread.kind })
    .from(waitingCard).innerJoin(thread, eq(thread.id, waitingCard.threadId)).where(and(eq(waitingCard.messageId, p.messageId), isNull(waitingCard.closedAt)))
  if (!c || c.kind !== 'tool-approval' || (c.threadKind !== 'bot' && c.threadKind !== 'group')) return null
  const [d] = await tx.select({ delegation: approvalDecision.delegation }).from(approvalDecision)
    .where(p.decisionId ? eq(approvalDecision.id, p.decisionId) : eq(approvalDecision.cardMessageId, p.messageId))
  if (!d || d.delegation === 'never') return null
  const del = await delegateOf(tx, { spaceId: c.spaceId, fromUserId: c.assignee })
  if (!del || (d.delegation === 'critical' && !del.includeCritical)) return null
  const [u] = await tx.select({ tz: userProfile.timezone }).from(userProfile).where(eq(userProfile.userId, c.assignee))
  const away = isAway(del, p.now, u?.tz && validTimezone(u.tz) ? u.tz : DEFAULT_TIMEZONE)
  if (!away && !(p.at === 'reminder' && del.onReminder)) return null
  const [m] = await tx.select({ id: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, c.spaceId), eq(spaceMember.userId, del.toUserId)))
  if (!m || (c.runId && ((await runHasJoiners(tx, c.runId)) || (await peopleBehindRun(tx, c.runId)).has(del.toUserId)))) return null
  const [added] = await addRecipients(tx, { messageId: p.messageId, userIds: [del.toUserId], reason: 'delegate', forUserId: c.assignee, now: p.now, notify: p.at === 'created' })
  return added ?? null
}

/** Gửi thẻ cho người được nêu: người đầu làm người nhận, cả danh sách được thêm và báo. Gọi trong giao dịch đã ghi `forwarded_at`. */
export async function forwardCard(tx: Tx, p: { messageId: string; userIds: string[]; now?: Date }): Promise<void> {
  const [c] = await tx.select().from(waitingCard).where(and(eq(waitingCard.messageId, p.messageId), isNull(waitingCard.closedAt)))
  if (!c || !p.userIds.length) return
  // Thẻ ở cuộc mật không gửi cho ai khác.
  const [th] = await tx.select({ kind: thread.kind }).from(thread).where(eq(thread.id, c.threadId))
  if (th?.kind === 'sealed') return
  const [first, ...rest] = p.userIds
  await tx.delete(waitingCardRecipient).where(eq(waitingCardRecipient.messageId, p.messageId))
  if (c.assigneeUserId !== first) {
    await tx.update(waitingCard).set({ assigneeUserId: first! }).where(eq(waitingCard.messageId, p.messageId))
    await notifyCard(tx, { ...c, kind: c.kind as never, assigneeUserId: first! }, false, p.now ?? new Date(), [first!])
  }
  await addRecipients(tx, { messageId: p.messageId, userIds: rest, reason: 'named', now: p.now })
}
