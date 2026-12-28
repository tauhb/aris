import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendEvent, appendMessage, createDb, listEvents, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const T = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('appendEvent cấp seq riêng, mã hoá payload, gửi NOTIFY khi commit', async () => {
  const listener = new pg.Client({ connectionString: t.ownerUrl }); await listener.connect()
  await listener.query('LISTEN aris_events')
  const got: string[] = []
  listener.on('notification', (n) => got.push(n.payload ?? ''))
  const msg = await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Xin chào' }] }))
  const e1 = await sys.transaction((tx) => appendEvent(tx, master, { threadId: 'th1', event: { type: 'thread.message.created', message: msg } }))
  const e2 = await sys.transaction((tx) => appendEvent(tx, master, { threadId: 'th1', runId: 'r1', event: { type: 'thread.progress', runId: 'r1', delta: 'Dạ' } }))
  expect([e1.seq, e2.seq]).toEqual([1, 2])
  await new Promise((r) => setTimeout(r, 200))
  expect(got).toEqual(['th1', 'th1'])
  const { rows } = await listener.query(`select payload from event order by seq`)
  expect(rows[0].payload.startsWith('v1.')).toBe(true)
  await listener.end()
})

test('listEvents qua tenant giải mã đúng, lọc theo afterSeq, phục hồi Date', async () => {
  const all = await withTenant(app, T, (tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0 }))
  expect(all.map((e) => e.event.type)).toEqual(['thread.message.created', 'thread.progress'])
  const first = all[0].event
  expect(first.type === 'thread.message.created' && first.message.createdAt instanceof Date).toBe(true)
  const after = await withTenant(app, T, (tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 1 }))
  expect(after.map((e) => e.seq)).toEqual([2])
})

test('runner không đọc được qua appDb (bảng chỉ dành cho hệ thống)', async () => {
  await sys.insert(schema.runner).values({ scopeId: 'space:s1', orgId: 'o1', spaceId: 's1', tokenHash: 'x', state: 'starting' })
  expect(await withTenant(app, T, (tx) => tx.select().from(schema.runner))).toEqual([])
})
