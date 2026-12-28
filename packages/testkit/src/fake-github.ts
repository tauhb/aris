import { startHttps } from './tls.ts'

export type FakeGithub = {
  /** Thay `https://raw.githubusercontent.com` (host api.test.vn, cổng ngẫu nhiên). */
  url: string; port: number; ca: string
  /** Đường dẫn đã gọi, ví dụ `/acme/skills/main/xem-cong-no/SKILL.md`. */
  calls: string[]
  /** User-Agent của từng lời gọi, cùng thứ tự với calls. */
  userAgents: string[]
  /** Đặt nội dung tệp theo đường dẫn thô `/<owner>/<repo>/<ref>/<path>`. */
  put(path: string, text: string): void
  /** Đường dẫn này trả chuyển hướng 302 tới `location`. */
  redirect(path: string, location: string): void
  /** Mã lỗi trả cho mọi lời gọi từ nay (null: hết lỗi). */
  fail(status: number | null): void
  close(): Promise<void>
}

/** Máy chủ giả raw.githubusercontent.com (https tự ký): GET tệp đã `put`, không có thì 404 như GitHub. */
export async function startFakeGithub(): Promise<FakeGithub> {
  const files = new Map<string, string>(), moves = new Map<string, string>()
  const calls: string[] = [], userAgents: string[] = []
  let status: number | null = null
  const srv = await startHttps(() => (req, res) => {
    const path = new URL(req.url ?? '/', 'https://x').pathname
    calls.push(path); userAgents.push(String(req.headers['user-agent'] ?? ''))
    if (status !== null) { res.writeHead(status, { 'content-type': 'text/plain' }); return void res.end(`lỗi giả ${status}`) }
    const to = moves.get(path)
    if (to) { res.writeHead(302, { location: to }); return void res.end() }
    const text = req.method === 'GET' ? files.get(path) : undefined
    if (text === undefined) { res.writeHead(404, { 'content-type': 'text/plain' }); return void res.end('404: Not Found') }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(text)
  })
  return {
    url: srv.url, port: srv.port, ca: srv.ca, calls, userAgents,
    put: (p, t) => { files.set(p, t) }, redirect: (p, l) => { moves.set(p, l) }, fail: (n) => { status = n },
    close: srv.close,
  }
}
