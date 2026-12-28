import { Client, InsufficientScopeError, StreamableHTTPClientTransport, type FetchLike } from '@modelcontextprotocol/client'
import { eq, sql } from 'drizzle-orm'
import { mcpKeyHeaders, readMcpKeyAuth, type McpKeyAuth } from '@aris/contracts'
import { apiSecretOf, connectionTokens, GOOGLE_MCP_URLS, GOOGLE_OAUTH, open, schema, setConnectionStatus, storeRefreshedTokens, type Db, type GoogleMcpKind, type Tx } from '@aris/db'
import { safeFetch, type SafeFetchOptions } from '../secrets/egress.ts'
import { COMPOSIO_KEY_HEADER, composioKeyOf, ComposioKeyUnreadable, composioMcpUrl, mcpServerIdOf } from './composio.ts'

export type { FetchLike }

/** Làm mới khi token còn dưới 5 phút. */
export const REFRESH_WINDOW_MS = 5 * 60_000

/** Luật mạng cho kết nối: luật của safeFetch, cộng chỗ cho test trỏ điểm cuối Google sang máy chủ giả. */
export interface ConnectorNet extends SafeFetchOptions {
  google?: { tokenUrl?: string; mcpUrls?: Partial<Record<GoogleMcpKind, string>>; driveApiUrl?: string }
  composio?: { baseUrl?: string }
}

/** Mã riêng của module, cộng mã của bộ lọc mạng (DENIED, TIMEOUT, NETWORK) giữ nguyên để nơi gọi phân biệt được. */
export type ConnectorErrorCode = 'NEEDS_REAUTH' | 'TOO_LARGE' | 'NOT_FOUND' | 'UNSUPPORTED' | 'REFRESH_UNAVAILABLE' | 'MCP_ERROR' | 'NO_COMPOSIO_KEY' | 'COMPOSIO_KEY_REJECTED' | 'COMPOSIO_KEY_UNREADABLE' | 'DENIED' | 'TIMEOUT' | 'NETWORK' | (string & {})
/** Lỗi của module kết nối. Thông điệp không bao giờ chứa token; NEEDS_REAUTH chỉ có đúng chữ đó. */
export class ConnectorError extends Error {
  /** Chỉ với NEEDS_REAUTH: 401 (thử làm mới được) hay thiếu scope (phải nối lại để cấp thêm quyền). */
  reason?: 'unauthorized' | 'insufficient_scope'
  /** Mã HTTP máy chủ trả cho lời gọi (khi biết). */
  status?: number
  /** Mã lỗi JSON-RPC (số) khi máy chủ trả error trong phản hồi (do máy chủ viết; chỉ để phân biệt lỗi giao thức rõ ràng). */
  rpcCode?: number
  /** Mã HTTP của POST cuối cùng bất kỳ (initialize, tools/list...): CHỈ để biết lỗi tạm ở nhánh chưa gửi tools/call; không phải mã của tools/call (đó là `status`). */
  lastStatus?: number
  /** Yêu cầu tools/call đã qua chuyển hướng: đã tới máy chủ, mọi lỗi sau đó không chắc thao tác chưa chạy. */
  passed?: boolean
  constructor(public code: ConnectorErrorCode, message: string = code) { super(message); this.name = 'ConnectorError' }
}
const needsReauth = (reason?: ConnectorError['reason'], passed?: boolean) => {
  const e = new ConnectorError('NEEDS_REAUTH')
  if (reason) e.reason = reason
  if (passed) e.passed = true
  return e
}

/** Mã lỗi hệ thống / SDK về mã của module: lỗi mạng và hết giờ. */
const NET_CODES: Record<string, 'NETWORK' | 'TIMEOUT'> = { REQUEST_TIMEOUT: 'TIMEOUT', ETIMEDOUT: 'TIMEOUT', ENOTFOUND: 'NETWORK', EAI_AGAIN: 'NETWORK', ECONNRESET: 'NETWORK', ECONNREFUSED: 'NETWORK' }
const isToolsCall = (body: string): boolean => { try { return (JSON.parse(body) as { method?: unknown })?.method === 'tools/call' } catch { return false } }
/** Điều fetchFn thấy ở POST tools/call: nguồn duy nhất của mã HTTP và của việc đã qua chuyển hướng. */
export interface CallRecord { status?: number; passed?: boolean; /** Mã HTTP của mọi POST (chỉ dùng ở nhánh chưa gửi tools/call). */ lastStatus?: number }

/**
 * Bọc safeFetch thành `fetch` cho MCP client: chỉ POST (và DELETE khi client kết thúc phiên).
 * GET trả 405 tại chỗ để client bỏ luồng SSE độc lập (safeFetch gom cả thân, không giữ luồng mở).
 * Thân phản hồi đã gom đủ được dựng lại thành `Response`; SSE trả cho POST vẫn đọc được vì cả luồng nằm trong thân.
 */
export function mcpFetch(net: SafeFetchOptions, rec?: CallRecord): FetchLike {
  return async (url, init) => {
    init?.signal?.throwIfAborted()
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method === 'GET') return new Response(null, { status: 405, headers: { allow: 'POST' } })
    if (method !== 'POST' && method !== 'DELETE') throw new ConnectorError('MCP_ERROR', `không hỗ trợ phương thức ${method}`)
    const body = init?.body
    if (body !== undefined && body !== null && typeof body !== 'string') throw new ConnectorError('MCP_ERROR', 'thân yêu cầu phải là chuỗi')
    const headers: Record<string, string> = {}
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v })
    // Chỉ ghi lại đúng POST của tools/call: mã HTTP và việc đã qua chuyển hướng.
    const isCall = rec !== undefined && method === 'POST' && typeof body === 'string' && isToolsCall(body)
    let r: Awaited<ReturnType<typeof safeFetch>>
    try { r = await safeFetch(String(url), { method, headers, body: body ?? undefined }, net) } catch (e) {
      if (isCall && ((e as { hops?: unknown }).hops as number | undefined)! > 0) rec.passed = true
      // Lỗi hệ thống thô của mạng (DNS ném lỗi, nối bị từ chối/đứt): chuẩn hoá để nơi gọi phân biệt được.
      const mapped = !(e instanceof ConnectorError) && typeof (e as { code?: unknown })?.code === 'string' ? NET_CODES[(e as { code: string }).code] : undefined
      if (mapped) throw new ConnectorError(mapped, e instanceof Error ? e.message : String(e))
      throw e
    }
    if (rec && method === 'POST') rec.lastStatus = r.status
    if (isCall) { rec.status = r.status; if ((r.hops ?? 0) > 0) rec.passed = true }
    if (r.truncated) throw new ConnectorError('TOO_LARGE', 'phản hồi của máy chủ MCP vượt trần kích thước')
    const noBody = r.status === 204 || r.status === 205 || r.status === 304
    return new Response(noBody ? null : r.body, { status: r.status, headers: r.headers })
  }
}

/** Che token ở mọi dạng hay gặp (thô, URL-encoded, base64) trong một chuỗi. */
export function scrubSecrets(text: string, secrets: string[]): string {
  return secrets.reduce((out, s) => scrub(out, s), text)
}

/** Che bí mật trong mọi chuỗi của một giá trị JSON (mô tả, schema tham số do máy chủ ngoài viết). */
export function scrubDeep<T>(v: T, secrets: string[]): T {
  if (!secrets.length) return v
  const walk = (x: unknown): unknown => typeof x === 'string' ? scrubSecrets(x, secrets)
    : Array.isArray(x) ? x.map(walk)
      : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [scrubSecrets(k, secrets), walk(y)])) : x
  return walk(v) as T
}

function scrub(text: string, token: string): string {
  if (!token) return text
  let out = text
  for (const form of new Set([token, encodeURIComponent(token), JSON.stringify(token).slice(1, -1), Buffer.from(token).toString('base64'), Buffer.from(token).toString('base64url')])) out = out.split(form).join('[đã che]')
  return out
}

/** Lỗi ném ra từ client: dựng lại lỗi mới chỉ với mã và thông điệp đã che; bỏ cause, stack gốc và dữ liệu kèm (có thể chứa thân phản hồi). */
function cleanError(e: unknown, token: string): Error {
  if (e instanceof ConnectorError) { const c = new ConnectorError(e.code, scrub(e.message, token)); if (e.status) c.status = e.status; if (e.passed) c.passed = true; if (e.rpcCode !== undefined) c.rpcCode = e.rpcCode; return c }
  const rawCode = (e as { code?: unknown })?.code
  const code = typeof rawCode === 'string' ? (NET_CODES[rawCode] ?? rawCode) : 'MCP_ERROR'
  const raw = e instanceof Error ? e.message : String(e)
  const message = scrub(raw, token).slice(0, 500)
  const err = new ConnectorError(code, message)
  const rpc = (e as { code?: unknown })?.code
  if (typeof rpc === 'number') err.rpcCode = rpc
  // Mã HTTP không đọc từ lời lỗi hay data của SDK (máy chủ tự viết được): openClient lấy từ fetchFn ở đúng POST tools/call.
  return err
}

/**
 * Mở một phiên MCP Streamable HTTP tới `url` với `Authorization: Bearer <token>`, chạy `fn`, rồi đóng.
 * Mọi lời gọi ra ngoài qua safeFetch. Máy chủ trả 401 thì ném NEEDS_REAUTH; lỗi khác đã che token.
 */
export function withClient<T>(url: string, token: string, net: SafeFetchOptions, fn: (client: Client) => Promise<T>): Promise<T> {
  return openClient(url, { authorization: `Bearer ${token}` }, token, net, fn)
}

/** Như withClient nhưng với header xác thực tuỳ ý (Composio: khoá công ty trong x-api-key). `secret` được che trong mọi lỗi. */
async function openClient<T>(url: string, headers: Record<string, string>, secret: string, net: SafeFetchOptions, fn: (client: Client) => Promise<T>): Promise<T> {
  let unauthorized = false, insufficientScope = false
  const rec: CallRecord = {}
  const base = mcpFetch(net, rec)
  const fetchFn: FetchLike = async (u, i) => {
    const r = await base(u, i)
    if (r.status === 401) unauthorized = true
    if (r.status === 403 && /insufficient_scope/i.test(r.headers.get('www-authenticate') ?? '')) insufficientScope = true
    return r
  }
  const transport = new StreamableHTTPClientTransport(new URL(url), { fetch: fetchFn, requestInit: { headers } })
  const client = new Client({ name: 'aris', version: '1.0.0' })
  try {
    await client.connect(transport)
    return await fn(client)
  } catch (e) {
    // Thiếu scope: SDK ném InsufficientScopeError (không có OAuth provider để tự xin thêm); người dùng phải nối lại.
    const tag = (err: ConnectorError): ConnectorError => { if (rec.passed) err.passed = true; return err }
    if (insufficientScope || e instanceof InsufficientScopeError) throw tag(needsReauth('insufficient_scope'))
    if (unauthorized) throw tag(needsReauth('unauthorized'))
    const err = tag(cleanError(e, secret) as ConnectorError)
    if (rec.status !== undefined && rec.status >= 400 && !err.status) err.status = rec.status
    if (rec.lastStatus !== undefined) err.lastStatus = rec.lastStatus
    throw err
  } finally {
    await client.close().catch(() => {})
  }
}

interface Target {
  id: string; orgId: string; userId: string; status: string; kind: string; url: string | null; oauth: Record<string, unknown> | null
  connectorId: string
  /** Kết nối có giữ access token (máy chủ MCP không cần đăng nhập thì không). */
  hasAccess: boolean
}

async function targetOf(db: Db, connectionId: string): Promise<Target> {
  const [r] = await db.select({
    id: schema.connection.id, orgId: schema.connection.orgId, userId: schema.connection.userId,
    // Kết nối đã tắt thì không đường nào được lấy token; trạng thái lưu giữ nguyên để bật lại là dùng tiếp.
    status: sql<string>`case when ${schema.connection.disabledAt} is null then ${schema.connection.status} else 'disabled' end`,
    kind: schema.connector.kind, url: schema.connector.url, oauth: schema.connector.oauth,
    connectorId: schema.connection.connectorId, hasAccess: sql<boolean>`${schema.connection.accessToken} is not null`,
  }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId)).where(eq(schema.connection.id, connectionId))
  if (!r) throw new ConnectorError('NOT_FOUND', 'không tìm thấy kết nối')
  return r
}

/** URL máy chủ MCP của kết nối. */
export function mcpUrlOf(t: { kind: string; url: string | null }, net: ConnectorNet): string {
  if (t.kind === 'google_gmail' || t.kind === 'google_calendar') return net.google?.mcpUrls?.[t.kind] ?? GOOGLE_MCP_URLS[t.kind]
  if (t.kind === 'mcp' && t.url) return t.url
  throw new ConnectorError('UNSUPPORTED', `nguồn loại ${t.kind} chưa gọi được qua MCP client`)
}

async function hasRefreshToken(db: Db, id: string): Promise<boolean> {
  const [r] = await db.select({ refresh: schema.connection.refreshToken }).from(schema.connection).where(eq(schema.connection.id, id))
  return !!r?.refresh
}

async function markNeedsReauth(db: Db, id: string): Promise<void> {
  await db.transaction((tx) => setConnectionStatus(tx, id, 'needs_reauth'))
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

interface RefreshClient { tokenUrl: string; clientId: string; clientSecret: string | null; extra?: Record<string, string>; basic?: boolean }

/**
 * Client OAuth dùng để làm mới: Google lấy ứng dụng của công ty (secret mở từ DB); MCP dán tay lấy client trong connector.oauth
 * (api ghi khi khám phá): client công khai, hay client mật với secret mã hoá AAD `connector:<id>:client_secret`; kèm `resource` (RFC 8707).
 * Secret không mở được (hỏng, hay cấu hình chép từ nguồn khác): coi như không có client, cần nối lại.
 */
async function refreshClientOf(db: Db | Tx, master: Buffer, net: ConnectorNet, t: Target): Promise<RefreshClient | null> {
  if (t.kind === 'google_gmail' || t.kind === 'google_calendar' || t.kind === 'google_drive') {
    const [org] = await db.select({ id: schema.organization.googleClientId, secret: schema.organization.googleClientSecret }).from(schema.organization).where(eq(schema.organization.id, t.orgId))
    if (!org?.id || !org.secret) return null
    return { tokenUrl: net.google?.tokenUrl ?? GOOGLE_OAUTH.tokenUrl, clientId: org.id, clientSecret: open(master, org.secret, `org:${t.orgId}:google_secret`) }
  }
  if (t.kind === 'mcp') {
    const tokenUrl = str(t.oauth?.tokenUrl), clientId = str(t.oauth?.clientId), sealed = str(t.oauth?.clientSecret), resource = str(t.oauth?.resource)
    if (!tokenUrl || !clientId) return null
    let clientSecret: string | null = null
    if (sealed) { try { clientSecret = open(master, sealed, `connector:${t.connectorId}:client_secret`) } catch { return null } }
    // tokenAuth do api ghi theo phản hồi đăng ký client động: client_secret_basic thì gửi secret trong header Basic.
    return { tokenUrl, clientId, clientSecret, extra: resource ? { resource } : undefined, basic: !!clientSecret && t.oauth?.tokenAuth === 'client_secret_basic' }
  }
  return null
}

/** Hàng đợi làm mới theo kết nối trong tiến trình: làm mới thường và làm mới ép xếp cùng một hàng. */
const queues = new Map<string, Promise<unknown>>()

/**
 * Access token dùng được của kết nối. Còn dưới 5 phút (hay đã hết) thì làm mới bằng refresh token và lưu token mới.
 * Máy chủ OAuth từ chối, không có refresh token hay không có client: đặt needs_reauth và ném NEEDS_REAUTH.
 * Lỗi mạng hay 5xx khi làm mới không đổi trạng thái: token cũ còn hạn thì dùng tiếp, hết hạn thì ném REFRESH_UNAVAILABLE.
 * Mọi lần làm mới của một kết nối (thường hay ép, trong tiến trình này hay tiến trình khác) nối đuôi nhau: refresh token có thể bị xoay,
 * dùng một refresh token hai lần thì lần sau bị từ chối và kết nối thành cần nối lại oan.
 */
export function freshToken(db: Db, master: Buffer, net: ConnectorNet, connectionId: string): Promise<string> {
  return serial(connectionId, () => doFreshToken(db, master, net, connectionId))
}

/**
 * Máy chủ MCP từ chối `rejected` (401) dù token chưa tới hạn làm mới (vd. nhà cung cấp không trả expires_in nên expiresAt null):
 * làm mới ngay một lần. Token đã lưu khác `rejected` (lời gọi khác vừa làm mới) thì dùng luôn.
 * Luật lỗi như freshToken, trừ một điều: lỗi tạm thời không trả lại token cũ vì máy chủ đã từ chối nó.
 */
export function forceRefresh(db: Db, master: Buffer, net: ConnectorNet, connectionId: string, rejected: string): Promise<string> {
  return serial(connectionId, () => doFreshToken(db, master, net, connectionId, rejected))
}

function serial<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve()
  const p = prev.catch(() => {}).then(run)
  const tail = p.catch(() => {})
  queues.set(key, tail)
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key) })
  return p
}

/** Hạn cho cả lời gọi làm mới token: không quá 15 giây dù thời gian chờ chung của kết nối dài hơn. */
const REFRESH_DEADLINE_MAX_MS = 15_000
const refreshDeadlineMs = (net: { timeoutMs: number }) => Math.min(net.timeoutMs, REFRESH_DEADLINE_MAX_MS)
/** Chờ khoá làm mới (một lần làm mới khác đang chạy) và mỗi câu lệnh trong giao dịch: đủ cho một lần làm mới khác xong, không treo kết nối của pool mãi. */
const refreshLockMs = (net: { timeoutMs: number }) => refreshDeadlineMs(net) * 2 + 1000

function withinDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ConnectorError('TIMEOUT', 'quá hạn khi làm mới token')), ms) })
  // Lời gọi bị bỏ vẫn có thể lỗi sau: nuốt để không thành lỗi không ai bắt.
  p.catch(() => {})
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** Postgres huỷ vì quá lock_timeout (55P03) hay statement_timeout (57014). */
const isPgTimeout = (e: unknown) => { const code = (e as { code?: unknown; cause?: { code?: unknown } })?.code ?? (e as { cause?: { code?: unknown } })?.cause?.code; return code === '55P03' || code === '57014' }

/** Còn bao lâu thì phải làm mới: bị ép thì coi token như đã hết (0), không hạn thì vô hạn. */
const leftOf = (tok: { expiresAt: Date | null }, forced: boolean) => forced ? 0 : tok.expiresAt === null ? Infinity : tok.expiresAt.getTime() - Date.now()

async function doFreshToken(db: Db, master: Buffer, net: ConnectorNet, connectionId: string, rejected?: string): Promise<string> {
  const t = await targetOf(db, connectionId)
  if (t.status !== 'ok') throw needsReauth()
  const seen = await db.transaction((tx) => connectionTokens(tx, master, connectionId))
  const forced = rejected !== undefined
  if (forced && seen.access !== rejected) return seen.access
  if (leftOf(seen, forced) > REFRESH_WINDOW_MS) return seen.access
  // Cần làm mới: khoá theo kết nối trong DB (tiến trình khác cũng làm mới được), đọc lại trong khoá rồi mới làm mới và lưu.
  // Hạn khoá và câu lệnh chỉ trong giao dịch này (SET LOCAL): chờ khoá quá lâu hay câu lệnh treo thì huỷ, trả kết nối về pool.
  const limit = `${refreshLockMs(net)}ms`
  let out: string | 'reauth'
  try {
    out = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', ${limit}, true), set_config('statement_timeout', ${limit}, true)`)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`connection-refresh:${connectionId}`}))`)
      return refreshLocked(tx, master, net, t, rejected)
    })
  } catch (e) {
    if (!isPgTimeout(e)) throw e
    // Lần làm mới khác giữ khoá quá lâu: như lỗi mạng, token cũ còn hạn thì dùng tiếp.
    if (!forced && leftOf(seen, false) > 0) return seen.access
    throw new ConnectorError('REFRESH_UNAVAILABLE', 'đang chờ một lần làm mới token khác quá lâu')
  }
  if (out === 'reauth') throw needsReauth()
  return out
}

/** Trong khoá: lời gọi khác vừa làm mới thì dùng token của nó; không thì làm mới bằng refresh token và lưu. 'reauth': đã đặt needs_reauth (ném sau khi giao dịch xong). */
async function refreshLocked(tx: Tx, master: Buffer, net: ConnectorNet, t: Target, rejected: string | undefined): Promise<string | 'reauth'> {
  const connectionId = t.id
  const [row] = await tx.select({ status: schema.connection.status, disabledAt: schema.connection.disabledAt }).from(schema.connection).where(eq(schema.connection.id, connectionId))
  if (row?.status !== 'ok' || row.disabledAt) return 'reauth'
  const tok = await connectionTokens(tx, master, connectionId)
  const forced = rejected !== undefined
  if (forced && tok.access !== rejected) return tok.access
  const left = leftOf(tok, forced)
  if (left > REFRESH_WINDOW_MS) return tok.access
  const c = tok.refresh === null ? null : await refreshClientOf(tx, master, net, t)
  if (!c || tok.refresh === null) { await setConnectionStatus(tx, connectionId, 'needs_reauth'); return 'reauth' }

  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh })
  const auth: Record<string, string> = {}
  if (c.basic) {
    // RFC 6749 §2.3.1: id và secret mã hoá form-urlencoded rồi mới base64.
    const enc = (v: string) => encodeURIComponent(v).replace(/%20/g, '+')
    auth.authorization = `Basic ${Buffer.from(`${enc(c.clientId)}:${enc(c.clientSecret!)}`).toString('base64')}`
  } else {
    form.set('client_id', c.clientId)
    if (c.clientSecret) form.set('client_secret', c.clientSecret)
  }
  for (const [k, v] of Object.entries(c.extra ?? {})) form.set(k, v)
  let res: Awaited<ReturnType<typeof safeFetch>>
  try {
    // Một hạn cho cả lời gọi (phân giải DNS, chuyển hướng, đọc thân): giao dịch đang giữ khoá và một kết nối của pool trong lúc chờ.
    res = await withinDeadline(safeFetch(c.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...auth }, body: form.toString() }, { ...net, maxBytes: Math.min(net.maxBytes, 64 * 1024) }), refreshDeadlineMs(net))
  } catch {
    // Mạng chập chờn không phải lỗi của người dùng: không bắt nối lại.
    if (left > 0) return tok.access
    throw new ConnectorError('REFRESH_UNAVAILABLE', 'không gọi được máy chủ OAuth để làm mới token')
  }
  if (res.status >= 500 || res.status === 429) {
    if (left > 0) return tok.access
    throw new ConnectorError('REFRESH_UNAVAILABLE', `máy chủ OAuth trả HTTP ${res.status} khi làm mới token`)
  }
  let body: Record<string, unknown> | null = null
  try { const j = JSON.parse(res.body) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) body = j as Record<string, unknown> } catch { /* thân hỏng: coi như từ chối */ }
  const access = str(body?.access_token)
  if (res.status !== 200 || res.truncated || !access) { await setConnectionStatus(tx, connectionId, 'needs_reauth'); return 'reauth' }
  const expiresIn = typeof body!.expires_in === 'number' ? body!.expires_in : Number(str(body!.expires_in) || NaN)
  await storeRefreshedTokens(tx, master, connectionId, {
    access, refresh: str(body!.refresh_token) || null,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null,
  })
  return access
}

/**
 * Mở phiên MCP cho một kết nối: lấy token còn hạn (tự làm mới), gọi `fn`.
 * Máy chủ trả 401 mà kết nối có refresh token: ép làm mới một lần rồi chạy lại `fn` một lần
 * (401 nghĩa là máy chủ chưa làm gì nên chạy lại an toàn). Làm mới bị từ chối hay vẫn 401: needs_reauth, ném NEEDS_REAUTH.
 * Thiếu scope (403 insufficient_scope): needs_reauth ngay, không làm mới (token mới vẫn cùng scope).
 */
export async function withConnection<T>(db: Db, master: Buffer, net: ConnectorNet, connectionId: string, fn: (client: Client, target: { kind: string }) => Promise<T>): Promise<T> {
  const t = await targetOf(db, connectionId)
  if (t.kind === 'composio_app') return withComposio(db, master, net, t, fn)
  const url = mcpUrlOf(t, net)
  if (t.kind === 'mcp' && t.oauth === null && !t.hasAccess) return withoutAuth(db, net, t, url, fn)
  const keyAuth = t.kind === 'mcp' ? readMcpKeyAuth(t.oauth) : null
  if (keyAuth) return withKey(db, master, net, t, url, keyAuth, fn)
  const run = (token: string) => withClient(url, token, net, (c) => fn(c, { kind: t.kind }))
  const isReauth = (e: unknown): e is ConnectorError => e instanceof ConnectorError && e.code === 'NEEDS_REAUTH'
  const token = await freshToken(db, master, net, connectionId)
  try {
    return await run(token)
  } catch (e) {
    if (!isReauth(e)) throw e
    // passed: tools/call đã qua chuyển hướng nên chặng trước có thể đã chạy thao tác: không chạy lại fn, chỉ báo cần nối lại.
    if (e.passed || e.reason !== 'unauthorized' || !(await hasRefreshToken(db, connectionId))) { await markNeedsReauth(db, connectionId); throw needsReauth(e.reason, e.passed) }
  }
  // forceRefresh tự đặt needs_reauth khi bị từ chối; lỗi tạm thời (REFRESH_UNAVAILABLE) để nguyên trạng thái.
  const renewed = await forceRefresh(db, master, net, connectionId, token)
  try {
    return await run(renewed)
  } catch (e) {
    if (!isReauth(e)) throw e
    await markNeedsReauth(db, connectionId)
    throw needsReauth(undefined, e.passed)
  }
}

/**
 * Máy chủ MCP không cần đăng nhập (nguồn không có cấu hình OAuth, kết nối không giữ token): gọi không kèm Authorization.
 * Máy chủ đổi sang đòi đăng nhập (401, 403 thiếu scope): không có gì để làm mới, cần nối lại.
 */
async function withoutAuth<T>(db: Db, net: ConnectorNet, t: Target, url: string, fn: (client: Client, target: { kind: string }) => Promise<T>): Promise<T> {
  if (t.status !== 'ok') throw needsReauth()
  try {
    return await openClient(url, {}, '', net, (c) => fn(c, { kind: t.kind }))
  } catch (e) {
    if (e instanceof ConnectorError && e.code === 'NEEDS_REAUTH') { await markNeedsReauth(db, t.id); throw needsReauth(e.reason, e.passed) }
    throw e
  }
}

/**
 * Máy chủ MCP đăng nhập bằng khoá API của người (lưu như access token). Không có gì để làm mới: 401 thì cần nhập khoá mới.
 * Khoá chỉ đi tới origin của URL đã đăng ký (safeFetch không theo chuyển hướng sang origin khác).
 */
async function withKey<T>(db: Db, master: Buffer, net: ConnectorNet, t: Target, url: string, auth: McpKeyAuth | 'invalid', fn: (client: Client, target: { kind: string }) => Promise<T>): Promise<T> {
  if (auth === 'invalid') throw new ConnectorError('UNSUPPORTED', 'cấu hình khoá của nguồn không hợp lệ')
  if (t.status !== 'ok' || !t.hasAccess) throw needsReauth()
  let key = (await db.transaction((tx) => connectionTokens(tx, master, t.id))).access
  for (let again = false; ; again = true) {
    try {
      return await openClient(url, mcpKeyHeaders(auth, key), key, net, (c) => fn(c, { kind: t.kind }))
    } catch (e) {
      if (!(e instanceof ConnectorError) || e.code !== 'NEEDS_REAUTH') throw e
      const current = await rejectKey(db, master, t.id, key)
      // Người dùng vừa đổi khoá trong lúc gọi và máy chủ chưa làm gì (401, không qua chuyển hướng): chạy lại đúng một lần bằng khoá mới.
      if (again || current === null || current === key || e.reason !== 'unauthorized' || e.passed) throw needsReauth(e.reason, e.passed)
      key = current
    }
  }
}

/**
 * Máy chủ từ chối khoá `used`: đặt needs_reauth nếu đó vẫn là khoá đang lưu. So và đặt trong một giao dịch có khoá hàng,
 * để khoá mới đang được lưu không bị đánh hỏng. Trả khoá đang lưu; null: kết nối đã ngắt hay thu hồi.
 */
function rejectKey(db: Db, master: Buffer, id: string, used: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ token: schema.connection.accessToken }).from(schema.connection).where(eq(schema.connection.id, id)).for('update')
    if (!row?.token) return null
    const current = (await connectionTokens(tx, master, id)).access
    if (current === used) await setConnectionStatus(tx, id, 'needs_reauth')
    return current
  })
}

/**
 * Kết nối Composio: không có token của người; gọi MCP của Composio theo người (id nội bộ) với khoá công ty trong header.
 * Composio từ chối khoá (401): lỗi của công ty, không bắt người dùng nối lại. Thiếu cấu hình app (khoá vừa đổi): cần nối lại.
 */
async function withComposio<T>(db: Db, master: Buffer, net: ConnectorNet, t: Target, fn: (client: Client, target: { kind: string }) => Promise<T>): Promise<T> {
  if (t.status !== 'ok') throw needsReauth()
  const serverId = mcpServerIdOf(t.oauth)
  if (!serverId) {
    await markNeedsReauth(db, t.id)
    // Cấu hình app đã bỏ (khoá đổi): thao tác trong bản lưu cũ không còn tin được.
    await db.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, t.id))
    throw needsReauth()
  }
  let key: string | null
  try { key = await composioKeyOf(db, master, t.orgId) } catch (e) {
    // Lỗi giải mã không tới model: chỉ nói việc cần làm (kết nối của người vẫn ok, lỗi của công ty).
    if (e instanceof ComposioKeyUnreadable) throw new ConnectorError('COMPOSIO_KEY_UNREADABLE', 'aris không đọc được khoá Composio đã lưu của công ty; quản trị cần nhập lại khoá Composio ở Cài đặt, Kết nối của công ty')
    throw e
  }
  if (!key) throw new ConnectorError('NO_COMPOSIO_KEY', 'công ty chưa có khoá Composio; nhờ quản trị thêm khoá')
  try {
    return await openClient(composioMcpUrl(net.composio?.baseUrl, serverId, t.userId), { [COMPOSIO_KEY_HEADER]: key }, key, net, (c) => fn(c, { kind: t.kind }))
  } catch (e) {
    if (e instanceof ConnectorError && e.code === 'NEEDS_REAUTH') throw new ConnectorError('COMPOSIO_KEY_REJECTED', 'Composio không nhận khoá của công ty; nhờ quản trị kiểm lại khoá Composio')
    throw e
  }
}

/** Mọi bí mật dùng khi gọi kết nối (token của người, hay khoá Composio của công ty) để che trong kết quả và lỗi. Không đọc được thì rỗng. */
export async function connectionSecrets(db: Db, master: Buffer, connectionId: string): Promise<string[]> {
  try {
    const t = await targetOf(db, connectionId)
    if (t.kind === 'openapi' || t.kind === 'graphql') { const s = await apiSecretOf(db, master, connectionId); return s ? [s] : [] }
    if (t.kind === 'composio_app') { const k = await composioKeyOf(db, master, t.orgId); return k ? [k] : [] }
    const tok = await db.transaction((tx) => connectionTokens(tx, master, connectionId))
    return [tok.access, ...(tok.refresh ? [tok.refresh] : [])]
  } catch { return [] }
}
