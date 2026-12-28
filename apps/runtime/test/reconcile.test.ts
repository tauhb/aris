import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { Activity } from '../src/computers/activity.ts'
import type { ComputerHub } from '../src/computers/hub.ts'
import { ComputerManager } from '../src/computers/manager.ts'
import type { ComputerProvider } from '../src/computers/provider.ts'
import { DEFAULT_IDLE, Reaper } from '../src/computers/reaper.ts'
import { reconcile } from '../src/computers/reconcile.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>

class FakeHub {
  on = new Set<string>()
  online(id: string) { return this.on.has(id) }
  async waitOnline() {}
  disconnect(id: string) { this.on.delete(id) }
  async call(_id: string, method: string) { return method === 'screen.list' ? { screens: [] } : {} }
}
/** Provider giả: danh sách container cố định, ghi lại stop/destroy. */
class FakeProvider implements ComputerProvider {
  readonly name = 'docker' as const
  image = 'sha256:v1'
  live: Array<{ computerId: string; imageId: string | null }> = []
  stops: string[] = []
  destroys: string[] = []
  constructor(private hub: FakeHub) {}
  async start(s: { computerId: string }) { this.hub.on.add(s.computerId); this.live.push({ computerId: s.computerId, imageId: this.image }) }
  async stop(id: string) { this.stops.push(id); this.hub.on.delete(id); this.live = this.live.filter((c) => c.computerId !== id) }
  async destroy(id: string) { await this.stop(id); this.destroys.push(id) }
  async setMemory() {}
  async currentImageId() { return this.image }
  async running() { return this.live }
  prunes = 0
  async prune() { this.prunes++ }
}

let hub: FakeHub, provider: FakeProvider, activity: Activity, m: ComputerManager
const make = (leased: string[] = []) => {
  hub = new FakeHub(); provider = new FakeProvider(hub); activity = new Activity()
  m = new ComputerManager({ db, hub: hub as unknown as ComputerHub, provider, hubUrl: 'ws://x', activity, leased: async (id) => leased.includes(id) })
}
const row = async (id: string) => (await db.select().from(schema.computer).where(eq(schema.computer.id, id)))[0]!

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'a', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'A' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.computer); make() })

test('container mồ côi bị xoá, máy mất kết nối thành stopped/lost, máy lỗi thành stopped', async () => {
  const [lost] = await db.insert(schema.computer).values({ orgId: 'o1', spaceId: 's1', state: 'running' }).returning()
  provider.live = [{ computerId: 'mo-coi', imageId: null }, { computerId: lost!.id, imageId: null }]
  await reconcile({ db, provider, hub: hub as unknown as ComputerHub, graceMs: 10 })
  expect(provider.stops).toContain('mo-coi')
  expect(provider.stops).toContain(lost!.id)
  expect(provider.prunes).toBe(1)
  expect(await row(lost!.id)).toMatchObject({ state: 'stopped', stoppedReason: 'lost' })
  await db.update(schema.computer).set({ state: 'error' }).where(eq(schema.computer.id, lost!.id))
  await reconcile({ db, provider, hub: hub as unknown as ComputerHub, graceMs: 0 })
  expect((await row(lost!.id)).state).toBe('stopped')
})

test('máy đang online thì reconcile để yên', async () => {
  const id = await m.forBot('a')
  await reconcile({ db, provider, hub: hub as unknown as ComputerHub, graceMs: 0 })
  expect(provider.stops).toEqual([])
  expect((await row(id)).state).toBe('running')
})

test('start ghi image_id; image đổi thì máy rảnh bị stop với lý do update, máy bận thì không', async () => {
  const id = await m.forBot('a')
  expect((await row(id)).imageId).toBe('sha256:v1')
  const reaper = new Reaper({ db, master: Buffer.alloc(32), hub: hub as unknown as ComputerHub, manager: m, activity, provider, idle: DEFAULT_IDLE })
  provider.image = 'sha256:v2'
  const done = activity.hold(id, 'a', 'call')
  await reaper.sweep()
  expect(hub.online(id)).toBe(true)
  done()
  await reaper.sweep()
  expect(await row(id)).toMatchObject({ state: 'stopped', stoppedReason: 'update' })
  await m.forBot('a')
  expect((await row(id)).imageId).toBe('sha256:v2')
})

test('restart khi đang có lease thì DENIED; không lease thì dừng rồi chạy lại', async () => {
  const id = await m.forBot('a')
  make([id]); hub.on.add(id)
  await expect(m.restart(id)).rejects.toMatchObject({ code: 'DENIED' })
  make(); hub.on.add(id)
  await m.restart(id)
  expect(provider.stops).toEqual([id])
  expect(hub.online(id)).toBe(true)
  expect((await row(id)).state).toBe('running')
})

test('reset gọi destroy, xoá màn và image_id', async () => {
  const id = await m.forBot('a')
  await db.insert(schema.computerScreen).values({ orgId: 'o1', computerId: id, botId: 'a', display: 1 })
  await m.reset(id)
  expect(provider.destroys).toEqual([id])
  expect(await row(id)).toMatchObject({ state: 'stopped', stoppedReason: 'reset', imageId: null })
  expect(await db.select().from(schema.computerScreen)).toEqual([])
})

test('máy sandbox rớt rồi nối lại (kể cả sau khi runtime khởi động lại): DB về running', async () => {
  const id = await m.forBot('a')
  await m.markOffline(id)
  expect(await row(id)).toMatchObject({ state: 'stopped', stoppedReason: 'lost', ramMb: null })
  make(); hub.on.add(id)
  await m.markOnline(id)
  const r = await row(id)
  expect(r).toMatchObject({ state: 'running', stoppedReason: null })
  expect(r.ramMb).toBeGreaterThan(0)
})

test('máy sandbox nối lại không đè trạng thái máy đang tắt có chủ ý hoặc đang khởi động', async () => {
  const id = await m.forBot('a')
  await db.update(schema.computer).set({ state: 'stopped', stoppedReason: 'admin' }).where(eq(schema.computer.id, id))
  await m.markOnline(id)
  expect(await row(id)).toMatchObject({ state: 'stopped', stoppedReason: 'admin' })
  await db.update(schema.computer).set({ state: 'starting', stoppedReason: null }).where(eq(schema.computer.id, id))
  await m.markOnline(id)
  expect((await row(id)).state).toBe('starting')
})

test('máy sandbox nối lại: bộ đếm RAM tính lại theo số màn đang mở', async () => {
  const id = await m.forBot('a')
  await db.insert(schema.computerScreen).values({ orgId: 'o1', computerId: id, botId: 'a', display: 1 })
  await m.markOffline(id)
  hub = new FakeHub(); provider = new FakeProvider(hub); activity = new Activity()
  m = new ComputerManager({ db, hub: hub as unknown as ComputerHub, provider, hubUrl: 'ws://x', activity, leased: async () => false, ram: { totalMb: 4096, waitMs: 10, minIdleMs: 0 } })
  hub.on.add(id)
  expect(m.ramUsed()).toBe(0)
  await m.markOnline(id)
  expect(m.ramUsed()).toBe(768)
  expect((await row(id)).ramMb).toBe(768)
  await db.delete(schema.computerScreen)
})

test('máy bị tắt có chủ ý thì nối lại cũng không tính RAM', async () => {
  const id = await m.forBot('a')
  await db.update(schema.computer).set({ state: 'stopped', stoppedReason: 'admin' }).where(eq(schema.computer.id, id))
  m = new ComputerManager({ db, hub: hub as unknown as ComputerHub, provider, hubUrl: 'ws://x', activity, leased: async () => false, ram: { totalMb: 4096, waitMs: 10, minIdleMs: 0 } })
  await m.markOnline(id)
  expect(m.ramUsed()).toBe(0)
})

test('stack tắt êm rồi container không nối lại: reconcile dừng container', async () => {
  const [c] = await db.insert(schema.computer).values({ orgId: 'o1', spaceId: 's1', state: 'stopped', stoppedReason: 'lost' }).returning()
  provider.live = [{ computerId: c!.id, imageId: null }]
  await reconcile({ db, provider, hub: hub as unknown as ComputerHub, graceMs: 10 })
  expect(provider.stops).toContain(c!.id)
})

test('container được bật lại trong lúc chờ thì reconcile không tắt nhầm', async () => {
  const [c] = await db.insert(schema.computer).values({ orgId: 'o1', spaceId: 's1', state: 'stopped', stoppedReason: 'lost' }).returning()
  provider.live = [{ computerId: c!.id, imageId: null }]
  const p = reconcile({ db, provider, hub: hub as unknown as ComputerHub, graceMs: 150 })
  // Chờ reconcile đọc xong danh sách máy rồi mới bật lại, đúng thứ tự thật.
  await new Promise((r) => setTimeout(r, 60))
  await db.update(schema.computer).set({ state: 'starting', stoppedReason: null }).where(eq(schema.computer.id, c!.id))
  await p
  expect(provider.stops).not.toContain(c!.id)
})
