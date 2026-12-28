import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRoutine, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { Scheduler } from '../src/routines/scheduler.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'minh', name: 'Minh', email: 'm@x.vn' }, { id: 'lan', name: 'Lan', email: 'l@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 'kho', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await db.insert(schema.spaceMember).values({ spaceId: 'kho', userId: 'minh', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 'kho', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 'kho') })
  await db.insert(schema.bot).values({ id: 'b-kho', orgId: 'o1', spaceId: 'kho', ownerId: 'minh', name: 'Kho nhập' })
  await db.insert(schema.thread).values({ id: 'th-owner', orgId: 'o1', spaceId: 'kho', botId: 'b-kho' })
})
afterAll(async () => { await end(); await t?.drop() })

test('người đặt lịch đã rời space: bỏ lượt, ghi skipped, tắt lịch, không chạy ở thread chủ bot', async () => {
  const now = new Date('2026-11-07T01:00:00Z')
  const prompts: unknown[] = []
  const r = await db.transaction((tx) => createRoutine(tx, master, {
    spaceId: 'kho', botId: 'b-kho', name: 'Nhắc của Lan', instruction: 'Nhắc: kiểm hàng', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, createdBy: 'user:lan', now: new Date(now.getTime() - 86_400_000),
  }))
  await db.update(schema.routine).set({ nextRunAt: new Date(now.getTime() - 60_000) }).where(eq(schema.routine.id, r.id))
  const projector = new Projector(db, master, { flushMs: 10 })
  const scheduler = new Scheduler({ db, master, projector, supervisor: { prompt: async (p) => { prompts.push(p) } }, now: () => now })
  await scheduler.tick()
  const runs = await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, r.id))
  expect(runs.at(-1)).toMatchObject({ status: 'skipped', note: 'người đặt đã rời space' })
  expect((await db.select().from(schema.routine).where(eq(schema.routine.id, r.id)))[0]!.enabled).toBe(false)
  expect(await db.select().from(schema.run).where(eq(schema.run.threadId, 'th-owner'))).toHaveLength(0)
  expect(prompts).toHaveLength(0)
  expect(await db.select().from(schema.thread).where(and(eq(schema.thread.botId, 'b-kho'), eq(schema.thread.userId, 'lan')))).toHaveLength(0)
})

test('lịch của người đã rời được bật tay lại trong DB: runNow bị từ chối, fire như không có lịch; không có lượt nào ở thread chủ bot', async () => {
  const now = new Date('2026-11-07T01:00:00Z')
  const mk = async (name: string, trigger: unknown) => (await db.transaction((tx) => createRoutine(tx, master, {
    spaceId: 'kho', botId: 'b-kho', name, instruction: 'Nhắc: x', trigger, createdBy: 'user:lan', now }))).id
  const man = await mk('Chạy tay', { kind: 'schedule', every: 'day', at: '07:00' })
  const hook = await mk('Webhook', { kind: 'webhook' })
  await db.update(schema.routine).set({ enabled: true }).where(eq(schema.routine.id, hook))
  const prompts: unknown[] = []
  const scheduler = new Scheduler({ db, master, projector: new Projector(db, master, { flushMs: 10 }), supervisor: { prompt: async (p) => { prompts.push(p) } }, now: () => now })
  await expect(scheduler.runNow(man, 'user:minh')).rejects.toMatchObject({ code: 'PRECONDITION', message: 'Người đặt đã rời space; hãy bật lại sau khi thêm họ' })
  await expect(scheduler.fire(hook, 'webhook', 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, man))).toHaveLength(0)
  expect(await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, hook))).toHaveLength(0)
  expect(await db.select().from(schema.run).where(eq(schema.run.threadId, 'th-owner'))).toHaveLength(0)
  expect(prompts).toHaveLength(0)
})

test('người đặt đã rời: lượt bị bỏ ghi đúng trigger của lịch (nhắc một lần: reminder, theo dõi: watch), không luôn schedule', async () => {
  const now = new Date('2026-11-07T01:00:00Z')
  const past = new Date(now.getTime() - 3_600_000)
  const mk = async (name: string, trigger: unknown) => {
    const r = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 'kho', botId: 'b-kho', name, instruction: 'Nhắc: x', trigger, createdBy: 'user:lan', now: new Date(past.getTime() - 86_400_000) }))
    await db.update(schema.routine).set({ enabled: true, nextRunAt: past }).where(eq(schema.routine.id, r.id))
    return r.id
  }
  const once = await mk('Nhắc một lần của Lan', { kind: 'once', at: past.toISOString(), remind: true })
  const watch = await mk('Theo dõi của Lan', { kind: 'watch', source: 'file', target: 'a.txt', intervalMin: 5 })
  const scheduler = new Scheduler({ db, master, projector: new Projector(db, master, { flushMs: 10 }), supervisor: { prompt: async () => {} }, now: () => now })
  await scheduler.tick()
  const last = async (id: string) => (await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, id))).at(-1)
  expect(await last(once)).toMatchObject({ status: 'skipped', trigger: 'reminder' })
  expect(await last(watch)).toMatchObject({ status: 'skipped', trigger: 'watch' })
})
