// THROWAWAY: mã đo của Spike B (docs/spike-b-goi-thue-bao-tren-server.md). Không dùng lại trong sản phẩm.
// MCP server (Streamable HTTP) đưa 3 tool của Aris cho CLI; mỗi lời gọi đi qua Gate thật rồi mới tới hàm xử lý thật.
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface ToolSpec { name: string; description: string; parameters: unknown }
export interface ToolOutcome { ok: boolean; text: string }
export interface McpCallLog { name: string; args: Record<string, unknown>; metaKeys: string[]; toolCallId: string; startedAt: number; ms: number; ok: boolean }

const KEEPALIVE_MS = 15_000
const body = async (req: IncomingMessage) => { let s = ''; for await (const c of req) s += c; return s }

export async function startArisMcp(o: { token: string; tools: ToolSpec[]; run(name: string, args: Record<string, unknown>, toolCallId: string): Promise<ToolOutcome> }) {
  const calls: McpCallLog[] = [], methods: string[] = []
  let rejected = 0, seq = 0
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${o.token}`) { rejected++; res.writeHead(401); return void res.end() }
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return void res.end() }
    let m: any
    try { m = JSON.parse(await body(req)) } catch { res.writeHead(400); return void res.end() }
    methods.push(m.method)
    if (m.id === undefined) { res.writeHead(202); return void res.end() }
    const reply = (x: object) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...x })) }
    if (m.method === 'initialize') return reply({ result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'aris', version: '0' } } })
    if (m.method === 'ping') return reply({ result: {} })
    if (m.method === 'tools/list') return reply({ result: { tools: o.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })) } })
    if (m.method !== 'tools/call') return reply({ error: { code: -32601, message: 'method not found' } })
    const name = String(m.params?.name), args = m.params?.arguments ?? {}
    if (!o.tools.some((t) => t.name === name)) return reply({ error: { code: -32602, message: `unknown tool ${name}` } })
    // Trả SSE để giữ kết nối sống trong lúc thẻ còn chờ người duyệt.
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(': wait\n\n')
    const alive = setInterval(() => res.write(': wait\n\n'), KEEPALIVE_MS)
    const startedAt = Date.now()
    const toolCallId = String(m.params?._meta?.['claudecode/toolUseId'] ?? `mcp-${++seq}`)
    const r = await o.run(name, args, toolCallId).catch((e) => ({ ok: false, text: (e as Error).message }))
    clearInterval(alive)
    calls.push({ name, args, metaKeys: Object.keys(m.params?._meta ?? {}), toolCallId, startedAt, ms: Date.now() - startedAt, ok: r.ok })
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: r.text }], isError: !r.ok } })}\n\n`)
  })
  server.requestTimeout = 0
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls, methods, rejected: () => rejected, close: () => { server.closeAllConnections(); server.close() } }
}
