import { eq } from 'drizzle-orm'
import { open, schema, seal } from '@aris/db'
import type { AppDeps } from '../app.ts'
import { chatgpt } from '../chatgpt.ts'
import type { Env } from '../env.ts'
import { copilot } from './copilot.ts'
import { supergrok } from './supergrok.ts'
import { InvalidGrant, PlanReloginNeeded, type PlanDriver, type PlanId, type PlanToken } from './types.ts'

export { PlanReloginNeeded }
export type { PlanDriver, PlanId, PlanModel, PlanToken } from './types.ts'

const DRIVERS: Record<PlanId, PlanDriver> = { chatgpt, supergrok, copilot }
const REFRESH_BEFORE_MS = 5 * 60_000

/** `auth_kind` của credential là gói nào; null là khoá API. */
export const planOf = (authKind: string): PlanDriver | null => DRIVERS[authKind as PlanId] ?? null
/** Các gói đang mở trên máy chủ này. */
export const openPlans = (env: Env): PlanId[] => Object.values(DRIVERS).filter((d) => d.enabled(env)).map((d) => d.id)
export const planDriver = (id: PlanId): PlanDriver => DRIVERS[id]
export const planRelogin = (p: PlanDriver) => `Gói ${p.name} cần đăng nhập lại. Chủ gói vào màn Models để đăng nhập lại.`

type CredRow = typeof schema.modelCredential.$inferSelect
const readToken = (master: Buffer, cred: Pick<CredRow, 'id' | 'apiKey'>): PlanToken => JSON.parse(open(master, cred.apiKey, `model_credential:${cred.id}`))
export const sealToken = (master: Buffer, id: string, token: PlanToken) => seal(master, JSON.stringify(token), `model_credential:${id}`)
export const markPlanExpired = (deps: Pick<AppDeps, 'systemDb'>, id: string) =>
  deps.systemDb.update(schema.modelCredential).set({ lastCheckAt: new Date(), lastCheckOk: false }).where(eq(schema.modelCredential.id, id))

const renewing = new Map<string, Promise<PlanToken>>()

/**
 * Refresh token có thể đổi sau mỗi lần làm mới (đã đo với ChatGPT), nên mỗi credential chỉ làm mới một lần tại một thời điểm và token mới ghi xuống DB trước khi dùng.
 * `rejected`: access token vừa bị hãng từ chối, không tin hạn lưu trong DB.
 */
export async function planAccess(deps: Pick<AppDeps, 'env' | 'systemDb'>, plan: PlanDriver, cred: Pick<CredRow, 'id' | 'apiKey'>, o: { rejected?: string } = {}): Promise<PlanToken> {
  const token = readToken(deps.env.masterKey, cred)
  if (!o.rejected && token.expires - Date.now() > REFRESH_BEFORE_MS) return token
  const running = renewing.get(cred.id)
  if (running) return running
  const job = renew(deps, plan, cred.id, o.rejected).finally(() => renewing.delete(cred.id))
  renewing.set(cred.id, job)
  return job
}

async function renew(deps: Pick<AppDeps, 'env' | 'systemDb'>, plan: PlanDriver, id: string, rejected: string | undefined): Promise<PlanToken> {
  const read = async () => {
    const [row] = await deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id))
    if (!row) throw new PlanReloginNeeded()
    return readToken(deps.env.masterKey, row)
  }
  const current = await read()
  // Lời gọi khác vừa làm mới xong: dùng luôn, làm mới nữa sẽ đổi token lần nữa.
  if (current.access !== rejected && current.expires - Date.now() > REFRESH_BEFORE_MS) return current
  let next: PlanToken
  try {
    next = await plan.refresh(deps.env, current)
  } catch (e) {
    if (!(e instanceof InvalidGrant)) throw e
    // Tiến trình khác có thể đã đổi token: DB có token mới thì thử lại đúng một lần, trùng token cũ mới là hỏng thật.
    const latest = await read()
    if (latest.refresh === current.refresh) { await markPlanExpired(deps, id); throw new PlanReloginNeeded() }
    if (latest.access !== rejected && latest.expires - Date.now() > REFRESH_BEFORE_MS) return latest
    try { next = await plan.refresh(deps.env, latest) } catch (again) {
      if (!(again instanceof InvalidGrant)) throw again
      await markPlanExpired(deps, id)
      throw new PlanReloginNeeded()
    }
  }
  try {
    await deps.systemDb.update(schema.modelCredential).set({ apiKey: sealToken(deps.env.masterKey, id, next) }).where(eq(schema.modelCredential.id, id))
  } catch (e) {
    // Vẫn phục vụ lượt này; token cũ đã hết hiệu lực nên lần sau sẽ báo đăng nhập lại.
    console.error(`không lưu được token gói ${id}:`, (e as Error).message)
  }
  return next
}
