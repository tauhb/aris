// Gỡ người nghỉ việc khỏi công ty: chuyển tài sản công ty cho người nhận và cắt mọi đường vào trong MỘT giao dịch,
// rồi mới báo runtime (runtime chết không chặn việc gỡ; DB đã ghi dấu Dừng và tắt lịch). Không xoá dòng user, không xoá dữ liệu công việc.
import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { recordAudit, requestIssueWorkStop, revokeDelegate, schema, type Db, type Tx } from '@aris/db'
import { closeStreamsOf } from '../computer.ts'
import { afterLeaveSpace, leaveSpaceIn, stopThreads, type LeftSpace } from '../leave-space.ts'
import { forgetMachine } from '../machine-agents.ts'
import * as WF from '../workflows/rpc.ts'
import { afterTransfer, transferBotIn } from './bots.ts'
import { adminWrite, needAdmin, type AdminCtx } from './guard.ts'

const SELF = 'Không tự gỡ mình khỏi công ty được.'
const OWNER = 'Không gỡ được chủ sở hữu công ty.'
const NEED_RECEIVER = 'Người này đang làm chủ bot, space hoặc kênh: chọn người nhận trước khi gỡ.'
const BAD_RECEIVER = 'Người nhận phải là thành viên khác trong công ty.'
const log = (what: string) => (e: unknown) => console.error(`[gỡ người] ${what}:`, (e as Error).message)

async function memberRow(tx: Db | Tx, orgId: string, userId: string, lock?: 'update' | 'share') {
  const q = tx.select().from(schema.member).where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId)))
  const [m] = lock ? await q.for(lock) : await q
  return m
}

async function target(tx: Db | Tx, ctx: AdminCtx, userId: string, lock?: 'update') {
  if (userId === ctx.user.id) throw new ORPCError('BAD_REQUEST', { message: SELF })
  const m = await memberRow(tx, ctx.orgId, userId, lock)
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy thành viên' })
  if (m.role === 'owner') throw new ORPCError('FORBIDDEN', { message: OWNER })
  return m
}

/** Thứ công ty đang đứng tên người này: cần người nhận. Đồ trong space Cá nhân của họ thì ở yên đó. */
async function assetsOf(db: Db | Tx, orgId: string, userId: string) {
  const { space, spaceMember, bot, channel, connection, workflow } = schema
  const [personal] = await db.select({ id: space.id }).from(space).where(and(eq(space.orgId, orgId), eq(space.ownerId, userId), eq(space.isPersonal, true)))
  const notMine = (col: typeof bot.spaceId | typeof channel.spaceId) => (personal ? ne(col, personal.id) : undefined)
  const spaces = await db.select({ id: space.id, name: space.name }).from(space)
    .where(and(eq(space.orgId, orgId), eq(space.isPersonal, false), or(eq(space.ownerId, userId),
      inArray(space.id, db.select({ id: spaceMember.spaceId }).from(spaceMember).where(and(eq(spaceMember.userId, userId), eq(spaceMember.role, 'owner')))))))
    .orderBy(asc(space.name))
  const bots = await db.select({ id: bot.id, name: bot.name, spaceId: bot.spaceId, spaceName: space.name }).from(bot).innerJoin(space, eq(space.id, bot.spaceId))
    .where(and(eq(bot.orgId, orgId), eq(bot.ownerId, userId), isNull(bot.deletedAt), notMine(bot.spaceId))).orderBy(asc(bot.createdAt))
  const owned = await db.select({ id: channel.id, name: channel.name, kind: channel.kind, spaceId: channel.spaceId }).from(channel)
    .where(and(eq(channel.orgId, orgId), eq(channel.ownerId, userId), notMine(channel.spaceId))).orderBy(asc(channel.createdAt))
  // Zalo cá nhân là tài khoản riêng của người đi: không chuyển cho ai, chỉ ngắt.
  const channels = owned.filter((c) => c.kind !== 'zalo_personal'), closedChannels = owned.filter((c) => c.kind === 'zalo_personal')
  const shared = await db.select({ id: connection.id }).from(connection)
    .where(and(eq(connection.orgId, orgId), eq(connection.userId, userId), eq(connection.shared, true), isNull(connection.disabledAt)))
  const flows = await db.select({ id: workflow.id }).from(workflow).where(and(eq(workflow.orgId, orgId), eq(workflow.status, 'on'), isNull(workflow.archivedAt),
    or(eq(workflow.runAs, userId), personal ? eq(workflow.spaceId, personal.id) : undefined)))
  return { personalId: personal?.id ?? null, spaces, bots, channels, closedChannels, sharedConnections: shared.length, workflows: flows.length }
}

/** Máy chung (không phải máy cá nhân) do họ ghép, còn chạy. */
const pairedMachines = (db: Db | Tx, orgId: string, userId: string) => {
  const D = schema.computerDevice, P = schema.computerPairCode
  return and(eq(D.orgId, orgId), isNull(D.ownerUserId), isNull(D.revokedAt), isNull(D.pausedAt),
    inArray(D.computerId, db.select({ id: sql<string>`${P.computerId}` }).from(P).where(and(eq(P.userId, userId), isNotNull(P.computerId)))))
}

/** Webhook còn bật trên các bot này mà không phải của người đi: họ vẫn biết khoá, chỉ nhắc quản trị đổi (tự đổi sẽ làm đứt tích hợp đang chạy). */
async function keptWebhooks(db: Db | Tx, botIds: string[], userId: string) {
  if (!botIds.length) return []
  const r = schema.routine, w = schema.workflow
  return db.select({ id: r.id, name: r.name }).from(r).leftJoin(w, eq(w.id, r.workflowId)).where(and(inArray(r.botId, botIds), eq(r.enabled, true), isNull(r.archivedAt),
    or(isNotNull(r.webhookKeyHash), isNotNull(r.githubSecret)), ne(r.createdBy, `user:${userId}`), sql`not (${r.createdBy} like 'bot:%' and ${r.userId} is not distinct from ${userId})`,
    or(isNull(r.workflowId), and(eq(w.status, 'on'), sql`${w.runAs} is distinct from ${userId}`)))).orderBy(asc(r.name))
}

export async function adminRemovePreview(ctx: AdminCtx, input: { userId: string }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  await target(sys, ctx, input.userId)
  const [u] = await sys.select({ name: schema.user.name, email: schema.user.email }).from(schema.user).where(eq(schema.user.id, input.userId))
  const a = await assetsOf(sys, ctx.orgId, input.userId)
  return {
    name: u!.name, email: u!.email,
    bots: a.bots.map((b) => ({ id: b.id, name: b.name, spaceName: b.spaceName })),
    spaces: a.spaces, channels: a.channels.map((c) => ({ id: c.id, name: c.name })), closedChannels: a.closedChannels.map((c) => ({ id: c.id, name: c.name })),
    webhooks: await keptWebhooks(sys, a.bots.map((b) => b.id), input.userId),
    pausedMachines: (await sys.select({ id: schema.computerDevice.computerId }).from(schema.computerDevice).where(pairedMachines(sys, ctx.orgId, input.userId))).length,
    companyModelKeys: (await sys.select({ id: schema.modelCredential.id }).from(schema.modelCredential)
      .where(and(eq(schema.modelCredential.orgId, ctx.orgId), eq(schema.modelCredential.ownerId, input.userId), isNull(schema.modelCredential.spaceId)))).length,
    sharedConnections: a.sharedConnections, workflows: a.workflows,
    needsReceiver: a.bots.length + a.spaces.length + a.channels.length > 0,
  }
}

async function joinSpace(tx: Tx, orgId: string, spaceId: string, userId: string) {
  await tx.insert(schema.spaceMember).values({ spaceId, userId, orgId, role: 'member' }).onConflictDoNothing()
}

/** Chuyển space, bot và kênh họ đứng tên sang người nhận. Gọi trước khi dọn dòng thành viên space của họ. */
async function handOver(tx: Tx, ctx: AdminCtx, a: Awaited<ReturnType<typeof assetsOf>>, from: string, to: string) {
  const M = schema.spaceMember
  for (const s of a.spaces) {
    await tx.update(schema.space).set({ ownerId: to }).where(eq(schema.space.id, s.id))
    await tx.insert(M).values({ spaceId: s.id, userId: to, orgId: ctx.orgId, role: 'owner' }).onConflictDoUpdate({ target: [M.spaceId, M.userId], set: { role: 'owner' } })
    // Hạ quyền trước khi chuyển bot: thẻ đang chờ không được giao ngược lại cho người sắp đi.
    await tx.update(M).set({ role: 'member' }).where(and(eq(M.spaceId, s.id), eq(M.userId, from)))
  }
  for (const b of a.bots) {
    let r: Awaited<ReturnType<typeof transferBotIn>>
    try { r = await transferBotIn(tx, ctx, b, from, to) } catch (e) {
      if (e instanceof ORPCError) throw new ORPCError(e.code, { message: `Bot "${b.name}": ${e.message}` })
      throw e
    }
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'bot.transfer', targetKind: 'bot', targetId: b.id, detail: { from, to, ...r } })
  }
  const C = schema.channel
  for (const c of a.channels) {
    await joinSpace(tx, ctx.orgId, c.spaceId, to)
    await tx.update(C).set({ ownerId: to }).where(eq(C.id, c.id))
  }
}

/** Ngắt Zalo cá nhân của họ: giữ nguyên chủ (đã rời công ty) và bỏ người trực, nên hội thoại cũ còn đó mà không ai đọc được. */
async function closeChannels(tx: Tx, ids: string[]) {
  if (!ids.length) return
  const { channel, channelThread, channelMember } = schema
  await tx.update(channel).set({ status: 'disconnected', statusDetail: 'owner_removed', defaultBotId: null }).where(inArray(channel.id, ids))
  await tx.update(channelThread).set({ botId: null, turnDueAt: null, assigneeId: null }).where(inArray(channelThread.channelId, ids))
  await tx.delete(channelMember).where(inArray(channelMember.channelId, ids))
}

/** Thread riêng của họ, thread có lượt mở của bot trong space Cá nhân, và thread cũ không ghi người của bot họ. Trả khoá phiên để báo runtime. */
async function stopRuns(tx: Tx, ctx: AdminCtx, userId: string, personalBotIds: string[]): Promise<string[]> {
  const T = schema.thread, B = schema.bot, R = schema.run
  const open = inArray(R.status, ['waiting', 'queued', 'running', 'parked'])
  const rows = await tx.select({ th: T, b: B }).from(T).innerJoin(B, eq(B.id, T.botId)).where(and(eq(T.orgId, ctx.orgId), or(
    and(eq(T.userId, userId), inArray(T.kind, ['bot', 'work', 'api', 'room', 'sealed', 'test'])),
    and(isNull(T.userId), eq(T.kind, 'bot'), eq(B.ownerId, userId)),
    personalBotIds.length ? and(inArray(T.botId, personalBotIds), inArray(T.id, tx.select({ id: R.threadId }).from(R).where(open))) : undefined,
  ))).orderBy(asc(T.id))
  return stopThreads(tx, ctx.deps.env.masterKey, rows)
}

/** Space Cá nhân giữ nguyên dữ liệu (vào lại còn dùng), nhưng không gì trong đó tự chạy nữa. */
async function freezePersonal(tx: Tx, spaceId: string, botIds: string[]) {
  const now = new Date()
  const { routine, workflow, channel, channelThread, appPage } = schema
  // Trang app riêng thôi công khai (trang ở space chung là của công ty, giữ nguyên).
  await tx.update(appPage).set({ publicKey: null, updatedAt: now }).where(and(eq(appPage.spaceId, spaceId), isNotNull(appPage.publicKey)))
  await tx.update(workflow).set({ status: 'off', updatedAt: now }).where(and(eq(workflow.spaceId, spaceId), eq(workflow.status, 'on')))
  await tx.update(routine).set({ enabled: false, nextRunAt: null, updatedAt: now }).where(and(eq(routine.spaceId, spaceId), eq(routine.enabled, true),
    or(isNotNull(routine.workflowId), botIds.length ? inArray(routine.botId, botIds) : undefined)))
  // Khách nhắn kênh trong space Cá nhân không được đánh thức bot: ngắt kênh, bỏ bot trả lời.
  const chans = await tx.update(channel).set({ status: 'disconnected', statusDetail: 'owner_removed', defaultBotId: null }).where(eq(channel.spaceId, spaceId)).returning({ id: channel.id })
  if (chans.length) await tx.update(channelThread).set({ botId: null, turnDueAt: null }).where(inArray(channelThread.channelId, chans.map((c) => c.id)))
}

/** Thu hồi máy của họ (mất token), máy chung do họ ghép thì tạm dừng (quản trị space bật lại được). Trả máy cần ngắt kết nối. */
async function cutMachines(tx: Tx, orgId: string, userId: string) {
  const D = schema.computerDevice, P = schema.computerPairCode, now = new Date()
  const own = await tx.select({ id: D.computerId }).from(D).where(and(eq(D.orgId, orgId), eq(D.ownerUserId, userId), isNull(D.revokedAt)))
  for (const d of own) {
    await tx.update(D).set({ revokedAt: now }).where(eq(D.computerId, d.id))
    await tx.update(schema.computer).set({ tokenHash: null }).where(eq(schema.computer.id, d.id))
    await tx.update(schema.bot).set({ computerId: null }).where(eq(schema.bot.computerId, d.id))
    await forgetMachine(tx, d.id)
  }
  const paired = await tx.update(D).set({ pausedAt: now }).where(pairedMachines(tx, orgId, userId)).returning({ id: D.computerId })
  await tx.delete(P).where(and(eq(P.orgId, orgId), eq(P.userId, userId), isNull(P.usedAt)))
  return { revoked: own.map((d) => d.id), paused: paired.map((d) => d.id) }
}

/** Cắt mọi đường người này còn vào được công ty (trừ dòng member, xoá sau cùng). */
async function cutAccess(tx: Tx, orgId: string, userId: string, email: string, actorId: string) {
  const s = schema, now = new Date()
  await tx.update(s.apiKey).set({ revokedAt: now }).where(and(eq(s.apiKey.orgId, orgId), eq(s.apiKey.userId, userId), isNull(s.apiKey.revokedAt)))
  await tx.update(s.threadShare).set({ revokedAt: now }).where(and(eq(s.threadShare.orgId, orgId), eq(s.threadShare.createdBy, userId), isNull(s.threadShare.revokedAt)))
  // Kết nối (kể cả đang dùng chung): tắt, không xoá; quản trị bật lại được.
  await tx.update(s.connection).set({ disabledAt: now, disabledBy: actorId }).where(and(eq(s.connection.orgId, orgId), eq(s.connection.userId, userId), isNull(s.connection.disabledAt)))
  await tx.delete(s.oauthState).where(and(eq(s.oauthState.orgId, orgId), eq(s.oauthState.userId, userId)))
  // Lời mời họ tạo còn treo, và lời mời gửi tới email của họ (không thì tự vào lại bằng liên kết cũ).
  await tx.update(s.invitation).set({ status: 'canceled' }).where(and(eq(s.invitation.organizationId, orgId), eq(s.invitation.status, 'pending'),
    or(eq(s.invitation.inviterId, userId), eq(s.invitation.email, email.toLowerCase()))))
  const D = s.approvalDelegate
  const delegations = await tx.select({ spaceId: D.spaceId, fromUserId: D.fromUserId }).from(D).where(and(eq(D.orgId, orgId), isNull(D.revokedAt), or(eq(D.fromUserId, userId), eq(D.toUserId, userId))))
  for (const d of delegations) await revokeDelegate(tx, d)
  await tx.delete(s.waitingCardRecipient).where(and(eq(s.waitingCardRecipient.orgId, orgId), eq(s.waitingCardRecipient.userId, userId)))
  await tx.delete(s.computerLease).where(and(eq(s.computerLease.orgId, orgId), eq(s.computerLease.userId, userId)))
  // Danh tính kênh (Slack, Lark, Telegram, Zalo đã gắn với tài khoản họ) và vai người trực.
  await tx.delete(s.channelMemberLink).where(and(eq(s.channelMemberLink.orgId, orgId), eq(s.channelMemberLink.userId, userId)))
  await tx.delete(s.channelLinkCode).where(and(eq(s.channelLinkCode.orgId, orgId), eq(s.channelLinkCode.userId, userId)))
  await tx.delete(s.channelMember).where(and(eq(s.channelMember.orgId, orgId), eq(s.channelMember.userId, userId)))
  await tx.delete(s.channelOAuth).where(and(eq(s.channelOAuth.orgId, orgId), eq(s.channelOAuth.userId, userId)))
  await tx.update(s.channelMemberRun).set({ doneAt: now }).where(and(eq(s.channelMemberRun.orgId, orgId), eq(s.channelMemberRun.userId, userId), isNull(s.channelMemberRun.doneAt)))
  await tx.update(s.channelThread).set({ assigneeId: null }).where(and(eq(s.channelThread.orgId, orgId), eq(s.channelThread.assigneeId, userId)))
  const R = s.channelRoom
  const rooms = await tx.update(R).set({ ownerId: null, ownerAcceptedAt: null, arisThreadId: null, listen: 'mention' })
    .where(and(eq(R.orgId, orgId), eq(R.ownerId, userId))).returning({ id: R.id })
  return rooms.map((r) => r.id)
}

/** Đồng bộ Kho dùng kết nối của họ, hay nằm trong space Cá nhân: tạm dừng. Ở bộ của công ty và space chung thì ghi rõ cần nối lại. */
async function pauseSyncs(tx: Tx, orgId: string, userId: string, personalId: string | null) {
  const K = schema.kbSync, now = new Date()
  const theirs = inArray(K.connectionId, tx.select({ id: schema.connection.id }).from(schema.connection).where(eq(schema.connection.userId, userId)))
  if (personalId) await tx.update(K).set({ paused: true, updatedAt: now }).where(eq(K.spaceId, personalId))
  await tx.update(K).set({ paused: true, lastStatus: 'needs_reauth', lastError: 'Cần nối lại Google Drive', updatedAt: now })
    .where(and(eq(K.orgId, orgId), theirs, personalId ? or(isNull(K.spaceId), ne(K.spaceId, personalId)) : undefined))
}

/** Khoá webhook và bí mật GitHub của routine, workflow vừa bị tắt trong lần gỡ: tích hợp đã ngừng, người đi vẫn biết khoá nên xoá. */
async function armedRoutines(tx: Tx, orgId: string) {
  const r = schema.routine
  return (await tx.select({ id: r.id }).from(r).leftJoin(schema.workflow, eq(schema.workflow.id, r.workflowId)).where(and(eq(r.orgId, orgId), eq(r.enabled, true),
    or(isNotNull(r.webhookKeyHash), isNotNull(r.githubSecret)), or(isNull(r.workflowId), eq(schema.workflow.status, 'on'))))).map((x) => x.id)
}
async function disarm(tx: Tx, armed: string[]) {
  if (!armed.length) return
  const r = schema.routine
  await tx.update(r).set({ webhookKeyHash: null, githubSecret: null }).where(and(inArray(r.id, armed),
    or(eq(r.enabled, false), sql`exists (select 1 from workflow w where w.id = ${r.workflowId} and w.status <> 'on')`)))
}

export async function adminRemoveMember(ctx: AdminCtx, input: { userId: string; receiverId?: string | undefined }) {
  needAdmin(ctx)
  const { userId, receiverId } = input
  type R = Awaited<ReturnType<typeof run>>
  async function run(tx: Tx) {
    // Xếp hàng với bật/xuất bản workflow dưới tên họ; khoá dòng member xếp hàng với chuyển chủ bot và lần gỡ khác.
    await WF.personLock(tx, userId)
    const m = await target(tx, ctx, userId, 'update')
    const a = await assetsOf(tx, ctx.orgId, userId)
    const needs = a.bots.length + a.spaces.length + a.channels.length > 0
    if (needs && !receiverId) throw new ORPCError('PRECONDITION_FAILED', { message: NEED_RECEIVER })
    if (receiverId && (receiverId === userId || !(await memberRow(tx, ctx.orgId, receiverId, 'share')))) throw new ORPCError('BAD_REQUEST', { message: BAD_RECEIVER })
    const [u] = await tx.select({ name: schema.user.name, email: schema.user.email }).from(schema.user).where(eq(schema.user.id, userId))
    const personalBots = a.personalId
      ? await tx.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.spaceId, a.personalId), eq(schema.bot.ownerId, userId), isNull(schema.bot.deletedAt)))
      : []
    const botIds = personalBots.map((b) => b.id)

    const armed = await armedRoutines(tx, ctx.orgId)
    // Trước khi chuyển chủ: khoá phiên tính theo chủ bot lúc này.
    const sessions = await stopRuns(tx, ctx, userId, botIds)
    const W = schema.issueWork
    for (const w of await tx.select({ id: W.id }).from(W).where(and(eq(W.orgId, ctx.orgId), eq(W.requestedBy, userId), isNull(W.endedAt)))) await requestIssueWorkStop(tx, { workId: w.id, reason: 'person_left' })
    if (receiverId) await handOver(tx, ctx, a, userId, receiverId)
    await closeChannels(tx, a.closedChannels.map((c) => c.id))

    const M = schema.spaceMember
    const inSpaces = await tx.select({ spaceId: M.spaceId }).from(M).where(and(eq(M.orgId, ctx.orgId), eq(M.userId, userId))).orderBy(asc(M.spaceId))
    const left: Array<{ spaceId: string; left: LeftSpace }> = []
    for (const { spaceId } of inSpaces) left.push({ spaceId, left: await leaveSpaceIn(tx, ctx.deps.env.masterKey, { orgId: ctx.orgId, spaceId, userId, keepMember: spaceId === a.personalId }) })
    if (a.personalId) await freezePersonal(tx, a.personalId, botIds)

    const machines = await cutMachines(tx, ctx.orgId, userId)
    const rooms = await cutAccess(tx, ctx.orgId, userId, u!.email, ctx.user.id)
    await pauseSyncs(tx, ctx.orgId, userId, a.personalId)
    await disarm(tx, armed)
    const webhooks = (await keptWebhooks(tx, a.bots.map((b) => b.id), userId)).map((w) => w.name)
    await tx.delete(schema.memberDepartment).where(and(eq(schema.memberDepartment.orgId, ctx.orgId), eq(schema.memberDepartment.userId, userId)))
    await tx.delete(schema.member).where(eq(schema.member.id, m.id))
    // Phiên đăng nhập không gắn công ty: chỉ xoá khi họ không còn ở công ty nào khác (đăng ký push thì gắn công ty).
    if (!(await tx.select({ id: schema.member.id }).from(schema.member).where(eq(schema.member.userId, userId)).limit(1)).length) {
      await tx.delete(schema.session).where(eq(schema.session.userId, userId))
    }
    await tx.delete(schema.pushSubscription).where(and(eq(schema.pushSubscription.orgId, ctx.orgId), eq(schema.pushSubscription.userId, userId)))
    return { name: u!.name, a, botIds, sessions, left, machines, rooms, webhooks }
  }

  // Một giao dịch: hỏng ở đâu cũng không đổi gì, bấm lại là làm lại từ đầu.
  const done = await WF.retryDeadlock(() => adminWrite(ctx, (r: R) => ({
    action: 'member.remove', targetKind: 'user', targetId: userId,
    detail: { name: r.name, receiverId: receiverId ?? null, bots: r.a.bots.map((b) => b.id), spaces: r.a.spaces.map((s) => s.id), channels: r.a.channels.map((c) => c.id), closedChannels: r.a.closedChannels.map((c) => c.id), webhooks: r.webhooks },
  }), run))

  // Từ đây chỉ là báo ngay cho các tiến trình đang chạy; lỗi ghi log rồi đi tiếp.
  closeStreamsOf(userId, ctx.orgId)
  const { runtime, channels } = ctx.deps
  for (const s of done.sessions) await runtime.cancel(s, { stop: true }).catch(log(`dừng ${s}`))
  for (const id of done.botIds) await runtime.cancel(id, { stop: true, all: true }).catch(log(`dừng bot ${id}`))
  for (const { spaceId, left } of done.left) await afterLeaveSpace(ctx.deps, { spaceId, userId }, left).catch(log(`dọn space ${spaceId}`))
  for (const b of done.a.bots) await afterTransfer(ctx, b)
  for (const id of done.machines.revoked) await runtime.computer('kick', { computerId: id, code: 4403 }).catch(log(`ngắt máy ${id}`))
  for (const id of done.machines.paused) await runtime.computer('kick', { computerId: id, code: 4423 }).catch(log(`ngắt máy ${id}`))
  for (const roomId of done.rooms) await channels.roomOwnerCleared({ roomId }).catch(log(`báo phòng ${roomId}`))
  await runtime.connectorsChanged({ orgId: ctx.orgId }).catch(log('làm mới kết nối'))
  return { ok: true as const }
}
