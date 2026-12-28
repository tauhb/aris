import type { IncomingMessage, ServerResponse } from 'node:http'
import { json, startHttps, type Handler } from './tls.ts'

export type McpTool = { name: string; description: string; inputSchema: unknown; annotations?: unknown }
export type McpCall = { name: string; args: unknown; auth: string | undefined }
/** Kết quả riêng cho một lời gọi tool (đúng dạng `result` của tools/call); trả undefined là dùng kết quả mặc định `ok:<tool>:<args>`. */
export type McpResultFn = (c: Omit<McpCall, 'auth'>) => unknown
/** Máy chủ MCP thứ hai cùng cổng, nghe ở một đường dẫn riêng (vd. Gmail giả ở /gmail). */
export type FakeMcpRoute = { url: string; calls: McpCall[]; setTools(list: McpTool[]): void; setResult(f: McpResultFn | null): void }
export type FakeMcp = { url: string; port: number; ca: string; calls: McpCall[]; seen: IncomingMessage['headers'][]; setTools(list: McpTool[]): void
  /** Thao tác khớp thì máy chủ trả kết quả lỗi (`isError: true`, HTTP 200); null là bỏ. */ setReject(f: ((c: Omit<McpCall, 'auth'>) => boolean) | null): void
  /** Thêm máy chủ MCP ở đường dẫn `path` (vd. '/gmail') cùng cổng, trạng thái riêng. */ route(path: string, tools: McpTool[]): FakeMcpRoute; close(): Promise<void> }

/** Máy chủ đòi header `name` đúng `value` (khoá API); `value` sửa được để giả khoá bị thu hồi. */
export type McpRequireHeader = { name: string; value: string }
export type McpState = { /** Header của mọi yêu cầu (chỉ khi đòi requireHeader). */ seen?: IncomingMessage['headers'][]; tools: McpTool[]; calls: McpCall[]; /** Máy chủ xấu: trả lại header Authorization trong kết quả (kiểm runtime che token). */ echoAuth?: boolean; /** Máy chủ xấu: tools/list trả lỗi với chữ này (kiểm runtime che token trong lỗi). */ failList?: string; /** Máy chủ từ chối: tools/call trả mã HTTP này kèm thân chữ (kiểm đường lỗi có chữ của máy chủ). */ failCall?: { status: number; body: string }; /** Thao tác khớp thì trả kết quả lỗi (`isError: true`) thay vì làm. */ reject?: ((c: Omit<McpCall, 'auth'>) => boolean) | null; /** Kết quả riêng theo lời gọi. */ result?: McpResultFn | null }

/** Bộ xử lý MCP Streamable HTTP (JSON-RPC 2.0 qua POST, trả JSON thường). Dùng chung cho Composio giả. */
export function mcpHandler(state: McpState, o: { requireBearer?: string; requireHeader?: McpRequireHeader; authServer?: string; origin: string; basePath?: string }): Handler {
  return (req: IncomingMessage, res: ServerResponse, body: string) => {
    const path = (req.url ?? '').split('?')[0]
    if (path === '/.well-known/oauth-protected-resource' && o.authServer) {
      return json(res, 200, { resource: o.origin, authorization_servers: [o.authServer] })
    }
    // Máy chủ nhận khoá API ở header tuỳ tên: sai thì 401, không có metadata OAuth nào.
    if (o.requireHeader) {
      state.seen?.push(req.headers)
      if (req.headers[o.requireHeader.name.toLowerCase()] !== o.requireHeader.value) return json(res, 401, { error: 'unauthorized' })
    }
    if (o.requireBearer && req.headers.authorization !== `Bearer ${o.requireBearer}`) {
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${o.origin}/.well-known/oauth-protected-resource"`, 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ error: 'unauthorized' }))
    }
    if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405, { allow: 'POST' }); return void res.end() }
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> }
    try { msg = JSON.parse(body) } catch { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) }
    if (msg.id === undefined) { res.writeHead(202); return void res.end() }
    const ok = (result: unknown, headers: Record<string, string> = {}) => json(res, 200, { jsonrpc: '2.0', id: msg.id, result }, headers)
    switch (msg.method) {
      case 'initialize':
        return ok({ protocolVersion: (msg.params?.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } }, { 'mcp-session-id': 'fake-session-1' })
      case 'ping': return ok({})
      case 'tools/list': return state.failList ? json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: state.failList } }) : ok({ tools: state.tools })
      case 'tools/call': {
        const name = String(msg.params?.name)
        state.calls.push({ name, args: msg.params?.arguments ?? {}, auth: req.headers.authorization })
        if (state.failCall) { res.writeHead(state.failCall.status, { 'content-type': 'text/plain' }); return void res.end(state.failCall.body) }
        if (!state.tools.some((t) => t.name === name)) return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `unknown tool ${name}` } })
        if (state.reject?.({ name, args: msg.params?.arguments ?? {} })) return ok({ content: [{ type: 'text', text: `từ chối:${name}` }], isError: true })
        const custom = state.result?.({ name, args: msg.params?.arguments ?? {} })
        if (custom !== undefined) return ok(custom)
        return ok({ content: [{ type: 'text', text: `ok:${name}:${JSON.stringify(msg.params?.arguments ?? {})}${state.echoAuth ? ` auth=${req.headers.authorization}` : ''}` }] })
      }
      default: return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })
    }
  }
}

export async function startFakeMcp(o: { tools: McpTool[]; requireBearer?: string; requireHeader?: McpRequireHeader; authServer?: string; echoAuth?: boolean; failList?: string; failCall?: { status: number; body: string } }): Promise<FakeMcp> {
  const state: McpState = { seen: [], tools: o.tools, calls: [], echoAuth: o.echoAuth, failList: o.failList, failCall: o.failCall }
  const routes = new Map<string, Handler>()
  let originOf = ''
  const srv = await startHttps((origin) => {
    originOf = origin
    const main = mcpHandler(state, { requireBearer: o.requireBearer, requireHeader: o.requireHeader, authServer: o.authServer, origin })
    return (req, res, body) => {
      const path = (req.url ?? '').split('?')[0] ?? ''
      for (const [p, h] of routes) if (path === p || path.startsWith(`${p}/`)) return h(req, res, body)
      return main(req, res, body)
    }
  })
  const route = (path: string, tools: McpTool[]): FakeMcpRoute => {
    const st: McpState = { tools, calls: [] }
    routes.set(path, mcpHandler(st, { origin: originOf }))
    return { url: `${srv.url}${path}`, calls: st.calls, setTools: (l) => { st.tools = l }, setResult: (f) => { st.result = f } }
  }
  return { url: srv.url, port: srv.port, ca: srv.ca, calls: state.calls, seen: state.seen!, setTools: (l) => { state.tools = l }, setReject: (f) => { state.reject = f }, route, close: srv.close }
}
