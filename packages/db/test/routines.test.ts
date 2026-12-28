import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addRoutineRun, archiveRoutine, createDb, createRoutine, getRoutine, listRoutineRuns, listRoutines, newWrappedSpaceKey, openRunPayload, ROUTINE_LIMITS,
  RoutineError, routineTimezone, runMigrations, schema, updateRoutine, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const now = new Date('2026-11-02T10:00:00Z')
const daily = { kind: 'schedule' as const, every: 'day' as const, at: '07:00' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' }, { id: 's2', orgId: 'o2', name: 'Khác', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na' },
    { id: 'b9', orgId: 'o2', spaceId: 's2', ownerId: 'u2', name: 'Ngoài' },
  ])
  await sys.insert(schema.userProfile).values({ userId: 'u2', orgId: 'o2', timezone: 'America/New_York' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('múi giờ người tạo lấy từ userProfile, mặc định Asia/Ho_Chi_Minh', async () => {
  expect(await sys.transaction((tx) => routineTimezone(tx, 'user:u1'))).toBe('Asia/Ho_Chi_Minh')
  expect(await sys.transaction((tx) => routineTimezone(tx, 'user:u2'))).toBe('America/New_York')
  // Bot tạo thì lấy múi giờ của chủ bot
  expect(await sys.transaction((tx) => routineTimezone(tx, 'bot:b9'))).toBe('America/New_York')
})

test('tạo routine: instruction được mã hoá, nextRunAt theo múi giờ, đọc lại đúng', async () => {
  const r = await withTenant(app, u1, (tx) => createRoutine(tx, master, {
    spaceId: 's1', botId: 'b1', name: 'Tóm tắt tin sáng', instruction: 'Tóm tắt 3 tin mới nhất trên trang An Phát', trigger: daily, createdBy: 'user:u1', now,
  }))
  expect(r).toMatchObject({ name: 'Tóm tắt tin sáng', enabled: true, notify: 'always', timezone: 'Asia/Ho_Chi_Minh', failCount: 0, createdBy: 'user:u1' })
  expect(r.nextRunAt?.toISOString()).toBe('2026-11-03T00:00:00.000Z')
  const [row] = await sys.select().from(schema.routine).where(eq(schema.routine.id, r.id))
  expect(row!.instruction).not.toContain('An Phát')
  const got = await withTenant(app, u1, (tx) => getRoutine(tx, master, r.id))
  expect(got?.instruction).toBe('Tóm tắt 3 tin mới nhất trên trang An Phát')
  expect(got?.trigger).toEqual(daily)
  expect((await withTenant(app, u1, (tx) => listRoutines(tx, master, { spaceId: 's1', botId: 'b1' }))).map((x) => x.id)).toEqual([r.id])
})

test('trigger sai thì RoutineError INVALID tiếng Việt, không ghi', async () => {
  const err = await withTenant(app, u1, (tx) => createRoutine(tx, master, {
    spaceId: 's1', botId: 'b2', name: 'x', instruction: 'y', trigger: { kind: 'schedule', every: 'minutes', minutes: 1 }, createdBy: 'user:u1', now,
  })).catch((e) => e)
  expect(err).toBeInstanceOf(RoutineError)
  expect(err.code).toBe('INVALID')
  expect(err.message).toMatch(/5 phút/)
  expect(await sys.select().from(schema.routine).where(eq(schema.routine.botId, 'b2'))).toEqual([])
})

test('bot của space khác bị từ chối', async () => {
  await expect(sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b9', name: 'x', instruction: 'y', trigger: daily, createdBy: 'user:u1', now }))).rejects.toThrow(RoutineError)
})

test('sửa trigger thì tính lại nextRunAt; tắt thì nextRunAt null; lưu trữ thì không còn trong danh sách', async () => {
  const r = await withTenant(app, u1, (tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b2', name: 'Báo cáo tuần', instruction: 'Soạn báo cáo', trigger: daily, createdBy: 'user:u1', now }))
  const u = await withTenant(app, u1, (tx) => updateRoutine(tx, master, r.id, { trigger: { kind: 'schedule', every: 'week', weekday: 5, at: '17:00' }, instruction: 'Soạn báo cáo tuần', now }))
  expect(u.nextRunAt?.toISOString()).toBe('2026-11-06T10:00:00.000Z')
  expect(u.instruction).toBe('Soạn báo cáo tuần')
  const off = await withTenant(app, u1, (tx) => updateRoutine(tx, master, r.id, { enabled: false, now }))
  expect(off.enabled).toBe(false)
  expect(off.nextRunAt).toBeNull()
  const on = await withTenant(app, u1, (tx) => updateRoutine(tx, master, r.id, { enabled: true, now }))
  expect(on.nextRunAt?.toISOString()).toBe('2026-11-06T10:00:00.000Z')
  await withTenant(app, u1, (tx) => archiveRoutine(tx, r.id))
  expect((await withTenant(app, u1, (tx) => listRoutines(tx, master, { spaceId: 's1', botId: 'b2' })))).toEqual([])
})

test('lượt routine: unique (routine_id, scheduled_for), payload mã hoá', async () => {
  const r = await withTenant(app, u1, (tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b1', name: 'Webhook', instruction: 'Xử lý', trigger: { kind: 'webhook' }, createdBy: 'user:u1', now }))
  expect(r.nextRunAt).toBeNull()
  const scheduledFor = new Date('2026-11-03T00:00:00Z')
  const a = await sys.transaction((tx) => addRoutineRun(tx, master, { routineId: r.id, scheduledFor, trigger: 'webhook', payload: '{"đơn":"An Phát"}' }))
  const b = await sys.transaction((tx) => addRoutineRun(tx, master, { routineId: r.id, scheduledFor, trigger: 'webhook' }))
  expect(a?.id).toBeTypeOf('string')
  expect(b).toBeNull()
  const [row] = await sys.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, r.id))
  expect(row!.payload).not.toContain('An Phát')
  expect(row!.status).toBe('queued')
  expect(await sys.transaction((tx) => openRunPayload(tx, master, row!))).toBe('{"đơn":"An Phát"}')
  const runs = await withTenant(app, u1, (tx) => listRoutineRuns(tx, { routineId: r.id }))
  expect(runs).toMatchObject([{ id: a!.id, trigger: 'webhook', status: 'queued', missedCount: 0 }])
  // Unique ở mức DB
  await expect(sys.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: r.id, scheduledFor, trigger: 'manual' })).rejects.toThrow()
})

test('RLS: space khác không đọc được routine và lượt routine', async () => {
  for (const tbl of [schema.routine, schema.routineRun]) {
    expect((await withTenant(app, u1, (tx) => tx.select().from(tbl))).length).toBeGreaterThan(0)
    expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => tx.select().from(tbl))).toEqual([])
    expect(await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.select().from(tbl))).toEqual([])
  }
})

test(`tối đa ${ROUTINE_LIMITS.perBot} routine đang bật mỗi bot`, async () => {
  await sys.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Ba' })
  await sys.transaction(async (tx) => {
    for (let i = 0; i < ROUTINE_LIMITS.perBot; i++) await createRoutine(tx, master, { spaceId: 's1', botId: 'b3', name: `r${i}`, instruction: 'x', trigger: daily, createdBy: 'user:u1', now })
  })
  const err = await sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b3', name: 'quá', instruction: 'x', trigger: daily, createdBy: 'user:u1', now })).catch((e) => e)
  expect(err.code).toBe('LIMIT')
  // Tạo ở trạng thái tắt thì vẫn được
  const off = await sys.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b3', name: 'tắt', instruction: 'x', trigger: daily, enabled: false, createdBy: 'user:u1', now }))
  expect(off.enabled).toBe(false)
})
