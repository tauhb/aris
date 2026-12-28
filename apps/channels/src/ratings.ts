// NC20: thả/gỡ cảm xúc lên tin của bot ở kênh → đánh giá 👍/👎 (bot_rating), cho kênh Khách và chế độ Thành viên.
import { and, desc, eq, ne, or, sql } from 'drizzle-orm'
import { larkRating, ratingOfEmoji, slackRating, type RatingValue } from '@aris/contracts'
import { schema, setRating, RatingError, type ChannelRow, type DbLike } from '@aris/db'
import type { InboundEvent } from './adapters/types.ts'
import type { Deps } from './deps.ts'

type Reaction = Extract<InboundEvent, { type: 'reaction' }>

const valueOf = (ev: Reaction): RatingValue | null =>
  ev.platform === 'slack' ? slackRating(ev.emoji) : ev.platform === 'lark' ? larkRating(ev.emoji) : ratingOfEmoji(ev.emoji)

/** Tin ra của bot khớp mã tin (nguyên hoặc một phần của tin nhiều phần, kể cả phần chỉ có trong parts_ids của hàng đợi). */
async function botMessageOf(d: Deps, ch: ChannelRow, ev: Reaction) {
  const msg = schema.channelMessage, ob = schema.channelOutbox, t = schema.channelThread
  let threadId: string | undefined
  if (ev.thread) {
    const [th] = await d.sys.select({ id: t.id }).from(t).where(and(eq(t.channelId, ch.id), eq(t.externalId, ev.thread.externalId)))
    if (!th) return null
    threadId = th.id
  }
  const part = /\s/.test(ev.externalMessageId) ? undefined : or(
    sql`position(${` ${ev.externalMessageId} `} in ' ' || ${msg.externalId} || ' ') > 0`,
    sql`position(${` ${ev.externalMessageId} `} in ' ' || ${ob.partsIds} || ' ') > 0`)
  const [m] = await d.sys.select({ id: msg.id, runId: msg.runId }).from(msg).leftJoin(ob, eq(ob.messageId, msg.id))
    .where(and(eq(msg.channelId, ch.id), eq(msg.direction, 'out'), eq(msg.sender, 'bot'), eq(msg.draft, false),
      ...(threadId ? [eq(msg.threadId, threadId)] : []), or(eq(msg.externalId, ev.externalMessageId), part)))
    .orderBy(desc(msg.createdAt)).limit(1)
  return m ?? null
}

/** Người chấm là liên hệ đã có của kênh (không bao giờ tạo liên hệ mới từ một cảm xúc). */
async function contactRater(d: Deps, ch: ChannelRow, externalId: string): Promise<string | null> {
  const c = schema.channelContact
  const [row] = await d.sys.select({ id: c.id }).from(c).where(and(eq(c.channelId, ch.id), eq(c.externalId, externalId), ne(c.state, 'blocked')))
  return row ? `contact:${row.id}` : null
}

/** Chế độ Thành viên: tài khoản đã gắn VÀ còn ở space của bot (chỉ tra DB, không gọi nền tảng, không ghi) → user:<id>; không thì liên hệ đã có. */
async function memberRater(d: Deps, ch: ChannelRow, externalUserId: string): Promise<{ rater: string; userId: string | null } | null> {
  const l = schema.channelMemberLink, sm = schema.spaceMember
  const [link] = await d.sys.select({ userId: l.userId }).from(l).where(and(eq(l.channelId, ch.id), eq(l.externalUserId, externalUserId)))
  if (link) {
    const [still] = await d.sys.select({ userId: sm.userId }).from(sm).where(and(eq(sm.userId, link.userId), eq(sm.spaceId, ch.spaceId)))
    if (still) return { rater: `user:${link.userId}`, userId: link.userId }
  }
  const rater = await contactRater(d, ch, externalUserId)
  return rater ? { rater, userId: null } : null
}

/**
 * Thả cảm xúc → đánh giá. Thêm: ghi (gửi lại cùng cảm xúc vẫn ra cùng kết quả). Gỡ (trả 'rated' dù có xoá hay không): chỉ xoá khi đánh giá hiện tại cùng điểm với emoji bị gỡ
 * ("emoji sau cùng thắng"); chưa có đánh giá thì không làm gì.
 */
export async function rateFromReaction(d: Deps, ch: ChannelRow, ev: Reaction): Promise<'rated' | 'ignored'> {
  const value = valueOf(ev)
  if (value === null) return 'ignored'
  const cm = await botMessageOf(d, ch, ev)
  if (!cm) return 'ignored'
  let target: { channelMessageId: string } | { messageId: string }
  let who: { rater: string; userId: string | null } | null
  if (ch.audience === 'member') {
    // Đích là tin bot cuối của lượt trong thread aris; tin ra này không có lượt (thẻ, câu cố định) thì bỏ.
    if (!cm.runId) return 'ignored'
    const R = schema.channelMemberRun, M = schema.message
    const [run] = await d.sys.select({ arisThreadId: R.arisThreadId }).from(R).where(and(eq(R.runId, cm.runId), eq(R.channelId, ch.id)))
    if (!run) return 'ignored'
    const [last] = await d.sys.select({ id: M.id }).from(M).where(and(eq(M.threadId, run.arisThreadId), eq(M.runId, cm.runId), eq(M.role, 'bot'))).orderBy(desc(M.seq)).limit(1)
    if (!last) return 'ignored'
    target = { messageId: last.id }
    who = await memberRater(d, ch, ev.from.externalId)
  } else {
    target = { channelMessageId: cm.id }
    const rater = await contactRater(d, ch, ev.from.externalId)
    who = rater ? { rater, userId: null } : null
  }
  if (!who) return 'ignored'
  try {
    if (ev.added) {
      await setRating(d.sys as DbLike, d.master, { target, rater: who.rater, userId: who.userId, value, surface: ev.platform })
      return 'rated'
    }
    // Gỡ có điều kiện nguyên tử trong setRating (khoá dòng): chỉ xoá khi đánh giá hiện tại cùng điểm với emoji bị gỡ.
    await setRating(d.sys as DbLike, d.master, { target, rater: who.rater, userId: who.userId, value: null, onlyIfValue: value, surface: ev.platform })
    return 'rated'
  } catch (e) {
    if (e instanceof RatingError) return 'ignored'
    throw e
  }
}
