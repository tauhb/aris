// THROWAWAY: mã đo của Spike B. Messages API giả: chọn tool theo kịch bản của tác vụ, để đo CLI Claude thật mà không cần gói.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ScriptStep { tool: string; input: Record<string, unknown> }

export async function startFakeAnthropic() {
  let script: ScriptStep[] = [], seq = 0
  const toolNames = new Set<string>()
  const server = createServer(async (req, res) => {
    let s = ''; for await (const c of req) s += c
    if (req.method !== 'POST' || !req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end('{"input_tokens":1}') }
    const b = JSON.parse(s)
    for (const t of b.tools ?? []) toolNames.add(t.name)
    const step = (b.tools ?? []).length ? script.shift() : undefined
    const last = b.messages?.at(-1)?.content
    const result = Array.isArray(last) ? last.filter((x: any) => x.type === 'tool_result').map((x: any) => (typeof x.content === 'string' ? x.content : x.content?.map((c: any) => c.text).join(' '))).join(' ') : ''
    const id = `toolu_spike${++seq}`
    const usage = { input_tokens: 1, output_tokens: 1 }
    const message = { id: `msg_${seq}`, type: 'message', role: 'assistant', model: b.model, content: [] as unknown[], stop_reason: null, stop_sequence: null, usage }
    const block = step ? { type: 'tool_use', id, name: `mcp__aris__${step.tool}`, input: step.input } : { type: 'text', text: result || 'Xong.' }
    const stop = step ? 'tool_use' : 'end_turn'
    if (!b.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify({ ...message, content: [block], stop_reason: stop })) }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, x: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`)
    send('message_start', { message })
    send('content_block_start', { index: 0, content_block: step ? { ...block, input: {} } : { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: step ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) } : { type: 'text_delta', text: (block as any).text } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage })
    send('message_stop', {})
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, toolNames, setScript(s: ScriptStep[]) { script = [...s] }, close() { server.closeAllConnections(); server.close() } }
}
