import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { totpCode } from '@aris/contracts'
import { createDb, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, useSecret, type Db } from '@aris/db'
import { decide } from '../src/approvals/policy.ts'
import { summarize } from '../src/approvals/classify.ts'
import { handleBridgeCall } from '../src/computers/bridge-calls.ts'
import { HandError } from '../src/computers/hub.ts'
import { safeFetch } from '../src/secrets/egress.ts'
import { secretRequest } from '../src/secrets/http.ts'
import { Redactors } from '../src/secrets/redact.ts'
import { EphemeralSecrets, SecretRequests } from '../src/secrets/request.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const TOKEN = `TOKEN-${randomBytes(8).toString('hex')}`
const PASS = `PASS-${randomBytes(8).toString('hex')}`
const ENV = `ENV-${randomBytes(8).toString('hex')}`
let server: Server, port: number, ca: string, origin: string
const received: Array<Record<string, unknown>> = []
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

/** Chứng chỉ tự ký cho api.test.vn, chỉ test này tin (truyền `ca`), không tắt kiểm TLS. */
function selfSigned(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aris-tls-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.test.vn',
    '-addext', 'subjectAltName=DNS:api.test.vn,DNS:khac.test.vn', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' })
  return { key: readFileSync(join(dir, 'k.pem'), 'utf8'), cert: readFileSync(join(dir, 'c.pem'), 'utf8') }
}
/** DNS giả: tên thử về 127.0.0.1 (cho phép riêng trong test), noi-bo.vn về 10.x. */
const lookup = async (host: string) => (host === 'noi-bo.vn' ? ['10.1.2.3'] : host.endsWith('.test.vn') ? ['127.0.0.1'] : ['93.184.216.34'])
const testNet = () => ({ lookup, ca, ports: [port], isBlocked: (ip: string) => ip !== '127.0.0.1' })

function spyManager(snap: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; params: any }> = []
  return {
    calls,
    async call(_botId: string, method: string, params: any) {
      calls.push({ method, params })
      if (method === 'browser.snapshot') return snap
      if (method === 'shell.exec') return { exitCode: 0, stdout: `${params.env?.API_KEY ?? ''}\n`, stderr: '', truncated: false, durationMs: 1, timedOut: false }
      return { url: snap.url, title: '' }
    },
    forBot: (b: string) => rt.computers.forBot(b),
  }
}

beforeAll(async () => {
  const tls = selfSigned()
  ca = tls.cert
  server = createServer(tls, (req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { location: `https://khac.test.vn:${port}/echo` }); res.end(); return }
    if (req.url === '/big') { res.writeHead(200); res.end(Buffer.alloc(2 << 20, 97)); return }
    received.push(req.headers)
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=abc' })
    res.end(JSON.stringify({ youSent: req.headers }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  port = (server.address() as AddressInfo).port
  origin = `https://api.test.vn:${port}`

  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  mock.script({ when: said('chạy env'), reply: { toolCall: { name: 'shell', args: { command: 'echo "$API_KEY"; printf %s "$API_KEY" | base64', secrets: ['api/env'] } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.transaction(async (tx) => {
    await putSecret(tx, master, { spaceId: 's1', name: 'api/token', value: TOKEN, createdBy: 'u1', kind: 'bearer', origins: [origin] })
    await putSecret(tx, master, { spaceId: 's1', name: 'web/login', createdBy: 'u1', kind: 'login', origins: ['https://dang-nhap.vn'], fields: [{ label: 'Tên đăng nhập', value: 'anh-tau' }, { label: 'Mật khẩu', value: PASS }] })
    await putSecret(tx, master, { spaceId: 's1', name: 'api/env', value: ENV, createdBy: 'u1', kind: 'env', envName: 'API_KEY' })
  })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-secreq-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end?.(); await t?.drop(); server?.close() })

describe('safeFetch', () => {
  const o = { timeoutMs: 5000, maxBytes: 1 << 20 }
  test('chặn IP nội bộ, tên miền phân giải về 10.x, cổng khác 443 và http', async () => {
    await expect(safeFetch('https://127.0.0.1/', {}, o)).rejects.toMatchObject({ code: 'DENIED' })
    await expect(safeFetch('https://[::1]/', {}, o)).rejects.toMatchObject({ code: 'DENIED' })
    await expect(safeFetch('https://noi-bo.vn/', {}, { ...o, lookup })).rejects.toMatchObject({ code: 'DENIED' })
    await expect(safeFetch('https://a.vn:8443/', {}, { ...o, lookup })).rejects.toMatchObject({ code: 'DENIED' })
    await expect(safeFetch('http://a.vn/', {}, { ...o, lookup })).rejects.toMatchObject({ code: 'DENIED' })
  })
  test('không theo redirect sang origin khác, cắt phản hồi lớn', async () => {
    const n = received.length
    await expect(safeFetch(`${origin}/redir`, {}, { ...o, ...testNet() })).rejects.toMatchObject({ code: 'DENIED' })
    expect(received.length).toBe(n)
    const big = await safeFetch(`${origin}/big`, {}, { ...o, ...testNet() })
    expect(big.truncated).toBe(true)
    expect(big.body.length).toBe(1 << 20)
  })
})

describe('secretRequest', () => {
  const d = () => { const ephemeral = new EphemeralSecrets(); return { db, master, ephemeral, redactors: new Redactors({ db, master, ephemeral }), net: testNet() } }
  test('sai origin → DENIED, không gửi gì', async () => {
    const n = received.length
    await expect(secretRequest(d(), { botId: 'b1', secret: 'api/token', url: `https://khac.test.vn:${port}/echo`, method: 'GET' })).rejects.toMatchObject({ code: 'DENIED' })
    expect(received.length).toBe(n)
  })
  test('server phản hồi lại header: kết quả đã che, header của bot không ghi đè bí mật, bỏ set-cookie', async () => {
    const text = await secretRequest(d(), { botId: 'b1', secret: 'api/token', url: `${origin}/echo`, method: 'POST', headers: { authorization: 'Bearer gia', 'X-Them': '1' }, body: '{}' })
    expect(received.at(-1)).toMatchObject({ authorization: `Bearer ${TOKEN}`, 'x-them': '1' })
    expect(text).toContain('[bí mật: api/token]')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('sid=abc')
    expect(JSON.parse(text)).toMatchObject({ status: 200 })
  })
})

test('fill_secret: trang sai origin → DENIED; login điền đủ các trường theo nhãn', async () => {
  const bad = spyManager({ url: 'https://khac.vn/login', elements: [] })
  const r1 = await handleBridgeCall({ manager: bad as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'f1', botId: 'b1', tool: 'fill_secret', args: { name: 'web/login' } })
  expect(r1.ok).toBe(false)
  expect(r1.text).toContain('[DENIED]')
  expect(r1.text).toContain('không thuộc origin')
  expect(bad.calls.some((c) => c.method === 'browser.act')).toBe(false)
  const good = spyManager({ url: 'https://dang-nhap.vn/login', elements: [{ ref: 'e1', role: 'textbox', name: 'Tên đăng nhập' }, { ref: 'e2', role: 'textbox', name: 'Mật khẩu' }] })
  const r2 = await handleBridgeCall({ manager: good as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'f2', botId: 'b1', tool: 'fill_secret', args: { name: 'web/login' } })
  expect(r2.text).toBe('Đã điền bí mật web/login: Tên đăng nhập, Mật khẩu.')
  expect(good.calls.filter((c) => c.method === 'browser.act').map((c) => [c.params.ref, c.params.action, c.params.text])).toEqual([['e1', 'fill', 'anh-tau'], ['e2', 'fill', PASS]])
  expect(r2.text).not.toContain(PASS)
})

test('fill_secret: ô trong khung khác origin trên trang hợp lệ → DENIED, không điền gì; khung cùng origin thì điền', async () => {
  const call = (m: ReturnType<typeof spyManager>, args: Record<string, unknown>) => handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'ff', botId: 'b1', tool: 'fill_secret', args })
  const evil = spyManager({ url: 'https://dang-nhap.vn/login', elements: [{ ref: 'e1', role: 'textbox', name: 'Tên đăng nhập' }, { ref: 'f1:e1', role: 'textbox', name: 'Mật khẩu', origin: 'https://lua-dao.vn' }] })
  const r1 = await call(evil, { name: 'web/login' })
  expect(r1.text).toContain('[DENIED]')
  expect(r1.text).toContain('khung không thuộc origin')
  expect(evil.calls.some((c) => c.method === 'browser.act')).toBe(false)
  // Một ref: ref khung không có trong snapshot (không biết origin) cũng từ chối.
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'web/pin', value: 'PIN-12345', createdBy: 'u1', kind: 'text', origins: ['https://dang-nhap.vn'] }))
  for (const ref of ['f1:e1', 'f2:e9']) {
    const r = await call(evil, { name: 'web/pin', ref })
    expect(r.text).toContain('[DENIED]')
  }
  expect(evil.calls.some((c) => c.method === 'browser.act')).toBe(false)
  const ok = spyManager({ url: 'https://dang-nhap.vn/login', elements: [{ ref: 'f1:e1', role: 'textbox', name: 'Mã PIN', origin: 'https://dang-nhap.vn' }] })
  expect((await call(ok, { name: 'web/pin', ref: 'f1:e1' })).text).toBe('Đã điền bí mật web/pin vào f1:e1.')
  expect(ok.calls.filter((c) => c.method === 'browser.act').map((c) => [c.params.ref, c.params.action])).toEqual([['f1:e1', 'fill']])
})

test('fill_secret: máy cũ chưa có action fill thì gõ như trước', async () => {
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'web/pin-cu', value: 'PIN-67890', createdBy: 'u1', kind: 'text', origins: ['https://dang-nhap.vn'] }))
  const calls: Array<{ method: string; params: any }> = []
  const old = {
    async call(_b: string, method: string, params: any) {
      calls.push({ method, params })
      if (method === 'browser.snapshot') return { url: 'https://dang-nhap.vn/login', elements: [{ ref: 'e1', role: 'textbox', name: 'Mã PIN' }] }
      if (params.action === 'fill') throw new HandError('BAD_PARAMS', 'action phải là click, type, select, press, scroll, back hoặc tab')
      return { url: 'https://dang-nhap.vn/login', title: '' }
    },
    forBot: (b: string) => rt.computers.forBot(b),
  }
  const r = await handleBridgeCall({ manager: old as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'fo', botId: 'b1', tool: 'fill_secret', args: { name: 'web/pin-cu', ref: 'e1' } })
  expect(r.text).toBe('Đã điền bí mật web/pin-cu vào e1.')
  expect(calls.filter((c) => c.method === 'browser.act').map((c) => c.params.action)).toEqual(['fill', 'type'])
})

test('fill_secret: ô không phải ô nhập (checkbox, readonly) thì trả lỗi, không gõ; contenteditable thì gõ', async () => {
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'web/pin-o', value: 'PIN-24680', createdBy: 'u1', kind: 'text', origins: ['https://dang-nhap.vn'] }))
  const mk = (fillErr: string) => {
    const calls: Array<{ method: string; params: any }> = []
    const m = {
      calls,
      async call(_b: string, method: string, params: any) {
        calls.push({ method, params })
        if (method === 'browser.snapshot') return { url: 'https://dang-nhap.vn/login', elements: [{ ref: 'e1', role: 'textbox', name: 'Mã PIN' }] }
        if (params.action === 'fill') throw new HandError('BAD_PARAMS', fillErr)
        return { url: 'https://dang-nhap.vn/login', title: '' }
      },
      forBot: (b: string) => rt.computers.forBot(b),
    }
    return m
  }
  for (const [i, kind] of ['checkbox', 'readonly'].entries()) {
    const m = mk('ref e1 không phải ô nhập')
    const r = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: `fx${i}`, botId: 'b1', tool: 'fill_secret', args: { name: 'web/pin-o', ref: 'e1' } })
    expect(r.text, kind).toContain('[BAD_PARAMS]')
    expect(r.text, kind).not.toContain('PIN-24680')
    expect(m.calls.filter((c) => c.method === 'browser.act').map((c) => c.params.action), kind).toEqual(['fill'])
  }
  const ce = mk('ref e1 là ô soạn thảo tự do, không có value')
  const r = await handleBridgeCall({ manager: ce as never, projector: rt.projector, db, master, scope: 'space:s1' }, { type: 'computer.call', callId: 'fx-ce', botId: 'b1', tool: 'fill_secret', args: { name: 'web/pin-o', ref: 'e1' } })
  expect(r.text).toBe('Đã điền bí mật web/pin-o vào e1.')
  expect(ce.calls.filter((c) => c.method === 'browser.act').map((c) => c.params.action)).toEqual(['fill', 'type'])
})

/** Khoá TOTP giả, sinh ngẫu nhiên mỗi lần chạy (base32 của 20 byte). */
function fakeTotpKey(): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = '', out = ''
  for (const c of randomBytes(20)) bits += c.toString(2).padStart(8, '0')
  for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  return out
}

describe('fill_secret có mã 2 lớp', () => {
  const KEY = fakeTotpKey()
  const T = { secret: KEY, algorithm: 'SHA1' as const, digits: 6, period: 30 }
  const page = (names: string[]) => spyManager({ url: 'https://dang-nhap.vn/login', elements: names.map((name, i) => ({ ref: `e${i + 1}`, role: 'textbox', name })) })
  const fill = (m: ReturnType<typeof spyManager>, ephemeral = new EphemeralSecrets()) =>
    handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', ephemeral }, { type: 'computer.call', callId: 'f2fa', botId: 'b1', tool: 'fill_secret', args: { name: 'web/2fa' } })
  const acts = (m: ReturnType<typeof spyManager>) => m.calls.filter((c) => c.method === 'browser.act').map((c) => [c.params.ref, c.params.text])

  beforeAll(async () => {
    await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'web/2fa', createdBy: 'u1', kind: 'login', origins: ['https://dang-nhap.vn'], fields: [
      { label: 'Tên đăng nhập', value: 'anh-tau' }, { label: 'Mật khẩu', value: PASS }, { label: 'Mã 2 lớp', type: 'totp', value: `otpauth://totp/Web:anh-tau?secret=${KEY}&issuer=Web` },
    ] }))
  })
  afterEach(() => { vi.useRealTimers() })

  test('trang chỉ có tên đăng nhập và mật khẩu: điền 2 trường, không đụng mã', async () => {
    const m = page(['Tên đăng nhập', 'Mật khẩu'])
    const r = await fill(m)
    expect(r.text).toBe('Đã điền bí mật web/2fa: Tên đăng nhập, Mật khẩu.')
    expect(acts(m)).toEqual([['e1', 'anh-tau'], ['e2', PASS]])
  })

  test('trang hỏi mã: điền mã 6 số đúng thời điểm, kết quả không có mã hay khoá, mã vào bộ che', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000 + 5_000)
    const want = (await totpCode(T, Date.now())).code
    const m = page(['Authentication code'])
    const ephemeral = new EphemeralSecrets()
    const r = await fill(m, ephemeral)
    expect(r.ok).toBe(true)
    expect(r.text).toBe('Đã điền bí mật web/2fa: Mã 2 lớp.')
    expect(acts(m)).toEqual([['e1', want]])
    expect(r.text).not.toContain(want)
    expect(r.text).not.toContain(KEY)
    expect(ephemeral.values('s1').map((x) => x.value)).toContain(want)
    const ev = await db.select().from(schema.computerEvent).where(eq(schema.computerEvent.kind, 'secret'))
    expect(JSON.stringify(ev)).not.toContain(want)
  })

  test('mã còn 1 giây: chờ sang chu kỳ sau rồi mới điền', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    const start = 1_800_000_000_000 - 1_000 // 1 giây trước ranh chu kỳ 30 giây
    vi.setSystemTime(start)
    const old = (await totpCode(T, start)).code, next = (await totpCode(T, start + 1_000)).code
    expect(old).not.toBe(next)
    const m = page(['Mã xác minh'])
    const r = await fill(m)
    expect(r.ok).toBe(true)
    expect(acts(m)).toEqual([['e1', next]])
  })

  test('bước 1 có ô "Mã khách hàng" là tên đăng nhập và link "Gửi mã": điền tên và mật khẩu, không điền mã 2 lớp', async () => {
    await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'web/2fa-kh', createdBy: 'u1', kind: 'login', origins: ['https://dang-nhap.vn'], fields: [
      { label: 'Mã khách hàng', value: 'kh-0042' }, { label: 'Mật khẩu', value: PASS }, { label: 'Mã 2 lớp', type: 'totp', value: KEY },
    ] }))
    const m = spyManager({ url: 'https://dang-nhap.vn/login', elements: [
      { ref: 'e1', role: 'link', name: 'Gửi mã' }, { ref: 'e2', role: 'textbox', name: 'Mã khách hàng' }, { ref: 'e3', role: 'textbox', name: 'Mật khẩu' },
    ] })
    const r = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', ephemeral: new EphemeralSecrets() }, { type: 'computer.call', callId: 'fkh', botId: 'b1', tool: 'fill_secret', args: { name: 'web/2fa-kh' } })
    expect(r.text).toBe('Đã điền bí mật web/2fa-kh: Mã khách hàng, Mật khẩu.')
    expect(acts(m)).toEqual([['e2', 'kh-0042'], ['e3', PASS]])
  })

  test('bước 2 có link "Gửi lại mã" đứng trước ô "Authentication code": điền đúng ô nhập', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_800_000_000_000 + 5_000)
    const want = (await totpCode(T, Date.now())).code
    const m = spyManager({ url: 'https://dang-nhap.vn/2fa', elements: [
      { ref: 'e1', role: 'link', name: 'Gửi lại mã' }, { ref: 'e2', role: 'button', name: 'Xác minh' }, { ref: 'e3', role: 'textbox', name: 'Authentication code' },
    ] })
    const r = await fill(m)
    expect(r.text).toBe('Đã điền bí mật web/2fa: Mã 2 lớp.')
    expect(acts(m)).toEqual([['e3', want]])
  })

  test('trang không có ô nào khớp: lỗi, không điền gì', async () => {
    const m = page(['Tìm kiếm'])
    const r = await fill(m)
    expect(r.ok).toBe(false)
    expect(r.text).toContain('[BAD_PARAMS]')
    expect(r.text).toContain('không tìm thấy ô nào')
    expect(acts(m)).toEqual([])
  })

  test('hold: giá trị nằm trong bộ che tới hết hạn, stamp đổi khi thêm và khi hết hạn', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000_000)
    const e = new EphemeralSecrets()
    const s0 = e.stamp()
    e.hold('s1', 'web/2fa', '123456', 60_000)
    const s1 = e.stamp()
    expect(s1).not.toBe(s0)
    expect(e.values('s1')).toEqual([{ name: 'web/2fa', value: '123456' }])
    expect(e.values('s2')).toEqual([])
    vi.setSystemTime(1_000_000 + 60_001)
    expect(e.stamp()).not.toBe(s1)
    expect(e.values('s1')).toEqual([])
  })
})

describe('request_secret có trường mã 2 lớp', () => {
  const setup = () => {
    const cards: Array<Record<string, any>> = []
    const ephemeral = new EphemeralSecrets()
    const r = new SecretRequests({ db, master, ephemeral, changed: () => {}, projector: { postCard: async (_s: unknown, _r: unknown, card: Record<string, any>) => { cards.push(card); return `m${cards.length}` }, updateCard: async () => {} } as never })
    return { cards, ephemeral, r }
  }
  const args = (name: string) => ({ name, kind: 'login', origins: ['https://dang-nhap.vn'], fields: [{ label: 'Mã 2 lớp', totp: true }], reason: 'đăng nhập' })

  test('thẻ mang totp: true; provide link otpauth thì lưu khoá base32', async () => {
    const KEY = fakeTotpKey()
    const { cards, r } = setup()
    const out = r.request('b1', 'run-2fa', args('web/2fa-moi'))
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    expect(cards[0].fields).toEqual([{ label: 'Mã 2 lớp', totp: true }])
    await r.provide({ cardId: cards[0].id, userId: 'u1', save: true, values: { fields: [{ label: 'Mã 2 lớp', value: `otpauth://totp/Web:an?secret=${KEY.toLowerCase()}&digits=8` }] } })
    expect((await out).kind).toBe('provided')
    const s = await db.transaction((tx) => useSecret(tx, master, { spaceId: 's1', botId: 'b1', name: 'web/2fa-moi' }))
    expect(s?.fields).toEqual([{ label: 'Mã 2 lớp', type: 'totp', value: KEY, totp: { algorithm: 'SHA1', digits: 8, period: 30 } }])
  })

  test('dùng tạm trong lượt cũng chuẩn hoá; hotp bị từ chối', async () => {
    const KEY = fakeTotpKey()
    const { cards, ephemeral, r } = setup()
    const out = r.request('b1', 'run-2fa-tam', args('web/2fa-tam'))
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    await expect(r.provide({ cardId: cards[0].id, userId: 'u1', save: false, values: { fields: [{ label: 'Mã 2 lớp', value: `otpauth://hotp/X?secret=${KEY}&counter=1` }] } }))
      .rejects.toThrow('Mã kiểu bộ đếm không dùng chung được với app của bạn')
    await r.provide({ cardId: cards[0].id, userId: 'u1', save: false, values: { fields: [{ label: 'Mã 2 lớp', value: KEY.toLowerCase() }] } })
    await out
    expect(ephemeral.get('run-2fa-tam', 'web/2fa-tam')?.fields).toEqual([{ label: 'Mã 2 lớp', type: 'totp', value: KEY, totp: { algorithm: 'SHA1', digits: 6, period: 30 } }])
  })
})

test('shell có secrets: shell.exec nhận env', async () => {
  const m = spyManager()
  const r = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', secretEnv: rt.secretEnv }, { type: 'computer.call', callId: 's1', botId: 'b1', tool: 'shell', args: { command: 'echo $API_KEY', secrets: ['api/env'] } })
  expect(r.ok).toBe(true)
  expect(m.calls.find((c) => c.method === 'shell.exec')?.params.env).toEqual({ API_KEY: ENV })
  const wrong = await handleBridgeCall({ manager: m as never, projector: rt.projector, db, master, scope: 'space:s1', secretEnv: rt.secretEnv }, { type: 'computer.call', callId: 's2', botId: 'b1', tool: 'shell', args: { command: 'echo', secrets: ['api/token'] } })
  expect(wrong.text).toContain('[BAD_PARAMS]')
})

test('shell có secrets chạy thật: output echo $X và base64 đều bị che', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r1', text: 'chạy env', mode: 'followup' })
  // Bot ở Không hỏi nhưng lệnh có bí mật vẫn phải qua thẻ.
  let answered = false
  const post = rt.projector.postCard.bind(rt.projector)
  const spy = vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => {
    const m = await post(b, r, card)
    if (card.kind === 'tool-approval' && card.tool === 'shell') { answered = true; void rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'once' }) }
    return m
  })
  for (let i = 0; i < 600; i++) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, 'r1'))
    if (r?.status === 'completed') break
    await new Promise((x) => setTimeout(x, 100))
  }
  spy.mockRestore()
  expect(answered).toBe(true)
  const tools = JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
  expect(tools).toContain('[bí mật: api/env]')
  expect(tools).not.toContain(ENV)
  expect(tools).not.toContain(Buffer.from(ENV).toString('base64').slice(0, 16))
}, 90_000)

test('duyệt: secret_request là write, tóm tắt có method, origin, path và tên bí mật; lượt nhiễm luôn hỏi', async () => {
  const args = { secret: 'api/token', url: 'https://api.vi-du.vn/v1/don?q=1', method: 'POST', body: TOKEN }
  expect(summarize('secret_request', args)).toBe('POST https://api.vi-du.vn/v1/don · bí mật api/token')
  expect(summarize('shell', { command: 'echo $X', secrets: ['a', 'b'] })).toBe('echo $X · bí mật a, b')
  const v = await decide({ mode: 'auto', spaceMin: 'auto', rules: [{ effect: 'allow', tool: 'secret_request', pattern: null }], tainted: true, tool: 'secret_request', args })
  expect(v.verdict).toBe('ask')
})
