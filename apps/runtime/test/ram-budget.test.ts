import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { Activity } from '../src/computers/activity.ts'
import type { ComputerHub } from '../src/computers/hub.ts'
import { ComputerManager } from '../src/computers/manager.ts'
import type { ComputerProvider } from '../src/computers/provider.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>

/** Hub giả: màn theo máy, lastActiveMs đặt tay. */
class FakeHub {
  on = new Set<string>()
  screens = new Map<string, Map<string, number>>()
  online(id: string) { return this.on.has(id) }
  async waitOnline() {}
  disconnect(id: string) { this.on.delete(id) }
  async call(id: string, method: string, p: { botId?: string }) {
    const m = this.screens.get(id) ?? new Map<string, number>(); this.screens.set(id, m)
    if (method === 'screen.list') return { screens: [...m].map(([botId, lastActiveMs]) => ({ botId, display: 1, lastActiveMs })) }
    if (method === 'screen.open') { m.set(p.botId!, 0); return { display: 1 } }
    if (method === 'screen.close') { m.delete(p.botId!); return {} }
    return {}
  }
}
class FakeProvider implements ComputerProvider {
  readonly name = 'process' as const
  mem = new Map<string, number>()
  failLower = false
  constructor(private hub: FakeHub) {}
  async start(s: { computerId: string }) { this.hub.on.add(s.computerId) }
  async stop(id: string) { this.hub.on.delete(id) }
  async destroy() {}
  async currentImageId() { return null }
  async running() { return [] }
  async setMemory(id: string, mb: number) {
    if (this.failLower && mb < (this.mem.get(id) ?? 0)) throw new Error('Memory nhỏ hơn mức đang dùng')
    this.mem.set(id, mb)
  }
}

let hub: FakeHub, provider: FakeProvider, activity: Activity, m: ComputerManager
const make = (totalMb: number) => {
  hub = new FakeHub(); provider = new FakeProvider(hub); activity = new Activity()
  m = new ComputerManager({ db, hub: hub as unknown as ComputerHub, provider, hubUrl: 'ws://x', activity, ram: { totalMb, waitMs: 150, minIdleMs: 60_000 } })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  for (const s of ['s1', 's2']) await db.insert(schema.space).values({ id: s, orgId: 'o1', name: s, ownerId: 'u1' })
  await db.insert(schema.bot).values([
    { id: 'a', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A' },
    { id: 'a2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A2' },
    { id: 'b', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'B' },
  ])
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.computer) })

test('mở màn thì nâng RAM máy và ghi màn', async () => {
  make(4096)
  await m.call('a', 'browser.snapshot', { botId: 'a' }, 1000)
  const id = await m.forBot('a')
  expect(provider.mem.get(id)).toBe(768)
  expect((await db.select().from(schema.computerScreen)).map((r) => r.botId)).toEqual(['a'])
})

test('hết RAM thì thu hồi màn rảnh lâu nhất của máy khác', async () => {
  make(1100)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const ida = await m.forBot('a')
  hub.screens.get(ida)!.set('a', 120_000); activity.now = () => Date.now() + 120_000
  await m.call('b', 'screen.capture', { botId: 'b' }, 1000)
  expect(hub.screens.get(ida)!.size).toBe(0)
  expect(provider.mem.get(ida)).toBe(256)
})

test('cùng máy: thu hồi màn rảnh của bot khác rồi mở màn mới', async () => {
  make(1100)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const id = await m.forBot('a')
  hub.screens.get(id)!.set('a', 120_000); activity.now = () => Date.now() + 120_000
  await m.call('a2', 'screen.open', { botId: 'a2' }, 1000)
  expect([...hub.screens.get(id)!.keys()]).toEqual(['a2'])
  expect(provider.mem.get(id)).toBe(768)
})

test('màn kia đang dùng thì báo CAPACITY', async () => {
  make(1100)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const ida = await m.forBot('a')
  hub.screens.get(ida)!.set('a', 120_000); activity.now = () => Date.now() + 120_000
  const done = activity.hold(ida, 'a', 'stream')
  await expect(m.call('b', 'screen.open', { botId: 'b' }, 1000)).rejects.toMatchObject({ code: 'CAPACITY' })
  done()
})

test('máy dừng thì nhả RAM', async () => {
  make(4096)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const id = await m.forBot('a')
  expect(m.ramUsed()).toBe(768)
  await m.stopMachine(id, 'admin')
  expect(m.ramUsed()).toBe(0)
})

test('đổi sang Private thì đóng màn của bot trên máy Team', async () => {
  make(4096)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const team = await m.forBot('a')
  await m.setKind('a', 'private')
  expect(hub.screens.get(team)!.size).toBe(0)
  expect(provider.mem.get(team)).toBe(256)
  expect(await m.forBot('a')).not.toBe(team)
  await m.setKind('a', 'team')
})

test('hạ RAM bị Docker từ chối thì giữ mức cũ trong ngân sách', async () => {
  make(4096)
  await m.call('a', 'screen.open', { botId: 'a' }, 1000)
  const id = await m.forBot('a')
  provider.failLower = true
  await m.closeScreen(id, 'a')
  expect(m.ramUsed()).toBe(768)
  expect((await db.select().from(schema.computer))[0]?.ramMb).toBe(768)
})
