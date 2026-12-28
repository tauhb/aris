import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export type FakeRoute = (req: { method: string; path: string; body: any; headers: IncomingMessage['headers'] }) => { status?: number; json?: unknown; sse?: string[]; headers?: Record<string, string> } | Promise<{ status?: number; json?: unknown; sse?: string[]; headers?: Record<string, string> }>
export async function fakeServer(routes: Record<string, FakeRoute>) {
  const seen: Array<{ method: string; path: string; body: any; auth?: string }> = []
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    const url = new URL(req.url!, 'http://x'); const key = `${req.method} ${url.pathname}`
    seen.push({ method: req.method!, path: url.pathname + url.search, body, auth: req.headers.authorization })
    const h = routes[key]
    if (!h) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'not_found', message: 'Không tìm thấy.' } })); return }
    const r = await h({ method: req.method!, path: url.pathname + url.search, body, headers: req.headers })
    if (r.sse) { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const s of r.sse) res.write(s); res.end(); return }
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers }); res.end(JSON.stringify(r.json ?? {}))
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((ok) => srv.close(() => ok())) }
}
