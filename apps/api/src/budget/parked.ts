// GĐ 3 đợt 3: việc đang chờ ngân sách hay chờ model: huỷ, thử lại, và ai nâng được trần đang chặn.
import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { schema, withTenant, type Tenant } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { fromRuntime } from '../approvals.ts'
import { RuntimeError } from '../runtime-client.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: string }

/** Ai thấy thẻ (đọc được tin, hay là người nhận) thì bấm được. Không thấy thì coi như không có việc này. */
async function requireVisible(ctx: Ctx, runId: string) {
  const w = schema.waitingCard
  const cards: Array<{ id: string; assignee: string | null; spaceId: string }> = await ctx.deps.systemDb.select({ id: w.messageId, assignee: w.assigneeUserId, spaceId: w.spaceId }).from(w)
    .where(and(eq(w.orgId, ctx.orgId), eq(w.runId, runId), eq(w.kind, 'budget_stop')))
  // Dòng trạng thái "AI gián đoạn" không phải thẻ chờ người: tin của nó nằm ở lượt.
  const [outage] = await ctx.deps.systemDb.select({ id: schema.run.outageCardId, spaceId: schema.run.spaceId }).from(schema.run).where(and(eq(schema.run.orgId, ctx.orgId), eq(schema.run.id, runId)))
  if (outage?.id) cards.push({ id: outage.id, assignee: null, spaceId: outage.spaceId })
  const [member] = cards.length ? await ctx.deps.systemDb.select({ id: schema.spaceMember.userId }).from(schema.spaceMember)
    .where(and(eq(schema.spaceMember.spaceId, cards[0]!.spaceId), eq(schema.spaceMember.userId, ctx.user.id))) : []
  const visible = !!member && (cards.some((c) => c.assignee === ctx.user.id)
    || (await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ id: schema.message.id }).from(schema.message).where(inArray(schema.message.id, cards.map((c) => c.id))))).length > 0)
  if (!visible) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy việc này' })
}

async function toRuntime(ctx: Ctx, path: string, body: Record<string, unknown>) {
  await ctx.deps.runtime.internal(path, body).catch((e: unknown) => {
    if (e instanceof RuntimeError && e.status === 409) throw new ORPCError('CONFLICT', { message: e.message })
    return fromRuntime(e)
  })
  return { ok: true as const }
}

export async function cancelParkedRun(ctx: Ctx, runId: string) {
  await requireVisible(ctx, runId)
  return toRuntime(ctx, 'budget/cancel', { runId, userId: ctx.user.id })
}

export async function retryParkedRun(ctx: Ctx, runId: string) {
  await requireVisible(ctx, runId)
  return toRuntime(ctx, 'budget/retry', { runId })
}

/** Đúng luật của `budget.set` (quản trị công ty) và `bots.setBudget` (thêm chủ bot cho trần bot). */
export async function canRaiseFor(ctx: Ctx, cards: Array<{ kind: string; card: Record<string, unknown> }>): Promise<(c: { kind: string; card: Record<string, unknown> }) => boolean> {
  const admin = ctx.role !== 'member'
  const botIds = cards.flatMap((c) => (c.kind === 'budget_stop' && c.card.scope === 'bot' && typeof c.card.scopeId === 'string' ? [c.card.scopeId] : []))
  const owned = new Set(botIds.length ? (await ctx.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot)
    .where(and(eq(schema.bot.orgId, ctx.orgId), inArray(schema.bot.id, botIds), eq(schema.bot.ownerId, ctx.user.id)))).map((b) => b.id) : [])
  return (c) => c.kind === 'budget_stop' && (admin || (c.card.scope === 'bot' && owned.has(String(c.card.scopeId))))
}
