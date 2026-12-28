/**
 * Bộ chuyển Composio phía api: mọi đường dẫn, tên header và hình dạng dữ liệu của API Composio (v3) nằm ở đây.
 * Giá trị là hiểu biết tốt nhất về API công khai; xác minh ở bước kiểm thật. Gốc API đổi được qua env (test trỏ Composio giả).
 *
 * Khoá công ty chỉ đi trong header tới Composio. Lỗi ném ra từ module này chỉ mang mã và trạng thái HTTP, không bao giờ mang khoá
 * hay thân phản hồi.
 */
import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { modelFetch, readJsonLimited, type ModelEgressPolicy } from '@aris/contracts/model-egress'
import { open, schema, type Db } from '@aris/db'

export const COMPOSIO_KEY_HEADER = 'x-api-key'
const TIMEOUT_MS = 10_000
const MAX_BYTES = 512 * 1024

/**
 * Cấu hình Composio của một nguồn `composio_app`, lưu trong `connector.oauth.composio` (không bí mật). Runtime đọc mcpServerId.
 * `keyFp`: dấu của khoá công ty đã tạo cấu hình này (keyFingerprint), để biết cấu hình còn hợp với khoá hiện tại không.
 */
export interface ComposioAppConfig { authConfigId: string; mcpServerId: string; keyFp: string }
export interface ComposioToolkit { slug: string; name: string; logo: string | null; description: string }
export interface ComposioAccount { id: string; status: string; userId: string; app: string; label: string | null }

/** `rejected`: Composio từ chối khoá (401, 403). `unavailable`: mạng, quá giờ, 5xx, phản hồi hỏng. `not_found`: 404. */
export class ComposioError extends Error {
  constructor(public code: 'rejected' | 'unavailable' | 'not_found' | 'bad_request', public status = 0) { super(`composio ${code}${status ? ` HTTP ${status}` : ''}`); this.name = 'ComposioError' }
}

export interface ComposioCtx { baseUrl: string; key: string; egress: ModelEgressPolicy }

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const httpsOrNull = (v: unknown) => { try { return new URL(str(v)).protocol === 'https:' ? str(v) : null } catch { return null } }

async function call(c: ComposioCtx, method: string, pathAndQuery: string, body?: unknown): Promise<Record<string, unknown>> {
  // Bộ lọc mạng không nhận `?` trong URL: chuỗi query (do mã này dựng) đi riêng.
  const [path, search] = pathAndQuery.split('?', 2) as [string, string | undefined]
  let res: Awaited<ReturnType<typeof modelFetch>>
  try {
    res = await modelFetch(`${c.baseUrl}${path}`, {
      method, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { [COMPOSIO_KEY_HEADER]: c.key, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }, c.egress, search || undefined)
  } catch { throw new ComposioError('unavailable') }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new ComposioError(res.status === 401 || res.status === 403 ? 'rejected' : res.status === 404 ? 'not_found' : res.status < 500 && res.status !== 429 ? 'bad_request' : 'unavailable', res.status)
  }
  try { return obj(await readJsonLimited<unknown>(res, MAX_BYTES)) } catch { throw new ComposioError('unavailable', res.status) }
}

const toolkitOf = (t: unknown): ComposioToolkit | null => {
  const o = obj(t), meta = obj(o.meta)
  const slug = str(o.slug), name = str(o.name)
  if (!slug || !name) return null
  const d = str(meta.description).trim()
  return { slug, name, logo: httpsOrNull(meta.logo), description: d.length > 160 ? `${d.slice(0, 160)}…` : d }
}
const items = (j: Record<string, unknown>) => (Array.isArray(j.items) ? j.items : [])

/** Thử khoá bằng một lời gọi đọc nhẹ. */
export async function verifyKey(c: ComposioCtx): Promise<void> {
  await call(c, 'GET', '/api/v3/toolkits?limit=1')
}

export async function listToolkits(c: ComposioCtx, q?: string): Promise<ComposioToolkit[]> {
  const p = new URLSearchParams({ limit: '50' })
  if (q) p.set('search', q)
  return items(await call(c, 'GET', `/api/v3/toolkits?${p}`)).map(toolkitOf).filter((t): t is ComposioToolkit => t !== null)
}

export async function getToolkit(c: ComposioCtx, slug: string): Promise<ComposioToolkit | null> {
  try { return toolkitOf(await call(c, 'GET', `/api/v3/toolkits/${encodeURIComponent(slug)}`)) } catch (e) {
    if (e instanceof ComposioError && e.code === 'not_found') return null
    throw e
  }
}

/** Cấu hình xác thực (dùng ứng dụng OAuth do Composio quản lý) và máy chủ MCP cho một app trong dự án Composio của công ty. */
export async function setupApp(c: ComposioCtx, slug: string): Promise<Omit<ComposioAppConfig, 'keyFp'>> {
  const existing = items(await call(c, 'GET', `/api/v3/auth_configs?toolkit_slug=${encodeURIComponent(slug)}`))
    .map(obj).find((a) => str(a.id) && (!a.status || a.status === 'ENABLED') && str(obj(a.toolkit).slug) === slug)
  let authConfigId = str(existing?.id)
  if (!authConfigId) {
    const made = await call(c, 'POST', '/api/v3/auth_configs', { toolkit: { slug }, auth_config: { type: 'use_composio_managed_auth' } })
    authConfigId = str(obj(made.auth_config).id)
  }
  if (!authConfigId) throw new ComposioError('unavailable')
  const server = await call(c, 'POST', '/api/v3/mcp/servers', { name: `aris-${slug}-${Date.now().toString(36)}`, auth_config_ids: [authConfigId] })
  const mcpServerId = str(server.id)
  if (!mcpServerId) throw new ComposioError('unavailable')
  return { authConfigId, mcpServerId }
}

/** Liên kết nối của Composio (trang đăng nhập do Composio lưu trữ) cho một người. `userId` là id nội bộ của aris. */
export async function createLink(c: ComposioCtx, p: { authConfigId: string; userId: string; callbackUrl: string }): Promise<{ redirectUrl: string; accountId: string }> {
  const j = await call(c, 'POST', '/api/v3/connected_accounts/link', { auth_config_id: p.authConfigId, user_id: p.userId, callback_url: p.callbackUrl })
  const redirectUrl = httpsOrNull(j.redirect_url), accountId = str(j.connected_account_id)
  if (!redirectUrl || !accountId) throw new ComposioError('unavailable')
  return { redirectUrl, accountId }
}

/** Nhãn tài khoản nếu Composio có (email, tên người dùng). */
const labelOf = (j: Record<string, unknown>) => {
  for (const src of [obj(j.data), obj(obj(j.state).val), obj(j.params)]) {
    for (const k of ['email', 'user_email', 'account_email', 'username', 'login']) { const v = str(src[k]).trim(); if (v) return v.slice(0, 200) }
  }
  return null
}

export async function getAccount(c: ComposioCtx, id: string): Promise<ComposioAccount> {
  const j = await call(c, 'GET', `/api/v3/connected_accounts/${encodeURIComponent(id)}`)
  return { id: str(j.id), status: str(j.status), userId: str(j.user_id), app: str(obj(j.toolkit).slug), label: labelOf(j) }
}

/** Xoá mọi tài khoản của người này với app này ở Composio (ngắt kết nối). Cố gắng tối đa: nơi gọi nuốt lỗi. */
export async function deleteAccounts(c: ComposioCtx, p: { userId: string; app: string }): Promise<void> {
  const q = new URLSearchParams({ user_ids: p.userId, toolkit_slugs: p.app })
  for (const a of items(await call(c, 'GET', `/api/v3/connected_accounts?${q}`)).map(obj)) {
    // Đóng khi nghi ngờ: Composio bỏ qua hay đổi tên bộ lọc thì vẫn chỉ xoá tài khoản ghi rõ đúng người và đúng app.
    if (str(a.user_id) !== p.userId || str(obj(a.toolkit).slug) !== p.app) continue
    if (str(a.id)) await call(c, 'DELETE', `/api/v3/connected_accounts/${encodeURIComponent(str(a.id))}`)
  }
}

/** Khoá đã lưu không mở được (khoá chính đổi, dữ liệu hỏng): quản trị cần nhập lại khoá. */
export class ComposioKeyUnreadable extends Error {
  constructor() { super('khoá Composio của công ty không mở được'); this.name = 'ComposioKeyUnreadable' }
}
export const KEY_UNREADABLE_MSG = 'Khoá Composio của công ty không đọc được. Nhờ quản trị nhập lại khoá trong Kết nối của công ty.'

/** Khoá Composio của công ty, mở bằng khoá chính. Chỉ đọc qua systemDb sau khi nơi gọi đã kiểm người dùng thuộc công ty. */
export async function orgComposioKey(sys: Db, master: Buffer, orgId: string): Promise<string | null> {
  const [o] = await sys.select({ key: schema.organization.composioKey }).from(schema.organization).where(eq(schema.organization.id, orgId))
  if (!o?.key) return null
  try { return open(master, o.key, `org:${orgId}:composio`) } catch { throw new ComposioKeyUnreadable() }
}

/** Dấu của khoá (HMAC bằng khoá chính, cắt 32 ký tự hex): so khoá mà không lưu khoá; không dựng lại được khoá từ dấu. */
export const keyFingerprint = (master: Buffer, key: string) => createHmac('sha256', master).update(`composio-key:${key}`).digest('hex').slice(0, 32)

/** Cấu hình Composio trong `connector.oauth`; thiếu hay hỏng thì null. */
export function appConfigOf(oauth: Record<string, unknown> | null): ComposioAppConfig | null {
  const c = obj(obj(oauth).composio)
  return str(c.authConfigId) && str(c.mcpServerId) && str(c.keyFp) ? { authConfigId: str(c.authConfigId), mcpServerId: str(c.mcpServerId), keyFp: str(c.keyFp) } : null
}
