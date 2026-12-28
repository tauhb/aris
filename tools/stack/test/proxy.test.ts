// Bản cài (N1): chạy Caddy thật với Caddyfile thật, đứng trước hai máy chủ giả trả lại đường và header nhận được.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'

const CADDYFILE = fileURLToPath(new URL('../../../infra/web/Caddyfile', import.meta.url))
const VITE = fileURLToPath(new URL('../../../apps/web/vite.config.ts', import.meta.url))
const id = `aris-proxytest-${process.pid}`
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const echo = (name: string) => `	header Set-Cookie "from=${name}"
	respond "${name}|{http.request.method}|{http.request.uri}|{http.request.header.Cookie}|{http.request.header.Authorization}|{http.request.header.X-Forwarded-For}|{http.request.header.X-Aris-Visitor}" 200
`
const UPSTREAMS = `{
	admin off
}
:3100 {
${echo('api')}}
:3340 {
${echo('channels')}}
:3341 {
${echo('internal')}}
`
let dir = '', port = 0

/** `http.request` gửi nguyên đường (fetch tự gộp `..`). */
const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; cookie: string[] }>((resolve, reject) => {
  request({ host: '127.0.0.1', port, path, headers: { host: 'localhost', ...headers } }, (res) => {
    let body = ''
    res.on('data', (d) => { body += d }).on('end', () => resolve({ status: res.statusCode!, body, cookie: res.headers['set-cookie'] ?? [] }))
  }).on('error', reject).end()
})

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aris-proxy-'))
  writeFileSync(join(dir, 'Caddyfile'), UPSTREAMS)
  docker('network', 'create', id)
  // `docker cp` thay cho gắn tệp: thư mục tạm của máy chạy test không chắc được chia sẻ cho Docker.
  const caddy = (name: string, file: string, ...args: string[]) => {
    docker('create', '--name', name, '--network', id, ...args, 'caddy:2')
    docker('cp', file, `${name}:/etc/caddy/Caddyfile`)
    docker('start', name)
  }
  caddy(`${id}-up`, join(dir, 'Caddyfile'), '--network-alias', 'api', '--network-alias', 'channels')
  caddy(`${id}-proxy`, CADDYFILE, '-e', 'ARIS_SITE_ADDRESS=http://localhost', '-p', '127.0.0.1::80')
  port = Number(docker('port', `${id}-proxy`, '80').split(':').at(-1))
  for (let i = 0; ; i++) {
    if (await get('/channels/w/k/config').then((r) => r.status === 200, () => false)) break
    if (i > 50) throw new Error(`proxy không lên: ${docker('logs', `${id}-proxy`)}`)
    await new Promise((r) => setTimeout(r, 200))
  }
}, 120_000)

afterAll(() => {
  for (const c of [`${id}-proxy`, `${id}-up`]) try { docker('rm', '-f', '-v', c) } catch { /* chưa tạo */ }
  try { docker('network', 'rm', id) } catch { /* chưa tạo */ }
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('kênh ngoài chạy dưới /channels, proxy cắt tiền tố: widget, link tệp, webhook', async () => {
  for (const path of ['/w/abc/loader.js', '/w/abc/frame?preview=1', '/w/frame.js', '/w/abc/stream?ticket=t', `/f/${'t'.repeat(43)}`, '/hook/telegram/c1', '/hook/meta?hub.mode=subscribe']) {
    expect((await get(`/channels${path}`)).body).toMatch(new RegExp(`^channels\\|GET\\|${path.replace(/[?.]/g, '\\$&')}\\|`))
  }
})

test('cookie phiên và Authorization không tới được channels, Set-Cookie của channels không về trình duyệt', async () => {
  const r = await get('/channels/w/abc/messages', { cookie: 'better-auth.session_token=bi-mat', authorization: 'Bearer bi-mat', 'x-aris-visitor': 'khach-1' })
  expect(r.body.split('|')).toEqual(['channels', 'GET', '/w/abc/messages', '', '', expect.not.stringContaining('bi-mat'), 'khach-1'])
  expect(r.cookie).toEqual([])
  // Đối chứng: api vẫn nhận cookie và đặt được cookie.
  const api = await get('/api/auth/get-session', { cookie: 'better-auth.session_token=bi-mat' })
  expect(api.body).toContain('better-auth.session_token=bi-mat')
  expect(api.cookie).toEqual(['from=api'])
})

test('đường của api ở gốc giữ nguyên; X-Forwarded-For khách tự khai bị bỏ', async () => {
  for (const path of [`/f/${'f'.repeat(22)}`, '/w/resume/x', '/w/tiep/x', '/api/hand', '/hand', '/rpc/me/get', '/public/share']) {
    expect((await get(path)).body).toMatch(new RegExp(`^api\\|GET\\|${path}\\|`))
  }
  expect((await get('/channels/w/k/config', { 'x-forwarded-for': '6.6.6.6' })).body).not.toContain('6.6.6.6')
})

test('/channels chỉ mở ba nhóm đường; không lọt sang api, cổng nội bộ hay route khác của channels', async () => {
  for (const path of ['/channels/internal/x', '/channels/health', '/channels/llm/v1/models', '/channels/w/../../llm/v1/models', '/channels/w/%2e%2e/internal/x', '/channels/w/..%2finternal/x']) {
    const r = await get(path)
    expect(r.body, path).not.toMatch(/^(api|internal)\|/)
    expect(r.body, path).not.toMatch(/^channels\|GET\|\/(internal|health|llm)/)
  }
  for (const path of ['/channels/internal/x', '/channels/health']) expect((await get(path)).status).toBe(404)
})

test('danh sách đường sang api khớp proxy của vite', () => {
  const vite = [...readFileSync(VITE, 'utf8').matchAll(/'\^?(\/[a-z0-9_-]+)[^']*':\s*\{\s*target/g)].map((m) => m[1]!)
  expect(vite).toContain('/rpc')
  expect(vite.length).toBeGreaterThan(8)
  // So từng mục: `/api` chứa `/a`, so chuỗi con thì thiếu `/a` vẫn xanh.
  const caddy = /@api path (.*)/.exec(readFileSync(CADDYFILE, 'utf8'))![1]!.split(/\s+/).map((x) => x.replace(/\/?\*$/, ''))
  for (const p of vite) expect(caddy, p).toContain(p.replace(/\/$/, ''))
})
