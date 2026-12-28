import { ORPCError } from '@orpc/server'
import { and, eq, gte, isNull, sql } from 'drizzle-orm'
import { builtinPrice, builtinVoicePrice, normalizeModel, PRICES_AS_OF, toUsd, VOICE_PRICES } from '@aris/contracts'
import { VOICE_KINDS } from '@aris/contracts/voice'
import { limitsFor, monthOf, notificationPolicyOf, recordAudit, resolveUnpricedReminders, schema, setBudget } from '@aris/db'
import { adminWrite, needAdmin, type AdminCtx } from '../admin/guard.ts'

export async function moneyOf(sys: AdminCtx['deps']['systemDb'], orgId: string) {
  const [p] = await sys.select({ currency: schema.orgPolicy.currency, vnd: schema.orgPolicy.vndPerUsd }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
  return { currency: (p?.currency === 'VND' && p.vnd ? 'VND' : 'USD') as 'USD' | 'VND', vndPerUsd: p?.vnd ? Number(p.vnd) : null }
}

/** Trần nhập theo đơn vị công ty → USD; số quá nhỏ (làm tròn 6 số lẻ về 0) hay không hữu hạn thì báo lỗi, không lưu trần 0. */
function capUsd(amount: number | null, money: Awaited<ReturnType<typeof moneyOf>>): number | null {
  if (amount == null) return null
  const usd = toUsd(amount, money)
  if (!Number.isFinite(usd) || !(Number(usd.toFixed(6)) > 0)) throw new ORPCError('BAD_REQUEST', { message: `Trần quá nhỏ: ${amount} ${money.currency === 'VND' ? 'đồng' : 'USD'} làm tròn thành 0 USD. Nhập số lớn hơn.` })
  return usd
}

export async function budgetOverview(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const money = await moneyOf(sys, ctx.orgId)
  const { timezone } = await notificationPolicyOf(sys, ctx.orgId)
  const month = monthOf(new Date(), timezone)
  const spend = await sys.select().from(schema.spendMonth).where(and(eq(schema.spendMonth.orgId, ctx.orgId), eq(schema.spendMonth.month, month)))
  const caps = await sys.select().from(schema.budget).where(eq(schema.budget.orgId, ctx.orgId))
  const spent = (scope: string, id: string) => Number(spend.find((s) => s.scope === scope && s.scopeId === id)?.usd ?? 0)
  const cap = (scope: string, id: string | null) => caps.find((c) => c.scope === scope && (c.scopeId ?? null) === id)
  const usd = (c?: typeof caps[number]) => (c && !c.unlimited && c.monthlyUsd != null ? Number(c.monthlyUsd) : null)
  const share = (s: number, l: number | null) => (l ? Math.round((s / l) * 100) / 100 : null)
  const userDefault = usd(cap('user_default', null))
  const members = await sys.select({ userId: schema.member.userId, name: schema.user.name }).from(schema.member).innerJoin(schema.user, eq(schema.user.id, schema.member.userId)).where(eq(schema.member.organizationId, ctx.orgId))
  const md = await sys.select({ userId: schema.memberDepartment.userId, id: schema.department.id, name: schema.department.name }).from(schema.memberDepartment).innerJoin(schema.department, eq(schema.department.id, schema.memberDepartment.departmentId)).where(eq(schema.memberDepartment.orgId, ctx.orgId))
  const depts = await sys.select({ id: schema.department.id, name: schema.department.name }).from(schema.department).where(eq(schema.department.orgId, ctx.orgId))
  const bots = await sys.select({ id: schema.bot.id, name: schema.bot.name, ownerName: schema.user.name }).from(schema.bot).innerJoin(schema.user, eq(schema.user.id, schema.bot.ownerId)).where(and(eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.deletedAt)))
  const people = members.map((m) => {
    const own = cap('user', m.userId)
    const kind = own?.unlimited ? 'unlimited' as const : own ? 'own' as const : userDefault != null ? 'default' as const : 'none' as const
    const limitUsd = kind === 'own' ? usd(own) : kind === 'default' ? userDefault : null
    const s = spent('user', m.userId)
    return { userId: m.userId, name: m.name, departments: md.filter((d) => d.userId === m.userId).map((d) => d.name), spentUsd: s, limitUsd, kind, share: share(s, limitUsd) }
  }).sort((x, y) => (y.share ?? -1) - (x.share ?? -1) || y.spentUsd - x.spentUsd)
  const orgLimit = usd(cap('org', null))
  return {
    money,
    org: { spentUsd: spent('org', ctx.orgId), limitUsd: orgLimit },
    userDefault,
    people,
    departments: depts.map((d) => { const s = spent('department', d.id), l = usd(cap('department', d.id)); return { id: d.id, name: d.name, members: md.filter((x) => x.id === d.id).length, spentUsd: s, limitUsd: l, share: share(s, l) } }),
    bots: bots.map((b) => { const s = spent('bot', b.id), l = usd(cap('bot', b.id)); return { id: b.id, name: b.name, ownerName: b.ownerName, spentUsd: s, limitUsd: l, share: share(s, l) } }),
    nudge: orgLimit == null && !(await sys.select({ d: schema.orgPolicy.budgetNudgeDismissed }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)))[0]?.d,
  }
}

export async function budgetSet(ctx: AdminCtx, i: { scope: 'org' | 'department' | 'user' | 'user_default' | 'bot'; scopeId?: string; amount: number | null; unlimited?: boolean }) {
  needAdmin(ctx)
  if (i.unlimited && i.scope !== 'user') throw new ORPCError('BAD_REQUEST', { message: 'Chỉ trần của từng người mới đặt không giới hạn được.' })
  const sys0 = ctx.deps.systemDb
  if (i.scope === 'department' || i.scope === 'user' || i.scope === 'bot') {
    if (!i.scopeId) throw new ORPCError('BAD_REQUEST', { message: 'Thiếu đối tượng đặt trần.' })
    const found = i.scope === 'department' ? await sys0.select({ id: schema.department.id }).from(schema.department).where(and(eq(schema.department.orgId, ctx.orgId), eq(schema.department.id, i.scopeId)))
      : i.scope === 'bot' ? await sys0.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, ctx.orgId), eq(schema.bot.id, i.scopeId), isNull(schema.bot.deletedAt)))
        : await sys0.select({ id: schema.member.id }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, i.scopeId)))
    if (!found.length) throw new ORPCError('NOT_FOUND', { message: 'Không thấy đối tượng này trong công ty.' })
  }
  const money = await moneyOf(sys0, ctx.orgId)
  const monthlyUsd = capUsd(i.amount, money)
  await adminWrite(ctx, { action: 'budget.set', targetKind: i.scope === 'department' ? 'department' : i.scope === 'bot' ? 'bot' : i.scope === 'user' ? 'user' : 'org', targetId: i.scope === 'org' || i.scope === 'user_default' ? ctx.orgId : (i.scopeId ?? ctx.orgId), detail: { scope: i.scope, amount: i.amount, unlimited: !!i.unlimited, currency: money.currency } }, (tx) =>
    setBudget(tx, { orgId: ctx.orgId, scope: i.scope, scopeId: i.scopeId ?? null, monthlyUsd, unlimited: i.unlimited, by: ctx.user.id }))
  return { ok: true as const }
}

export async function budgetSetMoney(ctx: AdminCtx, i: { currency: 'USD' | 'VND'; vndPerUsd?: number }) {
  needAdmin(ctx)
  if (i.currency === 'VND' && !i.vndPerUsd) throw new ORPCError('BAD_REQUEST', { message: 'Chọn VND thì cần nhập tỉ giá.' })
  // Tỉ giá lưu 2 số lẻ (numeric(10,2)): làm tròn về 0 thì đổi tiền sẽ chia cho 0.
  if (i.vndPerUsd != null && !(Number.isFinite(i.vndPerUsd) && Number(i.vndPerUsd.toFixed(2)) > 0 && i.vndPerUsd < 1e8)) throw new ORPCError('BAD_REQUEST', { message: 'Tỉ giá không hợp lệ: nhập số đồng cho 1 USD, ví dụ 25.500.' })
  const set = { currency: i.currency, ...(i.vndPerUsd ? { vndPerUsd: i.vndPerUsd.toFixed(2) } : {}) }
  await adminWrite(ctx, { action: 'budget.money', targetKind: 'org', targetId: ctx.orgId, detail: set }, (tx) => tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId, ...set }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set }))
  return { ok: true as const }
}

export async function budgetDismissNudge(ctx: AdminCtx) {
  needAdmin(ctx)
  await ctx.deps.systemDb.insert(schema.orgPolicy).values({ orgId: ctx.orgId, budgetNudgeDismissed: true }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { budgetNudgeDismissed: true } })
  return { ok: true as const }
}

export async function pricesList(ctx: AdminCtx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const company = await sys.select().from(schema.modelPrice).where(eq(schema.modelPrice.orgId, ctx.orgId))
  const used = await sys.select({ model: schema.usageRecord.model, n: sql<number>`count(*)`.mapWith(Number) }).from(schema.usageRecord)
    .where(and(eq(schema.usageRecord.orgId, ctx.orgId), eq(schema.usageRecord.billing, 'metered'), isNull(schema.usageRecord.unit), gte(schema.usageRecord.createdAt, new Date(Date.now() - 90 * 86_400_000)))).groupBy(schema.usageRecord.model)
  const creds = await sys.select({ id: schema.modelCredential.id, label: schema.modelCredential.label }).from(schema.modelCredential).where(eq(schema.modelCredential.orgId, ctx.orgId))
  const n = (v: string | null) => (v == null ? null : Number(v))
  const rows = new Map<string, { model: string; credentialId: string | null; credentialLabel: string | null; input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null; source: 'company' | 'builtin' | 'none'; calls90d: number }>()
  for (const u of used) {
    const credId = u.model.includes('/') ? u.model.slice(0, u.model.indexOf('/')) : null
    const name = normalizeModel(u.model)[0]!
    const key = `${name}|`
    const prev = rows.get(key)
    const b = builtinPrice(u.model)
    rows.set(key, prev ? { ...prev, calls90d: prev.calls90d + u.n } : { model: name, credentialId: null, credentialLabel: creds.find((c) => c.id === credId)?.label ?? null, input: b?.input ?? null, output: b?.output ?? null, cacheRead: b ? (b.cacheRead ?? b.input) : null, cacheWrite: b ? (b.cacheWrite ?? b.input) : null, source: b ? 'builtin' : 'none', calls90d: u.n })
  }
  for (const c of company.filter((x) => x.perThousandChars == null && x.perMinute == null)) {
    // Giá riêng một khoá không thay dòng "Mọi khoá" (giá có sẵn hay giá công ty chung) của cùng model: hai dòng cùng hiện.
    const key = `${c.model}|${c.credentialId ?? ''}`
    rows.set(key, { model: c.model, credentialId: c.credentialId, credentialLabel: creds.find((x) => x.id === c.credentialId)?.label ?? null, input: n(c.input), output: n(c.output), cacheRead: n(c.cacheRead), cacheWrite: n(c.cacheWrite), source: 'company', calls90d: used.filter((u) => normalizeModel(u.model)[0] === c.model).reduce((s, u) => s + u.n, 0) })
  }
  // Mọi loại giọng Aris hỗ trợ (và loại nào công ty đã đặt giá) đều có một dòng sửa được: giá theo mọi khoá của loại đó.
  const voiceRows = company.filter((x) => !x.credentialId && (x.perThousandChars != null || x.perMinute != null))
  const kinds = [...new Set<string>([...VOICE_KINDS, ...VOICE_PRICES.map((v) => v.kind), ...voiceRows.map((x) => x.model)])]
  const voice = kinds.map((kind) => {
    const c = voiceRows.find((x) => x.model === kind), b = builtinVoicePrice(kind)
    if (c) return { kind, perThousandChars: n(c.perThousandChars), perMinute: n(c.perMinute), source: 'company' as const }
    return { kind, perThousandChars: b?.perThousandChars ?? null, perMinute: b?.perMinute ?? null, source: b ? 'builtin' as const : 'none' as const }
  })
  return { asOf: PRICES_AS_OF, rows: [...rows.values()].sort((a, b) => Number(b.source === 'none') - Number(a.source === 'none') || b.calls90d - a.calls90d), voice }
}

export async function pricesSet(ctx: AdminCtx, i: { model: string; credentialId?: string | null; input?: number | null; output?: number | null; cacheRead?: number | null; cacheWrite?: number | null; perThousandChars?: number | null; perMinute?: number | null }) {
  needAdmin(ctx)
  const model = normalizeModel(i.model)[0]!
  const f = (v?: number | null) => (v == null ? null : v.toFixed(6))
  const p = schema.modelPrice
  await adminWrite(ctx, { action: 'price.set', targetKind: 'org', targetId: ctx.orgId, detail: { name: model, credentialId: i.credentialId ?? null } }, async (tx) => {
    await tx.delete(p).where(and(eq(p.orgId, ctx.orgId), eq(p.model, model), i.credentialId ? eq(p.credentialId, i.credentialId) : isNull(p.credentialId)))
    await tx.insert(p).values({ orgId: ctx.orgId, model, credentialId: i.credentialId ?? null, input: f(i.input), output: f(i.output), cacheRead: f(i.cacheRead), cacheWrite: f(i.cacheWrite), perThousandChars: f(i.perThousandChars), perMinute: f(i.perMinute), updatedBy: ctx.user.id })
  })
  // Đã có giá: tắt lời nhắc "chưa có giá" của model / loại giọng này. Cố gắng hết sức, lỗi không làm hỏng việc lưu giá.
  await resolveUnpricedReminders(ctx.deps.systemDb, { orgId: ctx.orgId, model }).catch((e) => console.error('[giá] không resolve được lời nhắc:', (e as Error).message))
  return { ok: true as const }
}

export async function pricesReset(ctx: AdminCtx, i: { model: string; credentialId?: string | null }) {
  needAdmin(ctx)
  const model = normalizeModel(i.model)[0]!
  const p = schema.modelPrice
  await adminWrite(ctx, { action: 'price.reset', targetKind: 'org', targetId: ctx.orgId, detail: { name: model, credentialId: i.credentialId ?? null } }, (tx) => tx.delete(p).where(and(eq(p.orgId, ctx.orgId), eq(p.model, model), i.credentialId ? eq(p.credentialId, i.credentialId) : isNull(p.credentialId))))
  return { ok: true as const }
}

/** Thẻ "Tháng này" của người đang xem. */
export async function usageMonth(ctx: { deps: AdminCtx['deps']; orgId: string; user: { id: string } }) {
  const sys = ctx.deps.systemDb
  const { timezone } = await notificationPolicyOf(sys, ctx.orgId)
  const month = monthOf(new Date(), timezone)
  const myBots = (await sys.select({ id: schema.bot.id }).from(schema.bot).where(and(eq(schema.bot.orgId, ctx.orgId), eq(schema.bot.ownerId, ctx.user.id), isNull(schema.bot.deletedAt)))).map((b) => b.id)
  const limits = await limitsFor(sys, { orgId: ctx.orgId, userId: ctx.user.id, botIds: myBots })
  const [me] = await sys.select({ usd: schema.spendMonth.usd }).from(schema.spendMonth).where(and(eq(schema.spendMonth.orgId, ctx.orgId), eq(schema.spendMonth.month, month), eq(schema.spendMonth.scope, 'user'), eq(schema.spendMonth.scopeId, ctx.user.id)))
  const [y, m] = month.split('-').map(Number)
  return { month, spentUsd: Number(me?.usd ?? 0), resetsAt: m === 12 ? `${y! + 1}-01-01` : `${y}-${String(m! + 1).padStart(2, '0')}-01`, limits, money: await moneyOf(sys, ctx.orgId) }
}

/** Trần của một bot: chủ bot hoặc quản trị; amount theo đơn vị công ty, null là bỏ trần. */
export async function botSetBudget(ctx: AdminCtx, i: { id: string; amount: number | null }) {
  const sys = ctx.deps.systemDb
  const [b] = await sys.select({ ownerId: schema.bot.ownerId }).from(schema.bot).where(and(eq(schema.bot.id, i.id), eq(schema.bot.orgId, ctx.orgId), isNull(schema.bot.deletedAt)))
  if (!b) throw new ORPCError('NOT_FOUND')
  if (b.ownerId !== ctx.user.id && ctx.role === 'member') throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị mới đặt trần cho bot.' })
  const money = await moneyOf(sys, ctx.orgId)
  const monthlyUsd = capUsd(i.amount, money)
  await sys.transaction(async (tx) => {
    await setBudget(tx, { orgId: ctx.orgId, scope: 'bot', scopeId: i.id, monthlyUsd, by: ctx.user.id })
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'bot.budget', targetKind: 'bot', targetId: i.id, detail: { amount: i.amount, currency: money.currency } })
  })
  return { ok: true as const }
}
