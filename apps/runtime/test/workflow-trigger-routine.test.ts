// NC19 Task 15: routine ẩn (kind 'workflow') kích hoạt workflow qua Scheduler và TableRowDispatcher.
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, createTable, newWrappedSpaceKey, notifyIn, runMigrations, schema, WorkflowError, type Db } from '@aris/db'
import { newColumnId, type Column } from '@aris/contracts/tables'
import type { Graph } from '@aris/contracts/workflows'
import { Scheduler } from '../src/routines/scheduler.ts'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const clock = { now: new Date('2026-12-01T10:00:00Z') }
const starts: any[] = []
let startImpl: (p: any) => Promise<{ runId: string; status: string }> = async () => ({ runId: 'r', status: 'running' })
const projector: any = { onFinish: () => {}, holdText: () => {}, skipRun: () => {}, postSystem: async () => {}, postText: async () => {}, failRun: async () => {} }
const prompts: unknown[] = []
const scheduler = () => new Scheduler({
  db, master, projector, now: () => clock.now, supervisor: { prompt: async (p) => { prompts.push(p) } },
  workflows: { start: async (p) => { starts.push(p); const r = await startImpl(p); await db.transaction(async (tx) => { await p.onCreate?.(tx) }); return r as never } },
})
let sch: Scheduler
let tableId = ''
const cName = newColumnId()

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const manualGraph = () => ({ steps: [S('s_trig0001', 'trigger.manual', 'Kích hoạt', { fields: [] })], edges: [] }) as Graph

let n = 0
async function hidden(o: { trigger: any; graph?: Graph; status?: string; published?: boolean; nextRunAt?: Date | null; enabled?: boolean; createdBy?: string; userId?: string; runAs?: string | null }) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  const g = o.graph ?? manualGraph()
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${n}`, draft: g, createdBy: 'u1', status: (o.status ?? 'on') as 'on', runAs: o.runAs === undefined ? 'u1' : o.runAs })
  if (o.published !== false) {
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  }
  await db.insert(schema.bot).values({ id: `b-${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${id}` })
  await db.insert(schema.routine).values({
    id: `r-${id}`, orgId: 'o1', spaceId: 's1', botId: `b-${id}`, name: `wf ${id}`, instruction: '', kind: 'workflow', workflowId: id, enabled: o.enabled ?? true,
    trigger: o.trigger, timezone: 'Asia/Ho_Chi_Minh', createdBy: o.createdBy ?? 'user:u1', userId: o.userId ?? 'u1', nextRunAt: o.nextRunAt ?? null,
  })
  return { workflowId: id, routineId: `r-${id}` }
}
const runsOf = (routineId: string) => db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, routineId)).orderBy(asc(schema.routineRun.scheduledFor))
const botRuns = async () => (await db.select().from(schema.run)).length

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }])
  const columns: Column[] = [{ id: cName, name: 'Khách', type: 'text' }]
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn', columns, actor: 'user:u1' }))).id
  sch = scheduler()
})
afterAll(async () => { vi.restoreAllMocks(); await sch?.stop(); await end?.(); await t?.drop() })

const tick = async () => { await sch.tick(); await sch.idle() }

test('lịch đến hạn: start với trigger schedule, không tạo run bot, routine_run done', async () => {
  starts.length = 0
  const before = await botRuns()
  const h = await hidden({ trigger: { kind: 'schedule', every: 'hour' }, nextRunAt: new Date('2026-12-01T10:00:00Z') })
  await tick()
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ workflowId: h.workflowId, mode: 'real', trigger: 'schedule', input: { missedCount: 0 }, tainted: false, runAs: 'u1' })
  expect(await botRuns()).toBe(before)
  expect(prompts).toHaveLength(0)
  const rr = await runsOf(h.routineId)
  expect(rr).toHaveLength(1)
  expect(rr[0]).toMatchObject({ status: 'done', trigger: 'schedule', runId: null, missedCount: 0 })
  const [row] = await db.select().from(schema.routine).where(eq(schema.routine.id, h.routineId))
  expect(row!.nextRunAt!.getTime()).toBeGreaterThan(clock.now.getTime())
})

test('lỡ 3 lượt trong 24 giờ: một lần start với missedCount 2', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'schedule', every: 'hour' }, nextRunAt: new Date('2026-12-01T08:00:00Z') })
  await tick()
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ trigger: 'schedule', input: { missedCount: 2 }, tainted: false })
  expect((await runsOf(h.routineId))[0]).toMatchObject({ status: 'done', missedCount: 2 })
})

test('webhook fire: start với input.body và tainted true; trả routineRunId', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  const r = await sch.fire(h.routineId, 'webhook', JSON.stringify({ khach: 'An' }))
  await sch.idle()
  expect(r.routineRunId).toEqual(expect.any(String))
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ workflowId: h.workflowId, mode: 'real', trigger: 'webhook', tainted: true, runAs: 'u1', input: { body: { khach: 'An' } } })
  expect((await runsOf(h.routineId))[0]).toMatchObject({ status: 'done', trigger: 'webhook' })
  starts.length = 0
  await sch.fire(h.routineId, 'webhook', 'chữ thường, không phải JSON')
  await sch.idle()
  expect(starts[0].input).toEqual({ body: 'chữ thường, không phải JSON' })
})

test('table_row fire: start với {table,rowId,values} và tainted true', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'table_row', tableId, filters: [] } })
  const payload = JSON.stringify({ table: 'Đơn', rowId: 'row1', values: { Khách: 'An' } })
  await sch.fire(h.routineId, 'table_row', payload)
  await sch.idle()
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ trigger: 'table_row', tainted: true, input: { table: 'Đơn', rowId: 'row1', values: { Khách: 'An' } } })
})

test('người đặt đã rời space: không start, ghi skipped và tắt routine; webhook thì 404', async () => {
  starts.length = 0
  const sched = await hidden({ trigger: { kind: 'schedule', every: 'hour' }, nextRunAt: new Date('2026-12-01T09:59:00Z'), createdBy: 'user:u2', userId: 'u2', runAs: 'u2' })
  await tick()
  expect(starts).toHaveLength(0)
  expect((await runsOf(sched.routineId))[0]).toMatchObject({ status: 'skipped', note: 'người đặt đã rời space' })
  expect((await db.select().from(schema.routine).where(eq(schema.routine.id, sched.routineId)))[0]!.enabled).toBe(false)
  const hook = await hidden({ trigger: { kind: 'webhook' }, createdBy: 'user:u2', userId: 'u2', runAs: 'u2' })
  await expect(sch.fire(hook.routineId, 'webhook', '{}')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(starts).toHaveLength(0)
})

test('start lỗi WorkflowError (trần giờ): routine_run chuyển skipped kèm note', async () => {
  starts.length = 0
  startImpl = async () => { throw new WorkflowError('LIMIT', 'Quy trình đã chạy 200 lần trong một giờ, hãy thử lại sau') }
  try {
    const h = await hidden({ trigger: { kind: 'webhook' } })
    await sch.fire(h.routineId, 'webhook', '{}')
    await sch.idle()
    expect(starts).toHaveLength(1)
    expect((await runsOf(h.routineId))[0]).toMatchObject({ status: 'skipped', note: 'Quy trình đã chạy 200 lần trong một giờ, hãy thử lại sau' })
  } finally { startImpl = async () => ({ runId: 'r', status: 'running' }) }
})

test('quy trình tắt, chưa xuất bản hay lưu trữ: không start', async () => {
  starts.length = 0
  const off = await hidden({ trigger: { kind: 'webhook' }, status: 'off' })
  await expect(sch.fire(off.routineId, 'webhook', '{}')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const unpub = await hidden({ trigger: { kind: 'schedule', every: 'hour' }, nextRunAt: new Date('2026-12-01T09:59:00Z'), published: false, status: 'draft' })
  await tick()
  expect(starts).toHaveLength(0)
  expect((await runsOf(unpub.routineId))[0]).toMatchObject({ status: 'skipped' })
  const arch = await hidden({ trigger: { kind: 'webhook' } })
  await db.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, arch.routineId))
  await expect(sch.fire(arch.routineId, 'webhook', '{}')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(starts).toHaveLength(0)
})

test('routine ẩn không chạy tay (run-now) và không nhắn bot', async () => {
  const h = await hidden({ trigger: { kind: 'webhook' } })
  await expect(sch.runNow(h.routineId, 'u1')).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('webhook: body JSON null giữ null; payload sát 64 KB (bọc {body} vượt trần) bị từ chối ngay, không ghi routine_run', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  await sch.fire(h.routineId, 'webhook', 'null')
  await sch.idle()
  expect(starts[0].input).toEqual({ body: null })
  const before = (await runsOf(h.routineId)).length
  // Mỗi dấu " thành \" khi bọc JSON: 40.000 dấu ngoặc kép (40 KB) thành ~80 KB, vượt 64 KB sau khi bọc.
  const big = '"'.repeat(40_000)
  await expect(sch.fire(h.routineId, 'webhook', big)).rejects.toMatchObject({ code: 'INVALID' })
  expect(starts).toHaveLength(1)
  expect((await runsOf(h.routineId)).length).toBe(before)
})

test('fire bị chặn (quy trình tắt) không chèn dòng routine_run nào', async () => {
  const off = await hidden({ trigger: { kind: 'webhook' }, status: 'off' })
  await expect(sch.fire(off.routineId, 'webhook', '{}')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await runsOf(off.routineId)).toHaveLength(0)
})

test('bền: routine_run queued mà tiến trình chết trước start → khởi động quét lại start đúng một lần với dữ liệu đã niêm, rồi done', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  // Giả lập crash: giao dịch fire đã commit (queued kèm payload niêm), chưa gọi start.
  const { addRoutineRun } = await import('@aris/db')
  await db.transaction((tx) => addRoutineRun(tx, master, { routineId: h.routineId, scheduledFor: new Date('2026-12-01T09:00:00Z'), trigger: 'webhook', payload: JSON.stringify({ khach: 'Bình' }), status: 'queued' }))
  expect((await runsOf(h.routineId))[0]!.status).toBe('queued')
  const fresh = scheduler()
  expect(await fresh.relaunchQueued()).toBeGreaterThanOrEqual(1)
  await fresh.idle()
  const mine = starts.filter((s) => s.workflowId === h.workflowId)
  expect(mine).toHaveLength(1)
  expect(mine[0]).toMatchObject({ trigger: 'webhook', tainted: true, runAs: 'u1', input: { body: { khach: 'Bình' } } })
  expect((await runsOf(h.routineId))[0]).toMatchObject({ status: 'done' })
  // Quét lần nữa: không còn gì để gọi lại.
  starts.length = 0
  await fresh.relaunchQueued(); await fresh.idle()
  expect(starts.filter((s) => s.workflowId === h.workflowId)).toHaveLength(0)
  // Quy trình đã tắt từ lúc đó: bỏ lượt, ghi lý do.
  const h2 = await hidden({ trigger: { kind: 'webhook' }, status: 'off' })
  await db.transaction((tx) => addRoutineRun(tx, master, { routineId: h2.routineId, scheduledFor: new Date('2026-12-01T09:00:00Z'), trigger: 'webhook', payload: '{}', status: 'queued' }))
  await fresh.relaunchQueued(); await fresh.idle()
  expect((await runsOf(h2.routineId))[0]).toMatchObject({ status: 'skipped', note: 'quy trình đang tắt' })
  await fresh.stop()
})

test('relaunchQueued: một dòng hỏng dữ liệu không chặn dòng khác; duyệt hết nhiều lô', async () => {
  starts.length = 0
  const { addRoutineRun } = await import('@aris/db')
  const bad = await hidden({ trigger: { kind: 'webhook' } })
  const good = await hidden({ trigger: { kind: 'webhook' } })
  const slot = (n: number) => new Date(Date.UTC(2026, 11, 1, 6, 0, n))
  await db.transaction((tx) => addRoutineRun(tx, master, { routineId: bad.routineId, scheduledFor: slot(1), trigger: 'webhook', payload: '{}', status: 'queued' }))
  await db.transaction((tx) => addRoutineRun(tx, master, { routineId: good.routineId, scheduledFor: slot(2), trigger: 'webhook', payload: '{"a":1}', status: 'queued' }))
  // Hỏng bản mã của dòng đầu (không phải lỗi SQL).
  await db.update(schema.routineRun).set({ payload: 'không-phải-bản-mã' }).where(eq(schema.routineRun.routineId, bad.routineId))
  // Nhiều lô: 450 dòng queued của quy trình tắt (skipped lý do), vượt lô 200.
  const off = await hidden({ trigger: { kind: 'webhook' }, status: 'off' })
  await db.insert(schema.routineRun).values(Array.from({ length: 450 }, (_, i) => ({ orgId: 'o1', spaceId: 's1', routineId: off.routineId, trigger: 'webhook', status: 'queued', scheduledFor: new Date(Date.UTC(2026, 10, 1, 0, 0, i)) })))
  const fresh = scheduler()
  await fresh.relaunchQueued(); await fresh.idle()
  expect((await runsOf(bad.routineId))[0]).toMatchObject({ status: 'skipped', note: 'Không đọc được dữ liệu của lượt này' })
  expect((await runsOf(good.routineId))[0]).toMatchObject({ status: 'done' })
  expect(starts.filter((s) => s.workflowId === good.workflowId)).toHaveLength(1)
  const offRuns = await runsOf(off.routineId)
  expect(offRuns).toHaveLength(450)
  expect(offRuns.every((r) => r.status === 'skipped')).toBe(true)
  await fresh.stop()
})

test('chống chạy đôi: hai tiến trình cùng quét lại một routine_run queued → chỉ một lần chạy workflow thật', async () => {
  const real = new WorkflowEngine({ db, master, now: () => clock.now, svc: { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices })
  const mk = () => new Scheduler({ db, master, projector, now: () => clock.now, supervisor: { prompt: async () => {} }, workflows: real })
  const a = mk(), b = mk()
  const h = await hidden({ trigger: { kind: 'webhook' } })
  const { addRoutineRun } = await import('@aris/db')
  await db.transaction((tx) => addRoutineRun(tx, master, { routineId: h.routineId, scheduledFor: new Date('2026-12-01T09:00:00Z'), trigger: 'webhook', payload: '{}', status: 'queued' }))
  // Cả hai đã đọc routine_run queued (ép đua: gọi launch trực tiếp cùng lúc qua hai bộ lịch).
  const job = { routineRunId: (await runsOf(h.routineId))[0]!.id, workflowId: h.workflowId, trigger: 'webhook' as const, input: { body: {} }, tainted: true, runAs: 'u1' }
  ;(a as any).launch(job); (b as any).launch(job)
  await Promise.all([a.idle(), b.idle()])
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, h.workflowId))).toHaveLength(1)
  expect((await runsOf(h.routineId))[0]!.status).toBe('done')
  // Gọi lại sau khi đã done (mất quyền): không tạo thêm lần chạy, không đổi trạng thái.
  ;(a as any).launch(job)
  await a.idle()
  expect(await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, h.workflowId))).toHaveLength(1)
  expect((await runsOf(h.routineId))[0]!.status).toBe('done')
})

test('chạm trần 60 lần/giờ: thông báo dùng tên quy trình, lời "Quy trình…", link trang quy trình (không lộ workflow:<id>)', async () => {
  const disp = new TableRowDispatcher({ db, master, fire: async () => ({}), now: () => clock.now })
  while (await disp.tick()) { /* xả */ }
  await db.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.kind, 'workflow'))
  const h = await hidden({ trigger: { kind: 'table_row', tableId, filters: [] } })
  await db.update(schema.workflow).set({ name: 'Báo đơn mới' }).where(eq(schema.workflow.id, h.workflowId))
  await db.insert(schema.routineRun).values(Array.from({ length: 60 }, (_, i) => ({
    orgId: 'o1', spaceId: 's1', routineId: h.routineId, trigger: 'table_row', status: 'done', scheduledFor: new Date(clock.now.getTime() - 60_000 - i), createdAt: new Date(clock.now.getTime() - 60_000),
  })))
  await db.transaction((tx) => createRows(tx, { tableId, rows: [{ [cName]: 'x' }], actor: 'user:u1' }))
  await disp.tick()
  const ns = await db.select().from(schema.notification).where(eq(schema.notification.type, 'routine.table_rate_limited'))
  expect(ns).toHaveLength(1)
  expect(ns[0]).toMatchObject({ title: 'Quy trình bị chặn: quá nhiều dòng mới', link: `/app/workflow/${h.workflowId}` })
  expect(ns[0]!.body).toContain('Quy trình "Báo đơn mới"')
  expect(ns[0]!.body).not.toContain('workflow:')
})

test('tự kích hoạt lại thật: ghi vào chính bảng trigger không kích hoạt lại chính nó, workflow khác trên bảng vẫn chạy', async () => {
  const real = new WorkflowEngine({ db, master, now: () => clock.now, svc: { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices })
  const s2 = new Scheduler({ db, master, projector, now: () => clock.now, supervisor: { prompt: async () => {} }, workflows: real })
  // Dọn sự kiện bảng còn treo (bảng này chưa có routine thường nào).
  const disp = new TableRowDispatcher({ db, master, fire: (id, trigger, payload) => s2.fire(id, trigger, payload), now: () => clock.now })
  while (await disp.tick()) { /* xả */ }
  await db.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.kind, 'workflow'))
  const writer = (id: string) => ({
    steps: [S('s_trig0001', 'trigger.table_row', 'Dòng mới', { tableId, filters: [] }), S('s_write001', 'table.write', 'Ghi lại', { tableId, mode: 'add', values: { [cName]: `từ ${id}` } })],
    edges: [edge('s_trig0001', 'next', 's_write001')],
  }) as Graph
  const w1 = await hidden({ trigger: { kind: 'table_row', tableId, filters: [] }, graph: writer('w1') })
  const w2 = await hidden({ trigger: { kind: 'table_row', tableId, filters: [] }, graph: writer('w2') })
  const runsOfWf = (id: string) => db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, id))
  await db.transaction((tx) => createRows(tx, { tableId, rows: [{ [cName]: 'người nhập' }], actor: 'user:u1' }))
  expect(await disp.tick()).toBe(2)
  await s2.idle()
  expect((await runsOfWf(w1.workflowId)).map((r) => r.status)).toEqual(['succeeded'])
  expect((await runsOfWf(w2.workflowId)).map((r) => r.status)).toEqual(['succeeded'])
  // Hai dòng mới do workflow ghi (origin w1, origin w2): w1 chỉ nhận dòng của w2, w2 chỉ nhận dòng của w1.
  const events = await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.tableId, tableId))
  expect(events.filter((e) => e.originRoutineId).map((e) => e.originRoutineId).sort()).toEqual([w1.routineId, w2.routineId].sort())
  expect(await disp.tick()).toBe(2)
  await s2.idle()
  expect(await runsOfWf(w1.workflowId)).toHaveLength(2)
  expect(await runsOfWf(w2.workflowId)).toHaveLength(2)
  // Vòng sau: dòng do chạy lần hai ghi, mỗi workflow lại chỉ nhận dòng của workflow kia (chuỗi chéo bị trần giờ chặn, không tự kích hoạt chính nó).
  const wr1 = await runsOfWf(w1.workflowId)
  for (const r of wr1) expect(r.tainted).toBe(true)
  await s2.stop()
})

test('I3: start lỗi không phải WorkflowError (SQL tạm): routine_run GIỮ queued, bộ lịch gọi lại định kỳ tới khi được; quá 1 giờ thì skipped (không lộ lỗi lạ)', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  startImpl = async () => { throw new Error('lỗi lạ chứa bí mật abc123') }
  try {
    await sch.fire(h.routineId, 'webhook', '{}')
    await sch.idle()
    expect((await runsOf(h.routineId))[0]).toMatchObject({ status: 'queued', note: null })
    // chưa tới lúc gọi lại: tick không làm gì thêm
    await tick()
    expect(starts.filter((x) => x.workflowId === h.workflowId)).toHaveLength(1)
    // tới lúc gọi lại, vẫn lỗi: vẫn queued
    clock.now = new Date(clock.now.getTime() + 70_000)
    await tick()
    expect(starts.filter((x) => x.workflowId === h.workflowId)).toHaveLength(2)
    expect((await runsOf(h.routineId))[0]!.status).toBe('queued')
    // hết lỗi: lần gọi lại kế tiếp chạy được
    startImpl = async () => ({ runId: 'r', status: 'running' })
    clock.now = new Date(clock.now.getTime() + 70_000)
    await tick()
    expect((await runsOf(h.routineId))[0]!.status).toBe('done')
    // lỗi kéo dài quá 1 giờ: bỏ lượt, lời ghi chung chung
    startImpl = async () => { throw new Error('lỗi lạ chứa bí mật abc123') }
    const h2 = await hidden({ trigger: { kind: 'webhook' } })
    await sch.fire(h2.routineId, 'webhook', '{}')
    await sch.idle()
    await db.update(schema.routineRun).set({ createdAt: new Date(clock.now.getTime() - 61 * 60_000) }).where(eq(schema.routineRun.routineId, h2.routineId))
    clock.now = new Date(clock.now.getTime() + 70_000)
    await tick()
    const rr = (await runsOf(h2.routineId))[0]!
    expect(rr.status).toBe('skipped')
    expect(rr.note).toContain('1 giờ')
    expect(rr.note).not.toContain('abc123')
  } finally { startImpl = async () => ({ runId: 'r', status: 'running' }) }
})

test('N2: lỗi tạm lặp lại không đẩy lùi hẹn gọi lại: hẹn giữ mốc sớm nhất', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  startImpl = async () => { throw new Error('lỗi tạm') }
  try {
    await sch.fire(h.routineId, 'webhook', '{}'); await sch.idle()
    const first = (sch as unknown as { relaunchAt: number | null }).relaunchAt
    expect(first).not.toBeNull()
    clock.now = new Date(clock.now.getTime() + 20_000)
    await sch.fire(h.routineId, 'webhook', '{}'); await sch.idle() // lượt khác lỗi tiếp: mốc hẹn không bị đẩy lùi
    expect((sch as unknown as { relaunchAt: number | null }).relaunchAt).toBe(first)
  } finally {
    await db.update(schema.routineRun).set({ status: 'skipped' }).where(eq(schema.routineRun.routineId, h.routineId)) // không để lượt queued rơi sang test sau
    startImpl = async () => ({ runId: 'r', status: 'running' }) }
})

test('N5: lượt queued quá 1 giờ bị bỏ thì báo người chạy, tối đa một lần mỗi giờ mỗi quy trình', async () => {
  starts.length = 0
  startImpl = async () => { throw new Error('lỗi tạm') }
  try {
    const h = await hidden({ trigger: { kind: 'webhook' } })
    await db.update(schema.workflow).set({ name: 'Báo giá chậm' }).where(eq(schema.workflow.id, h.workflowId))
    for (let i = 0; i < 2; i++) { await sch.fire(h.routineId, 'webhook', '{}'); await sch.idle() }
    await db.update(schema.routineRun).set({ createdAt: new Date(clock.now.getTime() - 61 * 60_000) }).where(eq(schema.routineRun.routineId, h.routineId))
    clock.now = new Date(clock.now.getTime() + 70_000)
    await tick()
    expect((await runsOf(h.routineId)).map((x) => x.status)).toEqual(['skipped', 'skipped'])
    const notes = await db.select().from(schema.notification).where(eq(schema.notification.link, `/app/workflow/${h.workflowId}`))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ userId: 'u1', type: 'workflow.failing' })
    expect(notes[0]!.body).toContain('Báo giá chậm')
  } finally { startImpl = async () => ({ runId: 'r', status: 'running' }) }
})

test('I3: LIMIT khi khởi động workflow: báo người chạy tối đa một lần mỗi giờ (không báo mỗi lượt)', async () => {
  starts.length = 0
  startImpl = async () => { throw new WorkflowError('LIMIT', 'Quy trình đã chạy 200 lần trong một giờ, hãy thử lại sau') }
  try {
    const h = await hidden({ trigger: { kind: 'webhook' } })
    await db.update(schema.workflow).set({ name: 'Báo giá nhanh' }).where(eq(schema.workflow.id, h.workflowId))
    const notes = () => db.select().from(schema.notification).where(eq(schema.notification.link, `/app/workflow/${h.workflowId}`))
    for (let i = 0; i < 3; i++) { await sch.fire(h.routineId, 'webhook', '{}'); await sch.idle() }
    const first = await notes()
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ userId: 'u1', type: 'workflow.failing' })
    expect(first[0]!.body).toContain('Báo giá nhanh')
    clock.now = new Date(clock.now.getTime() + 61 * 60_000)
    await sch.fire(h.routineId, 'webhook', '{}'); await sch.idle()
    expect(await notes()).toHaveLength(2)
  } finally { startImpl = async () => ({ runId: 'r', status: 'running' }) }
})

test('relaunchQueued: con trỏ giữ micro giây: 250 dòng queued cùng thời điểm, start còn chạy dở, quét vẫn dừng và gọi mỗi dòng đúng một lần', async () => {
  starts.length = 0
  const h = await hidden({ trigger: { kind: 'webhook' } })
  // một câu INSERT: mọi dòng cùng created_at tới micro giây (Date của JS cắt ở mili giây nên con trỏ cũ đọc lại dòng cũ mãi)
  await db.insert(schema.routineRun).values(Array.from({ length: 250 }, (_, i) => ({ orgId: 'o1', spaceId: 's1', routineId: h.routineId, trigger: 'webhook', status: 'queued', scheduledFor: new Date(Date.UTC(2026, 9, 1, 0, 0, i)) })))
  await db.execute(sql`update routine_run set created_at = created_at + interval '123 microseconds' where routine_id = ${h.routineId}`)
  let release!: () => void
  const gate = new Promise<void>((res) => { release = res })
  startImpl = async () => { await gate; return { runId: 'r', status: 'running' } }
  const fresh = scheduler()
  try {
    expect(await fresh.relaunchQueued()).toBe(250)
    expect(starts.filter((x) => x.workflowId === h.workflowId)).toHaveLength(250)
  } finally { release(); startImpl = async () => ({ runId: 'r', status: 'running' }) }
  await fresh.idle(); await fresh.stop()
})
