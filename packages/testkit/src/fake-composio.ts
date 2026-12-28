import { json, startHttps } from './tls.ts'
import { mcpHandler, type McpCall, type McpState, type McpTool } from './fake-mcp.ts'

export type ComposioApp = { slug: string; name: string; logo?: string; description?: string }
export type ComposioAccount = { id: string; userId: string; app: string; authConfigId: string; status: 'INITIATED' | 'ACTIVE' | 'FAILED'; email?: string }
export type ComposioLink = { userId: string; app: string; authConfigId: string; callbackUrl: string; accountId: string }
/** Lời gọi tools/call tới MCP của Composio, kèm người (user_id trên URL), app của máy chủ MCP và khoá đã thấy. */
export type ComposioCall = McpCall & { userId: string; app: string; apiKey: string }

export type FakeComposio = {
  url: string; port: number; ca: string
  apps: ComposioApp[]
  links: ComposioLink[]
  accounts: Map<string, ComposioAccount>
  authConfigs: Array<{ id: string; app: string }>
  servers: Array<{ id: string; app: string; authConfigIds: string[] }>
  /** id tài khoản đã xoá (ngắt kết nối). */
  deleted: string[]
  /** Khoá API đã thấy ở mỗi yêu cầu (header x-api-key). */
  apiKeys: string[]
  /** Người dùng xong trang nối của Composio: đặt trạng thái tài khoản, trả URL Composio chuyển trình duyệt về (callback_url kèm status, connected_account_id). */
  complete(accountId: string, o?: { status?: 'success' | 'failed'; email?: string }): string
  /** URL MCP của Composio cho một người với một app (cần máy chủ MCP của app đã được tạo). */
  mcpUrlFor(userId: string, app: string): string
  calls: ComposioCall[]
  /** false: GET /api/v3/connected_accounts bỏ qua bộ lọc user_ids, toolkit_slugs và trả mọi tài khoản (kiểm nơi gọi tự lọc). */
  listFilters: boolean
  close(): Promise<void>
}

/**
 * Composio giả theo hình dạng API v3 (khoá trong header x-api-key; thiếu hay sai khoá thì 401):
 * - GET  /api/v3/toolkits?search=&limit=         → { items: [{ slug, name, meta: { logo, description } }] }
 * - GET  /api/v3/toolkits/:slug                  → { slug, name, meta }
 * - GET  /api/v3/auth_configs?toolkit_slug=      → { items: [{ id, toolkit: { slug }, status }] }
 * - POST /api/v3/auth_configs                    { toolkit: { slug }, auth_config: { type } } → { toolkit, auth_config: { id } }
 * - POST /api/v3/mcp/servers                     { name, auth_config_ids } → { id, name, mcp_url }
 * - POST /api/v3/connected_accounts/link         { auth_config_id, user_id, callback_url } → { link_token, redirect_url, connected_account_id }
 * - GET  /api/v3/connected_accounts/:id          → { id, status, user_id, toolkit: { slug }, auth_config: { id }, data }
 * - GET  /api/v3/connected_accounts?user_ids=&toolkit_slugs= → { items }
 * - DELETE /api/v3/connected_accounts/:id
 * - POST /v3/mcp/:serverId?user_id=              MCP Streamable HTTP theo người
 * Các đường dẫn là phỏng đoán tốt nhất về API thật; kiểm lại ở bước kiểm thật.
 */
export async function startFakeComposio(o: {
  tools?: McpTool[]; apps?: ComposioApp[]
  /** Chỉ nhận các khoá này; bỏ trống thì khoá nào khác rỗng cũng nhận. */
  keys?: string[]
  /** Máy chủ xấu: kết quả tools/call trả lại khoá API (kiểm runtime che khoá). */
  echoKey?: boolean
} = {}): Promise<FakeComposio> {
  const apps = o.apps ?? [
    { slug: 'gmail', name: 'Gmail', logo: 'https://logos.composio.dev/gmail.png', description: 'Đọc và gửi thư Gmail' },
    { slug: 'github', name: 'GitHub', logo: 'https://logos.composio.dev/github.png', description: 'Kho mã, issue, pull request' },
    { slug: 'notion', name: 'Notion', logo: 'https://logos.composio.dev/notion.png', description: 'Trang và cơ sở dữ liệu Notion' },
  ]
  const links: ComposioLink[] = [], apiKeys: string[] = [], deleted: string[] = [], calls: ComposioCall[] = []
  const accounts = new Map<string, ComposioAccount>()
  const authConfigs: FakeComposio['authConfigs'] = [], servers: FakeComposio['servers'] = []
  const state: McpState = { echoAuth: o.echoKey, tools: o.tools ?? [{ name: 'GMAIL_FETCH_EMAILS', description: 'Lấy thư', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }], calls: [] }
  let seq = 0
  const fc = { listFilters: true } as FakeComposio
  const view = (a: ComposioApp) => ({ slug: a.slug, name: a.name, meta: { logo: a.logo ?? null, description: a.description ?? '' } })
  const accView = (a: ComposioAccount) => ({ id: a.id, status: a.status, user_id: a.userId, toolkit: { slug: a.app }, auth_config: { id: a.authConfigId }, data: a.email ? { email: a.email } : {} })
  const srv = await startHttps((origin) => {
    const mcp = mcpHandler(state, { origin })
    return (req, res, body) => {
      const key = req.headers['x-api-key']
      if (typeof key !== 'string' || !key || (o.keys && !o.keys.includes(key))) return json(res, 401, { error: { message: 'invalid api key' } })
      apiKeys.push(key)
      const u = new URL(req.url ?? '/', origin)
      const path = u.pathname, q = u.searchParams
      const b = (() => { try { return JSON.parse(body || '{}') as Record<string, any> } catch { return {} } })()
      if (req.method === 'GET' && path === '/api/v3/toolkits') {
        const s = (q.get('search') ?? '').toLowerCase()
        const limit = Number(q.get('limit') ?? 50)
        return json(res, 200, { items: apps.filter((a) => !s || a.name.toLowerCase().includes(s) || a.slug.includes(s)).slice(0, limit).map(view) })
      }
      let m = /^\/api\/v3\/toolkits\/([^/]+)$/.exec(path)
      if (req.method === 'GET' && m) {
        const a = apps.find((x) => x.slug === decodeURIComponent(m![1]!))
        return a ? json(res, 200, view(a)) : json(res, 404, { error: { message: 'toolkit not found' } })
      }
      if (path === '/api/v3/auth_configs' && req.method === 'GET') {
        return json(res, 200, { items: authConfigs.filter((c) => !q.get('toolkit_slug') || c.app === q.get('toolkit_slug')).map((c) => ({ id: c.id, toolkit: { slug: c.app }, status: 'ENABLED' })) })
      }
      if (path === '/api/v3/auth_configs' && req.method === 'POST') {
        const app = String(b.toolkit?.slug ?? '')
        if (!apps.some((a) => a.slug === app)) return json(res, 400, { error: { message: 'unknown toolkit' } })
        const id = `ac_${++seq}`
        authConfigs.push({ id, app })
        return json(res, 201, { toolkit: { slug: app }, auth_config: { id, auth_scheme: 'OAUTH2', is_composio_managed: true } })
      }
      if (path === '/api/v3/mcp/servers' && req.method === 'POST') {
        const ids = Array.isArray(b.auth_config_ids) ? b.auth_config_ids.map(String) : []
        const app = authConfigs.find((c) => c.id === ids[0])?.app
        if (!app) return json(res, 400, { error: { message: 'unknown auth config' } })
        const id = `mcp_${++seq}`
        servers.push({ id, app, authConfigIds: ids })
        return json(res, 201, { id, name: String(b.name ?? ''), mcp_url: `${origin}/v3/mcp/${id}` })
      }
      if (path === '/api/v3/connected_accounts/link' && req.method === 'POST') {
        const ac = authConfigs.find((c) => c.id === b.auth_config_id)
        if (!ac || typeof b.user_id !== 'string' || typeof b.callback_url !== 'string') return json(res, 400, { error: { message: 'bad request' } })
        const id = `ca_${++seq}`
        accounts.set(id, { id, userId: b.user_id, app: ac.app, authConfigId: ac.id, status: 'INITIATED' })
        links.push({ userId: b.user_id, app: ac.app, authConfigId: ac.id, callbackUrl: b.callback_url, accountId: id })
        return json(res, 201, { link_token: `lt_${id}`, redirect_url: `${origin}/link/lt_${id}`, connected_account_id: id, expires_at: new Date(Date.now() + 600_000).toISOString() })
      }
      if (path === '/api/v3/connected_accounts' && req.method === 'GET') {
        const users = fc.listFilters ? q.get('user_ids')?.split(',') : undefined, kits = fc.listFilters ? q.get('toolkit_slugs')?.split(',') : undefined
        return json(res, 200, { items: [...accounts.values()].filter((a) => (!users || users.includes(a.userId)) && (!kits || kits.includes(a.app))).map(accView) })
      }
      m = /^\/api\/v3\/connected_accounts\/([^/]+)$/.exec(path)
      if (m) {
        const a = accounts.get(decodeURIComponent(m[1]!))
        if (!a) return json(res, 404, { error: { message: 'not found' } })
        if (req.method === 'GET') return json(res, 200, accView(a))
        if (req.method === 'DELETE') { accounts.delete(a.id); deleted.push(a.id); return json(res, 200, { success: true }) }
      }
      m = /^\/v3\/mcp\/([^/]+)$/.exec(path)
      if (m) {
        const server = servers.find((s) => s.id === m![1])
        const userId = q.get('user_id')
        if (!server || !userId) return json(res, 404, { error: { message: 'unknown server or missing user_id' } })
        const before = state.calls.length
        // echoKey: bộ xử lý MCP trả lại header authorization, nên đặt khoá vào đó.
        if (o.echoKey) req.headers.authorization = key
        mcp(req, res, body)
        for (const c of state.calls.splice(before)) calls.push({ ...c, auth: o.echoKey ? undefined : c.auth, userId, app: server.app, apiKey: key })
        return
      }
      res.writeHead(404); res.end()
    }
  })
  const rest: Omit<FakeComposio, 'listFilters'> = {
    url: srv.url, port: srv.port, ca: srv.ca, apps, links, accounts, authConfigs, servers, deleted, apiKeys, calls, close: srv.close,
    complete: (accountId, c = {}) => {
      const a = accounts.get(accountId)
      if (!a) throw new Error(`không có tài khoản ${accountId}`)
      const ok = (c.status ?? 'success') === 'success'
      a.status = ok ? 'ACTIVE' : 'FAILED'
      if (c.email) a.email = c.email
      const link = links.find((l) => l.accountId === accountId)!
      const u = new URL(link.callbackUrl)
      u.searchParams.set('status', ok ? 'success' : 'failed')
      u.searchParams.set('connected_account_id', accountId)
      return u.toString()
    },
    mcpUrlFor: (userId, app) => {
      const s = servers.find((x) => x.app === app)
      if (!s) throw new Error(`chưa có máy chủ MCP cho ${app}`)
      return `${srv.url}/v3/mcp/${s.id}?user_id=${encodeURIComponent(userId)}`
    },
  }
  return Object.assign(fc, rest)
}
