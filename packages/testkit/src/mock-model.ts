import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface RecordedRequest {
  auth: string | undefined
  /** Header của request (tên viết thường), để test kiểm header gắn thêm như x-aris-run-id. */
  headers: Record<string, string | string[] | undefined>
  model: string
  messages: Array<{ role: string; content: unknown }>
  toolNames: string[]
  /** Role của tin thật cuối cùng, bỏ qua ngữ cảnh runtime và nhắc skill dsh chèn vào. */
  lastRole: string | undefined
  /** Câu người dùng gần nhất (đã bỏ tin dsh chèn). */
  lastUserText: string
  /** Body thô của request, để test kiểm tham số riêng của provider (thinking, reasoning_effort). */
  body: Record<string, unknown>
}
export type ScriptRule = {
  when: (req: RecordedRequest) => boolean
  /** id của lời gọi tool: mặc định duy nhất; đặt để giả provider trả trùng id giữa các agent. */
  reply: { text?: string; /** Suy luận trả kèm (reasoning_content) trước nội dung/lời gọi tool, như DeepSeek ở chế độ thinking. */ reasoning?: string; toolCall?: { name: string; args: Record<string, unknown>; id?: string }; toolCalls?: Array<{ name: string; args: Record<string, unknown>; id?: string }>; status?: number; /** finish_reason của câu trả lời chữ, mặc định stop; `length` giả hết token. */ finish?: string }
  /** Chờ trước khi trả lời (ms): giữ lượt của subagent còn sống để test giới hạn đồng thời. */
  delayMs?: number
  /** Dừng giữa luồng sau chunk nội dung đầu tiên (ms): giữ lời gọi đang dở để test huỷ giữa chừng. Mặc định không dừng. */
  pauseAfterFirstChunkMs?: number
  /** Số token usage cố định trả về cho lời gọi stream khớp luật (thay cho ước lượng theo độ dài): test tiền tính đúng từng đồng. */
  usage?: { prompt: number; completion: number }
}
/** Chế độ chuyển tiếp (eval chạy model thật): vẫn ghi mọi request như model giả, nhưng trả lời bằng gateway thật. */
export interface ForwardOptions {
  /** URL gốc kiểu OpenAI-compatible, đã gồm `/v1`. */
  url: string
  /** Tên model gửi đi, thay cho `<credential>/<model>` mà runtime gửi. */
  model: string
  /** Khoá gửi lên gateway thật qua `Authorization`. Chỉ nằm trong bộ nhớ, không ghi ra đâu cả. Không có thì không gửi header. */
  key?: string
}
export interface MockGateway {
  url: string
  requests: RecordedRequest[]
  /** Tổng token gateway thật báo về (chỉ khi `forward`): null nếu chưa nhận được số nào. */
  tokens(): { prompt: number; completion: number } | null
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

export async function startMockGateway(opts: { chunkDelayMs?: number; forward?: ForwardOptions } = {}): Promise<MockGateway> {
  const requests: RecordedRequest[] = []
  const rules: ScriptRule[] = []
  const probeSeen = new Map<string, number>()
  const delay = opts.chunkDelayMs ?? 0
  let used: { prompt: number; completion: number } | null = null
  const addUsage = (u: { prompt_tokens?: number; completion_tokens?: number }) => { used = { prompt: (used?.prompt ?? 0) + (u.prompt_tokens ?? 0), completion: (used?.completion ?? 0) + (u.completion_tokens ?? 0) } }

  /** Chuyển request lên gateway thật và đưa nguyên luồng trả lời về, đồng thời cộng token từ dòng `usage`. */
  async function forwardTo(f: ForwardOptions, body: Record<string, unknown>, res: ServerResponse) {
    const ctl = new AbortController()
    res.on('close', () => ctl.abort())
    let up: Response
    try {
      up = await fetch(`${f.url.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', ...(f.key ? { authorization: `Bearer ${f.key}` } : {}) },
        body: JSON.stringify({ ...body, model: f.model, stream: true, stream_options: { include_usage: true } }),
      })
    } catch (e) { if (!res.destroyed) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `không nối được gateway thật: ${e instanceof Error ? e.message : String(e)}` } })) } return }
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' })
    if (!up.body) { res.end(); return }
    const dec = new TextDecoder()
    let tail = ''
    try {
      for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
        res.write(chunk)
        tail += dec.decode(chunk, { stream: true })
        const lines = tail.split('\n'); tail = lines.pop() ?? ''
        for (const l of lines) {
          if (!l.startsWith('data:') || !l.includes('"usage"')) continue
          try { const u = (JSON.parse(l.slice(5)) as { usage?: { prompt_tokens?: number; completion_tokens?: number } | null }).usage; if (u) addUsage(u) } catch { /* dòng không phải JSON */ }
        }
      }
    } catch { /* khách ngắt giữa chừng */ }
    res.end()
  }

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
    // Gom Buffer rồi giải mã một lần: nối từng chunk bằng chuỗi sẽ cắt đôi ký tự UTF-8 nhiều byte ở ranh giới chunk.
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const rec: RecordedRequest = {
      auth: req.headers.authorization,
      headers: req.headers,
      model: body.model,
      messages: body.messages ?? [],
      toolNames: (body.tools ?? []).map((t: { function?: { name: string } }) => t.function?.name).filter(Boolean),
      lastRole: undefined,
      lastUserText: '',
      body,
    }
    rec.lastUserText = lastUserText(rec.messages)
    rec.lastRole = [...rec.messages].reverse().find((m) => !INJECTED(m))?.role
    requests.push(rec)
    if (opts.forward) { await forwardTo(opts.forward, body, res); return }
    // Bài thử công cụ (NC1): tool aris_probe, lời nhắn có mã 6 số; model giả trả theo tên, không đi qua rule chữ của test khác.
    if (rec.toolNames.includes('aris_probe') && !rules.some((r) => r.reply.status && r.when(rec))) {
      const code = /\d{6}/.exec(rec.lastUserText)?.[0] ?? ''
      probeSeen.set(rec.model, (probeSeen.get(rec.model) ?? 0) + 1)
      if (rec.model === 'no-tools-x') {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'This model does not support tools' } }))
        return
      }
      if (rec.model === 'slow-x') return // không trả lời: bài thử tự ngắt bằng hạn giờ
      const call = (code: string) => ({ role: 'assistant', content: null, tool_calls: [{ id: 'call_probe', type: 'function', function: { name: 'aris_probe', arguments: JSON.stringify({ code }) } }] })
      const message: { role: string; content: string | null; tool_calls?: unknown[] } = rec.model === 'text-only' ? { role: 'assistant', content: `Mã là ${code}` }
        : rec.model === 'wrong-code-x' ? call('000000')
        : rec.model === 'other-tool-x' ? { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'web_search', arguments: '{}' } }] }
        : rec.model === 'flaky-x' && probeSeen.get(rec.model) === 1 ? { role: 'assistant', content: 'Để tôi xem.' }
        : call(code)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'cmpl-probe', object: 'chat.completion', created: 0, model: rec.model, choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }))
      return
    }
    const rule = rules.find((r) => r.when(rec))
    if (rule?.reply.status) {
      res.writeHead(rule.reply.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `mock lỗi ${rule.reply.status}` } }))
      return
    }
    if (rule?.delayMs) await sleep(rule.delayMs)
    // Lời gọi model phụ (rà memory, dọn đêm) không stream: có luật khớp thì trả chat.completion JSON. Không có luật thì giữ SSE như trước.
    if (rule && body.stream !== true) {
      const text = rule.reply.text ?? ''
      const prompt = Math.ceil(JSON.stringify(rec.messages).length / 4)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: `cmpl-${requests.length}`, object: 'chat.completion', created: 0, model: rec.model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: rule.reply.finish ?? 'stop' }],
        usage: { prompt_tokens: prompt, completion_tokens: Math.ceil(text.length / 4), total_tokens: prompt + Math.ceil(text.length / 4) } }))
      return
    }
    const reply = rule?.reply ?? { text: rec.lastRole === 'tool' ? 'Đã xong.' : `OK: ${lastUserText(rec.messages)}` }

    // Ước lượng token xấp xỉ thật (≈4 ký tự/token) để dsh đo đúng áp lực ngữ cảnh.
    // Ảnh tính 500 token như model thật, không tính theo độ dài base64.
    const sizeOf = (c: unknown): number => typeof c === 'string' ? c.length
      : Array.isArray(c) ? c.reduce((n: number, p: { type?: string; text?: string }) => n + (p?.type === 'image_url' ? 2000 : JSON.stringify(p ?? '').length), 0)
        : JSON.stringify(c ?? '').length
    const promptTokens = Math.ceil(rec.messages.reduce((n, m) => n + sizeOf(m.content), 0) / 4)
    const completionTokens = Math.ceil((reply.text ?? JSON.stringify(reply.toolCalls ?? reply.toolCall ?? '')).length / 4)
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const base = { id: `cmpl-${requests.length}`, object: 'chat.completion.chunk', created: 0, model: rec.model }
    const write = (delta: object, finish: string | null = null) =>
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    write({ role: 'assistant', content: '' })
    if (reply.reasoning) write({ reasoning_content: reply.reasoning })
    const calls = reply.toolCalls ?? (reply.toolCall ? [reply.toolCall] : [])
    if (calls.length) {
      // Model thật có thể viết vài chữ rồi mới gọi tool.
      if (reply.text) write({ content: reply.text })
      write({ tool_calls: calls.map((c, index) => ({ index, id: c.id ?? `call_${requests.length}_${index}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) })
      write({}, 'tool_calls')
    } else {
      // Có độ trễ thì stream từng ký tự (để test steer/cancel); không trễ thì theo cụm 64 ký tự như model thật.
      const text = reply.text ?? ''
      const step = delay ? 1 : 64
      for (let i = 0; i < text.length; i += step) {
        if (res.destroyed) return
        write({ content: text.slice(i, i + step) })
        if (i === 0 && rule?.pauseAfterFirstChunkMs) { await sleep(rule.pauseAfterFirstChunkMs); if (res.destroyed) return }
        if (delay) await sleep(delay)
      }
      write({}, reply.finish ?? 'stop')
    }
    res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: rule?.usage?.prompt ?? promptTokens, completion_tokens: rule?.usage?.completion ?? completionTokens, total_tokens: (rule?.usage?.prompt ?? promptTokens) + (rule?.usage?.completion ?? completionTokens) } })}\n\n`)
    res.end('data: [DONE]\n\n')
  }

  const server = createServer((req, res) => { handle(req, res).catch((e) => { res.destroy(e) }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    tokens: () => used,
    script: (rule) => { rules.unshift(rule) },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }),
  }
}
