import type { Context } from 'hono'
import type { RouterClient } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { levelAllows, type ApiKeyLevel } from '@aris/contracts/public-api'
import { schema, withTenant, type Tx } from '@aris/db'
import type { AppDeps } from '../app.ts'
import type { createRouter } from '../router.ts'
import { ApiFail } from './errors.ts'
import type { ApiPrincipal } from './principal.ts'

export type Router = ReturnType<typeof createRouter>
export type V1Env = { Variables: { principal: ApiPrincipal; rpc: RouterClient<Router> } }
export type V1Ctx = Context<V1Env>

export function needLevel(c: V1Ctx, level: ApiKeyLevel) {
  if (!levelAllows(c.var.principal.level, level)) throw new ApiFail('forbidden', `Khoá mức "${c.var.principal.level}" không làm được việc này, cần mức "${level}".`)
}

/** Bot phải thuộc space của khoá; không có hoặc khác space đều 404 (không lộ bot space khác có tồn tại). */
export async function botInKeySpace(c: V1Ctx, deps: AppDeps, botId: string) {
  const [b] = await deps.systemDb.select({ id: schema.bot.id, spaceId: schema.bot.spaceId, ownerId: schema.bot.ownerId, engine: schema.bot.engine, archivedAt: schema.bot.archivedAt }).from(schema.bot).where(eq(schema.bot.id, botId))
  if (!b || b.spaceId !== c.var.principal.spaceId) throw new ApiFail('not_found', 'Không tìm thấy bot')
  return b
}

/** Đọc dữ liệu bằng quyền của chủ khoá (RLS theo người và org); nhớ gọi needLevel và kiểm space trước khi dùng. */
export const reader = (c: V1Ctx, deps: AppDeps) => <T,>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withTenant(deps.appDb, { userId: c.var.principal.userId, orgId: c.var.principal.orgId }, fn)

type ZodLike<T> = { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } } }

/** Đọc thân JSON và kiểm theo schema; sai thì 400 `bad_request` nói rõ trường nào. */
export async function parseBody<T>(c: V1Ctx, schemaZ: ZodLike<T>): Promise<T> {
  const raw = await c.req.json().catch(() => { throw new ApiFail('bad_request', 'Thân yêu cầu phải là JSON.') })
  const r = schemaZ.safeParse(raw)
  if (!r.success) { const i = r.error.issues[0]!; throw new ApiFail('bad_request', `Trường "${i.path.join('.') || '(gốc)'}" không hợp lệ: ${i.message}`) }
  return r.data
}

/** Bot dạng công khai (không lộ id model nội bộ ngoài credentialId/modelId); `withInstructions` thêm chỉ dẫn của bot. */
export function pubBot(b: { id: string; name: string; mascot: unknown; description: string; approvalMode: string; engine: string; modelProvider: string | null; modelId: string | null; modelUsable?: boolean; instructions?: string }, o: { withInstructions?: boolean } = {}) {
  const base = {
    id: b.id, name: b.name, mascot: b.mascot, description: b.description, approvalMode: b.approvalMode, engine: b.engine,
    model: b.modelProvider && b.modelId ? { credentialId: b.modelProvider, modelId: b.modelId } : null,
    modelUsable: b.modelUsable ?? true,
  }
  return o.withInstructions ? { ...base, instructions: b.instructions ?? '' } : base
}
