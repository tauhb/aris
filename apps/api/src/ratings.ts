// RPC đánh giá câu trả lời của bot (NC20): chấm trên web, thống kê, danh sách, Cần xem, điền sẵn câu thử.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { clearReview, listRatings, notificationPolicyOf, ratingPrefill, ratingSummary, ratingsForViewer, schema, setRating, type Tx } from '@aris/db'
import type { RatingFilter } from '@aris/contracts'
import { botFor, rpcFail, type VCtx } from './bot-version-common.ts'

type Rate = { messageId: string; value: 1 | -1 | null; comment?: string }

/** Chỉ tin của luồng này; thread test, api và trò chuyện mật không chấm được. Ghi qua withTenant: RLS ép user_id là người gọi. */
export async function rateInThread(context: VCtx, tx: Tx, thread: { id: string; kind: string }, input: Rate) {
  if (thread.kind === 'test' || thread.kind === 'api' || thread.kind === 'sealed') throw new ORPCError('BAD_REQUEST', { message: 'Không đánh giá tin trong luồng thử, API hoặc trò chuyện mật' })
  const [m] = await tx.select({ id: schema.message.id }).from(schema.message).where(and(eq(schema.message.threadId, thread.id), eq(schema.message.id, input.messageId)))
  if (!m) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy tin nhắn' })
  const rating = await setRating(tx as never, context.deps.env.masterKey, {
    target: { messageId: m.id }, rater: `user:${context.user.id}`, userId: context.user.id, value: input.value, comment: input.comment, surface: 'web',
  }).catch(rpcFail)
  return { rating }
}

/** Gắn `rating` của người xem vào các tin bot của trang history. */
export async function withMyRatings<M extends { id: string; role: string }>(context: VCtx, tx: Tx, spaceId: string, messages: M[]) {
  const map = await ratingsForViewer(tx as never, context.deps.env.masterKey, { spaceId, messageIds: messages.filter((m) => m.role === 'bot').map((m) => m.id), rater: `user:${context.user.id}` })
  return messages.map((m) => ({ ...m, rating: map.get(m.id) ?? null }))
}

/** Con trỏ `<thời điểm>|<id>`: thời điểm phải đúng dạng timestamptz của Postgres hoặc ISO, vì db ép ::timestamptz (sai thì 500). */
const CURSOR = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?|Z)\|[^|]+$/
export function checkCursor(cursor: string | null | undefined): string | null {
  if (!cursor) return null
  if (!CURSOR.test(cursor) || Number.isNaN(Date.parse(cursor.slice(0, cursor.indexOf('|')).replace(' ', 'T')))) throw new ORPCError('BAD_REQUEST', { message: 'Con trỏ không hợp lệ' })
  return cursor
}

async function controlled(context: VCtx, botId: string, write = false) {
  const a = await botFor(context, botId, { write })
  if (!a.control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space' })
  return a.bot
}

export async function ratingsSummary(context: VCtx, input: { botId: string; days: 7 | 30 | 90 }) {
  const bot = await controlled(context, input.botId)
  const { timezone: tz } = await notificationPolicyOf(context.deps.systemDb, bot.orgId)
  return ratingSummary(context.deps.systemDb, { orgId: bot.orgId, botIds: [bot.id], days: input.days, tz })
}

export async function ratingsList(context: VCtx, input: { botId: string; filter: typeof RatingFilter._output; cursor?: string | null }) {
  const bot = await controlled(context, input.botId)
  // botId của bộ lọc không được mở rộng sang bot khác: ép về bot đang xem.
  return listRatings(context.deps.systemDb, context.deps.env.masterKey, { orgId: bot.orgId, botIds: [bot.id], filter: { ...input.filter, botId: bot.id }, cursor: checkCursor(input.cursor) })
}

export async function ratingsClear(context: VCtx, input: { botId: string }) {
  const bot = await controlled(context, input.botId, true)
  await clearReview(context.deps.systemDb, bot.id)
  return { ok: true as const }
}

export async function ratingsPrefill(context: VCtx, input: { botId: string; ratingId: string }) {
  const bot = await controlled(context, input.botId, true)
  const r = await ratingPrefill(context.deps.systemDb, context.deps.env.masterKey, input.ratingId, bot.id).catch(rpcFail)
  return { message: r.message, rubric: r.rubric, testCaseId: r.testCaseId }
}
