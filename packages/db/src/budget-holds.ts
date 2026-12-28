// packages/db/src/budget-holds.ts
/** Giữ chỗ ngân sách quanh một lời gọi model, để hai lời gọi cùng lúc không cùng lọt qua trần (GĐ 3 đợt 3). */
import { and, eq, isNull, lte } from 'drizzle-orm'
import { budgetState, type BudgetExceeded } from './budget.ts'
import type { Db } from './client.ts'
import { notificationPolicyOf } from './notifications.ts'
import { billingOf, costOf, priceFor, type PriceRow } from './pricing.ts'
import { budgetHold } from './schema/app.ts'
import { lockOrgSpend, monthOf } from './spend.ts'
import type { Tx } from './tenant.ts'

export const HOLD_TTL_MS = 15 * 60_000
export interface CallEstimate { inputTokens: number; outputTokens: number }
export type Reserved =
  /** held false: không trần, chưa có giá, hoặc gói. */
  | { ok: true; held: boolean }
  | (BudgetExceeded & { heldUsd: number; needUsd: number })

/** Chưa biết token vào có ghi cache hay không: lấy giá cao hơn. */
function estimateUsd(e: CallEstimate, price: PriceRow): number {
  const cost = (inputTokens: number, cacheWriteTokens: number) => costOf({ kind: 'chat', billing: 'metered', inputTokens, outputTokens: e.outputTokens, cacheReadTokens: 0, cacheWriteTokens }, price).usd
  return Math.max(cost(e.inputTokens, 0), cost(0, e.inputTokens))
}

export async function reserveBudget(db: Db, p: { callId: string; orgId: string; botId: string | null; userId: string | null; runId: string | null; model: string; billing?: 'metered' | 'plan'; estimate: CallEstimate; now?: Date }): Promise<Reserved> {
  if ((p.billing ?? (await billingOf(db, p.orgId, p.model))) === 'plan') return { ok: true, held: false }
  const price = await priceFor(db, p.orgId, p.model)
  // Chưa có giá: không giữ, nhưng trần đã chạm thì vẫn chặn như mọi model.
  const needUsd = price ? Math.ceil(estimateUsd(p.estimate, price) * 1e6) / 1e6 : 0
  const now = p.now ?? new Date()
  return db.transaction(async (tx) => {
    // Cùng khoá với ghi sổ: đọc đã tiêu, đang giữ và ghi dòng giữ là một bước.
    await lockOrgSpend(tx, p.orgId)
    const state = await budgetState(tx, { ...p, needUsd, now })
    if (state.blocked) return state.blocked
    if (!state.limited.length || needUsd <= 0) return { ok: true as const, held: false }
    const month = monthOf(now, (await notificationPolicyOf(tx, p.orgId)).timezone)
    // Trùng callId: khoá chính ném lỗi, giao dịch quay lại, dòng cũ nguyên.
    await tx.insert(budgetHold).values(state.limited.map((t) => ({ callId: p.callId, orgId: p.orgId, scope: t.scope, scopeId: t.scopeId, runId: p.runId, month, usd: needUsd.toFixed(6), expiresAt: new Date(now.getTime() + HOLD_TTL_MS) })))
    return { ok: true as const, held: true }
  })
}

/** Trả chỗ của một lời gọi. `runId` có thì phải khớp: runner không trả chỗ của lượt khác. */
export async function releaseHold(db: Db | Tx, p: { callId: string; orgId: string; runId?: string | null }): Promise<void> {
  await db.delete(budgetHold).where(and(eq(budgetHold.callId, p.callId), eq(budgetHold.orgId, p.orgId),
    p.runId === undefined ? undefined : p.runId === null ? isNull(budgetHold.runId) : eq(budgetHold.runId, p.runId)))
}

export async function pruneHolds(db: Db, now: Date): Promise<number> {
  return (await db.delete(budgetHold).where(lte(budgetHold.expiresAt, now)).returning({ callId: budgetHold.callId })).length
}
