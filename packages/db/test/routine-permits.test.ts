import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import {
  addRoutinePermit, createDb, createRoutine, findRoutinePermit, listRoutinePermits, newWrappedSpaceKey, permitKeyHash, reapproveRoutinePermits,
  removeRoutinePermit, routineOfRun, runMigrations, schema, updateRoutine, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, routineId = ''
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'u1', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await db.insert(schema.thread).values({ id: 'th', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  routineId = (await createRoutine(db as never, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Sáng', trigger: { kind: 'schedule', every: 'day', at: '08:00' } as never, instruction: 'gửi báo cáo', timezone: 'Asia/Ho_Chi_Minh', createdBy: 'u1' } as never) as { id: string }).id
})
afterAll(async () => { await end(); await t?.drop() })

const hash = (key: string, id = routineId) => db.transaction((tx) => permitKeyHash(tx as never, master, { spaceId: 's1', routineId: id, key }))
const epochNow = async () => (await db.select().from(schema.routine).where(eq(schema.routine.id, routineId)))[0]!.permitEpoch
const add = async (key: string) => { const permitKey = await hash(key), epoch = await epochNow(); return db.transaction((tx) => addRoutinePermit(tx as never, master, { routineId, tool: 'shell', permitKey, label: key, createdBy: 'u1', epoch })) }
const list = () => db.transaction((tx) => listRoutinePermits(tx as never, master, routineId))

test('khoá khác nhau giữa hai routine; thêm song song vẫn không quá 20; gỡ được', async () => {
  expect(await hash('k')).not.toBe(await hash('k', 'khác'))
  const out = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => add(`k${i}`)))
  expect(out.filter((x) => x.status === 'fulfilled')).toHaveLength(20)
  expect(out.find((x) => x.status === 'rejected')).toMatchObject({ reason: { code: 'LIMIT' } })
  const rows = await list()
  expect(rows[0]!.label).toMatch(/^k\d+$/)
  expect(await db.transaction((tx) => removeRoutinePermit(tx as never, rows[0]!.id))).toBe(true)
  expect(await list()).toHaveLength(19)
})

test('đổi chỉ dẫn thì ngưng; duyệt lại phải đúng epoch; lượt mang epoch cũ không khớp', async () => {
  const [old] = await db.select().from(schema.routine).where(eq(schema.routine.id, routineId))
  const [run] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th', botId: 'b1', userId: 'u1', trigger: 'routine' }).returning()
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId, runId: run!.id, scheduledFor: new Date(), trigger: 'manual', permitEpoch: old!.permitEpoch } as never)
  const of = () => db.transaction((tx) => routineOfRun(tx as never, run!.id))
  expect(await of()).toMatchObject({ routineId, botId: 'b1', live: true, epochMatches: true })
  const [row] = await list()
  const key = (await db.select().from(schema.routinePermit).where(eq(schema.routinePermit.id, row!.id)))[0]!.permitKey
  const find = () => db.transaction((tx) => findRoutinePermit(tx as never, { routineId, permitKey: key }))
  expect(await find()).not.toBeNull()
  await db.transaction((tx) => updateRoutine(tx as never, master, routineId, { instruction: 'gửi khác' } as never))
  expect(await find()).toBeNull()
  expect((await of())!.epochMatches).toBe(false)
  const redo = (epoch: number) => db.transaction((tx) => reapproveRoutinePermits(tx as never, { routineId, epoch, ids: [row!.id], userId: 'u1' }))
  await expect(redo(old!.permitEpoch)).rejects.toMatchObject({ code: 'ROUTINE_CHANGED' })
  expect(await redo(old!.permitEpoch + 1)).toBe(1)
  expect(await find()).not.toBeNull()
})

test('epoch đọc trước khi đổi chỉ dẫn: thêm quyền bị từ chối', async () => {
  const stale = await epochNow()
  await db.update(schema.routine).set({ permitEpoch: stale + 1 }).where(eq(schema.routine.id, routineId))
  const permitKey = await hash('cũ')
  await expect(db.transaction((tx) => addRoutinePermit(tx as never, master, { routineId, tool: 'shell', permitKey, label: 'cũ', createdBy: 'u1', epoch: stale }))).rejects.toMatchObject({ code: 'ROUTINE_CHANGED' })
})
