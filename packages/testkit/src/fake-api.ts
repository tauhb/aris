import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readBody } from './tls.ts'

export interface FakeApiCall { method: string; path: string; query: Record<string, string>; headers: Record<string, string | string[] | undefined>; body: string }
export interface FakeApi {
  /** http://127.0.0.1:<cổng>; test dùng tên miền giả (DNS giả trỏ 127.0.0.1) và mở 127.0.0.1 bằng internal_allow. */
  url: string; port: number; calls: FakeApiCall[]
  /** Trả lời theo lời gọi; undefined thì trả mặc định. null: bỏ hàm đã đặt. */
  reply(fn: ((c: FakeApiCall) => { status: number; headers?: Record<string, string>; body: string | Buffer } | undefined) | null): void
  close(): Promise<void>
}

/** Máy chủ API giả (REST và GraphQL) ghi lại mọi lời gọi; mặc định 200 JSON. */
export async function startFakeApi(o: { /** Địa chỉ nghe, mặc định 127.0.0.1 (runtime thật luôn chặn loopback, e2e dùng địa chỉ LAN riêng). */ host?: string } = {}): Promise<FakeApi> {
  const host = o.host ?? '127.0.0.1'
  const calls: FakeApiCall[] = []
  let fn: Parameters<FakeApi['reply']>[0] = null
  const srv = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? '/', 'http://x')
      const c: FakeApiCall = { method: req.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), headers: req.headers, body: await readBody(req) }
      calls.push(c)
      const r = fn?.(c) ?? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ok: true, path: c.path }) }
      res.writeHead(r.status, r.headers ?? { 'content-type': 'application/json' })
      res.end(r.body)
    })()
  })
  await new Promise<void>((r) => srv.listen(0, host, () => r()))
  const port = (srv.address() as AddressInfo).port
  return { url: `http://${host}:${port}`, port, calls, reply: (f) => { fn = f }, close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }) }
}
