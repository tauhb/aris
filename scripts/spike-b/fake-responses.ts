// THROWAWAY: mã đo của Spike B. Responses API giả cho Codex, cùng kịch bản với fake-anthropic.ts.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ScriptStep } from './fake-anthropic.ts'

export async function startFakeResponses() {
  let script: ScriptStep[] = [], seq = 0
  const toolNames = new Set<string>(), toolDefs: unknown[] = [], outputs: string[] = []
  const server = createServer(async (req, res) => {
    let s = ''; for await (const c of req) s += c
    if (req.method !== 'POST') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end('{"data":[],"models":[]}') }
    const b = JSON.parse(s)
    for (const t of b.tools ?? []) { const n = t.name ?? t.type; if (!toolNames.has(n)) { toolNames.add(n); toolDefs.push(t) } }
    const last = b.input?.at(-1)
    const result = String(last?.type ?? '').endsWith('_output') ? (typeof last.output === 'string' ? last.output : JSON.stringify(last.output)) : ''
    if (result) outputs.push(result)
    const step = script.shift()
    const id = `spike${++seq}`
    const item = step
      ? { type: 'function_call', id: `fc_${id}`, call_id: `call_${id}`, namespace: 'mcp__aris', name: step.tool, arguments: JSON.stringify(step.input) }
      : { type: 'message', id: `msg_${id}`, role: 'assistant', content: [{ type: 'output_text', text: result || 'Xong.' }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type: string, x: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`)
    send('response.created', { response: { id } })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, toolNames, toolDefs, outputs, setScript(s: ScriptStep[]) { script = [...s] }, close() { server.closeAllConnections(); server.close() } }
}
