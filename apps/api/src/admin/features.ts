// Thẻ "Tính năng" ở Tổng quan (NC4, mục 13): bật/tắt module cấp công ty. Ghi bằng systemDb, nhật ký cùng giao dịch.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { MODULE_KEYS, MODULES, resolveModules, type ModuleKey, type ModuleManifest } from '@aris/contracts/modules'
import { featureRows, isAdminRole, recordAudit, schema, setFeature } from '@aris/db'
import { ADMIN_ONLY, needAdmin, type AdminCtx } from './guard.ts'

const M: Record<ModuleKey, ModuleManifest> = MODULES
const AVAILABLE = MODULE_KEYS.filter((k) => M[k].available)

async function view(ctx: AdminCtx) {
  const rows = await featureRows(ctx.deps.systemDb, ctx.orgId)
  const on = resolveModules(rows), own = new Map(rows.map((r) => [r.key, r.enabled]))
  return { features: AVAILABLE.map((key) => {
    const m = M[key]
    return { key, label: m.label, description: m.description, icon: m.icon, enabled: on[key], own: own.get(key) ?? m.defaultEnabled,
      requires: [...m.requires] as string[], uses: [...m.uses] as string[], offNote: m.offNote,
      dependents: AVAILABLE.filter((k) => on[k] && (M[k].requires as readonly string[]).includes(key)) as string[] }
  }) }
}

export async function adminFeaturesGet(ctx: AdminCtx) {
  needAdmin(ctx)
  return view(ctx)
}

/** Đổi một module. Tắt module mà module khác cần thì chúng tắt theo lúc đọc (không ghi dòng cho chúng, spec Q7). */
export async function adminFeaturesSet(ctx: AdminCtx, input: { key: string; enabled: boolean }) {
  needAdmin(ctx)
  const key = input.key as ModuleKey
  if (!AVAILABLE.includes(key)) throw new ORPCError('BAD_REQUEST', { message: 'Module không có hoặc chưa mở' })
  let changed = false
  await ctx.deps.systemDb.transaction(async (tx) => {
    const [m] = await tx.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id))).for('share')
    if (!m || !isAdminRole(m.role as AdminCtx['role'])) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
    const before = resolveModules(await featureRows(tx, ctx.orgId))
    await setFeature(tx, { orgId: ctx.orgId, key, enabled: input.enabled, userId: ctx.user.id })
    const after = resolveModules(await featureRows(tx, ctx.orgId))
    changed = MODULE_KEYS.some((k) => before[k] !== after[k])
    if (before[key] !== after[key]) await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'feature.set', targetKind: 'org', targetId: ctx.orgId, detail: { key, label: M[key].label, before: before[key], after: after[key] } })
  })
  if (changed) await ctx.deps.runtime.modulesChanged(ctx.orgId).catch((e: Error) => console.error('[module] không báo được runtime:', e.message))
  return view(ctx)
}
