import { createHash } from 'node:crypto'
import { request } from 'node:https'
import { afterAll, describe, expect, it } from 'vitest'
import { startFakeComposio, startFakeMcp, startFakeOAuth } from '../src/index.ts'

type R = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
const call = (ca: string, url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<R>((resolve, reject) => {
  const u = new URL(url)
  const req = request({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method ?? 'GET', headers: o.headers, ca }, (res) => {
    let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }))
  })
  req.on('error', reject); req.end(o.body)
})
const form = (o: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() })
const rpc = (ca: string, url: string, method: string, params?: unknown, headers: Record<string, string> = {}, id: number | null = 1) =>
  call(ca, url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: id ?? undefined, method, params }) })

const closers: Array<() => Promise<void>> = []
afterAll(async () => { await Promise.all(closers.map((c) => c())) })

describe('fake OAuth', () => {
  it('luồng mã PKCE, làm mới, thu hồi, discovery, đăng ký', async () => {
    const o = await startFakeOAuth(); closers.push(o.close)
    const verifier = 'v'.repeat(50), challenge = createHash('sha256').update(verifier).digest('base64url')
    const meta = JSON.parse((await call(o.ca, `${o.url}/.well-known/oauth-authorization-server`)).body)
    expect(meta.token_endpoint).toBe(o.tokenUrl)
    const reg = JSON.parse((await call(o.ca, o.registerUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://x/cb'] }) })).body)
    expect(reg.client_id).toBeTruthy(); expect(reg.client_secret).toBeTruthy()
    await call(o.ca, `${o.authorizeUrl}?code_challenge=${challenge}&state=s1`)
    expect(o.authorizations[0].state).toBe('s1')
    o.issue('c1', { access_token: 'acc1', refresh_token: 'ref1' })
    const bad = await call(o.ca, o.tokenUrl, form({ grant_type: 'authorization_code', code: 'c1', code_verifier: 'sai' }))
    expect(bad.status).toBe(400)
    const ok = JSON.parse((await call(o.ca, o.tokenUrl, form({ grant_type: 'authorization_code', code: 'c1', code_verifier: verifier }))).body)
    expect(ok).toMatchObject({ access_token: 'acc1', refresh_token: 'ref1' })
    expect((await call(o.ca, o.tokenUrl, form({ grant_type: 'authorization_code', code: 'c1', code_verifier: verifier }))).status).toBe(400)
    const rf = JSON.parse((await call(o.ca, o.tokenUrl, form({ grant_type: 'refresh_token', refresh_token: 'ref1' }))).body)
    expect(rf.access_token).not.toBe('acc1')
    o.failRefresh(true)
    const fail = await call(o.ca, o.tokenUrl, form({ grant_type: 'refresh_token', refresh_token: 'ref1' }))
    expect(fail.status).toBe(400); expect(JSON.parse(fail.body).error).toBe('invalid_grant')
    await call(o.ca, o.revokeUrl, form({ token: 'ref1' }))
    expect(o.revoked).toEqual(['ref1'])
  })
})

describe('fake MCP', () => {
  const tool = { name: 'doc', description: 'Đọc', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }
  it('initialize, tools/list, tools/call, đổi công cụ, GET 405', async () => {
    const m = await startFakeMcp({ tools: [tool] }); closers.push(m.close)
    const init = await rpc(m.ca, m.url, 'initialize', { protocolVersion: '2025-03-26' })
    expect(JSON.parse(init.body).result).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} } })
    expect(init.headers['mcp-session-id']).toBeTruthy()
    expect((await rpc(m.ca, m.url, 'notifications/initialized', undefined, {}, null)).status).toBe(202)
    expect(JSON.parse((await rpc(m.ca, m.url, 'tools/list')).body).result.tools[0].name).toBe('doc')
    const r = JSON.parse((await rpc(m.ca, m.url, 'tools/call', { name: 'doc', arguments: { a: 1 } })).body).result
    expect(r.content[0].type).toBe('text')
    expect(m.calls).toEqual([{ name: 'doc', args: { a: 1 }, auth: undefined }])
    m.setTools([{ ...tool, name: 'moi' }])
    expect(JSON.parse((await rpc(m.ca, m.url, 'tools/list')).body).result.tools[0].name).toBe('moi')
    expect((await call(m.ca, m.url)).status).toBe(405)
  })
  it('401 khi thiếu hay sai bearer, kèm metadata', async () => {
    const o = await startFakeOAuth(); closers.push(o.close)
    const m = await startFakeMcp({ tools: [tool], requireBearer: 'tok', authServer: o.url }); closers.push(m.close)
    for (const h of [{}, { authorization: 'Bearer sai' }] as Array<Record<string, string>>) {
      const r = await rpc(m.ca, m.url, 'tools/list', undefined, h)
      expect(r.status).toBe(401)
      expect(String(r.headers['www-authenticate'])).toContain(`resource_metadata="${m.url}/.well-known/oauth-protected-resource"`)
    }
    expect(JSON.parse((await call(m.ca, `${m.url}/.well-known/oauth-protected-resource`)).body).authorization_servers).toEqual([o.url])
    expect((await rpc(m.ca, m.url, 'tools/call', { name: 'doc', arguments: {} }, { authorization: 'Bearer tok' })).status).toBe(200)
    expect(m.calls[0].auth).toBe('Bearer tok')
  })
})

describe('fake Composio', () => {
  it('cần khoá API, danh mục, cấu hình app, liên kết nối, MCP theo người ghi đúng người và app', async () => {
    const c = await startFakeComposio({ keys: ['ck_1'] }); closers.push(c.close)
    const h = { 'x-api-key': 'ck_1', 'content-type': 'application/json' }
    const post = (path: string, b: unknown) => call(c.ca, `${c.url}${path}`, { method: 'POST', headers: h, body: JSON.stringify(b) })
    expect((await call(c.ca, `${c.url}/api/v3/toolkits`)).status).toBe(401)
    expect((await call(c.ca, `${c.url}/api/v3/toolkits`, { headers: { 'x-api-key': 'sai' } })).status).toBe(401)
    const apps = JSON.parse((await call(c.ca, `${c.url}/api/v3/toolkits?search=git`, { headers: h })).body).items
    expect(apps).toEqual([{ slug: 'github', name: 'GitHub', meta: { logo: expect.stringMatching(/^https:/), description: expect.any(String) } }])
    expect(c.apiKeys).toEqual(['ck_1'])
    const ac = JSON.parse((await post('/api/v3/auth_configs', { toolkit: { slug: 'gmail' }, auth_config: { type: 'use_composio_managed_auth' } })).body).auth_config.id
    const server = JSON.parse((await post('/api/v3/mcp/servers', { name: 'aris-gmail', auth_config_ids: [ac] })).body)
    expect(server.mcp_url).toContain(server.id)
    const link = await post('/api/v3/connected_accounts/link', { auth_config_id: ac, user_id: 'u1', callback_url: 'https://aris.vn/cb?state=s1' })
    expect(link.status).toBe(201)
    const l = JSON.parse(link.body)
    expect(c.links).toEqual([{ userId: 'u1', app: 'gmail', authConfigId: ac, callbackUrl: 'https://aris.vn/cb?state=s1', accountId: l.connected_account_id }])
    const back = new URL(c.complete(l.connected_account_id, { email: 'u1@gmail.com' }))
    expect(back.searchParams.get('state')).toBe('s1'); expect(back.searchParams.get('status')).toBe('success')
    const acc = JSON.parse((await call(c.ca, `${c.url}/api/v3/connected_accounts/${l.connected_account_id}`, { headers: h })).body)
    expect(acc).toMatchObject({ status: 'ACTIVE', user_id: 'u1', toolkit: { slug: 'gmail' }, data: { email: 'u1@gmail.com' } })
    const url = c.mcpUrlFor('u1', 'gmail')
    const list = JSON.parse((await rpc(c.ca, url, 'tools/list', undefined, { 'x-api-key': 'ck_1' })).body)
    expect(list.result.tools.length).toBeGreaterThan(0)
    await rpc(c.ca, url, 'tools/call', { name: 'GMAIL_FETCH_EMAILS', arguments: { q: 'x' } }, { 'x-api-key': 'ck_1' })
    expect(c.calls).toEqual([{ name: 'GMAIL_FETCH_EMAILS', args: { q: 'x' }, auth: undefined, userId: 'u1', app: 'gmail', apiKey: 'ck_1' }])
    expect((await call(c.ca, `${c.url}/api/v3/connected_accounts/${l.connected_account_id}`, { method: 'DELETE', headers: h })).status).toBe(200)
    expect(c.deleted).toEqual([l.connected_account_id])
  })
})
