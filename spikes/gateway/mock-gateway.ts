import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface RecordedRequest {
  auth: string | undefined
  model: string
  messages: Array<{ role: string; content: unknown }>
  toolNames: string[]
  /** Role của tin thật cuối cùng, bỏ qua ngữ cảnh runtime và nhắc skill dsh chèn vào. */
  lastRole: string | undefined
  /** Câu người dùng gần nhất (đã bỏ tin dsh chèn). */
  lastUserText: string
}
export type ScriptRule = {
  when: (req: RecordedRequest) => boolean
  reply: { text?: string; toolCall?: { name: string; args: Record<string, unknown> } }
}
export interface MockGateway {
  url: string
  requests: RecordedRequest[]
  script(rule: ScriptRule): void
  close(): Promise<void>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const INJECTED = (m: { role: string; content: unknown }) => {
  if (m.role !== 'user') return false
  const t = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
  return /^("?\[?\{?"?(type"?:"?text"?,"?text"?:"?)?)?(Current runtime context|<system-reminder>)/.test(t)
}

function lastUserText(messages: RecordedRequest['messages']): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user') continue
    const text = typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? m.content.map((b: { text?: string }) => b.text ?? '').join('') : ''
    // dsh chèn ngữ cảnh runtime và nhắc skill dưới role user; bỏ qua để lấy đúng câu người dùng.
    if (text.startsWith('Current runtime context') || text.startsWith('<system-reminder>')) continue
    return text
  }
  return ''
}

export async function startMockGateway(opts: { chunkDelayMs?: number } = {}): Promise<MockGateway> {
  const requests: RecordedRequest[] = []
  const rules: ScriptRule[] = []
  const delay = opts.chunkDelayMs ?? 0

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'mock-a' }, { id: 'mock-b' }] }))
      return
    }
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404).end()
      return
    }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const rec: RecordedRequest = {
      auth: req.headers.authorization,
      model: body.model,
      messages: body.messages ?? [],
      toolNames: (body.tools ?? []).map((t: { function?: { name: string } }) => t.function?.name).filter(Boolean),
      lastRole: undefined,
      lastUserText: '',
    }
    rec.lastUserText = lastUserText(rec.messages)
    rec.lastRole = [...rec.messages].reverse().find((m) => !INJECTED(m))?.role
    requests.push(rec)
    const rule = rules.find((r) => r.when(rec))
    const reply = rule?.reply ?? { text: rec.lastRole === 'tool' ? 'Đã xong.' : `OK: ${lastUserText(rec.messages)}` }

    // Ước lượng token xấp xỉ thật (≈4 ký tự/token) để dsh đo đúng áp lực ngữ cảnh.
    const promptTokens = Math.ceil(rec.messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')).length, 0) / 4)
    const completionTokens = Math.ceil((reply.text ?? JSON.stringify(reply.toolCall ?? '')).length / 4)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const base = { id: `cmpl-${requests.length}`, object: 'chat.completion.chunk', created: 0, model: rec.model }
    const write = (delta: object, finish: string | null = null) =>
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    write({ role: 'assistant', content: '' })
    if (reply.toolCall) {
      write({ tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.args) } }] })
      write({}, 'tool_calls')
    } else {
      // Có độ trễ thì stream từng ký tự (để test steer/cancel); không trễ thì theo cụm 64 ký tự như model thật.
      const text = reply.text ?? ''
      const step = delay ? 1 : 64
      for (let i = 0; i < text.length; i += step) {
        if (res.destroyed) return
        write({ content: text.slice(i, i + step) })
        if (delay) await sleep(delay)
      }
      write({}, 'stop')
    }
    res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } })}\n\n`)
    res.end('data: [DONE]\n\n')
  }

  const server = createServer((req, res) => { handle(req, res).catch((e) => { res.destroy(e) }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    script: (rule) => { rules.unshift(rule) },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }),
  }
}
