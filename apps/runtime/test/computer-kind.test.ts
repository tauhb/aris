import { mkdtempSync, rmSync } from 'node:fs'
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
const botA = 'ka', botB = 'kb'
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, dataDir: string

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([{ id: botA, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A' }, { id: botB, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B' }])
  dataDir = mkdtempSync(join(tmpdir(), 'aris-rt-'))
  rt = await startRuntime({
    db, master, dataDir, gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'x',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop(); if (dataDir) rmSync(dataDir, { recursive: true, force: true }) })

test('hai bot Team dùng chung một máy và chạy cùng lúc', async () => {
  const [a, b] = await Promise.all([rt.computers.forBot(botA), rt.computers.forBot(botB)]); expect(a).toBe(b)
  const [ra, rb] = await Promise.all([
    rt.computers.call<{ stdout: string }>(botA, 'shell.exec', { command: 'sleep 0.5; echo A' }, 10_000),
    rt.computers.call<{ stdout: string }>(botB, 'shell.exec', { command: 'sleep 0.5; echo B' }, 10_000)])
  expect([ra.stdout, rb.stdout]).toEqual(['A\n', 'B\n'])
})

test('bot Private có máy riêng, đổi về Team thì dùng máy Team', async () => {
  const team = await rt.computers.forBot(botA)
  expect(await rt.computers.setKind(botB, 'private')).toEqual({ from: 'team', to: 'private' })
  const p = await rt.computers.forBot(botB)
  expect(p).not.toBe(team)
  const [row] = await db.select().from(schema.computer).where(eq(schema.computer.id, p))
  expect(row).toMatchObject({ kind: 'private', botId: botB })
  expect(await rt.computers.computerIdOf(botB)).toBe(p)
  await rt.computers.setKind(botB, 'team'); expect(await rt.computers.forBot(botB)).toBe(team)
  await rt.computers.setKind(botB, 'private'); expect(await rt.computers.forBot(botB)).toBe(p)
})

test('lý do dừng ghi vào DB', async () => {
  const id = await rt.computers.forBot(botA)
  await rt.computers.stopMachine(id, 'admin')
  const [row] = await db.select().from(schema.computer).where(eq(schema.computer.id, id))
  expect(row).toMatchObject({ state: 'stopped', stoppedReason: 'admin', ramMb: null })
  await rt.computers.forBot(botA)
  const [up] = await db.select().from(schema.computer).where(eq(schema.computer.id, id))
  expect(up).toMatchObject({ state: 'running', stoppedReason: null, ramMb: 256 })
})
