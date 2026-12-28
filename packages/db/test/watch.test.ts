import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  archiveRoutine, countWatchItemsOfRun, createDb, createWatch, insertWatchItem, listWatchesOf, markWatchItemDone, newWrappedSpaceKey, openWatchCount,
  openWatchItems, RoutineError, runMigrations, scheduleOfTrigger, schema, watchTrigger, withTenant, WATCH_PER_USER, TURN_LIMIT_MARK, type Db, type WatchSchedule,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u2 = { userId: 'u2', orgId: 'o1' }
const now = new Date('2026-11-02T10:00:00Z')
const base = (userId = 'u1') => ({ orgId: 'o1', spaceId: 's1', userId, routineId: 'r0', botId: 'b1' })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' },
  ])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.routine).values({
    id: 'r0', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'r0', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1',
  })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('lịch Theo dõi', () => {
  it('watchTrigger ba kiểu và scheduleOfTrigger ngược lại', () => {
    expect(watchTrigger({ kind: 'hourly' })).toEqual({ kind: 'schedule', every: 'hour' })
    expect(watchTrigger({ kind: 'every3h' })).toEqual({ kind: 'schedule', every: 'cron', cron: '0 */3 * * *' })
    expect(watchTrigger({ kind: 'daily', at: '08:30' })).toEqual({ kind: 'schedule', every: 'day', at: '08:30' })
    for (const s of [{ kind: 'hourly' }, { kind: 'every3h' }, { kind: 'daily', at: '08:30' }] as WatchSchedule[]) {
      expect(scheduleOfTrigger(watchTrigger(s))).toEqual(s)
    }
    expect(() => scheduleOfTrigger({ kind: 'webhook' })).toThrow()
  })
  it('hằng số dừng lượt', () => { expect(TURN_LIMIT_MARK).toBe('ARIS_TURN_LIMIT') })
})

describe('createWatch', () => {
  it('ghi kind, notify, maxTurns, nextRunAt; listWatchesOf giải mã', async () => {
    const instruction = '  Báo   tôi thư\n quan trọng từ khách hàng VIP  '
    const r = await withTenant(app, u1, (tx) => createWatch(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', instruction, schedule: { kind: 'hourly' }, now }))
    expect(r).toMatchObject({ kind: 'watch_account', notify: 'when_new', maxTurns: 3, createdBy: 'user:u1', userId: 'u1', name: 'Báo tôi thư quan trọng từ khách hàng VIP' })
    expect(r.nextRunAt?.toISOString()).toBe('2026-11-02T11:00:00.000Z')
    const list = await withTenant(app, u1, (tx) => listWatchesOf(tx, master, 'u1'))
    expect(list.map((x) => [x.id, x.instruction])).toEqual([[r.id, instruction]])
    expect(await withTenant(app, u2, (tx) => listWatchesOf(tx, master, 'u2'))).toEqual([])
  })
  it('name cắt 60 ký tự; người thứ 11 lỗi LIMIT, lưu trữ thì giải phóng', async () => {
    const long = 'a'.repeat(100)
    const made: Array<{ id: string; name: string }> = []
    for (let i = 1; i < WATCH_PER_USER; i++) made.push(await withTenant(app, u1, (tx) => createWatch(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', instruction: long, schedule: { kind: 'every3h' }, now })))
    expect(made[0]!.name).toHaveLength(60)
    const err = await withTenant(app, u1, (tx) => createWatch(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', instruction: 'một nữa', schedule: { kind: 'daily', at: '07:00' }, now })).catch((e) => e)
    expect(err).toBeInstanceOf(RoutineError)
    expect(err).toMatchObject({ code: 'LIMIT', message: 'Mỗi người tối đa 10 Theo dõi.' })
    await withTenant(app, u1, (tx) => archiveRoutine(tx, made[0]!.id))
    await withTenant(app, u1, (tx) => createWatch(tx, master, { spaceId: 's1', botId: 'b1', userId: 'u1', instruction: 'sau khi lưu trữ', schedule: { kind: 'daily', at: '07:00' }, now }))
  })
})

describe('watch_item', () => {
  it('cắt title 120, summary 500; dedupe trùng trả null; đếm theo run', async () => {
    const a = await insertWatchItem(sys, { ...base(), runId: null, title: 'T'.repeat(300), summary: 'S'.repeat(900), urgent: false, dedupeKey: 'k1' })
    expect(a).not.toBeNull()
    const [row] = await sys.select().from(schema.watchItem)
    expect(row!.title).toHaveLength(120); expect(row!.summary).toHaveLength(500)
    expect(await insertWatchItem(sys, { ...base(), runId: null, title: 'x', summary: 'y', urgent: true, dedupeKey: 'k1' })).toBeNull()
    expect(await insertWatchItem(sys, { ...base('u2'), runId: null, title: 'x', summary: 'y', urgent: false, dedupeKey: 'k1' })).not.toBeNull()
    await insertWatchItem(sys, { ...base(), runId: 'run1', title: 'a', summary: 'b', urgent: false })
    await insertWatchItem(sys, { ...base(), runId: 'run1', title: 'c', summary: 'd', urgent: false })
    expect(await countWatchItemsOfRun(sys, 'run1')).toBe(2)
  })
  it('openWatchItems: gấp lên đầu, rồi mới trước; markDone theo RLS; openWatchCount', async () => {
    await insertWatchItem(sys, { ...base(), runId: null, title: 'gấp', summary: 's', urgent: true, now: new Date('2026-11-01T00:00:00Z') })
    await insertWatchItem(sys, { ...base(), runId: null, title: 'mới', summary: 's', urgent: false, dedupeKey: 'k9', now: new Date('2030-01-01T00:00:00Z') })
    const items = await withTenant(app, u1, (tx) => openWatchItems(tx, 'u1'))
    expect(items[0]!.title).toBe('gấp')
    expect(items.map((i) => i.urgent)).toEqual([...items.map((i) => i.urgent)].sort((x, y) => Number(y) - Number(x)))
    expect(items.filter((i) => !i.urgent)[0]!.title).toBe('mới')
    const before = await openWatchCount(sys, 'u1')
    expect(await withTenant(app, u2, (tx) => markWatchItemDone(tx, items[0]!.id, now))).toBe(false)
    expect(await withTenant(app, u1, (tx) => markWatchItemDone(tx, items[0]!.id, now))).toBe(true)
    expect(await withTenant(app, u1, (tx) => markWatchItemDone(tx, items[0]!.id, now))).toBe(false)
    expect(await openWatchCount(sys, 'u1')).toBe(before - 1)
  })
})
