import { createHash, randomBytes } from 'node:crypto'
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm'
import { Hono, type Context, type Handler } from 'hono'
import { readMcpKeyAuth } from '@aris/contracts'
import { modelFetch, readJsonLimited } from '@aris/contracts/model-egress'
import { GOOGLE_IDENTITY_SCOPES, GOOGLE_SCOPES, open, putConnection, schema, seal, withTenant, type Tenant } from '@aris/db'
import type { AppDeps } from './app.ts'
import { appConfigOf, ComposioError, ComposioKeyUnreadable, createLink, getAccount, getToolkit, KEY_UNREADABLE_MSG, keyFingerprint, orgComposioKey, setupApp, type ComposioAppConfig } from './composio.ts'
import { checkConnectorUrl, connectorFetch } from './connector-egress.ts'
import { applyClientAuth, McpSetupError, probeMcp, readMcpOAuth, type TokenAuth } from './mcp-oauth.ts'
import { inScopeForUser } from './install-policy.ts'
import { connectGate } from './policy.ts'
import { STYLE } from './apps/serve.ts'

/** `state` dùng một lần, sống 10 phút. */
const STATE_TTL_MS = 10 * 60_000
/** Mỗi lời gọi ra máy chủ OAuth: thời gian chờ và trần kích thước phản hồi. */
const CALL_TIMEOUT_MS = 10_000
const MAX_BYTES = 64 * 1024

interface Provider {
  authorizeUrl: string; tokenUrl: string; clientId: string; clientSecret: string | null
  /** extra: thêm vào trang xin quyền; tokenExtra: thêm vào lúc đổi mã (vd. `resource` của MCP, RFC 8707). */
  scopes: string[]; extra: Record<string, string>; tokenExtra: Record<string, string>
  /** Máy chủ MCP dán tay: gọi qua luật mạng của kết nối (không dùng host nội bộ mở cho model). */
  connectorEgress: boolean
  /** Cách gửi secret lúc đổi mã (mặc định trong thân form). */
  tokenAuth?: TokenAuth
  /** issuer đã kiểm khi khám phá: `iss` trên trang trả về (nếu có) phải khớp; `requireIss` thì bắt buộc có (RFC 9207). */
  issuer?: string; requireIss?: boolean
  /** Nhãn tài khoản hiện cho người dùng; lỗi thì dùng tên nguồn. */
  label(access: string): Promise<string>
}
type Resolved = { ok: Provider } | { status: 400 | 409; message: string }
type Connector = typeof schema.connector.$inferSelect
type TokenBody = { access_token: string; refresh_token?: unknown; expires_in?: unknown; scope?: unknown }

const random = (bytes: number) => randomBytes(bytes).toString('base64url')
/** DB chỉ giữ băm của `state`: đọc được bảng cũng không dựng lại được liên kết trả về. */
const stateKey = (state: string) => createHash('sha256').update(state).digest('hex')
const verifierAad = (key: string) => `oauth_state:${key}`
const isHttps = (raw: string) => { try { return new URL(raw).protocol === 'https:' } catch { return false } }
const str = (v: unknown) => (typeof v === 'string' ? v : '')

const MSG = {
  login: 'Bạn cần đăng nhập aris rồi bấm Nối lại.',
  notFound: 'Không tìm thấy nguồn kết nối.',
  badState: 'Liên kết đăng nhập không hợp lệ hoặc đã hết hạn. Hãy bấm Nối lại.',
  cancelled: 'Bạn đã huỷ đăng nhập. Bấm Nối khi muốn thử lại.',
  providerError: 'Nhà cung cấp báo lỗi khi đăng nhập. Hãy bấm Nối lại.',
  exchange: 'Không đổi được mã đăng nhập. Hãy bấm Nối lại.',
  noGoogle: 'Công ty chưa cấu hình ứng dụng OAuth Google. Nhờ quản trị nhập client trong Cài đặt công ty.',
  unsupported: 'Nguồn này chưa nối được bằng đăng nhập.',
  done: 'Đã nối xong. Bạn có thể đóng cửa sổ này.',
  internal: 'Có lỗi khi nối. Hãy bấm Nối lại sau ít phút.',
  noComposio: 'Công ty chưa có khoá Composio. Nhờ quản trị thêm khoá trong Kết nối của công ty.',
  composio: 'Không xác nhận được kết nối với Composio. Hãy bấm Nối lại.',
  crossSite: 'Liên kết nối phải mở từ trong aris. Hãy bấm Nối trong Skills và Kết nối → Kết nối của tôi.',
  nowNeedsLoginCompany: 'Máy chủ này giờ cần đăng nhập. Nhờ quản trị thêm lại máy chủ trong Kết nối của công ty.',
  nowNeedsLoginOwn: 'Máy chủ này giờ cần đăng nhập. Hãy xoá rồi thêm lại máy chủ để aris đăng ký đăng nhập.',
} as const

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
/** JSON đặt trong <script>: không để `<` đóng thẻ sớm. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/[<\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)

const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }

/** Trang nhỏ trong cửa sổ đăng nhập. Không bao giờ chứa mã, token, verifier hay bí mật client. */
function page(c: Context, status: number, text: string, script?: string): Response {
  const nonce = random(16)
  const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>aris</title>`
    + `<style>${STYLE}</style></head>`
    + `<body><main><div class="k"><p class="m">${escapeHtml(text)}</p></div></main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`
  return c.body(html, status as 200, {
    ...NO_STORE, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  })
}

/** Đường dẫn trả về của OAuth (cũng là redirect_uri khi đăng ký client động cho máy chủ MCP). */
export const oauthCallbackUrl = (deps: AppDeps) => `${new URL(deps.env.baseUrl).origin}/api/connect/callback`

/** Trang báo cửa sổ cha là đã nối xong nguồn `connectorId`, rồi tự đóng. */
const connectedScript = (connectorId: string, appOrigin: string) => `try{if(window.opener)window.opener.postMessage({type:'aris-connected',connectorId:${scriptJson(connectorId)}},${scriptJson(appOrigin)})}finally{window.close()}`

/**
 * Nối thẳng máy chủ MCP không cần đăng nhập (`connector.oauth` null): kết nối không giữ token, runtime gọi không kèm Authorization.
 * Nhãn tài khoản là tên máy chủ. Báo runtime nạp danh sách thao tác (cố gắng tối đa).
 */
export async function connectNoAuth(deps: AppDeps, t: Tenant, conn: { id: string; url: string | null; label: string }): Promise<{ id: string }> {
  const accountLabel = conn.url ? new URL(conn.url).hostname : conn.label
  const r = await withTenant(deps.appDb, t, (tx) => putConnection(tx, deps.env.masterKey, {
    orgId: t.orgId, connectorId: conn.id, userId: t.userId, accountLabel, access: null, refresh: null, expiresAt: null, scopes: [],
  }).then(async (row) => {
    await tx.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, row.id))
    return row
  }))
  void Promise.resolve().then(() => deps.runtime.connectorsConnected(r.id)).catch((e: unknown) => {
    console.warn(`[connect] báo runtime kết nối ${r.id} thất bại: ${e instanceof Error ? e.message.slice(0, 120) : 'lỗi'}`)
  })
  return r
}

/** Đường dẫn trả về của Composio (không có state). */
export const composioCallbackUrl = (deps: AppDeps) => `${new URL(deps.env.baseUrl).origin}/api/connect/composio/callback`

/**
 * `state` một lần cho liên kết nối Composio, gắn người, công ty, nguồn (app), sống 10 phút. DB giữ băm của state và
 * id tài khoản Composio của liên kết (mã hoá, chỗ của code_verifier): trang trả về chỉ nhận đúng tài khoản đó.
 */
export function composioState(deps: AppDeps, t: Tenant, connectorId: string): { callbackUrl: string; save(accountId: string): Promise<void> } {
  const state = random(32), key = stateKey(state)
  return {
    callbackUrl: `${composioCallbackUrl(deps)}?state=${state}`,
    async save(accountId) {
      await deps.systemDb.delete(schema.oauthState).where(or(lt(schema.oauthState.expiresAt, new Date()),
        and(eq(schema.oauthState.userId, t.userId), eq(schema.oauthState.connectorId, connectorId))))
      await deps.systemDb.insert(schema.oauthState).values({
        state: key, orgId: t.orgId, userId: t.userId, connectorId,
        codeVerifier: seal(deps.env.masterKey, accountId, verifierAad(key)), expiresAt: new Date(Date.now() + STATE_TTL_MS),
      })
    },
  }
}

export const COMPOSIO_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/i

/**
 * Liên kết nối của Composio cho người `t` với app `slug`. Nguồn `composio_app` của công ty cho app được tạo lần đầu (khoá tư vấn theo
 * công ty và app để hai người nối cùng lúc không tạo hai nguồn), kèm cấu hình xác thực và máy chủ MCP trong dự án Composio của công ty.
 * Định danh người dùng gửi Composio là id nội bộ, không phải email hay tên. Lỗi gọi Composio ném ComposioError.
 */
export async function composioLink(deps: AppDeps, t: Tenant, slug: string): Promise<{ redirectUrl: string } | 'no_key' | 'not_found'> {
  const sys = deps.systemDb, master = deps.env.masterKey
  const key = await orgComposioKey(sys, master, t.orgId)
  if (!key) return 'no_key'
  const fp = keyFingerprint(master, key)
  const c = { baseUrl: deps.env.composioUrl, key, egress: deps.env.modelEgress }
  const kit = await getToolkit(c, slug)
  if (!kit) return 'not_found'
  const where = and(eq(schema.connector.orgId, t.orgId), eq(schema.connector.kind, 'composio_app'), eq(schema.connector.composioApp, slug), isNull(schema.connector.archivedAt))
  const [cur] = await sys.select().from(schema.connector).where(where)
  const have = appConfigOf(cur?.oauth ?? null)
  let connector: { id: string; config: ComposioAppConfig }
  if (cur && have?.keyFp === fp) connector = { id: cur.id, config: have }
  else {
    // Gọi Composio trước, ngoài giao dịch; rồi mới khoá theo (công ty, app) để ghi.
    const config = { ...(await setupApp(c, slug)), keyFp: fp }
    connector = await sys.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`composio:${t.orgId}:${slug}`}))`)
      // Khoá công ty đổi trong lúc gọi Composio: không ghi cấu hình tạo bằng khoá cũ (lần sau nối lại bằng khoá mới).
      const [o] = await tx.select({ key: schema.organization.composioKey }).from(schema.organization).where(eq(schema.organization.id, t.orgId))
      let now: string | null = null
      try { now = o?.key ? open(master, o.key, `org:${t.orgId}:composio`) : null } catch { /* không mở được: coi như đã đổi */ }
      if (now === null || keyFingerprint(master, now) !== fp) throw new ComposioError('unavailable')
      const [row] = await tx.select().from(schema.connector).where(where)
      const raced = appConfigOf(row?.oauth ?? null)
      if (row && raced?.keyFp === fp) return { id: row.id, config: raced }
      if (row) {
        await tx.update(schema.connector).set({ oauth: { composio: config } }).where(eq(schema.connector.id, row.id))
        return { id: row.id, config }
      }
      const [made] = await tx.insert(schema.connector).values({ orgId: t.orgId, kind: 'composio_app', label: kit.name, composioApp: slug, createdBy: t.userId, oauth: { composio: config } }).returning()
      return { id: made!.id, config }
    })
  }
  const st = composioState(deps, t, connector.id)
  const link = await createLink(c, { authConfigId: connector.config.authConfigId, userId: t.userId, callbackUrl: st.callbackUrl })
  await st.save(link.accountId)
  return { redirectUrl: link.redirectUrl }
}

export function connectRoutes(deps: AppDeps): Hono {
  const app = new Hono()
  const appOrigin = new URL(deps.env.baseUrl).origin
  const redirectUri = oauthCallbackUrl(deps)

  async function tenantOf(headers: Headers): Promise<Tenant | null> {
    const s = await deps.auth.api.getSession({ headers })
    if (!s) return null
    const [m] = await deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, s.user.id))
    return m ? { userId: s.user.id, orgId: m.organizationId } : null
  }

  /** Nguồn còn dùng mà người này thấy được (RLS: cùng công ty, nguồn chung hoặc của chính mình). */
  const connectorOf = (t: Tenant, id: string) => withTenant(deps.appDb, t, async (tx) => {
    const [row] = await tx.select().from(schema.connector).where(and(eq(schema.connector.id, id), isNull(schema.connector.archivedAt)))
    return row ?? null
  })

  /**
   * Gọi ra máy chủ OAuth qua bộ lọc mạng của api: chỉ https, kiểm IP, không theo chuyển hướng, có hạn giờ và trần kích thước.
   * `connector`: máy chủ MCP dán tay, đi luật mạng của kết nối (không có host nội bộ nào được mở).
   */
  async function callJson(url: string, init: { method?: string; headers: Record<string, string>; body?: string }, connector = false): Promise<Record<string, unknown>> {
    if (!isHttps(url)) throw new Error('chỉ nhận https')
    let j: unknown
    if (connector) {
      const r = await connectorFetch(url, { ...init, timeoutMs: CALL_TIMEOUT_MS, maxBytes: MAX_BYTES }, deps.env.connectorEgress)
      if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`)
      if (r.truncated) throw new Error('phản hồi quá lớn')
      // Lỗi parse của Node trích một đoạn thân phản hồi: thay bằng câu chung, không để thân vào log.
      try { j = JSON.parse(r.body) } catch { throw new Error('phản hồi không phải JSON') }
    } else {
      const res = await modelFetch(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }, deps.env.modelEgress)
      if (!res.ok) { await res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`) }
      j = await readJsonLimited<unknown>(res, MAX_BYTES)
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('phản hồi không phải đối tượng JSON')
    return j as Record<string, unknown>
  }

  async function providerFor(conn: Connector, orgId: string): Promise<Resolved> {
    if (conn.kind === 'google_gmail' || conn.kind === 'google_calendar' || conn.kind === 'google_drive') {
      // Cột bí mật của công ty chỉ đọc qua systemDb (aris_app không nên chạm).
      const [org] = await deps.systemDb.select({ id: schema.organization.googleClientId, secret: schema.organization.googleClientSecret })
        .from(schema.organization).where(eq(schema.organization.id, orgId))
      if (!org?.id || !org.secret) return { status: 409, message: MSG.noGoogle }
      const g = deps.env.google
      return { ok: {
        authorizeUrl: g.authorizeUrl, tokenUrl: g.tokenUrl, clientId: org.id, clientSecret: open(deps.env.masterKey, org.secret, `org:${orgId}:google_secret`),
        scopes: [...GOOGLE_SCOPES[conn.kind]], extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' }, tokenExtra: {}, connectorEgress: false,
        label: async (access) => {
          const j = await callJson(g.userinfoUrl, { headers: { authorization: `Bearer ${access}`, accept: 'application/json' } })
          const email = str(j.email)
          if (!email) throw new Error('userinfo không có email')
          return email
        },
      } }
    }
    if (conn.kind === 'mcp') {
      // Cấu hình chỉ do khám phá (hay quản trị nhập client) ghi; vẫn kiểm lại đường dẫn vì dòng cũ trong DB có thể sai.
      const o = readMcpOAuth(deps.env.masterKey, conn.id, conn.oauth)
      if (!o) return { status: 400, message: MSG.unsupported }
      try { await checkConnectorUrl(o.authorizeUrl, deps.env.connectorEgress); await checkConnectorUrl(o.tokenUrl, deps.env.connectorEgress) } catch { return { status: 400, message: MSG.unsupported } }
      const host = conn.url ? new URL(conn.url).hostname : conn.label
      const resource: Record<string, string> = o.resource ? { resource: o.resource } : {}
      return { ok: {
        authorizeUrl: o.authorizeUrl, tokenUrl: o.tokenUrl, clientId: o.clientId, clientSecret: o.clientSecret,
        scopes: o.scopes ?? [], extra: resource, tokenExtra: resource, connectorEgress: true,
        tokenAuth: o.tokenAuth, issuer: o.issuer, requireIss: o.issParam,
        label: async () => host,
      } }
    }
    return { status: 400, message: MSG.unsupported }
  }

  /**
   * Lỗi bất ngờ (mở bí mật hỏng, URL nguồn sai, DB) vẫn trả trang tiếng Việt, không để Hono trả 500 trần.
   * Log chỉ có tên route, id nguồn và loại lỗi: thông điệp lỗi có thể mang dữ liệu không nên ghi.
   */
  const guarded = (route: string, h: (c: Context) => Promise<Response>): Handler => async (c) => {
    try { return await h(c) } catch (e) {
      const connector = /^[\w-]{1,64}$/.test(c.req.query('connector') ?? '') ? ` nguồn ${c.req.query('connector')}` : ''
      console.error(`[connect] ${route} lỗi${connector}: ${e instanceof Error ? e.name : 'lỗi'}`)
      return page(c, 500, MSG.internal)
    }
  }

  app.get('/start', guarded('start', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return page(c, 401, MSG.login)
    // Nối chỉ bắt đầu từ trong aris: trang lạ (kể cả subdomain cùng site) không dụ được trình duyệt nối hộ (nối thẳng máy chủ không cần đăng nhập là có tác dụng ngay).
    // Chỉ nhận same-origin (cửa sổ aris mở) và none (gõ thẳng địa chỉ); trình duyệt cũ không gửi header thì cho qua.
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return page(c, 403, MSG.crossSite)
    const conn = await connectorOf(t, c.req.query('connector') ?? '')
    if (!conn) return page(c, 404, MSG.notFound)
    // Chính sách công ty: app bị chặn, hoặc thành viên không được tự kết nối (nối lại kết nối đang có vẫn được).
    const gate = await connectGate(deps.systemDb, { orgId: t.orgId, userId: t.userId, connector: conn })
    if (gate) return page(c, 403, gate)
    // Nguồn công ty có phạm vi (R8) không khớp người này: không hiện trong danh sách, cũng không nối được bằng gõ thẳng địa chỉ.
    if (conn.ownerUserId === null && conn.scope && !(await inScopeForUser(deps.systemDb, { orgId: t.orgId, userId: t.userId, scope: conn.scope }))) return page(c, 404, MSG.notFound)
    // Nguồn API (GĐ 5E) không đăng nhập qua cửa sổ: khoá nhập trong Cài đặt → Kết nối (hay hộp "Nhập khoá" trên thẻ Nối).
    if (conn.kind === 'openapi' || conn.kind === 'graphql') return page(c, 400, 'Nguồn API nhập khoá trong Skills và Kết nối → Kết nối của tôi, không cần đăng nhập ở đây.')
    if (conn.kind === 'composio_app') {
      // Nối (hay nối lại, từ thẻ Nối) app Composio: chuyển sang trang nối của Composio.
      if (!conn.composioApp) return page(c, 400, MSG.unsupported)
      const r = await composioLink(deps, t, conn.composioApp).catch((e: unknown) => (e instanceof ComposioKeyUnreadable ? 'unreadable' as const : null))
      if (r === 'unreadable') return page(c, 409, KEY_UNREADABLE_MSG)
      if (r === 'no_key') return page(c, 409, MSG.noComposio)
      if (r === null || r === 'not_found') return page(c, 502, MSG.composio)
      return c.body(null, 302, { ...NO_STORE, location: r.redirectUrl })
    }
    // Máy chủ dùng khoá API: khoá nhập trong aris, không có trang đăng nhập.
    if (conn.kind === 'mcp' && readMcpKeyAuth(conn.oauth)) return page(c, 400, 'Máy chủ này đăng nhập bằng khoá API. Nhập khoá ở Skills và Kết nối → Kết nối của tôi.')
    if (conn.kind === 'mcp' && conn.oauth === null) {
      // Máy chủ không cần đăng nhập: thử lại (máy chủ có thể đã đổi sang đòi đăng nhập), còn mở thì nối thẳng.
      if (!conn.url) return page(c, 400, MSG.unsupported)
      let probed: Awaited<ReturnType<typeof probeMcp>>
      try { probed = await probeMcp(conn.url, deps.env.connectorEgress) } catch (e) {
        if (e instanceof McpSetupError) return page(c, 502, e.message)
        throw e
      }
      // Không tự khám phá ở đây: cấu hình OAuth chỉ ghi lúc quản trị (hay chủ nguồn riêng) thêm máy chủ.
      if (probed.status !== 'ok_no_auth') return page(c, 409, conn.ownerUserId ? MSG.nowNeedsLoginOwn : MSG.nowNeedsLoginCompany)
      await connectNoAuth(deps, t, conn)
      return page(c, 200, MSG.done, connectedScript(conn.id, appOrigin))
    }
    const p = await providerFor(conn, t.orgId)
    if (!('ok' in p)) return page(c, p.status, p.message)
    if (!isHttps(p.ok.authorizeUrl)) return page(c, 400, MSG.unsupported)

    const state = random(32), verifier = random(48), key = stateKey(state)
    // Dọn state đã hết hạn, và state cũ của chính người này với nguồn này (bấm Nối nhiều lần không làm bảng phình).
    await deps.systemDb.delete(schema.oauthState).where(or(lt(schema.oauthState.expiresAt, new Date()),
      and(eq(schema.oauthState.userId, t.userId), eq(schema.oauthState.connectorId, conn.id))))
    await deps.systemDb.insert(schema.oauthState).values({
      state: key, orgId: t.orgId, userId: t.userId, connectorId: conn.id,
      codeVerifier: seal(deps.env.masterKey, verifier, verifierAad(key)), expiresAt: new Date(Date.now() + STATE_TTL_MS),
    })
    const u = new URL(p.ok.authorizeUrl)
    const scopes = conn.kind === 'mcp' ? p.ok.scopes : [...p.ok.scopes, ...GOOGLE_IDENTITY_SCOPES]
    const q: Record<string, string> = {
      response_type: 'code', client_id: p.ok.clientId, redirect_uri: redirectUri, state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      ...(scopes.length ? { scope: scopes.join(' ') } : {}), ...p.ok.extra,
    }
    for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v)
    return c.body(null, 302, { ...NO_STORE, location: u.toString() })
  }))

  app.get('/callback', guarded('callback', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return page(c, 401, MSG.login)
    const state = c.req.query('state') ?? '', code = c.req.query('code') ?? '', providerError = c.req.query('error')
    if (!state) return page(c, 400, MSG.badState)
    const key = stateKey(state)
    // Xoá ngay khi đọc: dùng một lần, hai lần trả về cùng lúc chỉ một lần thắng. Sai người thì không khớp và state vẫn còn cho chủ.
    const [row] = await deps.systemDb.delete(schema.oauthState)
      .where(and(eq(schema.oauthState.state, key), eq(schema.oauthState.userId, t.userId), eq(schema.oauthState.orgId, t.orgId))).returning()
    if (!row || row.expiresAt.getTime() <= Date.now()) return page(c, 400, MSG.badState)
    if (providerError) return page(c, 400, providerError === 'access_denied' ? MSG.cancelled : MSG.providerError)
    if (!code) return page(c, 400, MSG.badState)

    const conn = await connectorOf(t, row.connectorId)
    if (!conn) return page(c, 404, MSG.notFound)
    const p = await providerFor(conn, t.orgId)
    if (!('ok' in p)) return page(c, p.status, p.message)
    // RFC 9207: mã đến từ đúng máy chủ uỷ quyền đã khám phá (chống lẫn máy chủ).
    const iss = c.req.query('iss')
    if (p.ok.issuer && ((iss !== undefined && iss.replace(/\/+$/, '') !== p.ok.issuer) || (p.ok.requireIss && iss === undefined))) return page(c, 400, MSG.badState)

    let tok: TokenBody
    try {
      const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: open(deps.env.masterKey, row.codeVerifier, verifierAad(key)) })
      const auth = applyClientAuth(form, p.ok)
      for (const [k, v] of Object.entries(p.ok.tokenExtra)) form.set(k, v)
      const j = await callJson(p.ok.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...auth }, body: form.toString() }, p.ok.connectorEgress)
      if (!str(j.access_token)) throw new Error('phản hồi không có access_token')
      tok = j as TokenBody
    } catch (e) {
      // Chỉ ghi nguồn và lý do ngắn; không ghi mã, phản hồi hay bí mật.
      console.warn(`[connect] đổi mã thất bại cho nguồn ${conn.id}: ${e instanceof Error ? e.message.slice(0, 120) : 'lỗi'}`)
      return page(c, 502, MSG.exchange)
    }

    const accountLabel = await p.ok.label(tok.access_token).catch(() => conn.label)
    const granted = str(tok.scope).split(' ').filter(Boolean)
    const expiresIn = typeof tok.expires_in === 'number' ? tok.expires_in : Number(str(tok.expires_in) || NaN)
    const { id } = await withTenant(deps.appDb, t, (tx) => putConnection(tx, deps.env.masterKey, {
      orgId: t.orgId, connectorId: conn.id, userId: t.userId, accountLabel,
      access: tok.access_token, refresh: str(tok.refresh_token) || null,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000) : null,
      scopes: granted.length ? granted : p.ok.scopes,
    }))
    // Best-effort: runtime nạp danh sách thao tác và mở lại lượt đang chờ; lỗi không làm hỏng trang trả về.
    void Promise.resolve().then(() => deps.runtime.connectorsConnected(id)).catch((e: unknown) => {
      console.warn(`[connect] báo runtime kết nối ${id} thất bại: ${e instanceof Error ? e.message.slice(0, 120) : 'lỗi'}`)
    })
    return page(c, 200, MSG.done, connectedScript(conn.id, appOrigin))
  }))
  /** Composio chuyển trình duyệt về đây sau trang nối của họ (kèm `status`, `connected_account_id`). Không có token: Composio giữ. */
  app.get('/composio/callback', guarded('composio-callback', async (c) => {
    const t = await tenantOf(c.req.raw.headers)
    if (!t) return page(c, 401, MSG.login)
    const state = c.req.query('state') ?? ''
    if (!state) return page(c, 400, MSG.badState)
    const key = stateKey(state)
    const [row] = await deps.systemDb.delete(schema.oauthState)
      .where(and(eq(schema.oauthState.state, key), eq(schema.oauthState.userId, t.userId), eq(schema.oauthState.orgId, t.orgId))).returning()
    if (!row || row.expiresAt.getTime() <= Date.now()) return page(c, 400, MSG.badState)
    const status = (c.req.query('status') ?? '').toLowerCase()
    if (status && status !== 'success') return page(c, 400, MSG.cancelled)
    const conn = await connectorOf(t, row.connectorId)
    if (conn?.kind !== 'composio_app' || !conn.composioApp) return page(c, 404, MSG.notFound)
    // Chỉ nhận đúng tài khoản aris đã tạo liên kết; id khác trên URL là giả mạo hay nhầm.
    const accountId = open(deps.env.masterKey, row.codeVerifier, verifierAad(key))
    const claimed = c.req.query('connected_account_id') ?? c.req.query('connectedAccountId')
    if (claimed && claimed !== accountId) return page(c, 400, MSG.badState)
    const apiKey = await orgComposioKey(deps.systemDb, deps.env.masterKey, t.orgId).catch((e: unknown) => { if (e instanceof ComposioKeyUnreadable) return 'unreadable' as const; throw e })
    if (apiKey === 'unreadable') return page(c, 409, KEY_UNREADABLE_MSG)
    if (!apiKey) return page(c, 409, MSG.noComposio)
    let acc: Awaited<ReturnType<typeof getAccount>>
    try { acc = await getAccount({ baseUrl: deps.env.composioUrl, key: apiKey, egress: deps.env.modelEgress }, accountId) } catch (e) {
      console.warn(`[connect] không đọc được tài khoản Composio cho nguồn ${conn.id}: ${e instanceof Error ? e.message.slice(0, 80) : 'lỗi'}`)
      return page(c, 502, MSG.composio)
    }
    if (acc.id !== accountId || acc.userId !== t.userId || acc.app !== conn.composioApp || acc.status.toUpperCase() !== 'ACTIVE') return page(c, 400, MSG.composio)
    const { id } = await withTenant(deps.appDb, t, (tx) => putConnection(tx, deps.env.masterKey, {
      orgId: t.orgId, connectorId: conn.id, userId: t.userId, accountLabel: acc.label ?? conn.label,
      access: null, refresh: null, expiresAt: null, scopes: [],
    }).then(async (r) => {
      // Nối lại có thể là tài khoản khác hay cấu hình mới: bỏ bản lưu thao tác cũ, runtime nạp lại khi được báo.
      await tx.update(schema.connection).set({ toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, r.id))
      return r
    }))
    void Promise.resolve().then(() => deps.runtime.connectorsConnected(id)).catch((e: unknown) => {
      console.warn(`[connect] báo runtime kết nối ${id} thất bại: ${e instanceof Error ? e.message.slice(0, 120) : 'lỗi'}`)
    })
    return page(c, 200, MSG.done, connectedScript(conn.id, appOrigin))
  }))
  return app
}
