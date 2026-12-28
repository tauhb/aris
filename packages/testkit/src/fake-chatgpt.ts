import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ChatgptRequest { auth: string | undefined; accountId: string | undefined; originator: string | undefined; userAgent: string | undefined; body: Record<string, any> }

export interface FakeChatgpt {
  /** Trỏ ARIS_CHATGPT_AUTH_URL vào đây. */
  authUrl: string
  /** Trỏ ARIS_CHATGPT_BASE_URL vào đây. */
  baseUrl: string
  requests: ChatgptRequest[]
  /** Số lần làm mới token đã nhận, kể cả lần bị từ chối. */
  refreshCalls: number
  /** Người dùng nhập mã trên trang của OpenAI. */
  approve(): void
  /** Lời gọi model kế tiếp trả mã lỗi này, kèm thân lỗi. */
  failNext(status: number, message?: string): void
  /** Làm access token hiện tại hết hiệu lực: lời gọi kế tiếp nhận 401 tới khi làm mới. */
  expireAccess(): void
  /** Refresh token hiện tại không còn dùng được. */
  revokeRefresh(): void
  /** Ghi đè header mức dùng `x-codex-*` của các lời gọi model sau (vd. `{ 'x-codex-primary-used-percent': '100' }`); `{}` là trở về mặc định. */
  usageHeaders: Record<string, string>
  close(): Promise<void>
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (n: number, plan: string, accountId: string) => `${b64({ alg: 'none' })}.${b64({ n, exp: Math.floor(Date.now() / 1000) + 864000, 'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_plan_type: plan } })}.x`

const readBody = (req: IncomingMessage) => new Promise<string>((resolve) => { let s = ''; req.on('data', (c) => { s += c }); req.on('end', () => resolve(s)) })

/** OpenAI giả nói đúng giao thức đã đo ở docs/design/goi-chatgpt/ghi-chep-do.md: device code, token xoay, danh sách model, Responses dạng luồng. */
export async function startFakeChatgpt(o: { plan?: string; accountId?: string; expiresInSeconds?: number; /** Tự coi như người dùng đã nhập mã: dùng khi tiến trình test không gọi được approve(), như e2e. */ autoApprove?: boolean } = {}): Promise<FakeChatgpt> {
  const plan = o.plan ?? 'plus', accountId = o.accountId ?? 'acct-1'
  let approved = !!o.autoApprove, generation = 1, access = jwt(1, plan, accountId), refresh = 'rt-1', refreshOk = true
  const failures: Array<{ status: number; message?: string }> = []
  const fake: FakeChatgpt = {
    authUrl: '', baseUrl: '', requests: [], refreshCalls: 0,
    approve: () => { approved = true },
    failNext: (status, message) => { failures.push({ status, message }) },
    expireAccess: () => { access = 'da-het-han' },
    revokeRefresh: () => { refreshOk = false },
    usageHeaders: {},
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
  const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  const issue = (res: ServerResponse) => {
    generation += 1
    access = jwt(generation, plan, accountId); refresh = `rt-${generation}`
    json(res, 200, { access_token: access, refresh_token: refresh, id_token: access, expires_in: o.expiresInSeconds ?? 864000 })
  }
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    const text = await readBody(req)
    if (path === '/api/accounts/deviceauth/usercode') return json(res, 200, { device_auth_id: 'dev-1', user_code: 'AB12-CD345', interval: '1' })
    if (path === '/api/accounts/deviceauth/token') return approved ? json(res, 200, { authorization_code: 'code-1', code_verifier: 'ver-1' }) : json(res, 403, { error: { code: 'deviceauth_authorization_pending' } })
    if (path === '/oauth/token') {
      const form = new URLSearchParams(text)
      if (form.get('grant_type') === 'authorization_code') return issue(res)
      fake.refreshCalls += 1
      if (!refreshOk || form.get('refresh_token') !== refresh) return json(res, 400, { error: 'invalid_grant' })
      return issue(res)
    }
    if (req.headers.authorization !== `Bearer ${access}`) return json(res, 401, { detail: `token sai: ${req.headers.authorization}` })
    if (path === '/backend-api/codex/models') {
      return json(res, 200, { models: [
        { slug: 'gpt-6.1-sol', context_window: 500000, visibility: 'list', input_modalities: ['text', 'image'] },
        { slug: 'gpt-6-luna', context_window: 272000, visibility: 'list', input_modalities: ['text', 'image'] },
        { slug: 'gpt-chu', context_window: 100000, visibility: 'list', input_modalities: ['text'] },
        { slug: 'gpt-reserve', context_window: 272000, visibility: 'hide', input_modalities: ['text', 'image'] },
      ] })
    }
    if (path === '/backend-api/codex/responses') {
      const body = JSON.parse(text)
      fake.requests.push({ auth: req.headers.authorization, accountId: req.headers['chatgpt-account-id'] as string | undefined, originator: req.headers.originator as string | undefined, userAgent: req.headers['user-agent'], body })
      const failure = failures.shift()
      if (failure) return json(res, failure.status, { error: { message: failure.message ?? 'lỗi giả' } })
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'x-codex-plan-type': plan,
        'x-codex-primary-used-percent': '2', 'x-codex-primary-window-minutes': '300', 'x-codex-primary-reset-at': '1793856898',
        'x-codex-secondary-used-percent': '12', 'x-codex-secondary-window-minutes': '10080', 'x-codex-secondary-reset-at': '1793976173',
        ...fake.usageHeaders,
      })
      // Bỏ tin dsh chèn (ngữ cảnh runtime, nhắc skill), giống mock-model: thứ cần lặp lại là câu người dùng.
      const textOf = (i: any): string => (typeof i.content === 'string' ? i.content : (i.content ?? []).filter((p: any) => p.type === 'input_text').map((p: any) => p.text).join(''))
      const said = [...(body.input ?? [])].reverse().filter((i: any) => i.role === 'user').map(textOf).find((t: string) => !/^(<|Current runtime context)/.test(t.trimStart())) ?? ''
      // Bài thử công cụ (NC1): gọi aris_probe kèm mã trong lời nhắn; model chỉ trò chuyện (`gpt-chu`, `gpt-chat-only`) chỉ trả chữ.
      if ((body.tools ?? []).some((t: any) => t.name === 'aris_probe') && body.model !== 'gpt-chat-only' && body.model !== 'gpt-chu') {
        const code = /\d{6}/.exec(said)?.[0] ?? ''
        const call = { type: 'function_call', name: 'aris_probe', arguments: JSON.stringify({ code }), call_id: 'call_1' }
        res.write(`data: ${JSON.stringify({ type: 'response.output_item.done', item: call })}\n\n`)
        res.write(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed' } })}\n\n`)
        return res.end()
      }
      const reply = `OK: ${said}`, item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: reply, annotations: [] }] }
      const events = [
        { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', model: body.model } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
        { type: 'response.content_part.added', item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
        { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta: reply },
        { type: 'response.output_text.done', item_id: 'msg_1', output_index: 0, content_index: 0, text: reply },
        { type: 'response.content_part.done', item_id: 'msg_1', output_index: 0, content_index: 0, part: item.content[0] },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'resp_1', status: 'completed', model: body.model, output: [item], usage: { input_tokens: 25, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 30 } } },
      ]
      for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      return res.end()
    }
    json(res, 404, { detail: 'không có' })
  }
  const server = createServer((req, res) => { handle(req, res).catch((e) => res.destroy(e)) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  fake.authUrl = `http://127.0.0.1:${port}`
  fake.baseUrl = `http://127.0.0.1:${port}/backend-api/codex`
  return fake
}
