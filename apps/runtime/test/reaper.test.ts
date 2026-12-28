import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'

const master = randomBytes(32)
const botA = 'b1'
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, computerId: string

const hasXvnc = (() => { try { execFileSync('sh', ['-c', 'command -v Xvnc'], { stdio: 'ignore' }); return true } catch { return false } })()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (ok: () => Promise<boolean>, ms: number) => {
  const t0 = Date.now()
  while (!(await ok())) { if (Date.now() - t0 > ms) throw new Error('hết giờ'); await sleep(50) }
}
const stateOf = async (id: string) => (await db.select({ s: schema.computer.state }).from(schema.computer).where(eq(schema.computer.id, id)))[0]?.s

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: botA, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'x',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin(), idle: { screenMs: 300, machineMs: 800, sweepMs: 50 } },
  })
  computerId = await rt.computers.forBot(botA)
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop() })

test.skipIf(!hasXvnc)('màn rảnh bị đóng', async () => {
  await rt.computers.call(botA, 'screen.open', { botId: botA }, 30_000)
  await waitFor(async () => (await rt.computers.call<{ screens: unknown[] }>(botA, 'screen.list', {}, 5000)).screens.length === 0, 3000)
})

test('máy rảnh bị stop, lần gọi sau tự thức', async () => {
  await rt.computers.call(botA, 'shell.exec', { command: 'true' }, 30_000)
  await waitFor(async () => (await stateOf(computerId)) === 'stopped', 3000)
  expect(rt.computerHub.online(computerId)).toBe(false)
  const r = await rt.computers.call<{ exitCode: number }>(botA, 'shell.exec', { command: 'true' }, 30_000)
  expect(r.exitCode).toBe(0); expect(await stateOf(computerId)).toBe('running')
})

test('đang có người xem thì không stop máy', async () => {
  const done = rt.activity.hold(computerId, botA, 'stream')
  await sleep(1500); expect(await stateOf(computerId)).toBe('running'); expect(rt.computerHub.online(computerId)).toBe(true); done()
})

test('lệnh dài đang chạy thì không stop máy', async () => {
  const p = rt.computers.call(botA, 'shell.exec', { command: 'sleep 2' }, 10_000)
  await sleep(1200); expect(rt.computerHub.online(computerId)).toBe(true); await p
})

const post = (path: string, body: unknown) => fetch(`${rt.internalUrl}/internal/computer${path}`, { method: 'POST', headers: { 'x-aris-internal': 'x', 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('overview trả máy của space; reset xoá home', async () => {
  await rt.computers.call(botA, 'fs.write', { path: 'cu.txt', content: 'x' }, 30_000)
  const ov = await (await fetch(`${rt.internalUrl}/internal/computer/overview?spaceId=s1`, { headers: { 'x-aris-internal': 'x' } })).json() as Array<{ id: string; kind: string; state: string }>
  expect(ov).toMatchObject([{ id: computerId, kind: 'team', state: 'running' }])
  const ov2 = await (await post('/overview', { spaceId: 's1' })).json() as { machines: unknown[]; ram: { totalMb: number } }
  expect(ov2.machines).toMatchObject([{ id: computerId, state: 'running' }])
  expect(typeof ov2.ram.totalMb).toBe('number')
  expect((await post('/reset', { computerId })).status).toBe(200)
  expect(await stateOf(computerId)).toBe('stopped')
  const r = await rt.computers.call<{ entries: Array<{ path: string }> }>(botA, 'fs.list', { path: '.', depth: 1 }, 30_000)
  expect(r.entries.map((e) => e.path)).not.toContain('cu.txt')
})

test('restart chạy lại máy', async () => {
  await rt.computers.forBot(botA)
  expect((await post('/restart', { computerId })).status).toBe(200)
  expect(await stateOf(computerId)).toBe('running')
  expect((await db.select().from(schema.computer))[0]?.stoppedReason).toBeNull()
})

test('overview giữ thứ tự máy theo lúc tạo, không nhảy chỗ khi máy đổi trạng thái', async () => {
  // Kiểm thật 2D: thẻ máy đổi chỗ sau mỗi lần làm mới nên bấm "Đặt lại…" dễ trúng nhầm máy.
  await db.insert(schema.bot).values([{ id: 'b-cu', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Cũ' }, { id: 'b-moi', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Mới' }])
  await db.insert(schema.computer).values([
    { id: 'm-cu', orgId: 'o1', spaceId: 's1', kind: 'private', botId: 'b-cu', createdAt: new Date('2020-01-01') },
    { id: 'm-moi', orgId: 'o1', spaceId: 's1', kind: 'private', botId: 'b-moi', createdAt: new Date('2030-01-01') },
  ])
  await db.update(schema.computer).set({ state: 'stopped', stoppedReason: 'idle' }).where(eq(schema.computer.id, 'm-cu'))
  const ov = await (await fetch(`${rt.internalUrl}/internal/computer/overview?spaceId=s1`, { headers: { 'x-aris-internal': 'x' } })).json() as Array<{ id: string }>
  expect(ov.map((m) => m.id)).toEqual(['m-cu', computerId, 'm-moi'])
  await db.delete(schema.bot).where(eq(schema.bot.id, 'b-cu'))
  await db.delete(schema.bot).where(eq(schema.bot.id, 'b-moi'))
})
