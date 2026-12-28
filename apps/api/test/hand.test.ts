import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, aCookie: string, spaceId: string, orgId: string, userId: string
beforeAll(async () => {
  api = await startTestApi()
  aCookie = await api.signUp('a@anphat.vn', 'Minh Anh')
  a = rpcClient(api, aCookie)
  const me = await a.me.get()
  orgId = me.org.id; userId = me.user.id
  spaceId = (await a.bots.list({}))[0].spaceId
})
afterAll(async () => { await api?.close() })

const pair = (code: string) => api.request('/api/hand/pair', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code, name: 'Mac thử', os: 'darwin', arch: 'arm64', hostname: 'mac.local' }),
})

test('pairStart: space chưa bật thiết bị thì FORBIDDEN, bật lên thì trả mã đúng định dạng', async () => {
  await expect(a.computer.pairStart({ spaceId, target: 'device' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await api.deps.systemDb.insert(schema.spaceComputerPolicy).values({ spaceId, orgId, allowDevice: true })
  const r = await a.computer.pairStart({ spaceId, target: 'device' })
  expect(r.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
  expect(r.command).toBe(`aris-hand pair http://localhost:3100 ${r.code}`)
  expect(r.expiresAt.getTime() - Date.now()).toBeGreaterThan(9 * 60_000)
  const [row] = await api.deps.systemDb.select().from(schema.computerPairCode).where(eq(schema.computerPairCode.userId, userId))
  expect(row.codeHash).not.toContain(r.code.replace('-', ''))
})

test('/api/hand/pair: mã đúng cho máy và token; dùng lại hoặc quá hạn thì 400', async () => {
  const { code } = await a.computer.pairStart({ spaceId, target: 'device' })
  const res = await pair(code)
  expect(res.status).toBe(200)
  const j = await res.json() as { machineId: string; token: string; hubUrl: string; target: string; spaceName: string }
  expect(j).toMatchObject({ target: 'device', hubUrl: 'ws://localhost:3100/hand' })
  expect(j.token.length).toBeGreaterThanOrEqual(40)
  const sys = api.deps.systemDb
  const [c] = await sys.select().from(schema.computer).where(eq(schema.computer.id, j.machineId))
  expect(c).toMatchObject({ provider: 'external', target: 'device', kind: 'private', spaceId })
  expect(c.tokenHash).toBe(createHash('sha256').update(j.token).digest('hex'))
  const [d] = await sys.select().from(schema.computerDevice).where(eq(schema.computerDevice.computerId, j.machineId))
  expect(d).toMatchObject({ ownerUserId: userId, name: 'Mac thử', os: 'darwin', arch: 'arm64', hostname: 'mac.local' })

  const again = await pair(code)
  expect(again.status).toBe(400)
  expect(await again.json()).toEqual({ error: 'MÃ_KHÔNG_ĐÚNG' })

  const old = 'QWER-TY23'
  await sys.insert(schema.computerPairCode).values({ orgId, spaceId, userId, target: 'device', codeHash: createHash('sha256').update('QWERTY23').digest('hex'), expiresAt: new Date(Date.now() - 1000) })
  expect((await pair(old)).status).toBe(400)
})

test('mỗi người tối đa 3 mã còn hạn', async () => {
  await api.deps.systemDb.delete(schema.computerPairCode).where(eq(schema.computerPairCode.userId, userId))
  for (let i = 0; i < 3; i++) await a.computer.pairStart({ spaceId, target: 'device' })
  await expect(a.computer.pairStart({ spaceId, target: 'device' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
})

test('thành viên thường gọi pairStart với remote thì FORBIDDEN', async () => {
  await api.deps.systemDb.update(schema.spaceComputerPolicy).set({ allowRemote: true }).where(eq(schema.spaceComputerPolicy.spaceId, spaceId))
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  const c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  const cId = (await c.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' }).onConflictDoNothing()
  await expect(c.computer.pairStart({ spaceId, target: 'remote' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await c.computer.pairStart({ spaceId, target: 'device' })).code).toMatch(/-/)
})

test('tải bản build: công khai, không cần đăng nhập; chưa có bản build hoặc sai nền tảng thì 404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aris-dist-'))
  process.env.ARIS_HAND_DIST = dir
  expect((await api.request('/api/hand/download/darwin/arm64')).status).toBe(404)
  writeFileSync(join(dir, 'aris-hand-darwin-arm64'), 'bin')
  const r = await api.request('/api/hand/download/darwin/arm64')
  expect(r.status).toBe(200)
  expect(await r.text()).toBe('bin')
  expect((await api.request('/api/hand/download/windows/x86')).status).toBe(404)
  expect((await api.request('/api/hand/download/..%2F..%2Fetc/passwd')).status).toBe(404)
})

test('sai 11 lần từ một IP thì 429', async () => {
  let last = 0
  for (let i = 0; i < 11; i++) last = (await pair('ZZZZ-ZZZZ')).status
  expect(last).toBe(429)
})

test('sau proxy: đổi phần tử trái của X-Forwarded-For không né được giới hạn (lấy phần tử phải nhất)', async () => {
  process.env.ARIS_TRUST_PROXY = '1'
  try {
    let last = 0
    for (let i = 0; i < 11; i++) {
      last = (await api.request('/api/hand/pair', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i}, 203.0.113.7` },
        body: JSON.stringify({ code: 'ZZZZ-ZZZZ' }),
      })).status
    }
    expect(last).toBe(429)
  } finally { delete process.env.ARIS_TRUST_PROXY }
})
