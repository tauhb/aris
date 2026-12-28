import { ORPCError } from '@orpc/server'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { reassignFormerOwner, schema, type Db, type Tx } from '@aris/db'
import { adminWrite, isUniqueViolation, needAdmin, type AdminCtx } from './guard.ts'

const TWO_THREADS = 'Bot có hai thread của chủ cũ nên không chuyển được. Xoá bot này rồi làm lại.'
const log = (what: string) => (e: unknown) => console.error(`[quản trị] ${what}:`, (e as Error).message)

/** Bot chưa xoá của công ty người phiên và chủ mới hợp lệ (thành viên công ty, khác chủ hiện tại). */
async function transferTarget(ctx: AdminCtx, input: { botId: string; newOwnerId: string }) {
  const sys = ctx.deps.systemDb
  const [b] = await sys.select().from(schema.bot).where(and(eq(schema.bot.id, input.botId), eq(schema.bot.orgId, ctx.orgId)))
  if (!b || b.deletedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  const [m] = await sys.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, input.newOwnerId)))
  if (!m) throw new ORPCError('BAD_REQUEST', { message: 'Chủ mới phải là thành viên công ty.' })
  if (input.newOwnerId === b.ownerId) throw new ORPCError('BAD_REQUEST', { message: 'Người này đã là chủ bot.' })
  return b
}

/** Đồ cá nhân của chủ cũ gắn với bot (sẽ gỡ khi chuyển): kết nối riêng (không dùng chung) và skill cá nhân. */
async function personalOf(db: Db | Tx, botId: string, owner: string) {
  const conns = await db.select({ connectorId: schema.botConnection.connectorId, label: schema.connector.label, account: schema.connection.accountLabel })
    .from(schema.botConnection).innerJoin(schema.connection, eq(schema.connection.id, schema.botConnection.connectionId)).innerJoin(schema.connector, eq(schema.connector.id, schema.botConnection.connectorId))
    .where(and(eq(schema.botConnection.botId, botId), eq(schema.connection.userId, owner), eq(schema.connection.shared, false))).orderBy(asc(schema.connector.label))
  const skills = await db.select({ id: schema.skill.id, name: schema.skill.name }).from(schema.skillBot).innerJoin(schema.skill, eq(schema.skill.id, schema.skillBot.skillId))
    .where(and(eq(schema.skillBot.botId, botId), eq(schema.skill.ownerKind, 'user'), eq(schema.skill.ownerUserId, owner))).orderBy(asc(schema.skill.name))
  return { conns, skills }
}

export async function adminTransferPreview(ctx: AdminCtx, input: { botId: string; newOwnerId: string }) {
  needAdmin(ctx)
  const b = await transferTarget(ctx, input)
  const sys = ctx.deps.systemDb
  const { conns, skills } = await personalOf(sys, b.id, b.ownerId)
  const [sp] = await sys.select({ name: schema.space.name }).from(schema.space).where(eq(schema.space.id, b.spaceId))
  const [inSpace] = await sys.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, b.spaceId), eq(schema.spaceMember.userId, input.newOwnerId)))
  const orgSkills = await sys.select({ id: schema.skillBot.skillId }).from(schema.skillBot).innerJoin(schema.skill, eq(schema.skill.id, schema.skillBot.skillId))
    .where(and(eq(schema.skillBot.botId, b.id), eq(schema.skill.ownerKind, 'org'), isNull(schema.skill.archivedAt)))
  const shared = await sys.select({ id: schema.botConnection.connectionId }).from(schema.botConnection).innerJoin(schema.connection, eq(schema.connection.id, schema.botConnection.connectionId))
    .where(and(eq(schema.botConnection.botId, b.id), eq(schema.connection.shared, true)))
  const routines = await sys.select({ id: schema.routine.id }).from(schema.routine).where(and(eq(schema.routine.botId, b.id), isNull(schema.routine.archivedAt), ne(schema.routine.kind, 'workflow')))
  return {
    removeConnections: conns.map((c) => ({ label: c.label, account: c.account })), removeSkills: skills.map((s) => s.name),
    joinSpace: !inSpace, spaceName: sp?.name ?? '',
    keep: { orgSkills: orgSkills.length, sharedConnections: shared.length, routines: routines.length },
  }
}

export type TransferResult = { removedConnections: number; removedSkills: number; joinedSpace: boolean }

/** Đổi chủ một bot trong giao dịch của người gọi (chuyển chủ, gỡ người khỏi công ty). `old` là chủ lúc đọc. */
export async function transferBotIn(tx: Tx, ctx: AdminCtx, b: { id: string; spaceId: string }, old: string, newOwnerId: string): Promise<TransferResult> {
  const [locked] = await tx.select({ ownerId: schema.bot.ownerId, segment: schema.bot.segment, deletedAt: schema.bot.deletedAt }).from(schema.bot).where(eq(schema.bot.id, b.id)).for('update')
  if (!locked || locked.deletedAt) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  if (locked.ownerId !== old) throw new ORPCError('CONFLICT', { message: 'Chủ bot vừa đổi, tải lại rồi thử lại.' })
  const [still] = await tx.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, newOwnerId))).for('share')
  if (!still) throw new ORPCError('BAD_REQUEST', { message: 'Chủ mới phải là thành viên công ty.' })
  const [inSpace] = await tx.select({ u: schema.spaceMember.userId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, b.spaceId), eq(schema.spaceMember.userId, newOwnerId)))
  if (!inSpace) await tx.insert(schema.spaceMember).values({ spaceId: b.spaceId, userId: newOwnerId, orgId: ctx.orgId, role: 'member' })
  const { conns, skills } = await personalOf(tx, b.id, old)
  if (conns.length) await tx.delete(schema.botConnection).where(and(eq(schema.botConnection.botId, b.id), inArray(schema.botConnection.connectorId, conns.map((c) => c.connectorId))))
  if (skills.length) await tx.delete(schema.skillBot).where(and(eq(schema.skillBot.botId, b.id), inArray(schema.skillBot.skillId, skills.map((s) => s.id))))
  // Gỡ xong mà không còn gán nào thì tắt công tắc "Chỉ dùng … được gán" (như gỡ hết ở ngăn bot): chủ mới không bị mất mọi app hay skill mà không biết.
  const [anyConn] = await tx.select({ id: schema.botConnection.connectorId }).from(schema.botConnection).where(eq(schema.botConnection.botId, b.id)).limit(1)
  const [anySkill] = await tx.select({ id: schema.skillBot.skillId }).from(schema.skillBot).where(eq(schema.skillBot.botId, b.id)).limit(1)
  const off = { ...(anyConn ? {} : { connectorsOnlyAssigned: false }), ...(anySkill ? {} : { skillsOnlyAssigned: false }) }
  // Thread cũ chưa gắn người được coi là của chủ bot: gắn về chủ cũ (một thread; unique (bot, user) với kind 'bot').
  // Chủ cũ đã có thread riêng, hay còn hơn một thread chưa gắn người: huỷ cả giao dịch.
  await tx.execute(sql`update thread set user_id = ${old} where id = (
    select id from thread where bot_id = ${b.id} and kind = 'bot' and user_id is null order by created_at limit 1)
    and not exists (select 1 from thread t2 where t2.bot_id = ${b.id} and t2.kind = 'bot' and t2.user_id = ${old})`)
  const [left] = await tx.select({ id: schema.thread.id }).from(schema.thread).where(and(eq(schema.thread.botId, b.id), eq(schema.thread.kind, 'bot'), isNull(schema.thread.userId)))
  if (left) throw new ORPCError('CONFLICT', { message: TWO_THREADS })
  // Thread của chủ cũ với bot: chủ bot về sau không đọc được (owner_hidden; RLS thread_read và viewThread chặn). Chủ cũ vẫn đọc.
  await tx.update(schema.thread).set({ ownerHidden: true }).where(and(eq(schema.thread.botId, b.id), eq(schema.thread.kind, 'bot'), eq(schema.thread.userId, old)))
  // Phiên dsh của chủ bot (`<bot>`, segment của bot) mang ngữ cảnh chat của chủ cũ: mở segment mới cho chủ mới.
  await tx.update(schema.bot).set({ ownerId: newOwnerId, segment: locked.segment + 1, ...off }).where(eq(schema.bot.id, b.id))
  await reassignFormerOwner(tx, ctx.deps.env.masterKey, { botId: b.id, from: old })
  return { removedConnections: conns.length, removedSkills: skills.length, joinedSpace: !inSpace }
}

/** Dừng lượt đang chạy chỉ sau khi đã đổi (lượt đó đang dùng kết nối, skill, phiên của chủ cũ); chuyển hỏng thì không đụng lượt nào. */
export async function afterTransfer(ctx: AdminCtx, b: { id: string; spaceId: string }): Promise<void> {
  await ctx.deps.runtime.cancel(b.id, { all: true }).catch(log('dừng lượt của bot'))
  await ctx.deps.runtime.botUpdated(b.id).catch(log('làm mới bot'))
  await ctx.deps.runtime.skillsChanged(b.spaceId).catch(log('làm mới skill'))
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, botIds: [b.id], only: true }).catch(log('làm mới kết nối'))
}

/**
 * Chuyển chủ bot: đổi owner_id; gỡ kết nối riêng và skill cá nhân của chủ cũ khỏi bot; thêm chủ mới vào space nếu chưa có;
 * thread chưa gắn người (coi là của chủ bot) gắn về chủ cũ và mở segment mới, để chủ mới không đọc được chat của chủ cũ.
 */
export async function adminTransferBot(ctx: AdminCtx, input: { botId: string; newOwnerId: string }) {
  needAdmin(ctx)
  const b = await transferTarget(ctx, input)
  const old = b.ownerId
  try {
    await adminWrite(ctx, (r: TransferResult) => ({ action: 'bot.transfer', targetKind: 'bot', targetId: b.id, detail: { from: old, to: input.newOwnerId, ...r } }),
      (tx) => transferBotIn(tx, ctx, b, old, input.newOwnerId))
  } catch (e) {
    if (isUniqueViolation(e)) throw new ORPCError('CONFLICT', { message: TWO_THREADS })
    throw e
  }
  await afterTransfer(ctx, b)
  return { ok: true as const }
}
