// Dọn một người khỏi một space: dùng chung cho spaces.removeMember và gỡ người khỏi công ty (admin/offboard.ts).
import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { appendEvent, disableRoutinesOfPerson, dropRunApprovals, markRunStopped, privateSessionKey, readMessage, requestIssueWorkStop, schema, settleLive, updateMessageBlocks, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'
import * as WF from './workflows/rpc.ts'

export type LeftSpace = { dropped: string[]; stuck: string[] }
const PRIVATE_KINDS = ['bot', 'work', 'api', 'room', 'sealed']
type Thread = { th: typeof schema.thread.$inferSelect; b: typeof schema.bot.$inferSelect }

/**
 * Dừng mọi lượt ở các thread riêng này và đóng thẻ chờ NGAY trong giao dịch, không trông vào runtime: thẻ còn mở thì lượt quét
 * `reassignLeavers` chuyển nó, kèm nội dung, sang chủ bot hay người nhận. Trả khoá phiên để báo runtime.
 */
export async function stopThreads(tx: Tx, master: Buffer, rows: Thread[]): Promise<string[]> {
  const R = schema.run, D = schema.approvalDecision, W = schema.waitingCard
  for (const { th, b } of rows) {
    await markRunStopped(tx, { threadId: th.id, botId: b.id })
    // Cả lượt đang đỗ: runtime chết lúc này thì vòng quét ngân sách cũng không đánh thức lại được.
    const gone = await tx.update(R).set({ status: 'cancelled', endedAt: new Date(), parkedSince: null })
      .where(and(eq(R.threadId, th.id), eq(R.botId, b.id), inArray(R.status, ['waiting', 'queued', 'parked']))).returning({ id: R.id })
    for (const r of gone) await appendEvent(tx, master, { threadId: th.id, runId: r.id, event: { type: 'run.cancelled', runId: r.id } })
    const asks = await tx.select({ id: D.id, runId: D.runId, parkedAt: D.parkedAt }).from(D).innerJoin(R, eq(R.id, D.runId))
      .where(and(eq(R.threadId, th.id), eq(R.botId, b.id), eq(D.verdict, 'ask')))
    for (const a of asks) if (!a.parkedAt) await settleLive(tx, { id: a.id, verdict: 'deny', source: 'cancelled', decidedBy: null })
    for (const runId of new Set([...asks.filter((a) => a.parkedAt).map((a) => a.runId), ...gone.map((r) => r.id)])) await dropRunApprovals(tx, runId)
    for (const c of await tx.select({ id: W.messageId, runId: W.runId }).from(W).where(and(eq(W.threadId, th.id), isNull(W.closedAt)))) {
      // Cùng khoá với runtime khi nó sửa thẻ.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'card:' + c.id}))`)
      const cur = await readMessage(tx, master, c.id)
      if (!cur) continue
      const blocks = cur.blocks.map((x) => (x.type === 'card' ? { ...x, card: { ...x.card, state: 'cancelled', cancelReason: 'stopped', parked: false, doneAt: new Date().toISOString() } } : x))
      const { threadId, ...message } = await updateMessageBlocks(tx, master, { messageId: c.id, blocks })
      await appendEvent(tx, master, { threadId, runId: c.runId ?? undefined, event: { type: 'thread.message.updated', message } })
    }
  }
  return rows.map(({ th, b }) => privateSessionKey(th, b))
}

/** Phần ghi DB; gọi trong giao dịch, sau WF.personLock của người đó. */
export async function leaveSpaceIn(tx: Tx, master: Buffer, p: { orgId: string; spaceId: string; userId: string; /** Space Cá nhân của chính họ: giữ dòng thành viên để vào lại còn dùng. */ keepMember?: boolean }): Promise<LeftSpace> {
  if (!p.keepMember) await tx.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, p.spaceId), eq(schema.spaceMember.userId, p.userId)))
  await disableRoutinesOfPerson(tx, { spaceId: p.spaceId, userId: p.userId })
  // Việc nền họ giao ghi 'person_left' trước khi dừng lượt, không thì lượt bị huỷ ghi thành 'stopped'.
  const W = schema.issueWork
  for (const w of await tx.select({ id: W.id }).from(W).where(and(eq(W.spaceId, p.spaceId), eq(W.requestedBy, p.userId), isNull(W.endedAt)))) await requestIssueWorkStop(tx, { workId: w.id, reason: 'person_left' })
  const mine = await tx.select({ th: schema.thread, b: schema.bot }).from(schema.thread).innerJoin(schema.bot, eq(schema.thread.botId, schema.bot.id))
    .where(and(eq(schema.thread.userId, p.userId), inArray(schema.thread.kind, PRIVATE_KINDS), eq(schema.bot.spaceId, p.spaceId))).orderBy(asc(schema.thread.id))
  await stopThreads(tx, master, mine)
  // NC23a: link chia sẻ hội thoại của họ trong space này hết hiệu lực (họ không còn thu hồi được nữa).
  await tx.update(schema.threadShare).set({ revokedAt: new Date() })
    .where(and(eq(schema.threadShare.spaceId, p.spaceId), eq(schema.threadShare.createdBy, p.userId), isNull(schema.threadShare.revokedAt)))
  return WF.workflowsOfPersonLeft(tx, { orgId: p.orgId, spaceId: p.spaceId, userId: p.userId })
}

/** Phần báo runtime sau khi đã ghi. Runtime chết không chặn việc gỡ. */
export async function afterLeaveSpace(deps: AppDeps, p: { spaceId: string; userId: string }, left: LeftSpace): Promise<void> {
  const sys = deps.systemDb
  // GĐ 4: việc nền họ giao ghi 'person_left' trước mọi lệnh huỷ bên dưới, không thì lượt bị huỷ ghi thành 'stopped'.
  const W = schema.issueWork
  const works = await sys.select({ id: W.id }).from(W).where(and(eq(W.spaceId, p.spaceId), eq(W.requestedBy, p.userId), isNull(W.endedAt)))
  for (const w of works) {
    await requestIssueWorkStop(sys, { workId: w.id, reason: 'person_left' })
    await deps.runtime.internal('issue-work/stop', { workId: w.id }).catch((e: Error) => console.error(`gỡ người, dừng việc nền ${w.id}:`, e.message))
  }
  // Lần chạy dở của workflow họ chạy thay và mọi lần chạy mang tên họ trong space bị huỷ; thẻ duyệt hết người đánh thức cho bước báo lỗi.
  // Runtime chết không chặn việc gỡ (bộ quét của workflow vẫn nhặt thẻ hết người).
  await WF.cancelRuns(deps, { workflowIds: left.dropped, spaceId: p.spaceId, runAs: p.userId }, 'gỡ người').catch((e: unknown) => console.error('gỡ người, huỷ lần chạy workflow:', (e as Error).message))
  for (const stepRunId of left.stuck) await deps.runtime.workflows('approvers-gone', { stepRunId }).catch((e: unknown) => console.error('gỡ người, đánh thức thẻ duyệt:', (e as Error).message))
  // Như bấm Dừng ở mọi thread riêng của họ: lượt đang chạy dừng, thẻ chờ chuyển Đã bỏ. Lỗi runtime không chặn việc gỡ.
  const theirs = await sys.select({ th: schema.thread, b: schema.bot }).from(schema.thread).innerJoin(schema.bot, eq(schema.thread.botId, schema.bot.id))
    .where(and(eq(schema.thread.userId, p.userId), inArray(schema.thread.kind, PRIVATE_KINDS), eq(schema.bot.spaceId, p.spaceId)))
  for (const { th, b } of theirs) {
    const session = privateSessionKey(th, b)
    await deps.runtime.cancel(session, { stop: true }).catch((e: unknown) => console.error(`gỡ người, dừng ${session}:`, (e as Error).message))
  }
  // Skill của họ (kể cả skill đã gán cho bot người khác) hết hiệu lực ở space này: runner làm mới danh mục.
  await deps.runtime.skillsChanged(p.spaceId).catch((e: unknown) => console.error(`gỡ người, làm mới skill ${p.spaceId}:`, (e as Error).message))
}

/** Khoá dòng member trước khi ghi thứ đứng tên người này (bot, space): lần gỡ đang chạy thì chờ nó, gỡ xong rồi thì từ chối. */
export async function stillMember(tx: Tx, orgId: string, userId: string): Promise<void> {
  const [m] = await tx.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId))).for('share')
  if (!m) throw new ORPCError('FORBIDDEN', { message: 'Tài khoản chưa thuộc tổ chức nào' })
}
