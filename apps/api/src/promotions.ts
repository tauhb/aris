import { ORPCError } from '@orpc/server'
import { InstallPromotionError, requestInstallPromotion, withdrawInstallPromotion, type Tenant } from '@aris/db'
import type { AppDeps } from './app.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Target = { targetKind: 'plugin' | 'connector'; targetId: string }

function promotionFailed(e: unknown): never {
  if (!(e instanceof InstallPromotionError)) throw e
  const code = e.code === 'pending' ? 'CONFLICT' : e.code === 'not_found' ? 'NOT_FOUND' : 'BAD_REQUEST'
  throw new ORPCError(code, { message: e.message })
}

/** Chủ đồ đề xuất plugin hay nguồn cá nhân lên công ty (spec §E). Quyền sở hữu kiểm trong giao dịch (khoá hàng); không phải của mình: NOT_FOUND. */
export async function promotionsPropose(ctx: Ctx, input: Target) {
  try { await ctx.deps.systemDb.transaction((tx) => requestInstallPromotion(tx, { orgId: ctx.orgId, ...input, userId: ctx.user.id })) } catch (e) { promotionFailed(e) }
  return { ok: true as const }
}

/** Rút đề xuất đang chờ của chính mình; không có gì để rút vẫn ok. */
export async function promotionsWithdraw(ctx: Ctx, input: Target) {
  await ctx.deps.systemDb.transaction((tx) => withdrawInstallPromotion(tx, { ...input, userId: ctx.user.id }))
  return { ok: true as const }
}
