import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { startFakeApi, type FakeApi } from '@aris/testkit'
import type { SourceNet } from '@aris/contracts/source-egress'
import { githubDefaultBranch, githubLister, parseGithubRepoUrl } from '../src/kb/sync/github.ts'
import { SyncError } from '../src/kb/sync/types.ts'

let api: FakeApi, other: FakeApi
const net: SourceNet = { allow: ['127.0.0.1/32'], self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: async (h) => [h === 'localhost' ? '127.0.0.1' : '127.0.0.1'] }
beforeAll(async () => { api = await startFakeApi(); other = await startFakeApi() })
afterAll(async () => { await api.close(); await other.close() })
beforeEach(() => { api.calls.length = 0; other.calls.length = 0; api.reply(null); other.reply(null) })

const tree = (truncated = false) => JSON.stringify({ truncated, tree: [
  { path: 'docs/a.md', type: 'blob', sha: 's1', size: 10 }, { path: 'docs/b.pdf', type: 'blob', sha: 's2', size: 20 },
  { path: 'docs/big.pdf', type: 'blob', sha: 's3', size: 11 * 1024 * 1024 }, { path: 'src/x.ts', type: 'blob', sha: 's4', size: 5 },
  { path: 'docs/img.png', type: 'blob', sha: 's5', size: 5 }, { path: 'docs', type: 'tree', sha: 't' }] })
const cfg = { owner: 'o', repo: 'r', branch: 'main', path: 'docs', exts: ['md', 'pdf'] }
const token = 'ghp_SECRET_TOKEN'
const status = (s: number, headers: Record<string, string> = {}) => () => ({ status: s, headers: { 'content-type': 'application/json', ...headers }, body: '{}' })

test('parse link repo', () => {
  expect(parseGithubRepoUrl('https://github.com/an-phat/tai-lieu/tree/main/docs')).toEqual({ owner: 'an-phat', repo: 'tai-lieu', ref: 'main', path: 'docs' })
  expect(parseGithubRepoUrl('github.com/an-phat/tai-lieu.git')).toEqual({ owner: 'an-phat', repo: 'tai-lieu', ref: null, path: '' })
  expect(parseGithubRepoUrl('https://github.com/an-phat/tai-lieu')).toEqual({ owner: 'an-phat', repo: 'tai-lieu', ref: null, path: '' })
  expect(parseGithubRepoUrl('https://github.com/a/b/tree/main/../x')).toBeNull()
  expect(parseGithubRepoUrl('https://github.com/a/b/tree/main/%2e%2e/x')).toBeNull()
  expect(parseGithubRepoUrl('https://github.com/a/b/tree/main/x\\y')).toBeNull()
  expect(parseGithubRepoUrl('https://github.com/a/b/tree/main/x\ty')).toBeNull()
  expect(parseGithubRepoUrl('https://gitlab.com/a/b')).toBeNull()
  expect(parseGithubRepoUrl('https://github.com/a')).toBeNull()
})

test('lọc thư mục, đuôi, cỡ; token chỉ tới API', async () => {
  api.reply((c) => c.path === '/repos/o/r/git/trees/main' ? { status: 200, body: tree() } : c.path === '/repos/o/r/contents/docs/a.md' ? { status: 200, body: '# A' } : undefined)
  const l = githubLister(cfg, 'tok', { source: net, apiUrl: api.url })
  const r = await l.list()
  expect(r.items.map((i) => [i.externalId, i.version])).toEqual([['docs/a.md', 's1'], ['docs/b.pdf', 's2']])
  expect(r.failed).toEqual([{ title: 'docs/big.pdf', reason: 'Tệp lớn hơn 10 MB, bỏ qua.', externalId: 'docs/big.pdf' }])
  expect(r.complete).toBe(true)
  expect(r.items[0]).toMatchObject({ title: 'a.md', path: 'docs/a.md', url: 'https://github.com/o/r/blob/main/docs/a.md', mime: 'text/markdown', size: 10 })
  expect(r.items[1]!.mime).toBe('application/pdf')
  expect((await l.download(r.items[0]!)).data.toString()).toBe('# A')
  expect(api.calls.every((c) => c.headers.authorization === 'Bearer tok')).toBe(true)
  expect(api.calls[0]!.query.recursive).toBe('1')
  expect(api.calls[0]!.headers['x-github-api-version']).toBe('2022-11-28')
  expect(api.calls[1]!.query.ref).toBe('main')
  expect(api.calls[1]!.headers.accept).toBe('application/vnd.github.raw')
})

test('đường dẫn rỗng lấy cả repo; cắt còn 500 thì không đủ', async () => {
  const many = Array.from({ length: 502 }, (_, i) => ({ path: `f${String(i).padStart(4, '0')}.md`, type: 'blob', sha: `s${i}`, size: 1 }))
  api.reply(() => ({ status: 200, body: JSON.stringify({ truncated: false, tree: many }) }))
  const r = await githubLister({ ...cfg, path: '' }, null, { source: net, apiUrl: api.url }).list()
  expect(r.items).toHaveLength(500)
  expect(r.items[0]!.externalId).toBe('f0000.md')
  expect(r.complete).toBe(false)
  expect(r.note).toBe('Nguồn có hơn 500 tệp, chỉ lấy 500')
  expect(api.calls[0]!.headers.authorization).toBeUndefined()
})

test('cây bị cắt thì danh sách không đủ', async () => {
  api.reply(() => ({ status: 200, body: tree(true) }))
  const r = await githubLister(cfg, null, { source: net, apiUrl: api.url }).list()
  expect(r.complete).toBe(false)
  expect(r.note).toBe('Repo quá lớn, chọn thư mục hẹp hơn')
  expect(r.items).toHaveLength(2)
})

const kindOf = async (fn: () => Promise<unknown>) => { try { await fn(); return 'ok' } catch (e) { return e instanceof SyncError ? `${e.kind}|${e.message}` : String(e) } }
test('401 → auth; 404 → gone; 403 hết lượt → temporary', async () => {
  const l = (t: string | null) => githubLister(cfg, t, { source: net, apiUrl: api.url })
  api.reply(status(401)); expect(await kindOf(() => l(token).list())).toBe('auth|Token GitHub không còn dùng được')
  api.reply(status(403)); expect(await kindOf(() => l(token).list())).toBe('auth|Token GitHub không còn dùng được')
  api.reply(status(404)); expect(await kindOf(() => l(token).list())).toBe('gone|Không tìm thấy repo hoặc nhánh')
  api.reply(status(403, { 'x-ratelimit-remaining': '0' })); expect(await kindOf(() => l(token).list())).toBe('temporary|GitHub đang giới hạn, thử lại sau')
  api.reply(status(429)); expect(await kindOf(() => l(null).list())).toBe('temporary|GitHub đang giới hạn, thử lại sau')
  api.reply(status(502)); expect((await kindOf(() => l(null).list())).startsWith('temporary|')).toBe(true)
})

test('lỗi không lộ token', async () => {
  api.reply(status(401))
  try { await githubLister(cfg, token, { source: net, apiUrl: api.url }).list(); expect.unreachable() } catch (e) { expect(String(e)).not.toContain(token) }
  const dead = githubLister(cfg, token, { source: net, apiUrl: 'http://127.0.0.1:1' })
  try { await dead.list(); expect.unreachable() } catch (e) { expect((e as SyncError).kind).toBe('temporary'); expect(String(e)).not.toContain(token) }
})

test('không token thì tải qua raw, không gửi authorization', async () => {
  api.reply((c) => c.path === '/repos/o/r/git/trees/main' ? { status: 200, body: tree() } : c.path === '/raw/o/r/main/docs/a.md' ? { status: 200, body: '# raw' } : undefined)
  const l = githubLister(cfg, null, { source: net, apiUrl: api.url, rawUrl: `${api.url}/raw` })
  const r = await l.list()
  expect((await l.download(r.items[0]!)).data.toString()).toBe('# raw')
  expect(api.calls.at(-1)!.path).toBe('/raw/o/r/main/docs/a.md')
  expect(api.calls.every((c) => c.headers.authorization === undefined)).toBe(true)
})

test('tải tệp quá cỡ → invalid; mục chưa dò → invalid', async () => {
  api.reply((c) => c.path === '/repos/o/r/git/trees/main' ? { status: 200, body: tree() } : { status: 200, body: Buffer.alloc(10 * 1024 * 1024 + 5, 1) })
  const l = githubLister(cfg, 'tok', { source: net, apiUrl: api.url })
  const r = await l.list()
  expect(await kindOf(() => l.download(r.items[0]!))).toBe('invalid|Tệp lớn hơn 10 MB, bỏ qua.')
  expect(await kindOf(() => l.download({ ...r.items[0]!, externalId: 'docs/khac.md' }))).toMatch(/^invalid\|/)
})

test('chuyển hướng sang host khác khi có token → temporary, token không tới host lạ', async () => {
  other.reply(() => ({ status: 200, body: 'x' }))
  api.reply((c) => c.path === '/repos/o/r/git/trees/main' ? { status: 200, body: tree() } : { status: 302, headers: { location: `http://localhost:${other.port}/steal` }, body: '' })
  const n: SourceNet = { ...net, allow: ['127.0.0.1/32', 'localhost'] }
  const l = githubLister(cfg, token, { source: n, apiUrl: api.url })
  const r = await l.list()
  expect(await kindOf(() => l.download(r.items[0]!))).toBe('temporary|GitHub chuyển hướng lạ')
  expect(other.calls.every((c) => c.headers.authorization === undefined)).toBe(true)
})

test('nhánh mặc định', async () => {
  api.reply((c) => c.path === '/repos/o/r' ? { status: 200, body: JSON.stringify({ default_branch: 'dev' }) } : { status: 404, body: '{}' })
  expect(await githubDefaultBranch({ source: net, apiUrl: api.url }, 'o', 'r', 'tok')).toBe('dev')
  expect(api.calls[0]!.headers.authorization).toBe('Bearer tok')
  expect(await kindOf(() => githubDefaultBranch({ source: net, apiUrl: api.url }, 'o', 'x', null))).toBe('gone|Không tìm thấy repo hoặc nhánh')
})
