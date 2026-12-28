import { ORPCError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import { modelFetch } from '@aris/contracts/model-egress'
import { isAdminRole, readSearchConfig, recordAudit, recordSearchError, schema, seal, type SearchChainEntry, type SearchSource, type Tenant } from '@aris/db'
import type { AppDeps } from './app.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
const NAMES = { brave: 'Brave', tavily: 'Tavily' } as const
const VERIFY_TIMEOUT_MS = 10_000

function needAdmin(ctx: Ctx) {
  if (!isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ quản trị mới xem hay đổi cài đặt tìm kiếm của công ty.' })
}

/** Thử khoá bằng một lời gọi nhỏ. Nhà cung cấp từ chối khoá (401, 403, 422) thì 'rejected'; lỗi khác (mạng, 429, 5xx) thì lỗi chung. */
async function verifyKey(ctx: Ctx, source: 'brave' | 'tavily', key: string): Promise<void> {
  const env = ctx.deps.env
  let res: Awaited<ReturnType<typeof modelFetch>>
  try {
    res = source === 'brave'
      ? await modelFetch(`${env.braveUrl}/res/v1/web/search`, { headers: { 'x-subscription-token': key, accept: 'application/json' }, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) }, env.modelEgress, 'q=test&count=1')
      : await modelFetch(`${env.tavilyUrl}/search`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'test', max_results: 1 }), signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) }, env.modelEgress)
  } catch {
    throw new ORPCError('BAD_GATEWAY', { message: `Không gọi được ${NAMES[source]} để thử khoá. Thử lại sau ít phút.` })
  }
  const status = res.status
  await res.body?.cancel().catch(() => {})
  if (status === 401 || status === 403 || status === 422) throw new ORPCError('BAD_REQUEST', { message: `${NAMES[source]} không nhận khoá này. Kiểm lại khoá rồi lưu lại.` })
  if (!res.ok) throw new ORPCError('BAD_GATEWAY', { message: `Không gọi được ${NAMES[source]} để thử khoá. Thử lại sau ít phút.` })
}

export async function orgSearchGet(ctx: Ctx) {
  needAdmin(ctx)
  // Giải khoá chỉ để biết có dùng được hay không; chỉ cờ có/không ra khỏi hàm.
  const c = await readSearchConfig(ctx.deps.systemDb, ctx.deps.env.masterKey, ctx.orgId, ctx.deps.env.deepseekHosts)
  const [o] = await ctx.deps.systemDb.select({ errors: schema.organization.searchErrors }).from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  // Lỗi do nhà cung cấp trả về có thể lặp lại khoá: che mọi khoá đã giải trước khi ra khỏi hàm.
  const secrets = [c.braveKey, c.tavilyKey, c.deepseek?.apiKey].filter((k): k is string => !!k)
  const mask = (text: string) => secrets.reduce((t, k) => t.split(k).join('••••'), text)
  const errors: Partial<Record<SearchSource, { at: string; message: string }>> = {}
  for (const [src, e] of Object.entries(o?.errors ?? {})) errors[src as SearchSource] = { at: e.at, message: mask(e.message) }
  return { chain: c.chain, hasBraveKey: !!c.braveKey, hasTavilyKey: !!c.tavilyKey, deepseekReady: !!c.deepseek, errors }
}

export async function orgSearchSetKey(ctx: Ctx, input: { source: 'brave' | 'tavily'; key: string | null }) {
  needAdmin(ctx)
  const col = input.source === 'brave' ? 'braveKey' : 'tavilyKey'
  let value: string | null = null
  if (input.key !== null) {
    const key = input.key.trim()
    await verifyKey(ctx, input.source, key)
    value = seal(ctx.deps.env.masterKey, key, `org:${ctx.orgId}:${input.source}`)
  }
  // Nhật ký cùng giao dịch: chỉ nguồn và có gỡ hay không, không bao giờ có khoá.
  await ctx.deps.systemDb.transaction(async (tx) => {
    await tx.update(schema.organization).set({ [col]: value }).where(eq(schema.organization.id, ctx.orgId))
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'org.search', targetKind: 'org', targetId: ctx.orgId, detail: { source: input.source, removed: input.key === null } })
  })
  // Khoá mới hay đã gỡ: lỗi cũ của nguồn này không còn đúng.
  await recordSearchError(ctx.deps.systemDb, ctx.orgId, input.source as SearchSource, null)
  return orgSearchGet(ctx)
}

export async function orgSearchSetChain(ctx: Ctx, input: { chain: SearchChainEntry[] }) {
  needAdmin(ctx)
  // Hợp đồng (zod) đã bắt buộc đủ bốn nguồn, không trùng.
  await ctx.deps.systemDb.transaction(async (tx) => {
    await tx.update(schema.organization).set({ searchChain: input.chain }).where(eq(schema.organization.id, ctx.orgId))
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'org.search', targetKind: 'org', targetId: ctx.orgId, detail: { chain: input.chain.map((e) => ({ source: e.source, enabled: e.enabled })) } })
  })
  return orgSearchGet(ctx)
}
