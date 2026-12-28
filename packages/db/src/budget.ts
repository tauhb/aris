// packages/db/src/budget.ts
import { and, eq, gt, isNull, like, lt, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { notificationPolicyOf, resolveNotifications } from './notifications.ts'
import { billingOf } from './pricing.ts'
import { bot, budget, budgetHold, department, memberDepartment, notification, spendMonth } from './schema/app.ts'
import { organization, user } from './schema/auth.ts'
import { limitOf, monthOf } from './spend.ts'
import type { Tx } from './tenant.ts'

export type Scope = 'org' | 'department' | 'user' | 'bot'
export type BudgetVerdict = { ok: true }
  | { ok: false; reason: 'exceeded'; scope: Scope; scopeId: string; spentUsd: number; limitUsd: number; resetsAt: string; name: string }
export const BUDGET_MARK = { exceeded: 'ARIS_BUDGET_EXCEEDED' } as const
/** NC21b: lượt chạy dừng vì chạm trần lượt model (run.max_model_calls). */
export const TURN_LIMIT_MARK = 'ARIS_TURN_LIMIT'

const resetOf = (month: string) => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, '0')}-01` }

async function targetsOf(db: Db | Tx, orgId: string, botId?: string | null, userId?: string | null) {
  const depts = userId ? (await db.select({ id: memberDepartment.departmentId }).from(memberDepartment).where(and(eq(memberDepartment.orgId, orgId), eq(memberDepartment.userId, userId)))).map((d) => d.id) : []
  return [...(botId ? [{ scope: 'bot' as const, scopeId: botId }] : []), ...(userId ? [{ scope: 'user' as const, scopeId: userId }] : []), ...depts.map((d) => ({ scope: 'department' as const, scopeId: d })), { scope: 'org' as const, scopeId: orgId }]
}

async function displayName(db: Db | Tx, scope: Scope, id: string): Promise<string> {
  if (scope === 'org') return 'Công ty'
  if (scope === 'department') return `Phòng ${(await db.select({ n: department.name }).from(department).where(eq(department.id, id)))[0]?.n ?? ''}`.trim()
  if (scope === 'bot') return `Bot ${(await db.select({ n: bot.name }).from(bot).where(eq(bot.id, id)))[0]?.n ?? ''}`.trim()
  return (await db.select({ n: user.name }).from(user).where(eq(user.id, id)))[0]?.n ?? ''
}

async function spentOf(db: Db | Tx, orgId: string, month: string, scope: Scope, scopeId: string) {
  const [s] = await db.select({ usd: spendMonth.usd }).from(spendMonth).where(and(eq(spendMonth.orgId, orgId), eq(spendMonth.month, month), eq(spendMonth.scope, scope), eq(spendMonth.scopeId, scopeId)))
  return Number(s?.usd ?? 0)
}

export type BudgetExceeded = Extract<BudgetVerdict, { ok: false }>
/** So tiền theo phần triệu đô, khỏi lệch số thực. */
const micro = (usd: number) => Math.round(usd * 1e6)

async function heldOf(db: Db | Tx, orgId: string, scope: Scope, scopeId: string, now: Date) {
  const [s] = await db.select({ usd: sql<string>`coalesce(sum(${budgetHold.usd}), 0)` }).from(budgetHold)
    .where(and(eq(budgetHold.orgId, orgId), eq(budgetHold.scope, scope), eq(budgetHold.scopeId, scopeId), gt(budgetHold.expiresAt, now)))
  return Number(s?.usd ?? 0)
}

/**
 * Các trần áp lên lời gọi và trần đầu tiên (hẹp tới rộng) không còn chỗ. `needUsd` 0: chặn khi đã tiêu + đang giữ chạm trần;
 * lớn hơn 0: chặn khi cộng thêm thì vượt (bằng trần vẫn đi).
 */
export async function budgetState(db: Db | Tx, p: { orgId: string; botId?: string | null; userId?: string | null; needUsd?: number; now?: Date }) {
  const limited: Array<{ scope: Scope; scopeId: string; limit: number }> = []
  for (const t of await targetsOf(db, p.orgId, p.botId, p.userId)) { const l = await limitOf(db, p.orgId, t); if (l != null) limited.push({ ...t, limit: l }) }
  if (!limited.length) return { limited, blocked: null }
  const now = p.now ?? new Date(), need = p.needUsd ?? 0
  const { timezone } = await notificationPolicyOf(db, p.orgId)
  const month = monthOf(now, timezone)
  for (const l of limited) {
    const spent = await spentOf(db, p.orgId, month, l.scope, l.scopeId)
    const held = await heldOf(db, p.orgId, l.scope, l.scopeId, now)
    const used = micro(spent) + micro(held)
    if (used >= micro(l.limit) || used + micro(need) > micro(l.limit)) {
      return { limited, blocked: { ok: false as const, reason: 'exceeded' as const, scope: l.scope, scopeId: l.scopeId, spentUsd: spent, heldUsd: held, needUsd: need, limitUsd: l.limit, resetsAt: resetOf(month), name: await displayName(db, l.scope, l.scopeId) } }
    }
  }
  return { limited, blocked: null }
}

/**
 * Kiểm trước một lời gọi model: hẹp tới rộng, chặn khi đã tiêu cộng đang giữ chạm trần (hay `needUsd` không còn chỗ). Không cache.
 * Đổi theo anh 25/11/2026: model / giọng chưa có giá không bao giờ bị chặn (ghi sổ priced=false, không tính vào trần, nhắc admin thêm giá).
 */
export async function checkBudget(db: Db | Tx, p: { orgId: string; botId?: string | null; userId?: string | null; model: string; billing?: 'metered' | 'plan'; needUsd?: number; now?: Date }): Promise<BudgetVerdict> {
  if (p.billing === 'plan') return { ok: true }
  // Không ai nói billing: xem khoá của model, khoá gói thì không bao giờ chặn.
  if (p.billing === undefined && (await billingOf(db, p.orgId, p.model)) === 'plan') return { ok: true }
  const { blocked } = await budgetState(db, p)
  if (!blocked) return { ok: true }
  const { heldUsd: _held, needUsd: _need, ...verdict } = blocked
  return verdict
}

/** Các trần áp lên một người (và bot của họ), hẹp tới rộng, kèm tỉ lệ đã dùng. */
export async function limitsFor(db: Db | Tx, p: { orgId: string; userId: string; botIds?: string[]; now?: Date }) {
  const { timezone } = await notificationPolicyOf(db, p.orgId)
  const month = monthOf(p.now ?? new Date(), timezone)
  const base = await targetsOf(db, p.orgId, null, p.userId)
  const targets = [...(p.botIds ?? []).map((b) => ({ scope: 'bot' as const, scopeId: b })), ...base]
  const out: Array<{ scope: Scope; scopeId: string; name: string; spentUsd: number; limitUsd: number; share: number; kind?: 'own' | 'default' }> = []
  for (const t of targets) {
    const limit = await limitOf(db, p.orgId, t)
    if (limit == null) continue
    const spent = await spentOf(db, p.orgId, month, t.scope, t.scopeId)
    let kind: 'own' | 'default' | undefined
    if (t.scope === 'user') kind = (await db.select({ id: budget.id }).from(budget).where(and(eq(budget.orgId, p.orgId), eq(budget.scope, 'user'), eq(budget.scopeId, t.scopeId)))).length ? 'own' : 'default'
    out.push({ ...t, name: await displayName(db, t.scope, t.scopeId), spentUsd: spent, limitUsd: limit, share: Math.floor((spent / limit) * 100 + 1e-9) / 100, ...(kind ? { kind } : {}) })
  }
  return out
}

/** Đặt, đổi hoặc xoá trần; nâng trần thì tắt cờ đã báo và resolve thông báo của tháng hiện tại. */
export async function setBudget(db: Db | Tx, p: { orgId: string; scope: Scope | 'user_default'; scopeId?: string | null; monthlyUsd: number | null; unlimited?: boolean; by: string; now?: Date }): Promise<void> {
  // Kiểm hợp lệ trước khi đụng vào dữ liệu: đầu vào sai không được làm mất trần cũ.
  // Lưu 6 số lẻ: số làm tròn về 0 (hay Infinity) không được thành trần 0 chặn mọi lượt.
  if (p.monthlyUsd != null && !(Number.isFinite(p.monthlyUsd) && Number(p.monthlyUsd.toFixed(6)) > 0)) throw new Error('Trần phải lớn hơn 0')
  if (p.unlimited && p.scope !== 'user') throw new Error('Chỉ trần của từng người mới đặt không giới hạn được')
  // Luôn chạy trong giao dịch (Db mở giao dịch mới; Tx tạo savepoint) để xoá + chèn + đánh giá lại là một khối.
  await db.transaction((tx) => setBudgetIn(tx as unknown as Tx, p))
}

async function setBudgetIn(db: Tx, p: { orgId: string; scope: Scope | 'user_default'; scopeId?: string | null; monthlyUsd: number | null; unlimited?: boolean; by: string; now?: Date }): Promise<void> {
  const scopeId = p.scope === 'org' || p.scope === 'user_default' ? null : (p.scopeId ?? null)
  const where = and(eq(budget.orgId, p.orgId), eq(budget.scope, p.scope), scopeId === null ? isNull(budget.scopeId) : eq(budget.scopeId, scopeId))
  await db.delete(budget).where(where)
  if (p.unlimited || p.monthlyUsd != null) {
    await db.insert(budget).values({ orgId: p.orgId, scope: p.scope, scopeId, monthlyUsd: p.unlimited ? null : p.monthlyUsd!.toFixed(6), unlimited: !!p.unlimited, updatedBy: p.by, updatedAt: p.now ?? new Date() })
  }
  const { timezone } = await notificationPolicyOf(db, p.orgId)
  const month = monthOf(p.now ?? new Date(), timezone)
  // Trần vừa đổi: đóng báo "có việc đang chờ ngân sách" của mục này, kể cả khi mục chưa ghi sổ đồng nào.
  const blockedScope = p.scope === 'user_default' ? 'user:%' : `${p.scope}:${scopeId ?? p.orgId}`
  const waiting = await db.select({ key: notification.dedupeKey }).from(notification)
    .where(and(eq(notification.orgId, p.orgId), isNull(notification.resolvedAt), like(notification.dedupeKey, `budget:${blockedScope}:${month}:blocked`)))
  for (const key of new Set(waiting.map((w) => w.key))) await resolveNotifications(db, { orgId: p.orgId, dedupeKeyPrefix: key })
  // Mục bị ảnh hưởng: mục đó; mức chung thì mọi người.
  const affected = p.scope === 'user_default'
    ? await db.select().from(spendMonth).where(and(eq(spendMonth.orgId, p.orgId), eq(spendMonth.month, month), eq(spendMonth.scope, 'user')))
    : await db.select().from(spendMonth).where(and(eq(spendMonth.orgId, p.orgId), eq(spendMonth.month, month), eq(spendMonth.scope, p.scope), eq(spendMonth.scopeId, scopeId ?? p.orgId)))
  for (const s of affected) {
    const limit = await limitOf(db, p.orgId, { scope: s.scope, scopeId: s.scopeId })
    const used = Number(s.usd)
    const under100 = limit == null || used < limit, under80 = limit == null || used < 0.8 * limit
    if ((s.warned100 && under100) || (s.warned80 && under80)) {
      await db.update(spendMonth).set({ warned100: s.warned100 && !under100, warned80: s.warned80 && !under80 })
        .where(and(eq(spendMonth.orgId, p.orgId), eq(spendMonth.month, month), eq(spendMonth.scope, s.scope), eq(spendMonth.scopeId, s.scopeId)))
      if (under100) await resolveNotifications(db, { orgId: p.orgId, dedupeKeyPrefix: `budget:${s.scope}:${s.scopeId}:${month}:100` })
      if (under80) await resolveNotifications(db, { orgId: p.orgId, dedupeKeyPrefix: `budget:${s.scope}:${s.scopeId}:${month}:80` })
    }
  }
}

/**
 * Lượt dọn hằng ngày (spec 7, 10): với mỗi công ty, resolve mọi thông báo ngân sách (80%, 100%, chưa có giá) của tháng trước tháng hiện tại (tháng theo múi giờ công ty),
 * và xoá spend_month của bot đã bị xoá (xoá mềm: deleted_at có giá trị, hoặc không còn dòng) khi tháng đó đã qua. Trả số thông báo đã resolve.
 */
export async function closeBudgetMonths(db: Db, now = new Date()): Promise<number> {
  let resolved = 0
  for (const { id } of await db.select({ id: organization.id }).from(organization)) {
    const { timezone } = await notificationPolicyOf(db, id)
    const month = monthOf(now, timezone)
    const old = await db.select({ key: notification.dedupeKey }).from(notification)
      .where(and(eq(notification.orgId, id), isNull(notification.resolvedAt), sql`${notification.dedupeKey} ~ '^budget:.*:[0-9]{4}-[0-9]{2}:(80|100|blocked)$'`,
        sql`substring(${notification.dedupeKey} from ':([0-9]{4}-[0-9]{2}):(?:80|100|blocked)$') < ${month}`))
    // Lời nhắc "chưa có giá" (budget:unpriced:<model>:<YYYY-MM>) của tháng đã qua: tháng mới dùng lại sẽ nhắc lại.
    old.push(...await db.select({ key: notification.dedupeKey }).from(notification)
      .where(and(eq(notification.orgId, id), isNull(notification.resolvedAt), sql`${notification.dedupeKey} ~ '^budget:unpriced:.+:[0-9]{4}-[0-9]{2}$'`,
        sql`substring(${notification.dedupeKey} from ':([0-9]{4}-[0-9]{2})$') < ${month}`)))
    for (const key of new Set(old.map((o) => o.key))) resolved += await resolveNotifications(db, { orgId: id, dedupeKeyPrefix: key, now })
    await db.delete(spendMonth).where(and(eq(spendMonth.orgId, id), eq(spendMonth.scope, 'bot'), lt(spendMonth.month, month),
      sql`not exists (select 1 from ${bot} where ${bot.id} = ${spendMonth.scopeId} and ${bot.deletedAt} is null)`))
  }
  return resolved
}
