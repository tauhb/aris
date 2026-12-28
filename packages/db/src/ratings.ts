// NC20: ghi đánh giá 👍/👎 câu trả lời của bot, danh sách đánh giá và điền sẵn câu thử. Thống kê nằm ở ratings-stats.ts.
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { BOT_TEST_LIMITS, cleanComment, MessageRating, RatingSurface } from '@aris/contracts'
import { bot, botRating, botTestCase, channel, channelMessage, channelThread, message, run, thread } from './schema/app.ts'
import { open, seal } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { decodeMessageRows } from './messages.ts'
import type { DbLike } from './bot-versions.ts'

export class RatingError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NOT_BOT' | 'TEST_THREAD', m: string) { super(m) }
}
export type RatingTarget = { messageId: string } | { channelMessageId: string }
type Value = 1 | -1
type MessageRatingT = typeof MessageRating._output
type Surface = typeof RatingSurface._output

export const ratingAad = (id: string, spaceId: string) => `bot_rating:${id}:comment:${spaceId}`
/** Đánh giá tin ở chat riêng của chủ cũ (owner_hidden): chủ bot hiện tại không đọc được thread đó nên cũng không được thấy nội dung qua đánh giá. */
// Viết tên bảng thẳng: Drizzle bỏ tiền tố bảng trong câu select một bảng, cột sẽ thành mơ hồ.
export const ratingHiddenSql = sql<boolean>`exists (select 1 from message hm join thread ht on ht.id = hm.thread_id join bot hb on hb.id = ht.bot_id
  where hm.id = bot_rating.message_id and ht.owner_hidden and ht.user_id is distinct from hb.owner_id)`
export const HIDDEN_RATING_TEXT = 'Nội dung nằm ở chat riêng của chủ bot trước.'
/** Nối text của các block `text`. */
export const textOfBlocks = (blocks: Array<{ type: string; text?: string }>) => blocks.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join('\n')

type Resolved = { orgId: string; spaceId: string; botId: string; runId: string | null; messageId: string | null; channelMessageId: string | null }

async function botOfRun(db: DbLike, runId: string | null, fallback: string | null): Promise<string | null> {
  if (runId) {
    const [r] = await db.select({ botId: run.botId }).from(run).where(eq(run.id, runId))
    if (r) return r.botId
  }
  return fallback
}

async function resolveTarget(db: DbLike, t: RatingTarget): Promise<Resolved> {
  if ('messageId' in t) {
    const [m] = await db.select({ m: message, kind: thread.kind, threadBot: thread.botId }).from(message).innerJoin(thread, eq(thread.id, message.threadId)).where(eq(message.id, t.messageId))
    if (!m) throw new RatingError('NOT_FOUND', 'Không tìm thấy tin nhắn')
    if (m.kind === 'test' || m.kind === 'api' || m.kind === 'sealed') throw new RatingError('TEST_THREAD', 'Không đánh giá tin trong luồng thử, API hoặc trò chuyện mật')
    if (m.m.role !== 'bot') throw new RatingError('NOT_BOT', 'Chỉ đánh giá được tin của bot')
    const botId = await botOfRun(db, m.m.runId, m.threadBot)
    if (!botId) throw new RatingError('NOT_FOUND', 'Không tìm ra bot của tin nhắn')
    return { orgId: m.m.orgId, spaceId: m.m.spaceId, botId, runId: m.m.runId, messageId: m.m.id, channelMessageId: null }
  }
  const [c] = await db.select({ c: channelMessage, threadBot: channelThread.botId }).from(channelMessage).innerJoin(channelThread, eq(channelThread.id, channelMessage.threadId)).where(eq(channelMessage.id, t.channelMessageId))
  if (!c) throw new RatingError('NOT_FOUND', 'Không tìm thấy tin nhắn')
  if (c.c.sender !== 'bot' || c.c.direction !== 'out') throw new RatingError('NOT_BOT', 'Chỉ đánh giá được tin của bot')
  const botId = await botOfRun(db, c.c.runId, c.threadBot)
  if (!botId) throw new RatingError('NOT_FOUND', 'Không tìm ra bot của tin nhắn')
  const [b] = await db.select({ spaceId: bot.spaceId }).from(bot).where(eq(bot.id, botId))
  if (!b) throw new RatingError('NOT_FOUND', 'Không tìm ra bot của tin nhắn')
  return { orgId: c.c.orgId, spaceId: b.spaceId, botId, runId: c.c.runId, messageId: null, channelMessageId: c.c.id }
}

/**
 * Ghi, đổi hoặc gỡ (value=null) đánh giá của một người chấm; mỗi người một dòng cho mỗi tin.
 * Đổi điểm mà không gửi comment thì xoá comment cũ; gửi comment (kể cả '') thì ghi đè ('' → null).
 */
export async function setRating(db: DbLike, master: Buffer, p: { target: RatingTarget; rater: string; userId?: string | null; value: Value | null; comment?: string | null; surface: Surface; onlyIfValue?: Value }): Promise<MessageRatingT | null> {
  const t = await resolveTarget(db, p.target)
  const attempt = () => db.transaction(async (tx) => {
    const where = t.messageId ? and(eq(botRating.messageId, t.messageId), eq(botRating.rater, p.rater)) : and(eq(botRating.channelMessageId, t.channelMessageId!), eq(botRating.rater, p.rater))
    const [cur] = await tx.select().from(botRating).where(where).for('update')
    if (p.value === null) {
      // onlyIfValue: gỡ có điều kiện, kiểm giá trị ngay trong lúc giữ khoá dòng (một lần thả ngược chiều chen vào không bị xoá nhầm).
      if (cur && (p.onlyIfValue === undefined || cur.value === p.onlyIfValue)) await tx.delete(botRating).where(eq(botRating.id, cur.id))
      return null
    }
    const key = await spaceKeyOf(tx, master, t.spaceId)
    const sealComment = (id: string, c: string | null) => (c === null ? null : seal(key, c, ratingAad(id, t.spaceId)))
    if (cur) {
      const old = cur.comment === null ? null : open(key, cur.comment, ratingAad(cur.id, cur.spaceId))
      const comment = p.comment !== undefined ? cleanComment(p.comment) : cur.value === p.value ? old : null
      const now = new Date()
      // Đổi điểm thì tính như đánh giá mới (mốc "Cần xem", thống kê theo ngày).
      await tx.update(botRating).set({ value: p.value, comment: sealComment(cur.id, comment), surface: p.surface, runId: t.runId, updatedAt: now, ...(cur.value === p.value ? {} : { createdAt: now }) }).where(eq(botRating.id, cur.id))
      return { value: p.value, comment }
    }
    const id = crypto.randomUUID()
    const comment = cleanComment(p.comment)
    await tx.insert(botRating).values({
      id, orgId: t.orgId, spaceId: t.spaceId, botId: t.botId, runId: t.runId, messageId: t.messageId, channelMessageId: t.channelMessageId,
      rater: p.rater, userId: p.userId ?? null, value: p.value, comment: sealComment(id, comment), surface: p.surface,
    })
    return { value: p.value, comment }
  })
  try { return await attempt() } catch (e) {
    // Hai lần chấm đầu tiên đồng thời: một bên va chỉ mục duy nhất, thử lại một lần thì thấy dòng kia và chuyển thành cập nhật.
    const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code
    if (code === '23505') return attempt()
    throw e
  }
}

/** Đánh giá của một người chấm cho danh sách tin Aris (gắn vào history). */
export async function ratingsForViewer(db: DbLike, master: Buffer, p: { spaceId: string; messageIds: string[]; rater: string }): Promise<Map<string, MessageRatingT>> {
  const out = new Map<string, MessageRatingT>()
  if (!p.messageIds.length) return out
  const rows = await db.select().from(botRating).where(and(inArray(botRating.messageId, p.messageIds), eq(botRating.rater, p.rater)))
  if (!rows.length) return out
  const key = await spaceKeyOf(db, master, p.spaceId)
  for (const r of rows) out.set(r.messageId!, { value: r.value as Value, comment: r.comment === null ? null : open(key, r.comment, ratingAad(r.id, r.spaceId)) })
  return out
}

/** Đánh giá của khách widget cho danh sách tin kênh. */
export async function ratingsForChannelMessages(db: DbLike, p: { channelMessageIds: string[]; rater: string }): Promise<Map<string, Value>> {
  const out = new Map<string, Value>()
  if (!p.channelMessageIds.length) return out
  const rows = await db.select({ id: botRating.channelMessageId, value: botRating.value }).from(botRating).where(and(inArray(botRating.channelMessageId, p.channelMessageIds), eq(botRating.rater, p.rater)))
  for (const r of rows) out.set(r.id!, r.value as Value)
  return out
}

/** Văn bản của một tin Aris đã giải mã. */
export async function messageText(db: DbLike, master: Buffer, m: typeof message.$inferSelect): Promise<string> {
  const [dec] = await decodeMessageRows(db as never, master, m.spaceId, [m])
  return dec ? textOfBlocks(dec.blocks) : ''
}
/** Tin người dùng gần nhất trong luồng có seq < `seqBelow` (câu hỏi ngay trước câu trả lời). */
export async function userTextBefore(db: DbLike, master: Buffer, p: { threadId: string; seqBelow: number }): Promise<string> {
  const [prev] = await db.select().from(message).where(and(eq(message.threadId, p.threadId), eq(message.role, 'user'), lt(message.seq, p.seqBelow))).orderBy(sql`${message.seq} desc`).limit(1)
  return prev ? messageText(db, master, prev) : ''
}
/** Văn bản và câu hỏi ngay trước của một tin kênh của bot (khoá space của kênh). */
export async function channelAnswerAndQuestion(db: DbLike, master: Buffer, channelMessageId: string): Promise<{ answer: string; question: string } | null> {
  const [cc] = await db.select({ c: channelMessage, spaceId: channel.spaceId }).from(channelMessage).innerJoin(channel, eq(channel.id, channelMessage.channelId)).where(eq(channelMessage.id, channelMessageId))
  const c = cc?.c
  if (!c) return null
  // Tin kênh mã hoá bằng khoá space của kênh (như apps/channels).
  const ckey = await spaceKeyOf(db, master, cc!.spaceId)
  const answer = c.text ? open(ckey, c.text, `channel_message:${c.id}`) : ''
  const [prev] = await db.select().from(channelMessage).where(and(eq(channelMessage.threadId, c.threadId), eq(channelMessage.direction, 'in'), lt(channelMessage.createdAt, c.createdAt))).orderBy(sql`${channelMessage.createdAt} desc`).limit(1)
  return { answer, question: prev?.text ? open(ckey, prev.text, `channel_message:${prev.id}`) : '' }
}
/** Văn bản và câu hỏi ngay trước của một tin bot trong luồng Aris. */
export async function messageAnswerAndQuestion(db: DbLike, master: Buffer, messageId: string): Promise<{ answer: string; question: string } | null> {
  const [m] = await db.select().from(message).where(eq(message.id, messageId))
  if (!m) return null
  return { answer: await messageText(db, master, m), question: await userTextBefore(db, master, { threadId: m.threadId, seqBelow: m.seq }) }
}

/**
 * Điền sẵn form "Thêm vào bộ câu thử": câu người dùng ngay trước tin bị đánh giá và tiêu chí chấm.
 * Lọc theo bot trước khi giải mã: đánh giá của bot khác coi như không có (không giải mã nhận xét của bot không thuộc quyền).
 */
export async function ratingPrefill(db: DbLike, master: Buffer, ratingId: string, botId: string): Promise<{ botId: string; message: string; rubric: string; testCaseId: string | null }> {
  const [row] = await db.select({ r: botRating, hidden: ratingHiddenSql }).from(botRating).where(and(eq(botRating.id, ratingId), eq(botRating.botId, botId)))
  if (!row) throw new RatingError('NOT_FOUND', 'Không tìm thấy đánh giá')
  if (row.hidden) throw new RatingError('NOT_FOUND', HIDDEN_RATING_TEXT)
  const r = row.r
  const key = await spaceKeyOf(db, master, r.spaceId)
  const comment = r.comment === null ? null : open(key, r.comment, ratingAad(r.id, r.spaceId))
  const found = r.messageId ? await messageAnswerAndQuestion(db, master, r.messageId) : r.channelMessageId ? await channelAnswerAndQuestion(db, master, r.channelMessageId) : null
  const answer = found?.answer ?? ''
  const question = found?.question ?? ''
  const rubric = comment
    ? `Câu trả lời không được lặp lại lỗi người dùng đã chê: «${comment}»`
    : `Câu trả lời phải giải quyết đúng câu hỏi và khác câu trả lời đã bị chê: «${answer.slice(0, 200)}»`
  const [tc] = await db.select({ id: botTestCase.id }).from(botTestCase).where(eq(botTestCase.ratingId, ratingId))
  return { botId: r.botId, message: question.slice(0, BOT_TEST_LIMITS.message), rubric: rubric.slice(0, BOT_TEST_LIMITS.rubric), testCaseId: tc?.id ?? null }
}
