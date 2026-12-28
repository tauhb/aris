import { randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import { schema, withTenant, type Tenant } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { accountRefOf } from '../chatgpt.ts'
import { planDriver, PlanReloginNeeded, sealToken, type PlanDriver, type PlanId, type PlanModel, type PlanToken } from './index.ts'
import type { PlanDevice } from './types.ts'

interface Login {
  id: string; userId: string; orgId: string; expiresAt: number; plan: PlanDriver
  device: PlanDevice
  token?: PlanToken; models?: PlanModel[]
}
/** Phiên chỉ giữ trong bộ nhớ: API khởi động lại thì người dùng lấy mã mới. Mã và token chưa hoàn tất không xuống DB. */
const logins = new Map<string, Login>()

interface Ctx { deps: AppDeps; orgId: string; user: { id: string } }

const sweep = () => { for (const [id, l] of logins) if (l.expiresAt < Date.now()) logins.delete(id) }
function loginOf(context: Ctx, loginId: string): Login {
  sweep()
  const l = logins.get(loginId)
  if (!l || l.userId !== context.user.id || l.orgId !== context.orgId) throw new ORPCError('NOT_FOUND', { message: 'Mã đã hết hạn. Hãy lấy mã mới.' })
  return l
}
const assertOn = (context: Ctx, plan: PlanDriver) => { if (!plan.enabled(context.deps.env)) throw new ORPCError('FORBIDDEN', { message: `Gói ${plan.name} đang tạm tắt trên máy chủ này.` }) }

export async function planBegin(context: Ctx, input: { plan: PlanId }) {
  const plan = planDriver(input.plan)
  assertOn(context, plan)
  for (const [id, l] of logins) if (l.userId === context.user.id) logins.delete(id)
  const d = await plan.start(context.deps.env).catch((e) => { throw new ORPCError('BAD_GATEWAY', { message: `Không lấy được mã từ ${plan.vendor}: ${(e as Error).message}` }) })
  const id = randomUUID()
  logins.set(id, { id, userId: context.user.id, orgId: context.orgId, plan, expiresAt: Date.now() + d.expiresInSeconds * 1000, device: d.device })
  return { loginId: id, userCode: d.userCode, verificationUrl: d.verificationUrl, expiresInSeconds: d.expiresInSeconds }
}

const existingOf = async (context: Ctx, plan: PlanDriver, accountId: string) => {
  const [row] = await context.deps.systemDb.select().from(schema.modelCredential).where(and(
    eq(schema.modelCredential.orgId, context.orgId), eq(schema.modelCredential.ownerId, context.user.id), eq(schema.modelCredential.authKind, plan.id), eq(schema.modelCredential.accountRef, accountRefOf(accountId)),
  ))
  return row
}

export async function planPoll(context: Ctx, input: { loginId: string }) {
  const l = loginOf(context, input.loginId)
  const failed = (message: string) => ({ state: 'failed' as const, message, planLabel: null, models: [], existing: null })
  const pending = { state: 'pending' as const, message: null, planLabel: null, models: [], existing: null }
  const env = context.deps.env
  try {
    l.token ??= (await l.plan.poll(env, l.device)) ?? undefined
    if (!l.token) return pending
    l.models ??= await l.plan.models(env, l.plan.baseUrl(env), l.token)
  } catch (e) {
    logins.delete(l.id)
    return failed(e instanceof PlanReloginNeeded ? `${l.plan.vendor} từ chối tài khoản này.` : (e as Error).message)
  }
  const row = await existingOf(context, l.plan, l.token.accountId)
  return {
    state: 'done' as const, message: null, planLabel: l.plan.label(l.token), models: l.models,
    existing: row ? { id: row.id, models: row.models, scope: row.spaceId === null ? 'org' as const : 'personal' as const } : null,
  }
}

export function planCancel(context: Ctx, input: { loginId: string }) {
  loginOf(context, input.loginId)
  logins.delete(input.loginId)
  return { ok: true as const }
}

/** Lưu credential sau khi người dùng chọn model và phạm vi. Quyền theo phạm vi do router kiểm trước khi gọi. */
export async function planFinish(context: Ctx & { tenant: Tenant }, input: { loginId: string; models: string[] }, spaceId: string | null) {
  const l = loginOf(context, input.loginId)
  if (!l.token || !l.models) throw new ORPCError('PRECONDITION_FAILED', { message: 'Chưa đăng nhập xong.' })
  const chosen = l.models.filter((m) => input.models.includes(m.id))
  if (chosen.length !== new Set(input.models).size) throw new ORPCError('BAD_REQUEST', { message: 'Tài khoản này không có model đã chọn.' })
  const values = {
    label: l.plan.label(l.token), models: chosen.map((m) => m.id), visionModels: chosen.filter((m) => m.image).map((m) => m.id),
    contextWindows: Object.fromEntries(chosen.map((m) => [m.id, m.contextWindow])), lastCheckAt: new Date(), lastCheckOk: true, spaceId,
  }
  // Đăng nhập lại cùng tài khoản thì xoá kết quả thử công cụ cũ; router thử lại ngay sau đó.
  const prior = await existingOf(context, l.plan, l.token.accountId)
  let row: typeof schema.modelCredential.$inferSelect
  if (prior) {
    ;[row] = await context.deps.systemDb.update(schema.modelCredential).set({ ...values, toolsOk: {}, apiKey: sealToken(context.deps.env.masterKey, prior.id, l.token) }).where(eq(schema.modelCredential.id, prior.id)).returning()
  } else {
    const id = randomUUID()
    const token = l.token
    row = await withTenant(context.deps.appDb, context.tenant, async (tx) => (await tx.insert(schema.modelCredential).values({
      ...values, id, orgId: context.orgId, ownerId: context.user.id, baseUrl: l.plan.baseUrl(context.deps.env), authKind: l.plan.id, accountRef: accountRefOf(token.accountId),
      apiKey: sealToken(context.deps.env.masterKey, id, token),
    }).returning())[0])
  }
  logins.delete(l.id)
  return { row, scopeChanged: !!prior && prior.spaceId !== spaceId }
}
