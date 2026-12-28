import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listComputerEvents, newWrappedSpaceKey, recordComputerEvent, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.computer).values({ id: 'c1', orgId: 'o1', spaceId: 's1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('ghi và đọc thao tác của bot; dữ liệu mã hoá; người ngoài space không đọc được', async () => {
  const a = await sys.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId: 'b1', kind: 'act', data: { tool: 'browser_act', ref: 'e3' } }))
  const b = await sys.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId: 'b1', kind: 'observe', data: { tool: 'computer_observe' } }))
  expect([a.seq, b.seq]).toEqual([1, 2])
  const [row] = await sys.select().from(schema.computerEvent).where(eq(schema.computerEvent.id, a.id))
  expect(row.data).not.toContain('browser_act')
  const list = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => listComputerEvents(tx, master, { botId: 'b1' }))
  expect(list.map((e) => e.data)).toEqual([{ tool: 'browser_act', ref: 'e3' }, { tool: 'computer_observe' }])
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => listComputerEvents(tx, master, { botId: 'b1' }))).toEqual([])
})

test('lọc thao tác theo loại', async () => {
  await sys.transaction((tx) => recordComputerEvent(tx, master, { computerId: 'c1', botId: 'b1', kind: 'teach.step', data: { kind: 'click' } }))
  const list = await sys.transaction((tx) => listComputerEvents(tx, master, { botId: 'b1', kinds: ['teach.step', 'teach.note'] }))
  expect(list.map((e) => e.kind)).toEqual(['teach.step'])
})
