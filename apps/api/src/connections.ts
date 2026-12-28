import { randomUUID } from 'node:crypto'
import { ORPCError } from '@orpc/server'
import { and, asc, count, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import { modelFetch } from '@aris/contracts/model-egress'
import { cleanMcpKey, mcpKeyAuthOf, mcpKeyHeaders, readMcpKeyAuth, type McpKeyAuth } from '@aris/contracts'
import { appKeyOf, clearBotConnection, KB_ONLY_KINDS, connectionTokens, isAdminRole, listConnectionsOf, pickConnection, putConnection, recordAudit, schema, seal, setBotConnection, withTenant, type Tenant, type Tx } from '@aris/db'
import type { AppDeps } from './app.ts'
import { botOf, fromRuntime } from './approvals.ts'
import { assertAssignable, connScopeMeta } from './bot-caps.ts'
import { adminWrite } from './admin/guard.ts'
import { connectGate, lockedOf } from './policy.ts'
import { appConfigOf, ComposioError, ComposioKeyUnreadable, deleteAccounts, KEY_UNREADABLE_MSG, keyFingerprint, listToolkits, orgComposioKey, verifyKey, type ComposioCtx } from './composio.ts'
import { COMPOSIO_SLUG, composioLink, connectNoAuth, oauthCallbackUrl } from './connect.ts'
import { connectorFetch } from './connector-egress.ts'
import { canInstall, inScopeForUser } from './install-policy.ts'
import { apiSourceRows } from './sources/service.ts'
import { applyClientAuth, checkMcpKey, MCP_MSG, type McpClient, McpSetupError, mcpOAuthConfig, probeMcp, readMcpOAuth, registerMcpClient, type McpProbeResult } from './mcp-oauth.ts'
import { versioned } from './bot-versions.ts'

type Ctx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }
type Connector = typeof schema.connector.$inferSelect
type Kind = Connector['kind']

const GOOGLE_KINDS: Kind[] = ['google_gmail', 'google_calendar', 'google_drive']
export { KB_ONLY_KINDS }
/** Nguồn API (GĐ 5E): có khối riêng (apiSources), không nằm trong mine/available. */
const API_KINDS = new Set<Kind>(['openapi', 'graphql'])
const GOOGLE_LABELS: Record<string, string> = { google_gmail: 'Gmail', google_calendar: 'Lịch Google', google_drive: 'Google Drive' }
const REVOKE_TIMEOUT_MS = 8_000

const isHttps = (raw: string) => { try { const u = new URL(raw); return u.protocol === 'https:' && !u.username && !u.password } catch { return false } }
/** Header gửi khoá của máy chủ MCP dùng khoá API; nguồn khác: null. */
const keyHeaderOf = (c: Connector) => { const k = c.kind === 'mcp' ? readMcpKeyAuth(c.oauth) : null; return k && k !== 'invalid' ? k.headerName : null }
const toConnector = (c: Connector, locked: 'blocked' | 'no_member_connect' | null = null) => ({ id: c.id, kind: c.kind, label: c.label, url: c.url, company: c.ownerUserId === null, locked, keyHeader: keyHeaderOf(c) })

/** Chính sách app của công ty theo app_key (chỉ đọc). */
async function policiesOf(ctx: Ctx) {
  return new Map((await ctx.deps.systemDb.select().from(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, ctx.orgId))).map((p) => [p.appKey, p]))
}

/** Nguồn còn dùng mà người này thấy được (RLS). */
const visibleConnectors = (ctx: Ctx) => withTenant(ctx.deps.appDb, ctx.tenant, (tx) =>
  tx.select().from(schema.connector).where(isNull(schema.connector.archivedAt)).orderBy(schema.connector.createdAt))

/** Bỏ nguồn công ty có phạm vi (R8) không khớp người này: nối được cũng không dùng được. */
export async function inScopeConnectors(ctx: Ctx, list: Connector[]): Promise<Connector[]> {
  const out: Connector[] = []
  for (const c of list) if (c.ownerUserId !== null || !c.scope || await inScopeForUser(ctx.deps.systemDb, { orgId: ctx.orgId, userId: ctx.user.id, scope: c.scope })) out.push(c)
  return out
}

export async function orgGoogleReady(ctx: Ctx): Promise<boolean> {
  // Chỉ hỏi có hay không; không đọc ciphertext ra khỏi truy vấn.
  const [o] = await ctx.deps.systemDb.select({ id: schema.organization.googleClientId, hasSecret: schema.organization.googleClientSecret }).from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  return !!o?.id && !!o.hasSecret
}

/** Công ty đã có khoá Composio (chỉ hỏi có hay không). */
async function composioReady(ctx: Ctx): Promise<boolean> {
  const [o] = await ctx.deps.systemDb.select({ has: sql<boolean>`${schema.organization.composioKey} is not null` }).from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  return !!o?.has
}

/** Ngữ cảnh gọi Composio bằng khoá công ty; chưa có khoá thì null. Khoá chỉ nằm trong bộ nhớ của lời gọi này. */
async function composioCtx(ctx: Ctx): Promise<ComposioCtx | null> {
  const key = await orgComposioKey(ctx.deps.systemDb, ctx.deps.env.masterKey, ctx.orgId)
  return key ? { baseUrl: ctx.deps.env.composioUrl, key, egress: ctx.deps.env.modelEgress } : null
}

/** Lỗi Composio thành lỗi RPC tiếng Việt; không mang khoá hay thân phản hồi. */
function composioFailed(e: unknown): never {
  if (e instanceof ORPCError) throw e
  if (e instanceof ComposioKeyUnreadable) throw new ORPCError('PRECONDITION_FAILED', { message: KEY_UNREADABLE_MSG })
  if (e instanceof ComposioError && e.code === 'rejected') throw new ORPCError('BAD_GATEWAY', { message: 'Composio không nhận khoá của công ty. Nhờ quản trị kiểm lại khoá Composio.' })
  throw new ORPCError('BAD_GATEWAY', { message: 'Không gọi được Composio. Thử lại sau ít phút.' })
}

async function canAddMcp(ctx: Ctx): Promise<boolean> {
  if (isAdminRole(ctx.role)) return true
  const [o] = await ctx.deps.systemDb.select({ allow: schema.organization.allowMemberMcp }).from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  return !!o?.allow
}

export async function connectionsList(ctx: Ctx) {
  const [rows, connectors, google, canAdd, composio, policies, apiSources, install] = await Promise.all([
    withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
      const mine = await listConnectionsOf(tx, ctx.user.id)
      const cache = mine.length ? await tx.select({ id: schema.connection.id, cache: schema.connection.toolsCache }).from(schema.connection).where(inArray(schema.connection.id, mine.map((m) => m.id))) : []
      return mine.map((m) => ({ ...m, operations: cache.find((c) => c.id === m.id)?.cache?.tools?.length ?? 0 }))
    }),
    visibleConnectors(ctx), orgGoogleReady(ctx), canAddMcp(ctx), composioReady(ctx), policiesOf(ctx), apiSourceRows(ctx), canInstall(ctx),
  ])
  const byId = new Map(connectors.map((c) => [c.id, c]))
  // Kết nối của chính người gọi vẫn hiện (để ngắt) dù nguồn đã lưu trữ hay không còn thấy qua RLS: đọc nhãn nguồn bằng systemDb, chỉ cho các nguồn của kết nối của họ.
  const missing = [...new Set(rows.map((r) => r.connectorId))].filter((id) => !byId.has(id))
  if (missing.length) for (const c of await ctx.deps.systemDb.select().from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), inArray(schema.connector.id, missing)))) byId.set(c.id, c)
  // Tên bản cài plugin của nguồn MCP từ plugin (dòng "crm-banhang · MCP · từ plugin ban-hang-b2b").
  const installIds = [...new Set([...byId.values()].flatMap((c) => (c.installId ? [c.installId] : [])))]
  const plugins = new Map(installIds.length ? (await ctx.deps.systemDb.select({ id: schema.pluginInstall.id, name: schema.pluginInstall.name }).from(schema.pluginInstall).where(inArray(schema.pluginInstall.id, installIds))).map((p) => [p.id, p.name]) : [])
  const pluginOf = (c: Connector) => (c.installId ? plugins.get(c.installId) ?? null : null)
  // Máy chủ MCP cá nhân của người xem (không thuộc plugin): đề xuất lên công ty được, kèm đề xuất gần nhất (chờ hay bị từ chối) như nguồn API.
  const isPromotable = (c: Connector) => c.kind === 'mcp' && c.ownerUserId === ctx.user.id && !c.installId && !c.archivedAt
  const promotableIds = [...byId.values()].filter(isPromotable).map((c) => c.id)
  const req = schema.installPromotionRequest
  const proms = promotableIds.length ? await ctx.deps.systemDb.select().from(req).where(and(eq(req.orgId, ctx.orgId), eq(req.targetKind, 'connector'), inArray(req.targetId, promotableIds), eq(req.requestedBy, ctx.user.id))).orderBy(desc(req.createdAt)) : []
  const promoOf = (c: Connector) => {
    if (!isPromotable(c)) return {}
    const p = proms.find((x) => x.targetId === c.id)
    return { promotable: true, promotion: p && p.status !== 'approved' ? { status: p.status as 'pending' | 'rejected', reason: p.reason, decidedByName: null, decidedAt: p.decidedAt, createdAt: p.createdAt } : null }
  }
  const mine = rows.flatMap((r) => {
    const c = byId.get(r.connectorId)
    return c && !API_KINDS.has(c.kind) ? [{ id: r.id, connectorId: c.id, kind: c.kind, label: c.label, accountLabel: r.accountLabel, status: r.status, operations: r.operations, createdAt: r.createdAt, pluginName: pluginOf(c), keyHeader: keyHeaderOf(c), ...promoOf(c) }] : []
  })
  const connected = new Set(rows.map((r) => r.connectorId))
  // App Composio không nằm ở đây: web lấy danh mục qua composioApps (cần khoá công ty, composioReady).
  const available = (await inScopeConnectors(ctx, connectors))
    .filter((c) => !connected.has(c.id) && c.kind !== 'composio_app' && !API_KINDS.has(c.kind) && (!GOOGLE_KINDS.includes(c.kind) || google))
    .map((c) => ({ ...toConnector(c, lockedOf(policies.get(appKeyOf(c)), isAdminRole(ctx.role))), pluginName: pluginOf(c), ...promoOf(c) }))
  return { mine, available, canAddMcp: canAdd, composioReady: composio, apiSources, canInstall: install }
}

/** Danh mục app Composio (tên, biểu tượng, mô tả ngắn); công ty chưa có khoá thì rỗng. `connected`: người gọi đã nối app đó. */
export async function connectionsComposioApps(ctx: Ctx, input: { q?: string }) {
  let apps: Awaited<ReturnType<typeof listToolkits>>
  try {
    const c = await composioCtx(ctx)
    if (!c) return []
    apps = await listToolkits(c, input.q?.trim() || undefined)
  } catch (e) { composioFailed(e) }
  const mine = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ app: schema.connector.composioApp }).from(schema.connection)
    .innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.userId, ctx.user.id), eq(schema.connector.kind, 'composio_app'), isNull(schema.connector.archivedAt))))
  const connected = new Set(mine.map((m) => m.app))
  const policies = await policiesOf(ctx), admin = isAdminRole(ctx.role)
  // App đã nối: chỉ báo bị chặn (nối lại kết nối đang có vẫn được khi không cho tự kết nối).
  return apps.map((a) => {
    const pol = policies.get(`composio:${a.slug}`), isConnected = connected.has(a.slug)
    return { ...a, connected: isConnected, locked: isConnected ? (pol?.blocked ? 'blocked' as const : null) : lockedOf(pol, admin) }
  })
}

/** Liên kết nối của Composio cho người gọi với một app (xem composioLink). */
export async function connectionsConnectComposio(ctx: Ctx, input: { app: string }) {
  if (!COMPOSIO_SLUG.test(input.app)) throw new ORPCError('BAD_REQUEST', { message: 'Tên app không hợp lệ.' })
  // Chính sách công ty trước khi gọi Composio: nguồn của app (nếu đã có) để biết người gọi có kết nối cũ không.
  const slug = input.app.toLowerCase()
  const [cr] = await ctx.deps.systemDb.select().from(schema.connector)
    .where(and(eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.kind, 'composio_app'), eq(schema.connector.composioApp, slug), isNull(schema.connector.archivedAt)))
  const gate = await connectGate(ctx.deps.systemDb, { orgId: ctx.orgId, userId: ctx.user.id, connector: cr ?? { id: '', kind: 'composio_app', composioApp: slug, label: slug.charAt(0).toUpperCase() + slug.slice(1) } })
  if (gate) throw new ORPCError('FORBIDDEN', { message: gate })
  let r: Awaited<ReturnType<typeof composioLink>>
  try { r = await composioLink(ctx.deps, ctx.tenant, slug) } catch (e) { composioFailed(e) }
  if (r === 'no_key') throw new ORPCError('PRECONDITION_FAILED', { message: 'Công ty chưa có khoá Composio. Nhờ quản trị thêm khoá trong Kết nối của công ty.' })
  if (r === 'not_found') throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy app này trong Composio.' })
  return r
}

/**
 * Thu hồi token phía nhà cung cấp; lỗi nào cũng nuốt, không ghi token vào log.
 * owner: chủ kết nối (Composio xoá tài khoản theo người); mặc định người gọi. Quản trị thu hồi kết nối của nhân sự thì truyền chủ kết nối.
 */
export async function revokeAtProvider(ctx: Ctx, c: Connector | undefined, token: string | null, owner: string = ctx.user.id): Promise<void> {
  if (c?.kind === 'composio_app' && c.composioApp) {
    // Composio giữ token: xoá tài khoản của người này với app ở Composio bằng khoá công ty.
    const cc = await composioCtx(ctx).catch(() => null)
    if (cc) await deleteAccounts(cc, { userId: owner, app: c.composioApp }).catch(() => {})
    return
  }
  if (!c || !token) return
  if (c.kind === 'mcp') {
    // Máy chủ MCP dán tay: thu hồi qua luật mạng của kết nối, kèm client (RFC 7009 cần xác thực client mật).
    try {
      const o = readMcpOAuth(ctx.deps.env.masterKey, c.id, c.oauth)
      if (!o?.revokeUrl) return
      const form = new URLSearchParams({ token })
      const auth = applyClientAuth(form, o)
      await connectorFetch(o.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...auth }, body: form.toString(), timeoutMs: REVOKE_TIMEOUT_MS, maxBytes: 16 * 1024 }, ctx.deps.env.connectorEgress)
    } catch { /* thu hồi là cố gắng tối đa */ }
    return
  }
  const url = GOOGLE_KINDS.includes(c.kind) ? ctx.deps.env.google.revokeUrl : null
  if (!url || !isHttps(url)) return
  try {
    const res = await modelFetch(url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ token }).toString(), signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    }, ctx.deps.env.modelEgress)
    await res.body?.cancel().catch(() => {})
  } catch { /* thu hồi là cố gắng tối đa */ }
}

async function ownConnection(ctx: Ctx, id: string) {
  const [row] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select({ id: schema.connection.id, connectorId: schema.connection.connectorId }).from(schema.connection)
    .where(and(eq(schema.connection.id, id), eq(schema.connection.userId, ctx.user.id))))
  if (!row) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy kết nối' })
  return row
}

/** Persona của bot đổi theo kết nối: báo runtime sau khi gỡ, best-effort (lỗi chỉ ghi log, không có token). */
async function personaChanged(ctx: Ctx, p: { userId?: string; botIds: string[]; only?: boolean }) {
  await ctx.deps.runtime.connectorsChanged({ orgId: ctx.orgId, ...p }).catch((e) => console.error('[kết nối] không báo được runtime làm mới persona:', (e as Error).message))
}

export async function connectionsDisconnect(ctx: Ctx, input: { id: string }) {
  const own = await ownConnection(ctx, input.id)
  // Bot đang gắn kết nối này làm dùng chung (hàng bot_connection xoá theo kết nối): đọc trước khi xoá để làm mới persona của chúng.
  const sharedBots = (await ctx.deps.systemDb.select({ botId: schema.botConnection.botId }).from(schema.botConnection).where(eq(schema.botConnection.connectionId, own.id))).map((r) => r.botId)
  const token = await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    const t = await connectionTokens(tx, ctx.deps.env.masterKey, own.id).catch(() => null)
    await tx.delete(schema.connection).where(and(eq(schema.connection.id, own.id), eq(schema.connection.userId, ctx.user.id)))
    return t ? (t.refresh ?? t.access) : null
  })
  const [c] = await ctx.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, own.connectorId))
  await revokeAtProvider(ctx, c, token)
  await personaChanged(ctx, { userId: ctx.user.id, botIds: sharedBots })
  return { ok: true as const }
}

/** Chờ runtime làm mới danh sách thao tác tối đa chừng này; quá thì runtime vẫn làm tiếp ở nền. */
export const REFRESH_TOOLS_WAIT_MS = 15_000
const REFRESH_NOTE = 'Chưa làm mới được danh sách thao tác lúc này. aris sẽ thử lại khi bot dùng kết nối.'

/** Làm mới bản lưu thao tác (R1: best-effort): chờ có giới hạn; runtime lỗi hay chậm thì vẫn ok kèm ghi chú, không thành lỗi RPC. */
export async function connectionsRefreshTools(ctx: Ctx, input: { id: string }, waitMs = REFRESH_TOOLS_WAIT_MS) {
  const own = await ownConnection(ctx, input.id)
  let timer: ReturnType<typeof setTimeout> | undefined
  const slow = new Promise<'slow'>((ok) => { timer = setTimeout(() => ok('slow'), waitMs) })
  const out = await Promise.race([ctx.deps.runtime.connectorsRefresh(own.id).then(() => 'ok' as const), slow]).catch((e) => {
    console.error('[kết nối] runtime không làm mới được danh sách thao tác:', (e as Error).message)
    return 'failed' as const
  }).finally(() => clearTimeout(timer))
  return out === 'ok' ? { ok: true as const } : { ok: true as const, note: REFRESH_NOTE }
}

const NOT_ALLOWED_MCP = 'Công ty chưa cho thành viên tự thêm nguồn MCP.'
const probeView = (r: McpProbeResult) => ({
  status: r.status, message: r.status === 'ok_no_auth' ? MCP_MSG.okNoAuth : r.status === 'needs_login' ? MCP_MSG.needsLogin : MCP_MSG.needsClient,
})

/** Số lần thử máy chủ MCP (thử hay thêm) của mỗi người trong một phút: thử máy chủ không thành công cụ dò mạng. Đếm trong bộ nhớ của tiến trình. */
const probeHits = new Map<string, number[]>()
function probeBudget(ctx: Ctx): void {
  const now = Date.now(), hits = (probeHits.get(ctx.user.id) ?? []).filter((t) => now - t < 60_000)
  if (hits.length >= ctx.deps.env.mcpProbePerMinute) {
    probeHits.set(ctx.user.id, hits)
    throw new ORPCError('TOO_MANY_REQUESTS', { message: 'Bạn thử máy chủ MCP nhiều quá. Đợi một phút rồi thử lại.' })
  }
  hits.push(now)
  probeHits.set(ctx.user.id, hits)
  if (probeHits.size > 10_000) for (const [k, v] of probeHits) if (!v.some((t) => now - t < 60_000)) probeHits.delete(k)
}

/** Lỗi thử hay khám phá thành lỗi RPC với câu tiếng Việt của nó. */
function mcpFailed(e: unknown, code: 'BAD_REQUEST' | 'BAD_GATEWAY'): never {
  if (e instanceof McpSetupError) throw new ORPCError(code, { message: e.message })
  throw e
}

/** Thử máy chủ MCP cho hộp thêm máy chủ: không ghi gì, không đăng ký client. */
export async function connectionsProbeMcp(ctx: Ctx, input: { url: string }) {
  if (!(await canAddMcp(ctx))) throw new ORPCError('FORBIDDEN', { message: NOT_ALLOWED_MCP })
  if (!isHttps(input.url)) return { status: 'error' as const, message: MCP_MSG.notHttps }
  probeBudget(ctx)
  try { return probeView(await probeMcp(input.url, ctx.deps.env.connectorEgress)) } catch (e) {
    if (e instanceof McpSetupError) return { status: 'error' as const, message: e.message }
    throw e
  }
}

/**
 * Ghi nguồn MCP mới. Quản trị thêm máy chủ của công ty: nguồn và dòng nhật ký cùng giao dịch (detail chỉ id và tên);
 * máy chủ riêng của thành viên không phải thao tác quản trị. `after` chạy cùng giao dịch.
 */
async function insertMcp(ctx: Ctx, admin: boolean, p: { id: string; label: string; url: string; oauth: Record<string, unknown> | null }, after?: (tx: Tx, c: Connector) => Promise<void>): Promise<Connector> {
  const run = async (tx: Tx) => {
    const [c] = await tx.insert(schema.connector).values({
      id: p.id, orgId: ctx.orgId, kind: 'mcp', label: p.label, url: new URL(p.url).toString(), oauth: p.oauth, createdBy: ctx.user.id, ownerUserId: admin ? null : ctx.user.id,
    }).returning()
    await after?.(tx, c!)
    return c!
  }
  return admin
    ? adminWrite(ctx, { action: 'org.connect', targetKind: 'org', targetId: ctx.orgId, detail: { addedServer: p.id, label: p.label } }, run)
    : ctx.deps.systemDb.transaction(run)
}

/** Khoá người dùng nhập, đã kiểm dạng; rồi thử thật với máy chủ. Sai thì ném, chưa ghi gì. */
async function checkedKey(ctx: Ctx, url: string, auth: McpKeyAuth, raw: string): Promise<string> {
  const key = cleanMcpKey(raw, auth)
  if (!key) throw new ORPCError('BAD_REQUEST', { message: MCP_MSG.badKey })
  probeBudget(ctx)
  try { await checkMcpKey(url, mcpKeyHeaders(auth, key), ctx.deps.env.connectorEgress) } catch (e) { mcpFailed(e, 'BAD_REQUEST') }
  return key
}

/** Khoá của người gọi thành kết nối của họ (mã hoá như access token); nhãn tài khoản là tên máy chủ. */
async function putKey(tx: Tx, ctx: Ctx, c: Connector, key: string): Promise<string> {
  const { id } = await putConnection(tx, ctx.deps.env.masterKey, {
    orgId: ctx.orgId, connectorId: c.id, userId: ctx.user.id, accountLabel: new URL(c.url!).hostname, access: key, refresh: null, expiresAt: null, scopes: [],
  })
  await tx.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, id))
  return id
}

/** Báo runtime nạp thao tác và mở lại lượt đang chờ (cố gắng tối đa). */
function keyConnected(ctx: Ctx, connectionId: string): void {
  void Promise.resolve().then(() => ctx.deps.runtime.connectorsConnected(connectionId)).catch((e: unknown) => {
    console.warn(`[kết nối] báo runtime kết nối ${connectionId} thất bại: ${e instanceof Error ? e.message.slice(0, 120) : 'lỗi'}`)
  })
}

async function addKeyedMcp(ctx: Ctx, admin: boolean, input: { label: string; url: string; apiKey: string; headerName?: string }) {
  const auth = mcpKeyAuthOf(input.headerName)
  if (!auth) throw new ORPCError('BAD_REQUEST', { message: MCP_MSG.badHeader })
  const key = await checkedKey(ctx, input.url, auth, input.apiKey)
  let connectionId = ''
  const c = await insertMcp(ctx, admin, { id: randomUUID(), label: input.label, url: input.url, oauth: { keyAuth: auth } }, async (tx, row) => { connectionId = await putKey(tx, ctx, row, key) })
  keyConnected(ctx, connectionId)
  return { ...toConnector(c), probe: { status: 'ok_key' as const, message: MCP_MSG.okKey } }
}

/**
 * Nối hay nối lại máy chủ MCP dùng khoá bằng khoá của chính người gọi: cùng điều kiện như nút Nối (chính sách app, phạm vi nguồn công ty,
 * nguồn riêng chỉ chủ nguồn). Khoá mới đè khoá cũ, kết nối về ok; nguồn và gán dùng chung giữ nguyên.
 */
export async function connectionsSetMcpKey(ctx: Ctx, input: { connectorId: string; apiKey: string }) {
  const c = (await visibleConnectors(ctx)).find((x) => x.id === input.connectorId && (x.ownerUserId === null || x.ownerUserId === ctx.user.id))
  if (!c || !(await inScopeConnectors(ctx, [c])).length) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy nguồn kết nối.' })
  const auth = c.kind === 'mcp' ? readMcpKeyAuth(c.oauth) : null
  if (!auth || auth === 'invalid' || !c.url) throw new ORPCError('BAD_REQUEST', { message: 'Nguồn này không đăng nhập bằng khoá API.' })
  const gate = await connectGate(ctx.deps.systemDb, { orgId: ctx.orgId, userId: ctx.user.id, connector: c })
  if (gate) throw new ORPCError('FORBIDDEN', { message: gate })
  const key = await checkedKey(ctx, c.url, auth, input.apiKey)
  keyConnected(ctx, await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => putKey(tx, ctx, c, key)))
  return { ok: true as const }
}

/**
 * Thêm máy chủ MCP dán tay. Thử máy chủ trước: không cần đăng nhập thì nguồn không có cấu hình OAuth và người thêm được nối thẳng;
 * cần đăng nhập thì khám phá máy chủ uỷ quyền và đăng ký client động; máy chủ không cho đăng ký thì chỉ quản trị nhập client được.
 * Cấu hình OAuth chỉ do khám phá (hay client quản trị nhập) ghi; thành viên không đặt được trường nào của nó.
 */
export async function connectionsAddMcp(ctx: Ctx, input: { label: string; url: string; clientId?: string; clientSecret?: string; apiKey?: string; headerName?: string }) {
  const admin = isAdminRole(ctx.role)
  if (!admin && !(await canAddMcp(ctx))) throw new ORPCError('FORBIDDEN', { message: NOT_ALLOWED_MCP })
  if (!isHttps(input.url)) throw new ORPCError('BAD_REQUEST', { message: MCP_MSG.notHttps })
  if (!admin && (input.clientId !== undefined || input.clientSecret !== undefined)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ quản trị mới nhập client cho máy chủ MCP.' })
  if (input.clientSecret !== undefined && input.clientId === undefined) throw new ORPCError('BAD_REQUEST', { message: 'Nhập cả Client ID cùng Client secret.' })
  if (input.apiKey !== undefined) {
    if (input.clientId !== undefined) throw new ORPCError('BAD_REQUEST', { message: 'Đã chọn khoá API thì không nhập client OAuth.' })
    return addKeyedMcp(ctx, admin, { label: input.label, url: input.url, apiKey: input.apiKey, headerName: input.headerName })
  }
  probeBudget(ctx)
  const egress = ctx.deps.env.connectorEgress
  let probe: McpProbeResult
  try { probe = await probeMcp(input.url, egress) } catch (e) { mcpFailed(e, 'BAD_REQUEST') }
  const id = randomUUID()
  let oauth: Record<string, unknown> | null = null
  if (probe.status !== 'ok_no_auth') {
    let client: McpClient
    if (input.clientId !== undefined) client = { clientId: input.clientId, clientSecret: input.clientSecret ?? null }
    else if (probe.auth.registrationUrl) {
      try { client = await registerMcpClient(probe.auth.registrationUrl, oauthCallbackUrl(ctx.deps), egress) } catch (e) { mcpFailed(e, 'BAD_GATEWAY') }
    } else {
      throw new ORPCError('PRECONDITION_FAILED', { message: `${MCP_MSG.needsClient}. ${admin ? 'Nhập Client ID và Client secret của máy chủ rồi thêm lại.' : 'Nhờ quản trị thêm máy chủ này.'}` })
    }
    oauth = { ...mcpOAuthConfig(ctx.deps.env.masterKey, id, probe.auth, client) }
  }
  const c = await insertMcp(ctx, admin, { id, label: input.label, url: input.url, oauth })
  if (probe.status === 'ok_no_auth') await connectNoAuth(ctx.deps, ctx.tenant, c)
  // Client nhập cho máy chủ không cần đăng nhập: không dùng, báo rõ thay vì bỏ qua im lặng.
  const view = probeView(probe)
  return { ...toConnector(c), probe: probe.status === 'ok_no_auth' && input.clientId !== undefined ? { ...view, message: MCP_MSG.clientIgnored } : view }
}

export async function connectionsBotList(ctx: Ctx, input: { botId: string }) {
  const a = await botOf(ctx, input.botId)
  const connectors = await inScopeConnectors(ctx, await visibleConnectors(ctx))
  const sys = ctx.deps.systemDb
  const shared = await sys.select({ connectorId: schema.botConnection.connectorId, connectionId: schema.botConnection.connectionId, userId: schema.connection.userId, accountLabel: schema.connection.accountLabel, status: schema.connection.status, ownerName: schema.user.name })
    .from(schema.botConnection).innerJoin(schema.connection, eq(schema.connection.id, schema.botConnection.connectionId)).innerJoin(schema.user, eq(schema.user.id, schema.connection.userId))
    .where(eq(schema.botConnection.botId, a.bot.id))
  const own = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => listConnectionsOf(tx, ctx.user.id))
  // RLS giấu kết nối của người khác: chọn kết nối (có cả kết nối dùng chung của người khác) chạy bằng systemDb, personId là chính người xem, bot đã kiểm quyền thấy ở trên.
  const picks = await sys.transaction(async (tx) => {
    const m = new Map<string, Awaited<ReturnType<typeof pickConnection>>>()
    for (const c of connectors) m.set(c.id, await pickConnection(tx, { botId: a.bot.id, connectorId: c.id, personId: ctx.user.id }))
    return m
  })
  const mine = { own, picks }
  const [google, composio] = await Promise.all([orgGoogleReady(ctx), composioReady(ctx)])
  const items = connectors.filter((c) => !KB_ONLY_KINDS.has(c.kind) && (c.kind !== 'composio_app' || composio) && (!GOOGLE_KINDS.includes(c.kind) || google)).map((c) => {
    const s = shared.find((x) => x.connectorId === c.id)
    const m = mine.own.find((x) => x.connectorId === c.id)
    const p = mine.picks.get(c.id)
    return {
      connectorId: c.id, kind: c.kind, label: c.label,
      shared: s ? { connectionId: s.connectionId, accountLabel: a.control || s.userId === ctx.user.id ? s.accountLabel : null, ownerName: s.ownerName, status: s.status, mine: s.userId === ctx.user.id } : null,
      mine: m ? { connectionId: m.id, accountLabel: m.accountLabel, status: m.status } : null,
      effective: p ? (p.shared ? 'shared' as const : 'mine' as const) : null,
    }
  })
  return { canEdit: a.control, items }
}

export async function connectionsSetBotShared(ctx: Ctx, input: { botId: string; connectorId: string; connectionId: string | null }) {
  const a = await botOf(ctx, input.botId)
  if (!a.control) throw new ORPCError('FORBIDDEN', { message: 'Chỉ chủ bot hoặc quản trị mới gắn kết nối dùng chung.' })
  const cid = input.connectionId
  await ctx.deps.systemDb.transaction(async (tx) => {
    if (cid === null) return clearBotConnection(tx, { botId: a.bot.id, connectorId: input.connectorId })
    await assertAssignable(tx, ctx, a.bot, input.connectorId, cid)
    await setBotConnection(tx, { botId: a.bot.id, connectorId: input.connectorId, connectionId: cid, setBy: ctx.user.id })
  })
  await versioned(ctx, a.bot.id)
  // Dòng kết nối trong persona của bot (tài khoản dùng chung) đổi theo: chỉ làm mới bot này.
  await personaChanged(ctx, { botIds: [a.bot.id], only: true })
  return { ok: true as const }
}

const KIND_LABEL: Record<string, string> = { google_gmail: 'Gmail', google_calendar: 'Lịch Google', google_drive: 'Google Drive' }

/**
 * Cài đặt → Kết nối, tab Công ty: kết nối chung của công ty mở cho người gọi (toàn công ty, space người gọi là thành viên, phòng ban của người gọi),
 * còn dùng được, app không bị chặn; và quy định app của công ty. Không có token.
 */
export async function connectionsCompany(ctx: Ctx) {
  const sys = ctx.deps.systemDb
  const policies = await policiesOf(ctx)
  const rows = await sys.select({ conn: schema.connection, cr: schema.connector }).from(schema.connection).innerJoin(schema.connector, eq(schema.connector.id, schema.connection.connectorId))
    .where(and(eq(schema.connection.orgId, ctx.orgId), eq(schema.connection.shared, true), isNull(schema.connection.disabledAt), ne(schema.connection.status, 'revoked'), isNull(schema.connector.ownerUserId), isNull(schema.connector.archivedAt)))
    .orderBy(asc(schema.connection.createdAt))
  const ids = rows.map((r) => r.conn.id)
  const mySpaces = new Set((await sys.select({ id: schema.spaceMember.spaceId }).from(schema.spaceMember).where(and(eq(schema.spaceMember.orgId, ctx.orgId), eq(schema.spaceMember.userId, ctx.user.id)))).map((r) => r.id))
  const myDepts = new Set((await sys.select({ id: schema.memberDepartment.departmentId }).from(schema.memberDepartment).where(and(eq(schema.memberDepartment.orgId, ctx.orgId), eq(schema.memberDepartment.userId, ctx.user.id)))).map((r) => r.id))
  const cs = ids.length ? await sys.select().from(schema.connectionSpace).where(inArray(schema.connectionSpace.connectionId, ids)) : []
  const cd = ids.length ? await sys.select().from(schema.connectionDepartment).where(inArray(schema.connectionDepartment.connectionId, ids)) : []
  const open = rows.filter(({ conn, cr }) => !policies.get(appKeyOf(cr))?.blocked
    && (conn.connectionAll || cs.some((x) => x.connectionId === conn.id && mySpaces.has(x.spaceId)) || cd.some((x) => x.connectionId === conn.id && myDepts.has(x.departmentId))))
  const scope = await connScopeMeta(sys, open.map((r) => r.conn.id))
  const connectors = await sys.select().from(schema.connector).where(eq(schema.connector.orgId, ctx.orgId))
  const policyView = [...policies.values()].filter((p) => p.blocked || p.companyOnly || p.noMemberConnect).sort((a, b) => a.appKey.localeCompare(b.appKey)).flatMap((p) => {
    if (p.appKey.startsWith('composio:')) {
      const app = p.appKey.slice('composio:'.length)
      const c = connectors.find((x) => x.kind === 'composio_app' && x.composioApp === app)
      return [{ appKey: p.appKey, kind: 'composio_app' as const, label: c?.label ?? app.charAt(0).toUpperCase() + app.slice(1), blocked: p.blocked, companyOnly: p.companyOnly, noMemberConnect: p.noMemberConnect }]
    }
    if (p.appKey.startsWith('mcp:')) {
      const c = connectors.find((x) => x.id === p.appKey.slice('mcp:'.length))
      // Nguồn MCP riêng của người khác: không nêu tên.
      if (!c || (c.ownerUserId && c.ownerUserId !== ctx.user.id)) return []
      return [{ appKey: p.appKey, kind: 'mcp' as const, label: c.label, blocked: p.blocked, companyOnly: p.companyOnly, noMemberConnect: p.noMemberConnect }]
    }
    if (p.appKey !== 'google_gmail' && p.appKey !== 'google_calendar') return []
    return [{ appKey: p.appKey, kind: p.appKey as Kind, label: KIND_LABEL[p.appKey]!, blocked: p.blocked, companyOnly: p.companyOnly, noMemberConnect: p.noMemberConnect }]
  })
  return {
    shared: open.map(({ conn, cr }) => ({ id: conn.id, kind: cr.kind, label: cr.label, account: conn.accountLabel, permissions: [...conn.permissions], scopeText: scope.get(conn.id) ?? '' })),
    policies: policyView,
  }
}

function needAdmin(ctx: Ctx) {
  if (!isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ quản trị mới xem hay đổi cài đặt kết nối của công ty.' })
}

export async function orgConnectGet(ctx: Ctx) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const [o] = await sys.select({ id: schema.organization.googleClientId, secret: schema.organization.googleClientSecret, composio: schema.organization.composioKey, allow: schema.organization.allowMemberMcp })
    .from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  const servers = await sys.select().from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId), isNull(schema.connector.installId), isNull(schema.connector.archivedAt))).orderBy(schema.connector.createdAt)
  const counts = servers.length ? await sys.select({ id: schema.connection.connectorId, n: count() }).from(schema.connection).where(inArray(schema.connection.connectorId, servers.map((s) => s.id))).groupBy(schema.connection.connectorId) : []
  return {
    googleClientId: o?.id ?? null, hasGoogleSecret: !!o?.secret, hasComposioKey: !!o?.composio, allowMemberMcp: !!o?.allow,
    redirectUri: `${new URL(ctx.deps.env.baseUrl).origin}/api/connect/callback`,
    servers: servers.map((s) => ({ id: s.id, label: s.label, url: s.url, login: s.oauth !== null, keyHeader: keyHeaderOf(s), connected: counts.find((c) => c.id === s.id)?.n ?? 0 })),
  }
}

/** Gỡ máy chủ MCP của công ty (MCP từ plugin gỡ theo plugin, không gỡ ở đây): lưu trữ nguồn (kết nối của mọi người với nó thôi dùng, nối dùng chung qua bot cũng bỏ). */
export async function orgConnectRemoveServer(ctx: Ctx, input: { id: string }) {
  needAdmin(ctx)
  const bound = await ctx.deps.systemDb.transaction(async (tx) => {
    const [c] = await tx.update(schema.connector).set({ archivedAt: new Date() })
      .where(and(eq(schema.connector.id, input.id), eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.kind, 'mcp'), isNull(schema.connector.ownerUserId), isNull(schema.connector.installId), isNull(schema.connector.archivedAt)))
      .returning({ id: schema.connector.id, label: schema.connector.label })
    if (!c) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy máy chủ này.' })
    const botIds = (await tx.select({ botId: schema.botConnection.botId }).from(schema.botConnection).where(eq(schema.botConnection.connectorId, c.id))).map((r) => r.botId)
    for (const botId of botIds) await clearBotConnection(tx, { botId, connectorId: c.id })
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'org.connect', targetKind: 'org', targetId: ctx.orgId, detail: { removedServer: c.id, label: c.label } })
    return botIds
  })
  // Nguồn của công ty: bot nào trong tổ chức cũng có thể đang nêu nó trong persona.
  await personaChanged(ctx, { botIds: bound })
  return orgConnectGet(ctx)
}

/** Người của thẻ "Nối …" không nối: runtime đóng thẻ (chỉ đúng người của thẻ), lượt nhận "chưa nối". */
export async function connectionsDeclineConnect(ctx: Ctx, input: { botId: string; cardId: string }) {
  await botOf(ctx, input.botId)
  try { await ctx.deps.runtime.connectorsDecline({ cardId: input.cardId, userId: ctx.user.id }) } catch (e) { fromRuntime(e) }
  return { ok: true as const }
}

export async function orgConnectSet(ctx: Ctx, input: { googleClientId?: string | null; googleClientSecret?: string | null; composioKey?: string | null; allowMemberMcp?: boolean }) {
  needAdmin(ctx)
  const m = ctx.deps.env.masterKey
  const set: Partial<typeof schema.organization.$inferInsert> = {}
  if (input.googleClientId !== undefined) set.googleClientId = input.googleClientId
  if (input.googleClientSecret !== undefined) set.googleClientSecret = input.googleClientSecret === null ? null : seal(m, input.googleClientSecret, `org:${ctx.orgId}:google_secret`)
  const sys = ctx.deps.systemDb
  let newFp: string | null = null
  if (typeof input.composioKey === 'string') {
    const key = input.composioKey.trim()
    // Thử khoá ngay khi lưu (bản vẽ K3): Composio không nhận thì không lưu.
    try { await verifyKey({ baseUrl: ctx.deps.env.composioUrl, key, egress: ctx.deps.env.modelEgress }) } catch (e) {
      if (e instanceof ComposioError && e.code === 'rejected') throw new ORPCError('BAD_REQUEST', { message: 'Composio không nhận khoá này. Kiểm lại khoá rồi lưu lại.' })
      throw new ORPCError('BAD_GATEWAY', { message: 'Không gọi được Composio để thử khoá. Thử lại sau ít phút.' })
    }
    newFp = keyFingerprint(m, key)
    set.composioKey = seal(m, key, `org:${ctx.orgId}:composio`)
  } else if (input.composioKey === null) set.composioKey = null
  if (input.allowMemberMcp !== undefined) set.allowMemberMcp = input.allowMemberMcp
  // Ghi cài đặt và dòng nhật ký cùng một giao dịch (bước thử khoá Composio ở trên đã chạy trước). Nhật ký chỉ ghi tên trường, không ghi giá trị.
  if (Object.keys(set).length) await sys.transaction(async (tx) => {
    await tx.update(schema.organization).set(set).where(eq(schema.organization.id, ctx.orgId))
    if (newFp) {
      // Cấu hình app tạo bằng khoá khác (có thể là dự án Composio khác): bỏ đi (nối lần sau tạo lại), kết nối của app đó cần nối lại,
      // bản lưu thao tác cũ bỏ. So bằng dấu khoá lưu trong cấu hình nên gỡ rồi nhập lại đúng khoá cũ không bắt ai nối lại.
      const apps = await tx.select({ id: schema.connector.id, oauth: schema.connector.oauth }).from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), eq(schema.connector.kind, 'composio_app')))
      const stale = apps.filter((a) => a.oauth !== null && appConfigOf(a.oauth)?.keyFp !== newFp).map((a) => a.id)
      if (stale.length) {
        await tx.update(schema.connector).set({ oauth: null }).where(inArray(schema.connector.id, stale))
        await tx.update(schema.connection).set({ status: 'needs_reauth', toolsCache: null, toolsFetchedAt: null }).where(inArray(schema.connection.connectorId, stale))
      }
    }
    await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'org.connect', targetKind: 'org', targetId: ctx.orgId, detail: { fields: Object.keys(set).sort() } })
  })
  // Đủ client id và secret thì Gmail, Lịch Google thành hai nguồn dựng sẵn của công ty.
  const [o] = await sys.select({ id: schema.organization.googleClientId, secret: schema.organization.googleClientSecret }).from(schema.organization).where(eq(schema.organization.id, ctx.orgId))
  if (o?.id && o.secret) {
    const have = await sys.select({ kind: schema.connector.kind }).from(schema.connector).where(and(eq(schema.connector.orgId, ctx.orgId), inArray(schema.connector.kind, GOOGLE_KINDS), isNull(schema.connector.archivedAt)))
    for (const kind of GOOGLE_KINDS) if (!have.some((h) => h.kind === kind)) await sys.insert(schema.connector).values({ orgId: ctx.orgId, kind, label: GOOGLE_LABELS[kind]!, createdBy: ctx.user.id })
  }
  return orgConnectGet(ctx)
}
