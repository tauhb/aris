// GĐ 1 §7: máy do Aris cấp mất kết nối quá 2 phút thì báo chủ bot một lần, nối lại thì tự đóng. Máy cá nhân không bao giờ báo.
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import type { ComputerHub } from '../src/computers/hub.ts'
import { LOST_NOTIFY_MS, sweepLostComputers } from '../src/computers/lost-notify.ts'
import { ComputerManager } from '../src/computers/manager.ts'
import type { ComputerProvider } from '../src/computers/provider.ts'
import { reconcile } from '../src/computers/reconcile.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>, m: ComputerManager
const hub = { online: () => false, disconnect() {}, async waitOnline() {}, async call() { return { screens: [] } } } as unknown as ComputerHub
const provider = { name: 'docker', async running() { return [] }, async stop() {} } as unknown as ComputerProvider
const make = () => new ComputerManager({ db, hub, provider, hubUrl: 'ws://x' })
const notes = () => db.select().from(schema.notification)
const machine = async (values: Partial<typeof schema.computer.$inferInsert> = {}) =>
  (await db.insert(schema.computer).values({ orgId: 'o1', spaceId: 's1', kind: 'private', botId: 'b1', state: 'running', ...values }).returning())[0]!.id
const lostAt = async (id: string) => (await db.select().from(schema.computer).where(eq(schema.computer.id, id)))[0]!.lostAt!
const later = (from: Date, ms: number) => new Date(from.getTime() + ms)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Lan' })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.computer); await db.delete(schema.notification); m = make() })

test('mất 1 phút chưa báo, đủ 2 phút báo chủ bot đúng một lần', async () => {
  const id = await machine()
  await m.markOffline(id)
  const at = await lostAt(id)
  await sweepLostComputers(db, later(at, 60_000))
  expect(await notes()).toEqual([])
  await sweepLostComputers(db, later(at, LOST_NOTIFY_MS))
  await sweepLostComputers(db, later(at, LOST_NOTIFY_MS + 60_000))
  expect(await notes()).toMatchObject([{ userId: 'u2', type: 'computer.lost', title: 'Máy của bot Lan mất kết nối', body: 'Kho', link: '/app/b1', dedupeKey: `computer:${id}:lost`, resolvedAt: null }])
})

test('nối lại thì thông báo đóng; mất lần nữa thì báo lại', async () => {
  const id = await machine()
  await m.markOffline(id)
  await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
  await m.markOnline(id)
  await sweepLostComputers(db, new Date())
  expect((await notes())[0]!.resolvedAt).not.toBeNull()
  await m.markOffline(id)
  await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
  expect(await notes()).toMatchObject([{ resolvedAt: null, readAt: null }])
})

test('máy dùng chung của space: báo chủ space', async () => {
  const id = await machine({ kind: 'team', botId: null })
  await m.markOffline(id)
  await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
  expect(await notes()).toMatchObject([{ userId: 'u1', title: 'Máy chung của Kho mất kết nối' }])
})

test.each(['device', 'remote'])('máy ngoài (%s) không bao giờ báo', async (target) => {
  const id = await machine({ target, provider: 'external', botId: null, kind: 'team' })
  await m.markOffline(id)
  await sweepLostComputers(db, later(new Date(), 3_600_000))
  expect(await notes()).toEqual([])
})

test('restart runtime giữa chừng không báo lặp, và giữ mốc mất kết nối', async () => {
  const id = await machine()
  await m.markOffline(id)
  const at = await lostAt(id)
  await reconcile({ db, provider, hub, graceMs: 0 })
  expect(await lostAt(id)).toEqual(at)
  await sweepLostComputers(db, later(at, LOST_NOTIFY_MS))
  await reconcile({ db, provider, hub, graceMs: 0 })
  await sweepLostComputers(db, later(at, 10 * LOST_NOTIFY_MS))
  expect(await notes()).toHaveLength(1)
})

test('runtime chết đột ngột (cả host khởi động lại): máy reconcile tự dừng không phải máy hỏng, không báo ai', async () => {
  const id = await machine({ lostAt: new Date(0) })
  await reconcile({ db, provider, hub, graceMs: 0 })
  await sweepLostComputers(db, later(new Date(), 3_600_000))
  expect(await notes()).toEqual([])
  expect((await db.select().from(schema.computer).where(eq(schema.computer.id, id)))[0]).toMatchObject({ state: 'stopped', stoppedReason: 'lost', lostAt: null })
})

test('máy đã mất, bot gọi mà bật lại không được: thông báo vẫn mở, kể cả sau khi runtime khởi động lại giữa lúc đang bật', async () => {
  const id = await machine()
  await m.markOffline(id)
  const at = await lostAt(id)
  await sweepLostComputers(db, later(at, LOST_NOTIFY_MS))
  for (const state of ['starting', 'error']) {
    await db.update(schema.computer).set({ state }).where(eq(schema.computer.id, id))
    await sweepLostComputers(db, later(at, 2 * LOST_NOTIFY_MS))
    expect(await notes(), state).toMatchObject([{ resolvedAt: null }])
  }
  await db.update(schema.computer).set({ state: 'starting' }).where(eq(schema.computer.id, id))
  await reconcile({ db, provider, hub, graceMs: 0 })
  await sweepLostComputers(db, later(at, 3 * LOST_NOTIFY_MS))
  expect(await notes()).toMatchObject([{ resolvedAt: null }])
})

test('bot lưu trữ khi thông báo đang mở: thông báo đóng', async () => {
  const id = await machine()
  await m.markOffline(id)
  await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
  await db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
  try {
    await sweepLostComputers(db, later(await lostAt(id), 2 * LOST_NOTIFY_MS))
    expect((await notes())[0]!.resolvedAt).not.toBeNull()
  } finally { await db.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b1')) }
})

test('bot đổi chủ khi thông báo đang mở: đóng của chủ cũ, báo chủ mới', async () => {
  const id = await machine()
  await m.markOffline(id)
  await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
  await db.update(schema.bot).set({ ownerId: 'u1' }).where(eq(schema.bot.id, 'b1'))
  try {
    await sweepLostComputers(db, later(await lostAt(id), 2 * LOST_NOTIFY_MS))
    const of = new Map((await notes()).map((x) => [x.userId, x.resolvedAt]))
    expect(of.get('u2')).toBeInstanceOf(Date)
    expect(of.get('u1')).toBeNull()
  } finally { await db.update(schema.bot).set({ ownerId: 'u2' }).where(eq(schema.bot.id, 'b1')) }
})

test('một máy báo lỗi không chặn máy sau', async () => {
  const bad = await machine(), ok = await machine({ kind: 'team', botId: null })
  await m.markOffline(bad); await m.markOffline(ok)
  // Thông báo cho đúng máy này bị DB từ chối.
  await db.execute(sql.raw(`alter table notification add constraint test_bad_chk check (dedupe_key <> 'computer:${bad}:lost')`))
  try {
    await sweepLostComputers(db, later(await lostAt(ok), LOST_NOTIFY_MS))
    expect(await notes()).toMatchObject([{ userId: 'u1', dedupeKey: `computer:${ok}:lost` }])
  } finally { await db.execute(sql.raw('alter table notification drop constraint test_bad_chk')) }
})

test('runtime đang tắt êm: máy rớt theo không tính là mất kết nối', async () => {
  const id = await machine()
  m.shuttingDown()
  await m.markOffline(id)
  await sweepLostComputers(db, later(new Date(), 3_600_000))
  expect(await notes()).toEqual([])
})

test('bot đã xoá hay lưu trữ thì không báo', async () => {
  const id = await machine()
  await m.markOffline(id)
  await db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
  try {
    await sweepLostComputers(db, later(await lostAt(id), LOST_NOTIFY_MS))
    expect(await notes()).toEqual([])
  } finally { await db.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b1')) }
})
