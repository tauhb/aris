import { and, asc, eq, isNull, or, sql } from 'drizzle-orm'
import { bot, spaceMember, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export type ThreadRow = typeof thread.$inferSelect
/** Loại thread mà việc nền được đọc để thống kê hay cải thiện bot. Loại mới không tự vào. */
export const INSIGHT_THREAD_KINDS = ['bot', 'group'] as const
/** Loại thread có lượt được ĐẾM trong báo cáo ngày và số lượt lỗi của bot: mọi loại hiện có trừ 'sealed' (trò chuyện mật). Loại mới không tự vào. */
export const REPORT_THREAD_KINDS = [...INSIGHT_THREAD_KINDS, 'channel', 'room', 'api', 'work', 'test'] as const
/** Dấu tách khoá phiên riêng của người khác chủ bot: `<bot>+<thread>`. Phiên nhóm dùng `~`; thread của chủ bot giữ khoá cũ `<bot>`. */
export const PERSON_SEP = '+'

/** Thread riêng của (bot, người); null nếu chưa có. Thread cũ chưa gắn người (user_id null) là của chủ bot. */
export async function botThreadOf(tx: Tx, p: { botId: string; userId: string }): Promise<ThreadRow | null> {
  const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) return null
  const who = p.userId === b.ownerId ? or(eq(thread.userId, p.userId), isNull(thread.userId)) : eq(thread.userId, p.userId)
  const [th] = await tx.select().from(thread).where(and(eq(thread.botId, p.botId), eq(thread.kind, 'bot'), who))
    .orderBy(sql`${thread.userId} is null`, asc(thread.createdAt)).limit(1)
  return th ?? null
}

/** Thread riêng của (bot, người), chưa có thì tạo. Hai lời gọi cùng lúc: unique (bot_id, user_id) giữ một dòng, lời gọi sau đọc lại dòng đó. */
export async function ensureBotThread(tx: Tx, p: { botId: string; userId: string }): Promise<ThreadRow> {
  const got = await botThreadOf(tx, p)
  if (got) return got
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error(`không có bot ${p.botId}`)
  await tx.insert(thread).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, userId: p.userId, kind: 'bot' }).onConflictDoNothing()
  const th = await botThreadOf(tx, p)
  if (!th) throw new Error(`không tạo được thread cho bot ${p.botId}`)
  return th
}

/** Thread của chủ bot: nơi việc không lần ra người. */
export async function ownerThreadOf(tx: Tx, botId: string): Promise<ThreadRow> {
  const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, botId))
  if (!b) throw new Error(`không có bot ${botId}`)
  return ensureBotThread(tx, { botId, userId: b.ownerId })
}

/** Thread cho việc của một người với bot. null, người không còn là thành viên space của bot, hay bot chạy bằng CLI: thread chủ bot. */
export async function threadForPerson(tx: Tx, p: { botId: string; userId: string | null }): Promise<ThreadRow> {
  const [b] = await tx.select({ ownerId: bot.ownerId, spaceId: bot.spaceId, engine: bot.engine }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error(`không có bot ${p.botId}`)
  if (!p.userId || p.userId === b.ownerId || b.engine === 'agent') return ownerThreadOf(tx, p.botId)
  const [m] = await tx.select({ userId: spaceMember.userId }).from(spaceMember).where(and(eq(spaceMember.spaceId, b.spaceId), eq(spaceMember.userId, p.userId)))
  return m ? ensureBotThread(tx, { botId: p.botId, userId: p.userId }) : ownerThreadOf(tx, p.botId)
}

/** Người của thread riêng. */
export const threadPerson = (t: { userId: string | null }, ownerId: string): string => t.userId ?? ownerId

/**
 * Khoá phiên riêng của thread (runtime đọc bằng asSession). Chỉ thread chat riêng (kind 'bot') của chủ bot dùng khoá `<bot>` trần. Mọi loại khác (phòng, API, chạy thử,
 * việc nền, mật, và loại thêm sau này) luôn `<bot>+<thread>`, kể cả khi người của thread là chủ bot: `<bot>` trần là trí nhớ phiên riêng của chủ bot.
 * Thread nhóm và thread khách có khoá riêng (xem sessionOfThread), không đi qua hàm này.
 */
export function privateSessionKey(t: { id: string; userId: string | null; kind?: string }, b: { id: string; ownerId: string }): string {
  const own = (t.kind ?? 'bot') === 'bot' && threadPerson(t, b.ownerId) === b.ownerId
  return own ? b.id : `${b.id}${PERSON_SEP}${t.id}`
}

/** GĐ 1 §10: thread việc nền mới của (bot, người). Chỉ người đó đọc được. `tx` là kết nối hệ thống (RLS không cho aris_app tạo). */
export async function createWorkThread(tx: Tx, p: { botId: string; userId: string }): Promise<ThreadRow> {
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error(`không có bot ${p.botId}`)
  const [th] = await tx.insert(thread).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, userId: p.userId, kind: 'work' }).returning()
  return th!
}

/** GĐ 3 đợt 4: thread trò chuyện mật của (bot, người); null nếu chưa mở. */
export async function sealedThreadOf(tx: Tx, p: { botId: string; userId: string }): Promise<ThreadRow | null> {
  const [th] = await tx.select().from(thread).where(and(eq(thread.botId, p.botId), eq(thread.userId, p.userId), eq(thread.kind, 'sealed')))
  return th ?? null
}

/**
 * Mở cuộc mật của (bot, người): có rồi thì trả lại, chưa có thì tạo (unique giữ một dòng khi hai lời gọi cùng lúc). `tx` là kết nối hệ thống (RLS không cho aris_app tạo).
 * Nơi gọi phải kiểm người này nhắn được bot.
 */
export async function openSealedThread(tx: Tx, p: { botId: string; userId: string }): Promise<ThreadRow> {
  const got = await sealedThreadOf(tx, p)
  if (got) return got
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new Error(`không có bot ${p.botId}`)
  await tx.insert(thread).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, userId: p.userId, kind: 'sealed' }).onConflictDoNothing()
  const th = await sealedThreadOf(tx, p)
  if (!th) throw new Error(`không mở được cuộc mật cho bot ${p.botId}`)
  return th
}

/** Người đã có thread riêng với bot, cho quản trị chọn xem. Thread chưa gắn người tính là của chủ bot. */
export async function threadPeople(tx: Tx, botId: string): Promise<Array<{ userId: string; threadId: string }>> {
  const [b] = await tx.select({ ownerId: bot.ownerId }).from(bot).where(eq(bot.id, botId))
  if (!b) return []
  const rows = await tx.select({ userId: thread.userId, threadId: thread.id }).from(thread).where(and(eq(thread.botId, botId), eq(thread.kind, 'bot')))
  return rows.map((r) => ({ userId: r.userId ?? b.ownerId, threadId: r.threadId }))
}
