import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { botGroup, groupMember, groupUserState, space, spaceMember, thread, bot } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const GROUP_MIN_BOTS = 2
export const GROUP_MAX_BOTS = 10

export class GroupError extends Error {}

/** Bot đầu danh sách là bot chính. Mọi bot phải cùng space và chưa lưu trữ. */
export async function createGroup(tx: Tx, p: { orgId: string; spaceId: string; name: string; createdBy: string; botIds: string[] }): Promise<{ groupId: string; threadId: string }> {
  if (p.botIds.length < GROUP_MIN_BOTS || p.botIds.length > GROUP_MAX_BOTS) throw new GroupError(`Nhóm cần ${GROUP_MIN_BOTS}–${GROUP_MAX_BOTS} bot.`)
  if (new Set(p.botIds).size !== p.botIds.length) throw new GroupError('Một bot chỉ vào nhóm một lần.')
  const rows = await tx.select({ id: bot.id, spaceId: bot.spaceId, archivedAt: bot.archivedAt, engine: bot.engine }).from(bot).where(eq(bot.spaceId, p.spaceId))
  for (const id of p.botIds) {
    const b = rows.find((r) => r.id === id)
    if (!b || b.archivedAt) throw new GroupError('Bot phải cùng space và chưa lưu trữ.')
    if (b.engine === 'agent') throw new GroupError('Bot chạy bằng CLI trên máy chưa dùng được trong nhóm.')
  }
  const [th] = await tx.insert(thread).values({ orgId: p.orgId, spaceId: p.spaceId, botId: null, kind: 'group' }).returning({ id: thread.id })
  const [g] = await tx.insert(botGroup).values({ orgId: p.orgId, spaceId: p.spaceId, threadId: th!.id, name: p.name, mainBotId: p.botIds[0]!, createdBy: p.createdBy }).returning({ id: botGroup.id })
  await tx.insert(groupMember).values(p.botIds.map((botId, position) => ({ groupId: g!.id, botId, orgId: p.orgId, spaceId: p.spaceId, position })))
  return { groupId: g!.id, threadId: th!.id }
}

const memberOf = (threadId: string, botId: string) => and(eq(botGroup.threadId, threadId), eq(groupMember.botId, botId), isNull(groupMember.removedAt))

export async function memberSegment(tx: Tx, threadId: string, botId: string): Promise<number> {
  const [m] = await tx.select({ segment: groupMember.segment }).from(groupMember).innerJoin(botGroup, eq(botGroup.id, groupMember.groupId)).where(memberOf(threadId, botId))
  if (!m) throw new GroupError('Bot không ở trong nhóm này.')
  return m.segment
}

/** Session mới không có tin nào của nhóm, nên read_seq về 0: lần đọc sau là lần đầu và gồm cả tin của chính bot. */
export async function setMemberSegment(tx: Tx, threadId: string, botId: string, segment: number): Promise<void> {
  const [g] = await tx.select({ id: botGroup.id }).from(botGroup).where(eq(botGroup.threadId, threadId))
  if (!g) throw new GroupError('Không có nhóm cho thread này.')
  const rows = await tx.update(groupMember).set({ segment, readSeq: 0 })
    .where(and(eq(groupMember.groupId, g.id), eq(groupMember.botId, botId), isNull(groupMember.removedAt))).returning({ botId: groupMember.botId })
  if (!rows.length) throw new GroupError('Bot không ở trong nhóm này.')
}

export async function groupOfThread(tx: Tx, threadId: string) {
  const [g] = await tx.select().from(botGroup).where(eq(botGroup.threadId, threadId))
  return g ?? null
}

/** Thành viên chưa rời, theo thứ tự trong nhóm. */
export async function groupMembers(tx: Tx, groupId: string) {
  return tx.select({ botId: groupMember.botId, name: bot.name, position: groupMember.position, segment: groupMember.segment, readSeq: groupMember.readSeq, ownerId: bot.ownerId, engine: bot.engine, archivedAt: bot.archivedAt, autoReply: groupMember.autoReply })
    .from(groupMember).innerJoin(bot, eq(bot.id, groupMember.botId))
    .where(and(eq(groupMember.groupId, groupId), isNull(groupMember.removedAt))).orderBy(groupMember.position)
}

/** Mọi thành viên chưa rời (kể cả chính bot) của các nhóm chưa lưu trữ mà bot đang ở, không trùng. Bot không ở nhóm nào thì rỗng. */
export async function groupPeersOf(tx: Tx, botId: string): Promise<string[]> {
  const mine = tx.select({ id: groupMember.groupId }).from(groupMember).innerJoin(botGroup, eq(botGroup.id, groupMember.groupId))
    .where(and(eq(groupMember.botId, botId), isNull(groupMember.removedAt), isNull(botGroup.archivedAt)))
  const rows = await tx.selectDistinct({ botId: groupMember.botId }).from(groupMember).where(and(inArray(groupMember.groupId, mine), isNull(groupMember.removedAt)))
  return rows.map((r) => r.botId)
}

/** Chỉ tiến, không lùi: hai đường đọc chạy gần nhau không làm bot đọc lại. */
export async function advanceReadSeq(tx: Tx, threadId: string, botId: string, seq: number): Promise<void> {
  const [g] = await tx.select({ id: botGroup.id }).from(botGroup).where(eq(botGroup.threadId, threadId))
  if (!g) throw new GroupError('Không có nhóm cho thread này.')
  await tx.update(groupMember).set({ readSeq: sql`greatest(${groupMember.readSeq}, ${seq})` }).where(and(eq(groupMember.groupId, g.id), eq(groupMember.botId, botId)))
}

/** Mốc đã đọc của người dùng trong nhóm, chỉ tiến như bot_user_state. */
export async function markGroupRead(tx: Tx, p: { userId: string; groupId: string; orgId: string; spaceId: string; seq: number }): Promise<void> {
  await tx.insert(groupUserState).values({ userId: p.userId, groupId: p.groupId, orgId: p.orgId, spaceId: p.spaceId, lastReadSeq: p.seq })
    .onConflictDoUpdate({ target: [groupUserState.userId, groupUserState.groupId], set: { lastReadSeq: sql`greatest(${groupUserState.lastReadSeq}, ${p.seq})` } })
}

export async function groupReadSeq(tx: Tx, userId: string, groupId: string): Promise<number> {
  const [s] = await tx.select({ seq: groupUserState.lastReadSeq }).from(groupUserState).where(and(eq(groupUserState.userId, userId), eq(groupUserState.groupId, groupId)))
  return s?.seq ?? 0
}

/** Lưu trữ nhóm, trả id các thành viên còn trong nhóm để runtime dừng phiên và xoá thư mục session. */
export async function archiveGroup(tx: Tx, groupId: string): Promise<string[]> {
  await tx.update(botGroup).set({ archivedAt: new Date() }).where(and(eq(botGroup.id, groupId), isNull(botGroup.archivedAt)))
  return (await tx.select({ botId: groupMember.botId }).from(groupMember).where(and(eq(groupMember.groupId, groupId), isNull(groupMember.removedAt)))).map((m) => m.botId)
}

/** Rời nhóm giữ hàng để segment và read_seq còn khi bot quay lại; Tự trả lời thì bật lại như bot mới vào. Bot chính rời thì bot kế tiếp lên thay. */
export async function updateGroup(tx: Tx, p: { groupId: string; name?: string; mainBotId?: string; addBotIds?: string[]; removeBotIds?: string[]; autoReply?: { botId: string; on: boolean } }): Promise<{ added: string[]; removed: string[] }> {
  const [g] = await tx.select().from(botGroup).where(eq(botGroup.id, p.groupId)).for('update')
  if (!g) throw new GroupError('Không có nhóm này.')
  const current = await tx.select().from(groupMember).where(eq(groupMember.groupId, g.id))
  const active = new Set(current.filter((m) => !m.removedAt).map((m) => m.botId))
  const add = [...new Set(p.addBotIds ?? [])].filter((id) => !active.has(id))
  const remove = [...new Set(p.removeBotIds ?? [])].filter((id) => active.has(id))
  const after = [...active].filter((id) => !remove.includes(id)).concat(add)
  if (after.length < GROUP_MIN_BOTS || after.length > GROUP_MAX_BOTS) throw new GroupError(`Nhóm cần ${GROUP_MIN_BOTS}–${GROUP_MAX_BOTS} bot.`)
  if (add.length) {
    const rows = await tx.select({ id: bot.id, archivedAt: bot.archivedAt, engine: bot.engine }).from(bot).where(eq(bot.spaceId, g.spaceId))
    for (const id of add) {
      const b = rows.find((r) => r.id === id)
      if (!b || b.archivedAt) throw new GroupError('Bot phải cùng space và chưa lưu trữ.')
      if (b.engine === 'agent') throw new GroupError('Bot chạy bằng CLI trên máy chưa dùng được trong nhóm.')
    }
  }
  if (remove.length) await tx.update(groupMember).set({ removedAt: new Date() }).where(and(eq(groupMember.groupId, g.id), inArray(groupMember.botId, remove)))
  let position = Math.max(...current.map((m) => m.position)) + 1
  for (const id of add) {
    const pos = position++
    if (current.some((m) => m.botId === id)) await tx.update(groupMember).set({ removedAt: null, position: pos, autoReply: true }).where(and(eq(groupMember.groupId, g.id), eq(groupMember.botId, id)))
    else await tx.insert(groupMember).values({ groupId: g.id, botId: id, orgId: g.orgId, spaceId: g.spaceId, position: pos })
  }
  if (p.autoReply) {
    const hit = await tx.update(groupMember).set({ autoReply: p.autoReply.on })
      .where(and(eq(groupMember.groupId, g.id), eq(groupMember.botId, p.autoReply.botId), isNull(groupMember.removedAt))).returning({ botId: groupMember.botId })
    if (!hit.length) throw new GroupError('Bot không ở trong nhóm này.')
  }
  const order = await tx.select({ botId: groupMember.botId }).from(groupMember).where(and(eq(groupMember.groupId, g.id), isNull(groupMember.removedAt))).orderBy(groupMember.position)
  if (p.mainBotId !== undefined && !after.includes(p.mainBotId)) throw new GroupError('Bot chính phải là thành viên của nhóm.')
  const main = p.mainBotId ?? (g.mainBotId && after.includes(g.mainBotId) ? g.mainBotId : order[0]!.botId)
  await tx.update(botGroup).set({ mainBotId: main, ...(p.name !== undefined ? { name: p.name } : {}) }).where(eq(botGroup.id, g.id))
  return { added: add, removed: remove }
}

/** Số người đọc được thread trong space: chủ và thành viên. */
export async function spacePeopleCount(tx: Tx, spaceId: string): Promise<number> {
  const [s] = await tx.select({ ownerId: space.ownerId }).from(space).where(eq(space.id, spaceId))
  const members = await tx.select({ userId: spaceMember.userId }).from(spaceMember).where(eq(spaceMember.spaceId, spaceId))
  return new Set([...(s ? [s.ownerId] : []), ...members.map((m) => m.userId)]).size
}
