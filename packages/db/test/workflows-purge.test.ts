// NC19 Task 21: purgeWorkflowData xử lý dữ liệu nhiều theo lô và không xoá lần chạy dở.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Graph } from '@aris/contracts/workflows'
import { createDb, insertRun, insertWorkflowEvent, newWrappedSpaceKey, purgeWorkflowData, runMigrations, schema, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-12-01T10:00:00Z')
const DAY = 24 * 3600_000
const ago = (ms: number) => new Date(now.getTime() - ms)
const graph: Graph = { steps: [{ id: 's_aaaaaaa1', kind: 'trigger.manual', name: 'Kích hoạt', config: { fields: [] }, pos: { x: 0, y: 0 } }] as Graph['steps'], edges: [] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.workflow).values({ id: 'w1', orgId: 'o1', spaceId: 's1', name: 'W', draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await sys.insert(schema.workflowVersion).values({ id: 'v1', orgId: 'o1', spaceId: 's1', workflowId: 'w1', version: 1, graph, publishedBy: 'u1' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('dữ liệu nhiều: xoá hết theo lô nhỏ (nhiều câu xoá), giữ lần chạy dở cũ và sự kiện chưa xử lý', async () => {
  const w = (await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w1')))[0]!
  const ids: string[] = []
  for (let i = 0; i < 25; i++) {
    const r = await sys.transaction((tx) => insertRun(tx, master, { workflow: w, versionId: 'v1', graphSnapshot: null, mode: 'real', trigger: 'manual', input: { i }, tainted: false, runAs: 'u1' }))
    ids.push(r.id)
  }
  const old = new Date(now.getTime() - 100 * DAY)
  // 22 lần chạy đã kết thúc quá 90 ngày; 3 lần dở (đang chờ, đang chạy, xếp hàng) tạo từ 100 ngày trước, không có ended_at.
  const done = ids.slice(0, 22), stuck = ids.slice(22)
  for (const [i, id] of done.entries()) await sys.update(schema.workflowRun).set({ status: (['succeeded', 'failed', 'cancelled'] as const)[i % 3]!, createdAt: old, endedAt: ago(95 * DAY) }).where(eq(schema.workflowRun.id, id))
  for (const [i, id] of stuck.entries()) await sys.update(schema.workflowRun).set({ status: (['waiting', 'running', 'queued'] as const)[i]!, createdAt: old, endedAt: null }).where(eq(schema.workflowRun.id, id))
  await sys.delete(schema.workflowEvent)
  for (let i = 0; i < 23; i++) await sys.transaction((tx) => insertWorkflowEvent(tx, master, { orgId: 'o1', spaceId: 's1', workflowId: 'w1', payload: { i } }))
  const evs = await sys.select({ id: schema.workflowEvent.id }).from(schema.workflowEvent).orderBy(schema.workflowEvent.id)
  for (const e of evs.slice(0, 21)) await sys.update(schema.workflowEvent).set({ dispatchedAt: ago(10 * DAY) }).where(eq(schema.workflowEvent.id, e.id))

  const del = vi.spyOn(sys, 'delete')
  const r = await purgeWorkflowData(sys, now, { batch: 5 })
  expect(r).toMatchObject({ runs: 22, events: 21 })
  expect(del.mock.calls.length).toBeGreaterThanOrEqual(Math.ceil(22 / 5) + Math.ceil(21 / 5)) // theo lô, không một câu xoá cả bảng
  del.mockRestore()
  const left = (await sys.select({ id: schema.workflowRun.id }).from(schema.workflowRun)).map((x) => x.id).sort()
  expect(left).toEqual([...stuck].sort())
  expect((await sys.select({ n: sql<number>`count(*)::int` }).from(schema.workflowEvent))[0]!.n).toBe(2)
  expect(await purgeWorkflowData(sys, now, { batch: 5 })).toMatchObject({ runs: 0, events: 0 }) // chạy lại: không còn gì
})

test('I1: shouldStop kiểm giữa các lô: dừng thì không xoá lô tiếp theo, phần còn lại để lần sau', async () => {
  const w = (await sys.select().from(schema.workflow).where(eq(schema.workflow.id, 'w1')))[0]!
  await sys.delete(schema.workflowRun)
  await sys.delete(schema.workflowEvent)
  for (let i = 0; i < 12; i++) {
    const r = await sys.transaction((tx) => insertRun(tx, master, { workflow: w, versionId: 'v1', graphSnapshot: null, mode: 'real', trigger: 'manual', input: { i }, tainted: false, runAs: 'u1' }))
    await sys.update(schema.workflowRun).set({ status: 'succeeded', endedAt: ago(95 * DAY) }).where(eq(schema.workflowRun.id, r.id))
  }
  let lots = 0
  const r = await purgeWorkflowData(sys, now, { batch: 5, shouldStop: () => ++lots > 1 })
  expect(r.runs).toBe(5)
  expect((await sys.select({ n: sql<number>`count(*)::int` }).from(schema.workflowRun))[0]!.n).toBe(7)
  expect(await purgeWorkflowData(sys, now, { batch: 5 })).toMatchObject({ runs: 7, events: 0 })
})

test('B3: routine_run của routine ẩn kind=workflow quá 90 ngày bị dọn; routine thường giữ nguyên', async () => {
  await sys.insert(schema.bot).values({ id: 'bp', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bot' })
  const mk = async (rid: string, kind: string) => sys.insert(schema.routine).values({ id: rid, orgId: 'o1', spaceId: 's1', botId: 'bp', name: rid, instruction: 'x', trigger: { kind: 'manual' }, timezone: 'UTC', createdBy: 'user:u1', kind })
  await mk('rw', 'workflow'); await mk('rr', 'routine')
  const row = (routineId: string, i: number, age: number, status = 'done') => ({ orgId: 'o1', spaceId: 's1', routineId, scheduledFor: ago(age * DAY + i * 1000), status, trigger: 'manual', createdAt: ago(age * DAY) })
  await sys.insert(schema.routineRun).values([row('rw', 1, 100), row('rw', 2, 100, 'skipped'), row('rw', 3, 10), row('rr', 4, 100), row('rw', 5, 100, 'queued')])
  const r = await purgeWorkflowData(sys, now, { batch: 2 })
  expect(r).toMatchObject({ routineRuns: 2 })
  const left = (await sys.select({ r: schema.routineRun.routineId, s: schema.routineRun.status }).from(schema.routineRun)).map((x) => `${x.r}:${x.s}`).sort()
  expect(left).toEqual(['rr:done', 'rw:done', 'rw:queued'])
})
