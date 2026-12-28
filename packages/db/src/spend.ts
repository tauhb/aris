// packages/db/src/spend.ts
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm'
import { formatMoney, normalizeModel } from '@aris/contracts'
import type { Db } from './client.ts'
import { notificationPolicyOf, notifyIn, resolveNotifications } from './notifications.ts'
import { billingOf, costOf, priceFor } from './pricing.ts'
import { bot, budget, budgetHold, department, memberDepartment, notification, orgPolicy, spendMonth, usageRecord } from './schema/app.ts'
import { member, user } from './schema/auth.ts'
import type { Tx } from './tenant.ts'
import { usagePerson } from './usage-person.ts'

export interface SpendRow {
  orgId: string; spaceId: string; botId: string; runId?: string | null; kind: string; model: string; billing?: 'metered' | 'plan'
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number
  units?: number; unit?: 'char' | 'second'; userId?: string | null; estimated?: boolean; at?: Date
  /** Lời gọi đã giữ chỗ: ghi tiền thật và trả chỗ trong cùng một khoá. */
  callId?: string
}

export const monthOf = (at: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(at).slice(0, 7)
const nextMonthLabel = (month: string) => { const [y, m] = month.split('-').map(Number); return m === 12 ? `1/1/${y! + 1}` : `1/${m! + 1}` }

export async function adminIdsOf(db: Db | Tx, orgId: string): Promise<string[]> {
  return (await db.select({ id: member.userId }).from(member).where(and(eq(member.organizationId, orgId), inArray(member.role, ['owner', 'admin'])))).map((r) => r.id)
}

type Target = { scope: 'org' | 'department' | 'user' | 'bot'; scopeId: string }

async function moneyPolicy(tx: Db | Tx, orgId: string) {
  const [p] = await tx.select({ currency: orgPolicy.currency, vnd: orgPolicy.vndPerUsd }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  const currency = p?.currency === 'VND' && p.vnd ? 'VND' as const : 'USD' as const
  return { currency, vndPerUsd: p?.vnd ? Number(p.vnd) : null }
}

/** Trần hiệu lực của một mục (user: riêng > mức chung; unlimited thì null). */
export async function limitOf(tx: Db | Tx, orgId: string, t: Target): Promise<number | null> {
  const rows = await tx.select().from(budget).where(and(eq(budget.orgId, orgId),
    t.scope === 'user' ? sql`(${budget.scope} = 'user' and ${budget.scopeId} = ${t.scopeId}) or ${budget.scope} = 'user_default'`
      : t.scope === 'org' ? eq(budget.scope, 'org') : and(eq(budget.scope, t.scope), eq(budget.scopeId, t.scopeId))))
  const own = rows.find((r) => r.scope === t.scope && (t.scope === 'org' || r.scopeId === t.scopeId))
  const row = own ?? rows.find((r) => r.scope === 'user_default')
  if (!row || row.unlimited || row.monthlyUsd == null) return null
  return Number(row.monthlyUsd)
}

async function nameOf(tx: Db | Tx, t: Target): Promise<string> {
  if (t.scope === 'org') return 'Công ty'
  if (t.scope === 'department') return `Phòng ${(await tx.select({ n: department.name }).from(department).where(eq(department.id, t.scopeId)))[0]?.n ?? ''}`.trim()
  if (t.scope === 'bot') return `Bot ${(await tx.select({ n: bot.name }).from(bot).where(eq(bot.id, t.scopeId)))[0]?.n ?? ''}`.trim()
  return (await tx.select({ n: user.name }).from(user).where(eq(user.id, t.scopeId)))[0]?.n ?? 'Người dùng'
}

async function recipients(tx: Db | Tx, orgId: string, t: Target): Promise<string[]> {
  const admins = await adminIdsOf(tx, orgId)
  if (t.scope === 'user') return [t.scopeId, ...admins]
  if (t.scope === 'bot') { const [b] = await tx.select({ o: bot.ownerId }).from(bot).where(eq(bot.id, t.scopeId)); return [...(b?.o ? [b.o] : []), ...admins] }
  return admins
}

async function checkThresholds(tx: Db | Tx, orgId: string, month: string, t: Target) {
  const limit = await limitOf(tx, orgId, t)
  if (limit == null) return
  const [s] = await tx.select().from(spendMonth).where(and(eq(spendMonth.orgId, orgId), eq(spendMonth.month, month), eq(spendMonth.scope, t.scope), eq(spendMonth.scopeId, t.scopeId)))
  if (!s) return
  const used = Number(s.usd)
  const level = used >= limit ? 100 : used >= 0.8 * limit ? 80 : 0
  if (!level || (level === 100 && s.warned100) || (level === 80 && (s.warned80 || s.warned100))) return
  await tx.update(spendMonth).set(level === 100 ? { warned100: true, warned80: true } : { warned80: true })
    .where(and(eq(spendMonth.orgId, orgId), eq(spendMonth.month, month), eq(spendMonth.scope, t.scope), eq(spendMonth.scopeId, t.scopeId)))
  const money = await moneyPolicy(tx, orgId)
  const name = await nameOf(tx, t)
  const mm = Number(month.slice(5))
  const users = await recipients(tx, orgId, t)
  const admins = new Set(await adminIdsOf(tx, orgId))
  const link = `/admin/budget?scope=${t.scope}&id=${t.scopeId}`
  const title = level === 100 ? `${name} đã chạm trần chi tiêu tháng ${mm}` : `${name} đã dùng 80% trần tháng ${mm}`
  const body = `Đã dùng ${formatMoney(used, money)} trên trần ${formatMoney(limit, money)}.${level === 100 ? ` Bot dừng tới ngày ${nextMonthLabel(month)} hoặc khi nâng trần.` : ''}`
  const base = { orgId, type: level === 100 ? 'budget.exceeded' : 'budget.warning', title, body, dedupeKey: `budget:${t.scope}:${t.scopeId}:${month}:${level}`, data: { scope: t.scope, scopeId: t.scopeId, month, usedUsd: used, limitUsd: limit } }
  const adminTo = users.filter((u) => admins.has(u)), others = users.filter((u) => !admins.has(u))
  if (adminTo.length) await notifyIn(tx as Tx, { ...base, userIds: adminTo, link, actions: [{ id: 'raise', label: 'Nâng trần', link }] })
  if (others.length) await notifyIn(tx as Tx, { ...base, userIds: others, link: '/app?settings=usage', actions: [{ id: 'usage', label: 'Xem Usage', link: '/app?settings=usage' }] })
}

/**
 * GĐ 3 (anh quyết 25/12/2026): có việc phải đỗ vì trần này thì báo, mỗi trần một lần mỗi tháng, kể cả khi chưa tiêu tới trần
 * (phần còn lại không đủ cho lời gọi kế tiếp). Trần đã báo "chạm trần" trong tháng thì thôi.
 */
export async function notifyBudgetBlocked(tx: Tx, p: { orgId: string; scope: Target['scope']; scopeId: string; at?: Date }): Promise<void> {
  const t: Target = { scope: p.scope, scopeId: p.scopeId }
  const { timezone } = await notificationPolicyOf(tx, p.orgId)
  const month = monthOf(p.at ?? new Date(), timezone)
  const key = `budget:${t.scope}:${t.scopeId}:${month}`
  const sent = await tx.select({ id: notification.id }).from(notification)
    .where(and(eq(notification.orgId, p.orgId), inArray(notification.dedupeKey, [`${key}:blocked`, `${key}:100`]))).limit(1)
  if (sent.length) return
  const users = await recipients(tx, p.orgId, t)
  const admins = new Set(await adminIdsOf(tx, p.orgId))
  const link = `/admin/budget?scope=${t.scope}&id=${t.scopeId}`
  const base = { orgId: p.orgId, type: 'budget.exceeded' as const, dedupeKey: `${key}:blocked`, data: { scope: t.scope, scopeId: t.scopeId, month },
    title: `${await nameOf(tx, t)}: có việc đang chờ ngân sách tháng ${Number(month.slice(5))}`,
    body: 'Phần trần còn lại không đủ cho bước tiếp theo. Việc đang chờ sẽ tự chạy tiếp khi nâng trần.' }
  const adminTo = users.filter((u) => admins.has(u)), others = users.filter((u) => !admins.has(u))
  if (adminTo.length) await notifyIn(tx, { ...base, userIds: adminTo, link, actions: [{ id: 'raise', label: 'Nâng trần', link }] })
  if (others.length) await notifyIn(tx, { ...base, userIds: others, link: '/app?settings=usage', actions: [{ id: 'usage', label: 'Xem Usage', link: '/app?settings=usage' }] })
}

/** Đường dẫn Quản trị → Bảng giá, lọc sẵn mục chưa có giá (tab giọng nói cho giọng). */
const PRICES_LINK = (voice: boolean) => `/admin/pricing?missing=1${voice ? '&tab=voice' : ''}`

/**
 * Đổi theo anh 25/11/2026: lời gọi tính theo lượt (không phải gói) mà chưa có giá thì nhắc admin/chủ công ty thêm giá.
 * Một thông báo cho mỗi (công ty, model hay loại giọng, tháng theo múi giờ công ty); đang mở thì không gửi lại.
 */
async function remindUnpriced(tx: Db | Tx, row: SpendRow, at: Date): Promise<void> {
  const name = normalizeModel(row.model)[0] || row.model
  const { timezone } = await notificationPolicyOf(tx, row.orgId)
  const month = monthOf(at, timezone)
  const dedupeKey = `budget:unpriced:${name}:${month}`
  const open = await tx.select({ id: notification.id }).from(notification)
    .where(and(eq(notification.orgId, row.orgId), eq(notification.dedupeKey, dedupeKey), isNull(notification.resolvedAt))).limit(1)
  if (open.length) return
  const admins = await adminIdsOf(tx, row.orgId)
  if (!admins.length) return
  const voice = row.unit === 'char' || row.unit === 'second'
  const mm = Number(month.slice(5))
  const link = PRICES_LINK(voice)
  await notifyIn(tx as Tx, {
    orgId: row.orgId, userIds: admins, type: 'budget.unpriced', dedupeKey, link,
    title: voice ? `Giọng nói chưa có giá: ${name}` : `Model chưa có giá: ${name}`,
    body: `Lượt dùng ${name} tháng ${mm} chưa được tính tiền và không tính vào trần. Thêm giá ở Quản trị → Bảng giá.`,
    actions: [{ id: 'price', label: 'Thêm giá', link }],
    data: { model: name, month, voice },
  })
}

/**
 * Admin vừa đặt giá công ty cho `model` (tên đã chuẩn hoá như Bảng giá lưu, hoặc loại giọng): resolve các lời nhắc "chưa có giá"
 * đang mở mà giá này khớp (cùng cách khớp tên của priceFor). Cố gắng hết sức; trả số thông báo đã resolve.
 */
export async function resolveUnpricedReminders(db: Db | Tx, p: { orgId: string; model: string; now?: Date }): Promise<number> {
  const open = await db.select({ key: notification.dedupeKey, data: notification.data }).from(notification)
    .where(and(eq(notification.orgId, p.orgId), isNull(notification.resolvedAt), like(notification.dedupeKey, 'budget:unpriced:%')))
  const target = p.model.trim().toLowerCase()
  let n = 0
  for (const key of new Set(open.filter((o) => {
    const m = (o.data as { model?: unknown } | null)?.model
    return typeof m === 'string' && normalizeModel(`x/${m}`).includes(target)
  }).map((o) => o.key))) n += await resolveNotifications(db, { orgId: p.orgId, dedupeKeyPrefix: key, now: p.now })
  return n
}

/** Khoá theo công ty cho mọi chỗ ghi spend_month (ghi sổ trực tiếp và dựng lại khi tính bù), tự nhả khi hết giao dịch. */
export async function lockOrgSpend(tx: Db | Tx, orgId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'aris_spend:' + orgId}))`)
}

/** NC15b: một chỗ ghi sổ usage. Tính tiền theo giá lúc ghi, cộng dồn tháng, báo 80%/100%. Lỗi không ném ra ngoài. */
export async function recordSpend(db: Db, row: SpendRow): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await lockOrgSpend(tx, row.orgId)
      // Trước mọi nhánh về sớm: usage 0 đồng cũng phải trả chỗ.
      if (row.callId) await tx.delete(budgetHold).where(and(eq(budgetHold.callId, row.callId), eq(budgetHold.orgId, row.orgId)))
      // Runner nào quên gửi billing thì vẫn nhận ra khoá gói qua chính khoá: gói không bao giờ bị tính tiền.
      const billing = row.billing ?? (await billingOf(tx, row.orgId, row.model))
      // userId null là cố ý không gắn người (NC6: embedding Kho chạy nền); chỉ bỏ trống mới tự lần người.
      const userId = row.userId !== undefined ? row.userId : await usagePerson(tx, row)
      const price = billing === 'plan' ? null : await priceFor(tx, row.orgId, row.model)
      const cost = costOf({ ...row, billing }, price)
      const at = row.at ?? new Date()
      await tx.insert(usageRecord).values({
        orgId: row.orgId, spaceId: row.spaceId, botId: row.botId, runId: row.runId ?? null, kind: row.kind, model: row.model, billing,
        inputTokens: row.inputTokens, outputTokens: row.outputTokens, cacheReadTokens: row.cacheReadTokens, cacheWriteTokens: row.cacheWriteTokens,
        units: row.units ?? null, unit: row.unit ?? null, userId, costUsd: cost.usd.toFixed(6), priced: cost.priced, estimated: !!row.estimated, createdAt: at,
      })
      // Chưa có giá: không bao giờ chặn, không cộng vào trần; chỉ nhắc admin thêm giá. Dòng gói không bao giờ nhắc.
      if (billing === 'metered' && !cost.priced) await remindUnpriced(tx, row, at)
      if (cost.usd <= 0) return
      const { timezone } = await notificationPolicyOf(tx, row.orgId)
      const month = monthOf(at, timezone)
      const depts = userId ? (await tx.select({ id: memberDepartment.departmentId }).from(memberDepartment).where(and(eq(memberDepartment.orgId, row.orgId), eq(memberDepartment.userId, userId)))).map((d) => d.id) : []
      const targets: Target[] = [{ scope: 'org', scopeId: row.orgId }, ...(userId ? [{ scope: 'user' as const, scopeId: userId }] : []), ...depts.map((d) => ({ scope: 'department' as const, scopeId: d })), { scope: 'bot', scopeId: row.botId }]
      for (const t of targets) {
        await tx.insert(spendMonth).values({ orgId: row.orgId, month, scope: t.scope, scopeId: t.scopeId, usd: cost.usd.toFixed(6) })
          .onConflictDoUpdate({ target: [spendMonth.orgId, spendMonth.month, spendMonth.scope, spendMonth.scopeId], set: { usd: sql`${spendMonth.usd} + ${cost.usd.toFixed(6)}::numeric` } })
        await checkThresholds(tx, row.orgId, month, t)
      }
    })
  } catch (e) {
    console.error('[usage] không ghi được sổ:', (e as Error).message)
  }
}
