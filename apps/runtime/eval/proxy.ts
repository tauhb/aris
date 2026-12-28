// Proxy đo dùng chung cho các bài đo trên model thật: thay vai gateway của aris, gắn khoá thật, đọc lại luồng trả về.
// Khoá chỉ nằm trong bộ nhớ của proxy: không ghi ra file, không in ra log.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface Usage { hit: number; miss: number; output: number }
export interface Parsed extends Usage { text: string; calls: Array<{ name: string; args: string }> }

/** Đọc luồng SSE của `/chat/completions`: chữ, lời gọi tool ghép theo index, số token. Trúng cache lấy `cached_tokens` (chuẩn OpenAI) hoặc `prompt_cache_hit_tokens` (DeepSeek). */
export function parseSse(sse: string): Parsed {
  const out: Parsed = { text: '', calls: [], hit: 0, miss: 0, output: 0 }
  const calls = new Map<number, { name: string; args: string }>()
  for (const line of sse.split('\n')) {
    if (!line.startsWith('data: {')) continue
    let j: Record<string, any>
    try { j = JSON.parse(line.slice(6)) } catch { continue }
    const delta = j.choices?.[0]?.delta
    if (delta?.content) out.text += delta.content
    for (const c of delta?.tool_calls ?? []) {
      const cur = calls.get(c.index) ?? { name: '', args: '' }
      calls.set(c.index, { name: cur.name + (c.function?.name ?? ''), args: cur.args + (c.function?.arguments ?? '') })
    }
    const u = j.usage
    if (!u) continue
    out.hit = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0
    out.miss = (u.prompt_tokens ?? 0) - out.hit
    out.output = u.completion_tokens ?? 0
  }
  out.calls = [...calls.values()]
  return out
}

type Msg = { role: string; content: unknown }
const textOf = (c: unknown) => typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: { text?: string }) => b?.text ?? '').join('') : ''
/** Câu role user cuối cùng, bỏ tin dsh chèn (ngữ cảnh runtime, nhắc skill), như mock gateway. */
export function lastUserText(messages: Msg[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role !== 'user') continue
    const t = textOf(m.content)
    if (t.startsWith('Current runtime context') || t.startsWith('<system-reminder>')) continue
    return t
  }
  return ''
}
/** Toàn bộ chữ của system/developer. */
export const systemText = (messages: Msg[]) => messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => textOf(m.content)).join('\n')
/** `cred/model` của aris: phần trước dấu `/` là id của model credential. */
export const credOf = (model: unknown) => { const s = String(model); const i = s.indexOf('/'); return i < 0 ? '' : s.slice(0, i) }

/** `onRequest` nhận body trước khi gửi, trả hàm nhận kết quả khi luồng xong. */
export async function startProxy(o: { upstream: string; apiKey: string; onRequest: (body: Record<string, any>) => (status: number, p: Parsed) => void }) {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [] })); return }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const finish = o.onRequest(body)
    const r = await fetch(`${o.upstream.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${o.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, model: String(body.model).slice(String(body.model).indexOf('/') + 1) }),
    })
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' })
    let sse = ''
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      res.write(chunk)
      sse += Buffer.from(chunk).toString('utf8')
    }
    res.end()
    finish(r.status, parseSse(sse))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}
