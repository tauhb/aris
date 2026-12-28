import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeGithubApi {
  /** http://127.0.0.1:<cổng>: dùng làm cả ARIS_GITHUB_API_URL và ARIS_GITHUB_CODELOAD_URL (test đặt DNS giả, mở 127.0.0.1 bằng internal_allow). */
  url: string
  calls: Array<{ path: string; auth: string | null }>
  repo(p: { owner: string; repo: string; defaultBranch?: string; refs: Record<string, string>; tarballs: Record<string, Buffer> }): void
  rateLimit(on: boolean): void
  close(): Promise<void>
}

/** GitHub API (repo, commit theo ref) và codeload (tarball theo sha) giả; repo không khai báo trả 404 như repo riêng tư. */
export async function startFakeGithubApi(): Promise<FakeGithubApi> {
  const repos = new Map<string, { defaultBranch: string; refs: Record<string, string>; tarballs: Record<string, Buffer> }>()
  const calls: FakeGithubApi['calls'] = []
  let limited = false
  const srv = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    calls.push({ path, auth: typeof req.headers.authorization === 'string' ? req.headers.authorization : null })
    if (limited) { res.writeHead(403, { 'x-ratelimit-remaining': '0', 'content-type': 'application/json' }); return void res.end('{"message":"API rate limit exceeded"}') }
    const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    let m = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path)
    if (m) { const r = repos.get(`${m[1]}/${m[2]}`); return r ? json(200, { default_branch: r.defaultBranch, private: false }) : json(404, { message: 'Not Found' }) }
    m = /^\/repos\/([^/]+)\/([^/]+)\/commits\/(.+)$/.exec(path)
    if (m) {
      const r = repos.get(`${m[1]}/${m[2]}`), ref = decodeURIComponent(m[3]!)
      const sha = r?.refs[ref] ?? (r && /^[0-9a-f]{40}$/.test(ref) && r.tarballs[ref] ? ref : undefined)
      return sha ? json(200, { sha }) : json(404, { message: 'No commit found' })
    }
    m = /^\/([^/]+)\/([^/]+)\/tar\.gz\/([0-9a-f]{40})$/.exec(path)
    if (m) {
      const t = repos.get(`${m[1]}/${m[2]}`)?.tarballs[m[3]!]
      if (!t) return json(404, { message: 'Not Found' })
      res.writeHead(200, { 'content-type': 'application/x-gzip' }); return void res.end(t)
    }
    json(404, { message: 'Not Found' })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`, calls,
    repo: (p) => { repos.set(`${p.owner}/${p.repo}`, { defaultBranch: p.defaultBranch ?? 'main', refs: p.refs, tarballs: p.tarballs }) },
    rateLimit: (on) => { limited = on },
    close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }),
  }
}
