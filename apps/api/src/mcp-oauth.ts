import { open, seal } from '@aris/db'
import { checkConnectorUrl, CONNECTOR_EGRESS_DENIED, ConnectorEgressDenied, connectorFetch, ConnectorRedirected, type ConnectorEgress } from './connector-egress.ts'

/**
 * Máy chủ MCP dán tay theo chuẩn MCP (OAuth 2.1): thử gọi `initialize`; 401 thì đọc metadata tài nguyên được bảo vệ (RFC 9728),
 * rồi metadata máy chủ uỷ quyền (RFC 8414), rồi đăng ký client động (RFC 7591) nếu máy chủ cho. Mọi đường dẫn học được phải là
 * https công khai, qua luật mạng của kết nối (connectorFetch), có hạn giờ và trần kích thước.
 */

const CALL_TIMEOUT_MS = 10_000
const MAX_BYTES = 64 * 1024
/** tools/list của máy chủ nhiều thao tác dài hơn các phản hồi khác. */
const MAX_LIST_BYTES = 1024 * 1024
const PROTOCOL_VERSION = '2025-06-18'

export const MCP_MSG = {
  okNoAuth: 'Kết nối được, máy chủ không cần đăng nhập',
  needsLogin: 'Kết nối được, máy chủ cần đăng nhập',
  needsClient: 'Máy chủ này cần client đăng ký sẵn',
  notHttps: 'Địa chỉ máy chủ MCP phải là https.',
  okKey: 'Kết nối được bằng khoá',
  keyRefused: 'Máy chủ từ chối khi thử bằng khoá này. Kiểm lại khoá và tên header rồi thử lại.',
  redirected: 'Máy chủ chuyển hướng sang địa chỉ khác. Nhập địa chỉ cuối cùng (sau chuyển hướng) rồi thử lại.',
  keyRejected: 'Máy chủ không nhận khoá này (hoặc khoá thiếu quyền). Kiểm lại khoá và tên header rồi thử lại.',
  badHeader: 'Tên header không dùng được. Chỉ gồm chữ không dấu, số, gạch nối, và không trùng header của HTTP (Host, Cookie, Content-Type...).',
  badKey: 'Khoá không hợp lệ: từ 8 đến 4000 ký tự, một dòng, không có chữ có dấu.',
  denied: CONNECTOR_EGRESS_DENIED,
  unreachable: 'Không kết nối được máy chủ MCP. Kiểm lại đường dẫn rồi thử lại.',
  notMcp: 'Đường dẫn này không trả lời như một máy chủ MCP.',
  noAuthServer: 'Máy chủ cần đăng nhập nhưng không khai máy chủ uỷ quyền theo chuẩn MCP.',
  unsafe: 'Máy chủ uỷ quyền khai đường dẫn không an toàn (phải là https công khai, cổng 443).',
  noPkce: 'Máy chủ uỷ quyền không khai hỗ trợ PKCE (S256) nên aris không nối được.',
  mismatch: 'Metadata của máy chủ uỷ quyền không khớp: issuer hoặc đường dẫn đăng nhập, đổi mã nằm ở máy chủ khác. aris không nối máy chủ này.',
  clientIgnored: 'Kết nối được, máy chủ không cần đăng nhập. Client đã nhập không được dùng.',
  register: 'Không đăng ký được client với máy chủ uỷ quyền. Thử lại sau ít phút.',
} as const

/** Lỗi khi thử hay khám phá; `message` là câu tiếng Việt hiện được cho người dùng (không chứa phản hồi của máy chủ). */
export class McpSetupError extends Error {
  constructor(message: string) { super(message); this.name = 'McpSetupError' }
}

export interface McpAuthServer {
  /** issuer đã kiểm khớp metadata; mọi đường dẫn cùng origin với nó. */
  issuer: string
  /** Máy chủ khai `authorization_response_iss_parameter_supported`: trang trả về phải có `iss` đúng issuer (RFC 9207). */
  issParam: boolean
  authorizeUrl: string; tokenUrl: string; registrationUrl: string | null; revokeUrl: string | null
  scopes: string[]
  /** Định danh tài nguyên (RFC 8707) gửi kèm lúc xin quyền và đổi token. */
  resource: string
}
export type McpProbeResult = { status: 'ok_no_auth' } | { status: 'needs_login' | 'needs_client'; auth: McpAuthServer }

/**
 * Cấu hình OAuth của nguồn MCP trong `connector.oauth`. Chỉ khám phá (hay quản trị nhập client) ghi.
 * `clientSecret` (nếu có) đã mã hoá, AAD `connector:<id>:client_secret`; không bao giờ trả về web hay ghi log.
 */
export interface McpOAuthConfig {
  authorizeUrl: string; tokenUrl: string; clientId: string; clientSecret?: string
  /** Cách gửi secret lúc đổi mã, làm mới, thu hồi; không có thì gửi trong thân form. */
  tokenAuth?: TokenAuth
  revokeUrl?: string; scopes?: string[]; resource?: string
  issuer?: string; issParam?: boolean
}

export const clientSecretAad = (connectorId: string) => `connector:${connectorId}:client_secret`

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null)

/** GET một tài liệu JSON qua luật mạng của kết nối. Bị luật mạng chặn thì ném `unsafe`; không có hay hỏng thì null. */
async function getJson(url: string, egress: ConnectorEgress): Promise<Record<string, unknown> | null> {
  let r: Awaited<ReturnType<typeof connectorFetch>>
  try { r = await connectorFetch(url, { headers: { accept: 'application/json' }, timeoutMs: CALL_TIMEOUT_MS, maxBytes: MAX_BYTES }, egress) } catch (e) {
    if (e instanceof ConnectorEgressDenied) throw new McpSetupError(MCP_MSG.unsafe)
    return null
  }
  if (r.status !== 200 || r.truncated) return null
  try { return obj(JSON.parse(r.body)) } catch { return null }
}

/** Đường dẫn học được từ metadata: phải là https công khai (kiểm cả IP sau phân giải). */
async function safeUrl(raw: unknown, egress: ConnectorEgress): Promise<string> {
  const s = str(raw)
  try { await checkConnectorUrl(s, egress) } catch { throw new McpSetupError(MCP_MSG.unsafe) }
  return s
}

const authParam = (header: string, name: string) => new RegExp(`${name}="([^"]*)"`, 'i').exec(header)?.[1] ?? ''

function wellKnown(base: URL, name: string): string[] {
  const path = base.pathname.replace(/\/+$/, '')
  return path ? [`${base.origin}/.well-known/${name}${path}`, `${base.origin}/.well-known/${name}`] : [`${base.origin}/.well-known/${name}`]
}

/** Câu báo khi không gọi được máy chủ MCP. */
const callFailed = (e: unknown) => new McpSetupError(e instanceof ConnectorRedirected ? MCP_MSG.redirected : e instanceof ConnectorEgressDenied ? MCP_MSG.denied : MCP_MSG.unreachable)

/** Thông điệp JSON-RPC mang `id` trong thân phản hồi: JSON thường hay SSE. Không có hay hỏng thì null. */
function rpcReply(body: string, id: number): Record<string, unknown> | null {
  const events = body.trimStart().startsWith('{') ? [body]
    : body.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n'))
  for (const data of events) {
    try { const m = obj(JSON.parse(data)); if (m?.id === id) return m } catch { /* sự kiện không phải JSON */ }
  }
  return null
}

/** Thử máy chủ MCP ở `url`. Lỗi (bị chặn, không tới được, không phải MCP, metadata hỏng hay không an toàn) ném McpSetupError. */
export async function probeMcp(url: string, egress: ConnectorEgress): Promise<McpProbeResult> {
  let target: URL
  try { target = new URL(url) } catch { throw new McpSetupError(MCP_MSG.notHttps) }
  if (target.protocol !== 'https:') throw new McpSetupError(MCP_MSG.notHttps)
  let res: Awaited<ReturnType<typeof connectorFetch>>
  try {
    res = await connectorFetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'aris', version: '1.0.0' } } }),
      timeoutMs: CALL_TIMEOUT_MS, maxBytes: MAX_BYTES,
    }, egress)
  } catch (e) {
    throw callFailed(e)
  }
  if (res.status >= 200 && res.status < 300) {
    if (!res.body.includes('"jsonrpc"')) throw new McpSetupError(MCP_MSG.notMcp)
    return { status: 'ok_no_auth' }
  }
  // Không đưa mã HTTP vào câu báo: thử máy chủ không thành công cụ dò mạng.
  if (res.status !== 401) throw new McpSetupError(MCP_MSG.unreachable)

  // Metadata tài nguyên: theo header WWW-Authenticate, không có thì thử đường dẫn chuẩn.
  const challenge = res.headers['www-authenticate'] ?? ''
  const hinted = authParam(challenge, 'resource_metadata')
  let prm: Record<string, unknown> | null = null
  for (const u of hinted ? [hinted] : wellKnown(target, 'oauth-protected-resource')) {
    prm = await getJson(u, egress)
    if (prm) break
  }
  let issuer: string, resource = `${target.origin}${target.pathname.replace(/\/+$/, '')}`
  if (prm) {
    const declared = str(prm.resource)
    if (declared) {
      // Metadata phải nói về đúng máy chủ này (RFC 9728 §3.3).
      let same = false
      try { same = new URL(declared).origin === target.origin } catch { /* hỏng: không khớp */ }
      if (!same) throw new McpSetupError(MCP_MSG.noAuthServer)
      resource = declared
    }
    const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers.filter((s): s is string => typeof s === 'string') : []
    if (!servers[0]) throw new McpSetupError(MCP_MSG.noAuthServer)
    issuer = servers[0]
  } else {
    // Máy chủ đời cũ không có metadata tài nguyên: máy chủ uỷ quyền nằm cùng origin.
    issuer = target.origin
  }
  const issuerUrl = new URL(await safeUrl(issuer, egress))
  const asPath = issuerUrl.pathname.replace(/\/+$/, '')
  const candidates = asPath
    ? [`${issuerUrl.origin}/.well-known/oauth-authorization-server${asPath}`, `${issuerUrl.origin}/.well-known/openid-configuration${asPath}`, `${issuerUrl.origin}${asPath}/.well-known/openid-configuration`]
    : [`${issuerUrl.origin}/.well-known/oauth-authorization-server`, `${issuerUrl.origin}/.well-known/openid-configuration`]
  let meta: Record<string, unknown> | null = null
  for (const u of candidates) { meta = await getJson(u, egress); if (meta) break }
  if (!meta || !str(meta.authorization_endpoint) || !str(meta.token_endpoint)) throw new McpSetupError(MCP_MSG.noAuthServer)
  // Chuẩn MCP: không khai S256 (kể cả không khai gì) thì không nối.
  const methods = meta.code_challenge_methods_supported
  if (!Array.isArray(methods) || !methods.includes('S256')) throw new McpSetupError(MCP_MSG.noPkce)
  const scopeHint = authParam(challenge, 'scope')
  const scopes = scopeHint ? scopeHint.split(' ').filter(Boolean)
    : Array.isArray(prm?.scopes_supported) ? (prm.scopes_supported as unknown[]).filter((s): s is string => typeof s === 'string') : []
  const auth: McpAuthServer = {
    authorizeUrl: await safeUrl(meta.authorization_endpoint, egress),
    tokenUrl: await safeUrl(meta.token_endpoint, egress),
    registrationUrl: meta.registration_endpoint === undefined ? null : await safeUrl(meta.registration_endpoint, egress),
    revokeUrl: meta.revocation_endpoint === undefined ? null : await safeUrl(meta.revocation_endpoint, egress),
    scopes, resource, issuer: issuerUrl.href.replace(/\/+$/, ''), issParam: meta.authorization_response_iss_parameter_supported === true,
  }
  // Chống lẫn máy chủ uỷ quyền (mix-up): issuer trong metadata phải đúng issuer đã hỏi, và mọi đường dẫn nằm cùng origin với issuer.
  if (str(meta.issuer).replace(/\/+$/, '') !== auth.issuer) throw new McpSetupError(MCP_MSG.mismatch)
  for (const u of [auth.authorizeUrl, auth.tokenUrl, auth.registrationUrl, auth.revokeUrl]) if (u && new URL(u).origin !== issuerUrl.origin) throw new McpSetupError(MCP_MSG.mismatch)
  return { status: auth.registrationUrl ? 'needs_login' : 'needs_client', auth }
}

/**
 * Thử máy chủ MCP bằng khoá trước khi lưu: `initialize`, `notifications/initialized` rồi `tools/list` (có máy chủ chỉ đòi khoá từ bước sau).
 * 401, 403, hay lỗi JSON-RPC (kể cả trong HTTP 200) là không nhận; riêng -32601 ở tools/list là máy chủ không có tool.
 * Không theo chuyển hướng nên khoá chỉ tới đúng URL đã nhập. Lỗi ném McpSetupError với câu cố định, không mang khoá hay chữ của máy chủ.
 */
export async function checkMcpKey(url: string, headers: Record<string, string>, egress: ConnectorEgress): Promise<void> {
  const post = async (message: Record<string, unknown>, extra: Record<string, string> = {}, maxBytes = MAX_BYTES) => {
    let r: Awaited<ReturnType<typeof connectorFetch>>
    try {
      r = await connectorFetch(url, {
        method: 'POST', headers: { ...extra, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify({ jsonrpc: '2.0', ...message }), timeoutMs: CALL_TIMEOUT_MS, maxBytes,
      }, egress)
    } catch (e) {
      throw callFailed(e)
    }
    if (r.status === 401 || r.status === 403) throw new McpSetupError(MCP_MSG.keyRejected)
    return r
  }
  const init = await post({ id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'aris', version: '1.0.0' } } })
  if (init.status < 200 || init.status >= 300) throw new McpSetupError(MCP_MSG.unreachable)
  const hello = rpcReply(init.body, 1)
  if (!hello) throw new McpSetupError(MCP_MSG.notMcp)
  const result = obj(hello.result)
  if (!result) throw new McpSetupError(MCP_MSG.keyRefused)
  const session = init.headers['mcp-session-id']
  const next = { 'mcp-protocol-version': str(result.protocolVersion) || PROTOCOL_VERSION, ...(session ? { 'mcp-session-id': session } : {}) }
  await post({ method: 'notifications/initialized' }, next)
  const list = await post({ id: 2, method: 'tools/list', params: {} }, next, MAX_LIST_BYTES)
  const reply = rpcReply(list.body, 2)
  if (obj(reply?.error)?.code === -32601) return
  const ok = list.status >= 200 && list.status < 300
  // Danh sách quá lớn bị cắt giữa chừng nên không đọc được: lỗi không bao giờ lớn như vậy.
  if (!ok || (!list.truncated && !obj(reply?.result))) throw new McpSetupError(MCP_MSG.keyRefused)
}

/** Đăng ký client động (RFC 7591) với đường dẫn trả về của aris. Xin client công khai (PKCE); máy chủ vẫn cấp secret thì dùng secret đó. */
export type TokenAuth = 'client_secret_post' | 'client_secret_basic'
export interface McpClient { clientId: string; clientSecret: string | null; tokenAuth?: TokenAuth }

export async function registerMcpClient(registrationUrl: string, redirectUri: string, egress: ConnectorEgress): Promise<McpClient> {
  let r: Awaited<ReturnType<typeof connectorFetch>>
  try {
    r = await connectorFetch(registrationUrl, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_name: 'aris', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }),
      timeoutMs: CALL_TIMEOUT_MS, maxBytes: MAX_BYTES,
    }, egress)
  } catch (e) {
    throw new McpSetupError(e instanceof ConnectorEgressDenied ? MCP_MSG.unsafe : MCP_MSG.register)
  }
  if ((r.status !== 200 && r.status !== 201) || r.truncated) throw new McpSetupError(MCP_MSG.register)
  let j: Record<string, unknown> | null = null
  try { j = obj(JSON.parse(r.body)) } catch { /* hỏng */ }
  const clientId = str(j?.client_id)
  if (!clientId) throw new McpSetupError(MCP_MSG.register)
  const clientSecret = str(j?.client_secret) || null
  // Máy chủ cấp secret và nói cách gửi: theo đúng cách đó; mặc định gửi trong thân form.
  return { clientId, clientSecret, ...(clientSecret ? { tokenAuth: j?.token_endpoint_auth_method === 'client_secret_basic' ? 'client_secret_basic' as const : 'client_secret_post' as const } : {}) }
}

/** Dựng `connector.oauth` cho nguồn `connectorId`: secret mã hoá theo nguồn. */
export function mcpOAuthConfig(master: Buffer, connectorId: string, auth: McpAuthServer, client: McpClient): McpOAuthConfig {
  return {
    authorizeUrl: auth.authorizeUrl, tokenUrl: auth.tokenUrl, clientId: client.clientId,
    ...(client.clientSecret ? { clientSecret: seal(master, client.clientSecret, clientSecretAad(connectorId)), tokenAuth: client.tokenAuth ?? 'client_secret_post' } : {}),
    issuer: auth.issuer, ...(auth.issParam ? { issParam: true } : {}),
    ...(auth.revokeUrl ? { revokeUrl: auth.revokeUrl } : {}),
    ...(auth.scopes.length ? { scopes: auth.scopes } : {}),
    resource: auth.resource,
  }
}

/** Đọc `connector.oauth` của nguồn MCP; thiếu trường bắt buộc thì null. Secret được mở (chỉ dùng trong bộ nhớ của lời gọi). */
export function readMcpOAuth(master: Buffer, connectorId: string, raw: Record<string, unknown> | null): (Omit<McpOAuthConfig, 'clientSecret'> & { clientSecret: string | null }) | null {
  const o = raw ?? {}
  const authorizeUrl = str(o.authorizeUrl), tokenUrl = str(o.tokenUrl), clientId = str(o.clientId)
  if (!authorizeUrl || !tokenUrl || !clientId) return null
  const sealed = str(o.clientSecret)
  return {
    authorizeUrl, tokenUrl, clientId, clientSecret: sealed ? open(master, sealed, clientSecretAad(connectorId)) : null,
    revokeUrl: str(o.revokeUrl) || undefined, resource: str(o.resource) || undefined,
    tokenAuth: o.tokenAuth === 'client_secret_basic' ? 'client_secret_basic' : 'client_secret_post',
    issuer: str(o.issuer) || undefined, issParam: o.issParam === true,
    scopes: Array.isArray(o.scopes) ? o.scopes.filter((s): s is string => typeof s === 'string') : [],
  }
}

/**
 * Xác thực client khi gọi máy chủ token (đổi mã, làm mới, thu hồi): `form` thêm client_id (và secret khi gửi trong thân),
 * trả header Authorization khi gửi Basic (RFC 6749 §2.3.1: id và secret mã hoá form-urlencoded trước khi base64).
 */
export function applyClientAuth(form: URLSearchParams, c: { clientId: string; clientSecret: string | null; tokenAuth?: TokenAuth }): Record<string, string> {
  if (c.clientSecret && c.tokenAuth === 'client_secret_basic') {
    const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, '+')
    return { authorization: `Basic ${Buffer.from(`${enc(c.clientId)}:${enc(c.clientSecret)}`).toString('base64')}` }
  }
  form.set('client_id', c.clientId)
  if (c.clientSecret) form.set('client_secret', c.clientSecret)
  return {}
}
