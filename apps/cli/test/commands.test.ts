import { PassThrough } from 'node:stream'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { encodeSse } from '@aris/contracts/public-api'
import { main } from '../src/main.ts'
import { fakeServer } from './fake-server.ts'

const KEY = 'aris_k7Qm2xPa_' + 'A'.repeat(43)
let close: (() => Promise<void>) | undefined
afterEach(async () => { await close?.(); close = undefined })

async function run(argv: string[], env: Record<string, string>, stdin = '') {
  const out = new PassThrough(), err = new PassThrough(), inp = new PassThrough(); inp.end(stdin)
  let o = '', e = ''; out.on('data', (d) => { o += d }); err.on('data', (d) => { e += d })
  const code = await main(argv, { env, home: mkdtempSync(join(tmpdir(), 'aris-cli-')), stdout: out, stderr: err, stdin: inp })
  return { code, out: o, err: e }
}
const run0 = (status: string, extra: Record<string, unknown> = {}) => ({ runId: 'r1', conversationId: 'c1', botId: 'b1', status, output: null, error: null, waiting: null, createdAt: '2026-11-25T00:00:00Z', endedAt: null, ...extra })

test('thiếu ARIS_URL hoặc khoá: mã 2 kèm hướng dẫn', async () => {
  const r = await run(['whoami'], {})
  expect(r.code).toBe(2); expect(r.err).toContain('ARIS_URL')
})

test('whoami --json in đúng một object; khoá sai mã 3', async () => {
  const s = await fakeServer({ 'GET /v1/me': ({ headers }) => headers.authorization === `Bearer ${KEY}` ? { json: { key: { prefix: 'k7Qm2xPa', level: 'run' }, space: { id: 's1', name: 'Kế toán' }, user: { id: 'u1', name: 'Minh Anh' } } } : { status: 401, json: { error: { code: 'unauthorized', message: 'Khoá API không hợp lệ, đã hết hạn hoặc đã bị thu hồi.' } } } })
  close = s.close
  const ok = await run(['whoami', '--json'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
  expect(ok.code).toBe(0); expect(JSON.parse(ok.out).space.name).toBe('Kế toán')
  const bad = await run(['whoami'], { ARIS_URL: s.url, ARIS_API_KEY: 'aris_zzzzzzzz_' + 'B'.repeat(43) })
  expect(bad.code).toBe(3); expect(bad.err).toContain('Khoá API không hợp lệ')
})

test('run theo tên bot, chờ tới khi xong: in output, mã 0', async () => {
  let polls = 0
  const s = await fakeServer({
    'GET /v1/bots': () => ({ json: { bots: [{ id: 'b1', name: 'Tín' }] } }),
    'POST /v1/bots/b1/runs': ({ body }) => (expect(body.input).toBe('Báo giá đơn #1'), { status: 202, json: { runId: 'r1', conversationId: 'c1', status: 'queued' } }),
    'GET /v1/runs/r1': () => (++polls < 2 ? { json: run0('running') } : { json: run0('completed', { output: 'Tổng 18.600.000 đ' }) }),
  })
  close = s.close
  const r = await run(['run', 'Tín', 'Báo giá đơn #1'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
  expect(r.code).toBe(0); expect(r.out.trim()).toBe('Tổng 18.600.000 đ')
})

test('mã thoát: failed 1, cancelled 6, needs_input hết giờ 4 (in actionUrl), running hết giờ 5', async () => {
  for (const [st, code, extra] of [['failed', 1, { error: 'Hết model' }], ['cancelled', 6, {}], ['needs_input', 4, { waiting: { kind: 'approval', actionUrl: 'http://x/app/b1?api=c1' } }], ['running', 5, {}]] as const) {
    const s = await fakeServer({
      'POST /v1/bots/b1/runs': () => ({ status: 202, json: { runId: 'r1', conversationId: 'c1', status: 'queued' } }),
      'GET /v1/runs/r1': () => ({ json: run0(st, extra) }),
    })
    const r = await run(['run', 'b1', 'x', '--wait', '1'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
    await s.close()
    expect(r.code).toBe(code)
    if (st === 'needs_input') expect(r.err).toContain('http://x/app/b1?api=c1')
  }
})

test('--wait 0 chỉ gửi rồi thoát 0, in runId; --stream in chữ dần', async () => {
  const s = await fakeServer({
    'POST /v1/bots/b1/runs': ({ headers }) => headers.accept === 'text/event-stream'
      ? { sse: [encodeSse({ id: 1, event: 'message.delta', data: { runId: 'r1', text: 'Chào ' } }), encodeSse({ id: 2, event: 'message.delta', data: { runId: 'r1', text: 'anh' } }), encodeSse({ id: 3, event: 'run.completed', data: { runId: 'r1', output: 'Chào anh' } })] }
      : { status: 202, json: { runId: 'r1', conversationId: 'c1', status: 'queued' } },
  })
  close = s.close
  const a = await run(['run', 'b1', 'x', '--wait', '0', '--json'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
  expect(a.code).toBe(0); expect(JSON.parse(a.out)).toMatchObject({ runId: 'r1', conversationId: 'c1' })
  const b = await run(['run', 'b1', 'x', '--stream'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
  expect(b.code).toBe(0); expect(b.out).toBe('Chào anh\n')
})

test('429 thử lại theo Retry-After tối đa 3 lần rồi mã 8', async () => {
  let n = 0
  const s = await fakeServer({ 'GET /v1/me': () => (n++, { status: 429, headers: { 'retry-after': '0' }, json: { error: { code: 'rate_limited', message: 'Gọi quá nhanh, thử lại sau.' } } }) })
  close = s.close
  const r = await run(['whoami'], { ARIS_URL: s.url, ARIS_API_KEY: KEY })
  expect(r.code).toBe(8); expect(n).toBe(4)
})

test('team apply: created 0, skipped 0, team_partial 7, tệp không có 2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'doi-')); const f = join(dir, 'doi.md')
  writeFileSync(f, '---\nformat: aris.team\n---\n')
  let next: any = { json: { result: 'created', bots: [{ name: 'Hà', botId: 'b9' }], groups: [], droppedGroups: [], skippedRoutines: [] } }
  const s = await fakeServer({ 'POST /v1/teams/apply': () => next })
  close = s.close
  const env = { ARIS_URL: s.url, ARIS_API_KEY: KEY }
  expect((await run(['team', 'apply', f], env)).code).toBe(0)
  next = { json: { result: 'skipped', bots: ['Hà'] } }; expect((await run(['team', 'apply', f], env)).code).toBe(0)
  next = { status: 409, json: { error: { code: 'team_partial', message: 'Đội đã có một phần trong space.' } } }; expect((await run(['team', 'apply', f], env)).code).toBe(7)
  expect((await run(['team', 'apply', join(dir, 'khong-co.md')], env)).code).toBe(2)
})

test('login đọc khoá từ stdin, kiểm /v1/me, lưu tệp quyền 600; biến môi trường thắng tệp', async () => {
  const s = await fakeServer({ 'GET /v1/me': () => ({ json: { key: { prefix: 'k7Qm2xPa', level: 'read' }, space: { id: 's1', name: 'Kế toán' }, user: { id: 'u1', name: 'Minh Anh' } } }) })
  close = s.close
  const home = mkdtempSync(join(tmpdir(), 'aris-home-'))
  const out = new PassThrough(), err = new PassThrough(), inp = new PassThrough(); inp.end(`${KEY}\n`)
  const code = await main(['login', '--url', s.url], { env: {}, home, stdout: out, stderr: err, stdin: inp })
  expect(code).toBe(0)
  const file = join(home, '.config', 'aris', 'config.json')
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ url: s.url, key: KEY })
  expect(statSync(file).mode & 0o777).toBe(0o600)
})

test('login qua TTY: Enter là \\r kết thúc đọc; Ctrl-C huỷ mã 2', async () => {
  const s = await fakeServer({ 'GET /v1/me': () => ({ json: { key: { prefix: 'k7Qm2xPa', level: 'read' }, space: { id: 's1', name: 'Kế toán' }, user: { id: 'u1', name: 'Minh Anh' } } }) })
  close = s.close
  const go = async (feed: string, end: boolean) => {
    const out = new PassThrough(), err = new PassThrough(), inp = new PassThrough()
    inp.write(feed); if (end) inp.end()
    return main(['login', '--url', s.url], { env: {}, home: mkdtempSync(join(tmpdir(), 'aris-home-')), stdout: out, stderr: err, stdin: inp })
  }
  expect(await go(`${KEY}\r`, false)).toBe(0) // stream không đóng: phải thoát nhờ \r
  expect(await go('aris_ab\x03', false)).toBe(2)
})

test('--stream: needs_input rồi đóng luồng mã 4; --stream --wait 0 không stream, in runId mã 0', async () => {
  let streamed = 0
  const s = await fakeServer({
    'POST /v1/bots/b1/runs': ({ headers }) => headers.accept === 'text/event-stream'
      ? (streamed++, { sse: [encodeSse({ id: 1, event: 'run.needs_input', data: { runId: 'r1', actionUrl: 'http://x/a' } })] })
      : { status: 202, json: { runId: 'r1', conversationId: 'c1', status: 'queued' } },
  })
  close = s.close
  const env = { ARIS_URL: s.url, ARIS_API_KEY: KEY }
  const a = await run(['run', 'b1', 'x', '--stream'], env)
  expect(a.code).toBe(4); expect(a.err).toContain('http://x/a')
  const n = streamed
  const b = await run(['run', 'b1', 'x', '--stream', '--wait', '0'], env)
  expect(b.code).toBe(0); expect(b.out).toContain('r1'); expect(streamed).toBe(n)
})

test('khoá API không bao giờ xuất hiện ở stdout/stderr', async () => {
  const s = await fakeServer({
    'GET /v1/me': ({ headers }) => headers.authorization === `Bearer ${KEY}` ? { json: { key: { prefix: 'k7Qm2xPa', level: 'run' }, space: { id: 's1', name: 'K' }, user: { id: 'u1', name: 'M' } } } : { status: 401, json: { error: { code: 'unauthorized', message: 'Khoá API không hợp lệ.' } } },
    'POST /v1/bots/b1/runs': () => ({ status: 202, json: { runId: 'r1', conversationId: 'c1', status: 'queued' } }),
    'GET /v1/runs/r1': () => ({ json: run0('failed', { error: 'Hết model' }) }),
  })
  close = s.close
  const rs = [
    await run(['whoami'], { ARIS_URL: s.url, ARIS_API_KEY: KEY }),
    await run(['whoami', '--json'], { ARIS_URL: s.url, ARIS_API_KEY: KEY }),
    await run(['whoami'], { ARIS_URL: s.url, ARIS_API_KEY: 'aris_zzzzzzzz_' + 'B'.repeat(43) }),
    await run(['run', 'b1', 'x'], { ARIS_URL: s.url, ARIS_API_KEY: KEY }),
  ]
  for (const r of rs) { expect(r.out).not.toContain(KEY); expect(r.err).not.toContain(KEY) }
  expect(rs[3]!.code).toBe(1)
})

test('Retry-After: kẹp 0–60 giây, không phải số thì 1 giây', async () => {
  const { ApiClient } = await import('../src/http.ts')
  for (const [ra, ms] of [['999', 60_000], ['-5', 0], ['Wed, 21 Oct 2026 07:28:00 GMT', 1000]] as const) {
    const waits: number[] = []
    const s = await fakeServer({ 'GET /v1/me': () => ({ status: 429, headers: { 'retry-after': ra }, json: {} }) })
    await new ApiClient({ url: s.url, key: KEY, sleep: async (m) => { waits.push(m) } }).get('/v1/me').catch(() => {})
    await s.close()
    expect(waits).toEqual([ms, ms, ms])
  }
})

test('new-session: POST đúng đường dẫn, in câu xác nhận; --json in object; id sai mã 2; bận 409 báo lỗi', async () => {
  let n = 0
  const s = await fakeServer({ 'POST /v1/conversations/c1/new-session': () => (++n < 3 ? { json: { ok: true } } : { status: 409, json: { error: { code: 'busy', message: 'Bot đang chạy, đợi xong rồi mở phiên mới.' } } }) })
  close = s.close
  const env = { ARIS_URL: s.url, ARIS_API_KEY: KEY }
  const r = await run(['new-session', 'c1'], env)
  expect(r.code).toBe(0); expect(r.out.trim()).toBe('Đã mở phiên mới.')
  expect(JSON.parse((await run(['new-session', 'c1', '--json'], env)).out)).toEqual({ ok: true })
  const busy = await run(['new-session', 'c1'], env)
  expect(busy.code).toBe(1); expect(busy.err).toContain('Bot đang chạy')
  expect((await run(['new-session'], env)).code).toBe(2)
  const seen = s.seen.length
  expect((await run(['new-session', '../x'], env)).code).toBe(2)
  expect(s.seen.length).toBe(seen)
})

test('runs get ../x: mã 2, không request nào tới server', async () => {
  const s = await fakeServer({})
  close = s.close
  for (const args of [['runs', 'get', '../x'], ['runs', 'stop', 'a?b']]) {
    const r = await run(args, { ARIS_URL: s.url, ARIS_API_KEY: KEY })
    expect(r.code).toBe(2)
  }
  expect(s.seen).toEqual([])
})
