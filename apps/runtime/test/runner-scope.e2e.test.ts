import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import type { RunnerHub } from '../src/hub.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, ws: WebSocket

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  for (const n of ['1', '2']) {
    await db.insert(schema.space).values({ id: `s${n}`, orgId: 'o1', name: `S${n}`, ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: `s${n}`, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, `s${n}`) })
    await db.insert(schema.bot).values({ id: `b${n}`, orgId: 'o1', spaceId: `s${n}`, ownerId: 'u1', name: `B${n}` })
    await db.insert(schema.thread).values({ id: `th${n}`, orgId: 'o1', spaceId: `s${n}`, botId: `b${n}`, userId: 'u1' })
  }
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rs-')), gatewayUrl: 'http://127.0.0.1:1', internalSecret: 'x' })
  // Lượt tạo sau khi runtime khởi động: kẻo bước dọn lúc khởi động đóng mất.
  for (const n of ['1', '2']) await db.insert(schema.run).values({ id: `r${n}`, orgId: 'o1', spaceId: `s${n}`, threadId: `th${n}`, botId: `b${n}`, userId: 'u1', status: 'running' })
  await db.insert(schema.runner).values({ scopeId: 'space:s2', orgId: 'o1', spaceId: 's2', state: 'running', tokenHash: createHash('sha256').update('tok').digest('hex') })
  const hub = (rt.supervisor as unknown as { o: { hub: RunnerHub } }).o.hub
  ws = new WebSocket(hub.url)
  await new Promise((r) => ws.once('open', r))
  ws.send(JSON.stringify({ type: 'hello', scopeId: 'space:s2', token: 'tok' }))
  await vi.waitFor(() => expect(hub.connected('space:s2')).toBe(true))
})
afterAll(async () => { ws?.close(); await rt?.close(); await end(); await t?.drop() })

test('runner của space này không gửi được tin mang bot, lượt hay chat của space khác', async () => {
  const got: Array<Record<string, unknown>> = []
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
  const usage = (botId: string, runId: string) => ({ type: 'usage', botId, runId, kind: 'turn', model: 'c1/m', usage: { inputTokens: 1, outputTokens: 1 } })
  for (const m of [
    { type: 'computer.call', callId: 'x1', botId: 'b1', runId: 'r1', tool: 'shell', args: { command: 'id' } },
    usage('b1', 'r1'),
    usage('b2', 'r1'),
    { type: 'rotated', botId: 'b1', segment: 7 },
    { type: 'rotated', botId: 'b2+th1', segment: 7 },
    { type: 'event.durable', botId: 'b2', runId: 'r1', eventType: 'turn/end', data: { reason: { kind: 'completed' } } },
    usage('b2', 'r2'), // tin hợp lệ gửi sau cùng: tới nơi nghĩa là các tin trước đã xử lý xong
  ]) ws.send(JSON.stringify(m))
  await vi.waitFor(async () => expect((await db.select().from(schema.usageRecord)).map((u) => u.runId)).toContain('r2'), { timeout: 5000 })
  await rt.projector.flushAll()
  await vi.waitFor(() => expect(got.find((m) => m.callId === 'x1')).toMatchObject({ ok: false, text: expect.stringContaining('[DENIED]') }))
  expect((await db.select().from(schema.usageRecord)).map((u) => [u.botId, u.runId])).toEqual([['b2', 'r2']])
  expect((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!.segment).not.toBe(7)
  expect((await db.select().from(schema.thread).where(eq(schema.thread.id, 'th1')))[0]!.segment).not.toBe(7)
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!.status).toBe('running')
})
