import { and, asc, count, eq, gt, gte, isNotNull, isNull, ne, or } from 'drizzle-orm'
import { appendEvent } from './events.ts'
import { decodeMessageRows, readMessage, updateMessageBlocks, WAITING_CARD_KINDS, type MessageBlock, type StoredMessage } from './messages.ts'
import { bot, botGroup, channelRoom, message, run, space, thread, waitingCard, waitingCardRecipient } from './schema/app.ts'
import { user } from './schema/auth.ts'
import type { Tx } from './tenant.ts'

const LATE_STATES = new Set(['timeout', 'stale'])
const WAITING = new Set<string>(WAITING_CARD_KINDS)

export interface TodayCardRow {
  botId: string; threadId: string; spaceId: string; messageId: string; runId: string | null
  kind: string; late: boolean; card: Record<string, unknown>; since: string | null
  /** null với câu hỏi đã thôi chờ. */
  expiresAt: string | null
  place: { kind: 'private' | 'group' | 'room' | 'api' | 'work' | 'sealed'; name: string; link: string | null }
  /** Lượt đang đỗ: duyệt xong bot mới chạy tiếp. */
  parked: boolean
  parkReason: 'approval' | 'budget' | null
}

/** Loại thread không có ở đây thì không hiện thẻ: loại mới không được tự coi là chat riêng. */
const PLACE: Record<string, TodayCardRow['place']['kind']> = { bot: 'private', channel: 'private', group: 'group', room: 'room', api: 'api', work: 'work', sealed: 'sealed' }

type Who = { userId: string; now: Date; days?: number }
const liveBot = and(isNull(bot.archivedAt), isNull(bot.deletedAt))
const openWhere = (p: Who) => and(eq(waitingCard.assigneeUserId, p.userId), isNull(waitingCard.closedAt), gt(waitingCard.expiresAt, p.now), ne(thread.kind, 'test'), liveBot,
  // Cuộc mật: chỉ người trong cuộc, dù thẻ lỡ giao cho ai khác.
  or(ne(thread.kind, 'sealed'), eq(thread.userId, p.userId)))

/** Giải mã nhiều tin, mỗi space chỉ lấy khoá một lần. Gồm tin mật (`sealed: true`): thẻ lọc theo người được giao; web đọc qua RLS, báo cáo đêm chỉ đếm số thẻ. */
async function decodeAll(tx: Tx, master: Buffer, rows: Array<typeof message.$inferSelect>): Promise<Map<string, StoredMessage>> {
  const out = new Map<string, StoredMessage>()
  for (const spaceId of new Set(rows.map((r) => r.spaceId))) {
    for (const m of await decodeMessageRows(tx, master, spaceId, rows.filter((r) => r.spaceId === spaceId), { sealed: true })) out.set(m.id, m)
  }
  return out
}
const cardsIn = (m: StoredMessage) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card] : []))

/** Thẻ còn mở giao cho người này, từ mọi bot và mọi nơi, hạn gần nhất trước. Id lấy từ `waiting_card`, chỉ giải mã đúng các tin đó. */
async function openCards(tx: Tx, master: Buffer, p: Who): Promise<TodayCardRow[]> {
  const rows = await tx.select({ m: message, botId: waitingCard.botId, expiresAt: waitingCard.expiresAt, threadKind: thread.kind, personId: thread.userId, person: user.name, space: space.name, groupId: botGroup.id, group: botGroup.name, room: channelRoom.title, parkedSince: run.parkedSince, parkReason: run.parkReason })
    .from(waitingCard)
    .innerJoin(message, eq(message.id, waitingCard.messageId))
    .innerJoin(thread, eq(thread.id, waitingCard.threadId))
    .innerJoin(bot, eq(bot.id, waitingCard.botId))
    .innerJoin(space, eq(space.id, waitingCard.spaceId))
    .leftJoin(channelRoom, eq(channelRoom.id, thread.roomId))
    .leftJoin(botGroup, eq(botGroup.threadId, thread.id))
    .leftJoin(run, eq(run.id, waitingCard.runId))
    .leftJoin(user, eq(user.id, thread.userId))
    .where(openWhere(p)).orderBy(asc(waitingCard.expiresAt))
  const decoded = await decodeAll(tx, master, rows.map((r) => r.m))
  return rows.flatMap((r): TodayCardRow[] => {
    const m = decoded.get(r.m.id)!
    const c = cardsIn(m).find((x) => x.state === 'waiting' && WAITING.has(String(x.kind)))
    if (!c) return []
    const kind = PLACE[r.threadKind]
    if (!kind) return []
    // Thẻ cần chủ bot mà nằm trong chat riêng của người khác: link mở đúng cuộc chat đó, không phải chat của mình.
    const other = kind === 'private' && r.personId !== null && r.personId !== p.userId
    return [{
      botId: r.botId, threadId: r.m.threadId, spaceId: r.m.spaceId, messageId: r.m.id, runId: r.m.runId, kind: String(c.kind), late: false, card: c,
      since: m.createdAt.toISOString(), expiresAt: r.expiresAt.toISOString(), parked: r.parkedSince !== null && r.parkReason !== 'model_outage', parkReason: r.parkedSince === null || r.parkReason === 'model_outage' ? null : r.parkReason === 'budget' ? 'budget' : 'approval',
      place: {
        kind, name: kind === 'group' ? r.group ?? r.space : kind === 'room' ? r.room ?? r.space : other ? r.person ?? '' : '',
        // Phòng Slack, Lark trả lời ngay trong ứng dụng đó: web không có trang chat.
        link: kind === 'room' ? null : kind === 'work' ? `/app/${r.botId}?work=${r.m.threadId}` : kind === 'sealed' ? `/app/${r.botId}?sealed=${r.m.threadId}` : kind === 'group' ? (r.groupId ? `/app/g/${r.groupId}` : null) : kind === 'api' ? `/app/${r.botId}?api=${r.m.threadId}` : `/app/${r.botId}${other ? `?xem=${r.personId}` : ''}`,
      },
    }]
  })
}

/** Thread riêng của userId: chat riêng (thread chưa gắn người là của chủ bot), và cuộc mật của chính họ khi `sealed`. */
const ownThread = (userId: string, sealed: boolean) => or(
  and(eq(thread.kind, 'bot'), or(eq(thread.userId, userId), and(isNull(thread.userId), eq(bot.ownerId, userId)))),
  sealed ? and(eq(thread.kind, 'sealed'), eq(thread.userId, userId)) : undefined)

/** Câu hỏi bot đã thôi chờ (chưa trả lời muộn) trong thread riêng của người đó. Mới nhất trước. Chỉ giải mã các câu hỏi đã đóng, không đọc cả thread. */
async function lateAsks(tx: Tx, master: Buffer, p: Who): Promise<TodayCardRow[]> {
  const from = new Date(p.now.getTime() - (p.days ?? 7) * 86_400_000)
  const rows = await tx.select({ m: message, botId: waitingCard.botId, threadKind: thread.kind }).from(waitingCard)
    .innerJoin(message, eq(message.id, waitingCard.messageId))
    .innerJoin(thread, eq(thread.id, waitingCard.threadId))
    .innerJoin(bot, eq(bot.id, waitingCard.botId))
    .where(and(eq(waitingCard.assigneeUserId, p.userId), eq(waitingCard.kind, 'ask'), isNotNull(waitingCard.closedAt), gte(message.createdAt, from), liveBot, ownThread(p.userId, true)))
  const decoded = await decodeAll(tx, master, rows.map((r) => r.m))
  const out: TodayCardRow[] = []
  for (const { m: row, botId, threadKind } of rows) {
    const place: TodayCardRow['place'] = threadKind === 'sealed' ? { kind: 'sealed', name: '', link: `/app/${botId}?sealed=${row.threadId}` } : { kind: 'private', name: '', link: `/app/${botId}` }
    const m = decoded.get(row.id)!
    for (const c of cardsIn(m)) {
      if (c.kind !== 'ask' || !LATE_STATES.has(String(c.state)) || c.lateAnsweredAt) continue
      out.push({
        botId, threadId: row.threadId, spaceId: row.spaceId, messageId: m.id, runId: m.runId, kind: 'ask', late: true, card: c,
        since: typeof c.since === 'string' ? c.since : m.createdAt.toISOString(), expiresAt: null, parked: false, parkReason: null, place,
      })
    }
  }
  return out.sort((a, b) => String(b.since).localeCompare(String(a.since)))
}

/** Nguồn chung của hộp "Chờ bạn" và khối thẻ ở trang Hôm nay: thẻ đang mở (hạn gần nhất trước), rồi câu hỏi trả lời muộn được. */
export async function todayCards(tx: Tx, master: Buffer, p: Who): Promise<TodayCardRow[]> {
  return [...await openCards(tx, master, p), ...await lateAsks(tx, master, p)]
}

/** Số dòng của `todayCards` cho huy hiệu: thẻ mở đếm thẳng trong DB, chỉ câu hỏi đã đóng mới phải giải mã. */
export async function countTodayCards(tx: Tx, master: Buffer, p: Who): Promise<number> {
  const [r] = await tx.select({ n: count() }).from(waitingCard)
    .innerJoin(message, eq(message.id, waitingCard.messageId))
    .innerJoin(thread, eq(thread.id, waitingCard.threadId))
    .innerJoin(bot, eq(bot.id, waitingCard.botId))
    .where(openWhere(p))
  return (r?.n ?? 0) + (await lateAsks(tx, master, p)).length
}

/**
 * Tin thuộc thread riêng của chính userId (chủ bot đọc được thread riêng của người khác nhưng không được ghi).
 * `sealed`: nơi gọi gửi được câu trả lời vào đúng cuộc mật; không khai thì tin mật coi như không có, để câu hỏi không rơi sang chat thường.
 */
async function ownMessage(tx: Tx, userId: string, messageId: string, sealed = false): Promise<{ threadId: string; botId: string } | null> {
  const [own] = await tx.select({ threadId: thread.id, botId: thread.botId }).from(message)
    .innerJoin(thread, eq(thread.id, message.threadId)).innerJoin(bot, eq(bot.id, thread.botId))
    .where(and(eq(message.id, messageId), ownThread(userId, sealed)))
  return own?.botId ? { threadId: own.threadId, botId: own.botId } : null
}

/** Sửa thẻ `cardId` của tin (nếu `pick` chọn) rồi ghi lại và phát sự kiện. Trả thẻ gốc, hoặc null nếu không có thẻ hợp lệ. */
async function rewriteCard(tx: Tx, master: Buffer, messageId: string, cardId: string, edit: (c: Record<string, unknown>) => Record<string, unknown> | null): Promise<{ hit: Record<string, unknown>; threadId: string } | null> {
  const m = await readMessage(tx, master, messageId)
  if (!m) return null
  let hit: Record<string, unknown> | null = null
  const blocks: MessageBlock[] = m.blocks.map((b) => {
    if (b.type !== 'card' || b.card.id !== cardId) return b
    const next = edit(b.card)
    if (!next) return b
    hit = b.card
    return { type: 'card', card: next }
  })
  if (!hit) return null
  const { threadId, ...updated } = await updateMessageBlocks(tx, master, { messageId, blocks })
  await appendEvent(tx, master, { threadId, event: { type: 'thread.message.updated', message: updated } })
  return { hit, threadId }
}

/** Đánh dấu câu hỏi đã thôi chờ là đã được trả lời muộn. Null nếu tin không thấy (RLS) hoặc thẻ không phải câu hỏi đã thôi chờ. */
export async function markLateAnswered(tx: Tx, master: Buffer, p: { userId: string; messageId: string; cardId: string; at: Date; sealed?: boolean }): Promise<{ question: string; since: string | null; botId: string; threadId: string } | null> {
  const own = await ownMessage(tx, p.userId, p.messageId, p.sealed)
  if (!own) return null
  const r = await rewriteCard(tx, master, p.messageId, p.cardId, (c) =>
    c.kind !== 'ask' || !LATE_STATES.has(String(c.state)) || c.lateAnsweredAt ? null : { ...c, lateAnsweredAt: p.at.toISOString() })
  if (!r) return null
  return { question: String(r.hit.question ?? ''), since: typeof r.hit.since === 'string' ? r.hit.since : null, botId: own.botId, threadId: r.threadId }
}

/** Gỡ dấu trả lời muộn (gửi câu trả lời thất bại): thẻ hiện lại trong todayCards. False nếu không có dấu để gỡ. */
export async function unmarkLateAnswered(tx: Tx, master: Buffer, p: { userId: string; messageId: string; cardId: string; sealed?: boolean }): Promise<boolean> {
  if (!(await ownMessage(tx, p.userId, p.messageId, p.sealed))) return false
  const r = await rewriteCard(tx, master, p.messageId, p.cardId, (c) => {
    if (c.kind !== 'ask' || !c.lateAnsweredAt) return null
    const { lateAnsweredAt: _drop, ...rest } = c
    return rest
  })
  return !!r
}

/** Trường thẻ người nhận thêm được xem: nội dung cần để quyết, không có gì dẫn về cuộc chat. */
const SHARED_FIELDS = ['kind', 'id', 'botId', 'tool', 'summary', 'reason', 'guard', 'state', 'since', 'request']

export interface SharedCardRow { botId: string; botName: string; messageId: string; card: Record<string, unknown>; since: string; expiresAt: string; parked: boolean; parkReason: 'approval' | null; role: 'named' | 'delegate'; forName: string | null }

/**
 * Thẻ mở mà người này được nhận (assignee hay người nhận thêm) nhưng không đọc được tin. `tx` chạy dưới RLS của họ và chỉ lấy
 * dòng thẻ; `sys` đọc đúng tin đó và chỉ trả khối thẻ duyệt tool. `seen`: tin đã có trong `todayCards`.
 */
export async function sharedCards(tx: Tx, sys: Tx, master: Buffer, p: Who & { seen: ReadonlySet<string> }): Promise<SharedCardRow[]> {
  const mine = await tx.select({ c: waitingCard, reason: waitingCardRecipient.reason, forUserId: waitingCardRecipient.forUserId }).from(waitingCard)
    .leftJoin(waitingCardRecipient, and(eq(waitingCardRecipient.messageId, waitingCard.messageId), eq(waitingCardRecipient.userId, p.userId)))
    .where(and(isNull(waitingCard.closedAt), gt(waitingCard.expiresAt, p.now), eq(waitingCard.kind, 'tool-approval'), or(eq(waitingCard.assigneeUserId, p.userId), isNotNull(waitingCardRecipient.userId))))
    .orderBy(asc(waitingCard.expiresAt))
  const out: SharedCardRow[] = []
  for (const { c, reason, forUserId } of mine.filter((r) => !p.seen.has(r.c.messageId))) {
    const [r] = await sys.select({ botName: bot.name, parkedSince: run.parkedSince, parkReason: run.parkReason }).from(waitingCard)
      .innerJoin(thread, eq(thread.id, waitingCard.threadId)).innerJoin(bot, eq(bot.id, waitingCard.botId)).leftJoin(run, eq(run.id, waitingCard.runId))
      .where(and(eq(waitingCard.messageId, c.messageId), ne(thread.kind, 'test'), ne(thread.kind, 'sealed'), liveBot))
    const m = r && await readMessage(sys, master, c.messageId)
    const card = m && cardsIn(m).find((x) => x.state === 'waiting' && x.kind === 'tool-approval')
    if (!r || !card) continue
    const [by] = forUserId ? await sys.select({ name: user.name }).from(user).where(eq(user.id, forUserId)) : []
    out.push({
      botId: c.botId, botName: r.botName, messageId: c.messageId, card: Object.fromEntries(SHARED_FIELDS.filter((k) => k in card).map((k) => [k, card[k]])),
      since: m!.createdAt.toISOString(), expiresAt: c.expiresAt.toISOString(), parked: r.parkedSince !== null && r.parkReason !== 'model_outage', parkReason: r.parkedSince === null || r.parkReason === 'model_outage' ? null : 'approval',
      role: reason === 'delegate' ? 'delegate' : 'named', forName: reason === 'delegate' ? by?.name ?? '' : null,
    })
  }
  return out
}
