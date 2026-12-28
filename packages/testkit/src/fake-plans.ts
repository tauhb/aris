import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface PlanRequest { path: string; headers: Record<string, string | undefined>; body: Record<string, any> }

export interface FakePlanServer {
  url: string
  /** Mọi lời gọi model, gồm cả header để kiểm danh tính và token. */
  requests: PlanRequest[]
  refreshCalls: number
  /** Người dùng xác nhận mã trên trang của hãng. */
  approve(): void
  deny(): void
  /** Làm access token hiện tại hết hiệu lực: lời gọi kế tiếp nhận 401 tới khi làm mới. */
  expireAccess(): void
  /** Không làm mới được nữa. */
  revokeRefresh(): void
  close(): Promise<void>
}

const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (c) => { s += c }); req.on('end', () => resolve(s)) })
const json = (res: ServerResponse, status: number, o: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
const parse = (raw: string, req: IncomingMessage): Record<string, any> => (String(req.headers['content-type']).includes('json') ? (raw ? JSON.parse(raw) : {}) : Object.fromEntries(new URLSearchParams(raw)))
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

function start(handler: (req: IncomingMessage, res: ServerResponse, path: string, body: Record<string, any>, url: string) => void, state: Omit<FakePlanServer, 'url' | 'close'>): Promise<FakePlanServer> {
  let url = ''
  const server = createServer(async (req, res) => {
    const body = parse(await readBody(req), req)
    handler(req, res, new URL(req.url!, 'http://x').pathname, body, url)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const out = state as FakePlanServer
    out.url = url
    out.close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) })
    resolve(out)
  }))
}

function chatReply(res: ServerResponse, text: string) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'x', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })}\n\n`)
  res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\n`)
  res.end('data: [DONE]\n\n')
}
const textOf = (m: any) => (typeof m.content === 'string' ? m.content : (m.content ?? []).map((p: any) => p.text ?? '').join(''))
/** Runner chèn tin ngữ cảnh vào cuối lịch sử: bỏ qua để lấy đúng tin người dùng. */
const lastUser = (body: Record<string, any>) => [...(body.messages ?? [])].reverse().filter((m: any) => m.role === 'user').map(textOf).find((t: string) => !/^(<|Current runtime context)/.test(t.trimStart())) ?? ''
/** Bài thử công cụ (NC1): có tool aris_probe thì gọi tool kèm mã trong lời nhắn (JSON thường, như chat completions không luồng). */
function probeReply(res: ServerResponse, body: Record<string, any>): boolean {
  if (!(body.tools ?? []).some((t: any) => t.function?.name === 'aris_probe')) return false
  const code = /\d{6}/.exec(lastUser(body))?.[0] ?? ''
  json(res, 200, { id: 'cmpl-probe', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_probe', type: 'function', function: { name: 'aris_probe', arguments: JSON.stringify({ code }) } }] }, finish_reason: 'tool_calls' }] })
  return true
}
const bearer = (req: IncomingMessage) => String(req.headers.authorization ?? '').replace(/^Bearer /, '')

/** xAI giả theo mã pi-ai 1.4.0 (`auth/oauth/xai.js`): device code RFC 8628 kiểu lỗi 400, chat tương thích OpenAI. Chưa đo với tài khoản thật. */
export function startFakeXai(): Promise<FakePlanServer> {
  let n = 1, approved = false, denied = false, revoked = false
  const access = () => `${b64({ alg: 'none' })}.${b64({ sub: 'xai-user-1', n })}.x`
  let live = access()
  const state = {
    requests: [] as PlanRequest[], refreshCalls: 0,
    approve() { approved = true }, deny() { denied = true },
    expireAccess() { live = `het-${n}` }, revokeRefresh() { revoked = true },
  }
  return start((req, res, path, body, url) => {
    if (path === '/oauth2/device/code') return json(res, 200, { device_code: 'dc-xai', user_code: 'GROK-1234', verification_uri: `${url}/verify`, expires_in: 600, interval: 5 })
    if (path === '/oauth2/token' && body.grant_type?.endsWith('device_code')) {
      if (denied) return json(res, 400, { error: 'access_denied' })
      if (!approved) return json(res, 400, { error: 'authorization_pending' })
      return json(res, 200, { access_token: live, refresh_token: `rt-${n}`, expires_in: 3600 })
    }
    if (path === '/oauth2/token') {
      state.refreshCalls += 1
      if (revoked) return json(res, 400, { error: 'invalid_grant' })
      n += 1; live = access()
      return json(res, 200, { access_token: live, refresh_token: `rt-${n}`, expires_in: 3600 })
    }
    if (bearer(req) !== live) return json(res, 401, { error: `khoá sai ${bearer(req)}` })
    if (path === '/models') return json(res, 200, { data: [{ id: 'grok-4.5' }, { id: 'grok-build-0.1' }, { id: 'grok-imagine-image' }] })
    if (path === '/chat/completions') {
      state.requests.push({ path, headers: { 'user-agent': req.headers['user-agent'], authorization: req.headers.authorization }, body })
      if (probeReply(res, body)) return
      return chatReply(res, `OK: ${lastUser(body)}`)
    }
    json(res, 404, {})
  }, state)
}

/** GitHub và Copilot giả theo mã VoxAgent và pi-ai: hai lớp token, GitHub trả 200 kèm `error` khi còn chờ. Chưa đo với tài khoản thật. */
export function startFakeCopilot(o: { subscribed?: boolean } = {}): Promise<FakePlanServer & { setSubscribed(v: boolean): void }> {
  let n = 1, approved = false, denied = false, revoked = false, subscribed = o.subscribed ?? true
  let live = `tid=1;exp=9;proxy-ep=proxy.test;n=${n}`
  const state = {
    requests: [] as PlanRequest[], refreshCalls: 0,
    approve() { approved = true }, deny() { denied = true },
    expireAccess() { live = `het-${n}` }, revokeRefresh() { revoked = true },
    setSubscribed(v: boolean) { subscribed = v },
  }
  return start((req, res, path, body, url) => {
    if (path === '/login/device/code') return json(res, 200, { device_code: 'dc-gh', user_code: 'ABCD-1234', verification_uri: `${url}/login/device`, expires_in: 900, interval: 5 })
    if (path === '/login/oauth/access_token') {
      if (denied) return json(res, 200, { error: 'access_denied' })
      if (!approved) return json(res, 200, { error: 'authorization_pending' })
      return json(res, 200, { access_token: 'gho_oauth', token_type: 'bearer' })
    }
    if (path === '/user') return req.headers.authorization === 'token gho_oauth' ? json(res, 200, { id: 42, login: 'minhanh' }) : json(res, 401, {})
    if (path === '/copilot_internal/v2/token') {
      state.refreshCalls += 1
      if (revoked) return json(res, 401, {})
      if (!subscribed) return json(res, 403, { message: 'no copilot' })
      n += 1; live = `tid=1;exp=9;proxy-ep=proxy.test;n=${n}`
      return json(res, 200, { token: live, expires_at: Math.floor(Date.now() / 1000) + 1500 })
    }
    if (bearer(req) !== live) return json(res, 401, { error: `khoá sai ${bearer(req)}` })
    if (path === '/models') return json(res, 200, { data: [
      { id: 'gpt-5.6', model_picker_enabled: true, capabilities: { type: 'chat', limits: { max_context_window_tokens: 200000 }, supports: { tool_calls: true } } },
      { id: 'gemini-3.6-flash', model_picker_enabled: true, capabilities: { type: 'chat', limits: { max_context_window_tokens: 1000000 }, supports: { tool_calls: true } } },
      { id: 'an-di', model_picker_enabled: false, capabilities: { type: 'chat', supports: { tool_calls: true } } },
      { id: 'nhung', capabilities: { type: 'embeddings' } },
    ] })
    if (path === '/chat/completions') {
      state.requests.push({ path, headers: { 'user-agent': req.headers['user-agent'], 'editor-version': req.headers['editor-version'] as string, 'copilot-integration-id': req.headers['copilot-integration-id'] as string, authorization: req.headers.authorization }, body })
      if (probeReply(res, body)) return
      return chatReply(res, `OK: ${lastUser(body)}`)
    }
    json(res, 404, {})
  }, state) as never
}
