// GĐ 1 §9: hộp "Chờ bạn". Thẻ bot và câu hỏi trả lời muộn cùng nguồn với trang Hôm nay (`todayCards`); thêm thẻ duyệt workflow.
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { countOpenApprovalsFor, countTodayCards, openApprovalsFor, readMessage, schema, sharedCards, todayCards, withTenant, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'
import { canRaiseFor } from './budget/parked.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: string }

/** Thẻ của cuộc chat người này không đọc được (được nêu tên, duyệt thay): chỉ nội dung thẻ. */
const shared = (c: Ctx, tx: Tx, now: Date, seen: ReadonlySet<string>) =>
  c.deps.systemDb.transaction((sys) => sharedCards(tx, sys, c.deps.env.masterKey, { userId: c.user.id, now, seen }))

async function cardsOf(c: Ctx, tx: Tx, now: Date) {
  const rows = await todayCards(tx, c.deps.env.masterKey, { userId: c.user.id, now })
  const extra = (await shared(c, tx, now, new Set(rows.map((r) => r.messageId)))).map((r) => ({ ...r, kind: 'tool-approval', threadId: '', runId: null, late: false, place: { kind: 'private' as const, name: '', link: null } }))
  if (!rows.length) return extra
  const bots = await tx.select({ id: schema.bot.id, name: schema.bot.name }).from(schema.bot)
    .where(and(inArray(schema.bot.id, [...new Set(rows.map((r) => r.botId))]), isNull(schema.bot.archivedAt), isNull(schema.bot.deletedAt)))
  const name = new Map(bots.map((b) => [b.id, b.name]))
  return [...rows.flatMap(({ spaceId: _space, ...r }) => (name.has(r.botId) ? [{ ...r, botName: name.get(r.botId)!, role: 'assignee' as const, forName: null }] : [])), ...extra]
}

/** Tên người đã xử lý thẻ. Người gọi phải đọc được tin (RLS) thì mới có tên. */
async function handledBy(c: Ctx, tx: Tx, messageId: string): Promise<string | null> {
  let msg = await readMessage(tx, c.deps.env.masterKey, messageId)
  // Người được nhận thẻ mà không đọc được cuộc chat: vẫn cho biết ai đã xử lý (chỉ tên).
  if (!msg && (await tx.select({ id: schema.waitingCard.messageId }).from(schema.waitingCard).where(eq(schema.waitingCard.messageId, messageId))).length) {
    msg = await c.deps.systemDb.transaction((sys) => readMessage(sys, c.deps.env.masterKey, messageId))
  }
  const card = msg?.blocks.flatMap((b) => (b.type === 'card' ? [b.card] : []))[0]
  if (!card || card.state === 'waiting') return null
  const d = schema.approvalDecision
  const [dec] = await c.deps.systemDb.select({ by: d.decidedBy }).from(d).where(and(eq(d.cardMessageId, messageId), isNotNull(d.decidedBy)))
  const who = dec?.by ?? card.answeredBy ?? card.decidedBy
  if (typeof who !== 'string') return null
  const [u] = await c.deps.systemDb.select({ name: schema.user.name }).from(schema.user).where(eq(schema.user.id, who))
  // Thẻ `app-public` ghi sẵn tên người quyết, không ghi mã.
  return u?.name ?? (card.kind === 'app-public' ? who : null)
}

export async function waitingList(c: Ctx, i: { card?: string }) {
  const now = new Date()
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const found = await cardsOf(c, tx, now)
    const canRaise = await canRaiseFor(c, found)
    const cards = found.map((x) => ({ ...x, canRaise: canRaise(x) }))
    const workflows = (await openApprovalsFor(tx, c.deps.env.masterKey, { orgId: c.orgId, userId: c.user.id })).filter((a) => a.decision !== null || new Date(a.expiresAt) > now)
    const focus = i.card && !cards.some((x) => x.messageId === i.card) ? { by: await handledBy(c, tx, i.card) } : null
    return { cards, workflows, focus }
  })
}

export async function waitingCount(c: Ctx) {
  return withTenant(c.deps.appDb, c.tenant, async (tx) => {
    const now = new Date()
    const own = await todayCards(tx, c.deps.env.masterKey, { userId: c.user.id, now })
    return { count: await countTodayCards(tx, c.deps.env.masterKey, { userId: c.user.id, now })
      + (await shared(c, tx, now, new Set(own.map((r) => r.messageId)))).length + await countOpenApprovalsFor(tx, { orgId: c.orgId, userId: c.user.id }) }
  })
}
