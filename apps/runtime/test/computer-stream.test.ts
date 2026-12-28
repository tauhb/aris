import { mkdtempSync } from 'node:fs'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'

const master = randomBytes(32)
const SECRET = 'bi-mat'
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: SECRET,
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
})
afterAll(async () => { await rt?.close(); await end(); await t?.drop() })

const waitFor = async (ok: () => boolean, ms: number) => {
  const t0 = Date.now()
  while (!ok()) { if (Date.now() - t0 > ms) throw new Error('hết giờ'); await new Promise((r) => setTimeout(r, 50)) }
}

test('mở Terminal của máy qua runtime, gõ lệnh và thấy kết quả', async () => {
  const ws = new WebSocket(`${rt.internalWsUrl}/internal/computer-stream?botId=b1&kind=pty&cols=80&rows=24`, { headers: { 'x-aris-internal': SECRET } })
  let out = ''
  ws.on('message', (d, bin) => { if (bin) out += d.toString() })
  await once(ws, 'open')
  ws.send(Buffer.from('echo aris-$((6*7))\n'))
  await waitFor(() => out.includes('aris-42'), 20_000)
  ws.close()
}, 60_000)

test('sai secret nội bộ thì bị từ chối', async () => {
  const ws = new WebSocket(`${rt.internalWsUrl}/internal/computer-stream?botId=b1&kind=pty`, { headers: { 'x-aris-internal': 'sai' } })
  const [code] = await once(ws, 'close')
  expect(code).toBe(4401)
})

test('mở WS xem thì máy của bot đang dùng, đóng thì hết', async () => {
  const id = await rt.computers.forBot('b1')
  const ws = new WebSocket(`${rt.internalWsUrl}/internal/computer-stream?botId=b1&kind=pty&cols=80&rows=24`, { headers: { 'x-aris-internal': SECRET } })
  let got = false
  ws.on('message', () => { got = true })
  await once(ws, 'open')
  ws.send(Buffer.from('echo x\n'))
  await waitFor(() => got && rt.activity.busy(id, 'b1'), 20_000)
  expect(rt.activity.busy(id)).toBe(true)
  ws.close()
  await waitFor(() => !rt.activity.busy(id), 5000)
}, 60_000)
