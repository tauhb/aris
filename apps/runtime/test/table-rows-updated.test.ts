// NC25b Task 3: kích hoạt "dòng sửa" của bộ giao bảng (on × watch × loại sự kiện, bộ lọc giá trị mới, payload event/changed/before, trần chung, chuỗi, nhiễm).
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, createTable, newWrappedSpaceKey, notifyIn, runMigrations, schema, upsertRowUpdated, type Db } from '@aris/db'
import { newColumnId, type Column } from '@aris/contracts/tables'
import type { Graph } from '@aris/contracts/workflows'
import { Scheduler } from '../src/routines/scheduler.ts'
import { TableRowDispatcher, TABLE_ROW_HOURLY_LIMIT, TABLE_ROW_LIMIT_NOTE } from '../src/routines/table-rows.ts'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const NOW = new Date('2026-12-01T03:00:00Z')
const EARLY = new Date('2026-12-01T02:00:00Z') // sự kiện sửa dựng với giờ này tới hạn trước NOW
const cName = newColumnId(), cTotal = newColumnId(), cNote = newColumnId()
let tableId = '', n = 0

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

const COLS: Column[] = [{ id: cName, name: 'Khách', type: 'text' }, { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } }, { id: cNote, name: 'Ghi chú', type: 'text' }]
/** Bảng mới một dòng (Tổng 100), mọi routine của test trước tắt. */
async function setup() {
  await db.update(schema.routine).set({ enabled: false })
  const id = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `Đơn ${++n}`, columns: COLS, actor: 'user:u1' }))).id
  const [rowId] = await db.transaction((tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [cName]: 'An', [cTotal]: 100, [cNote]: 'x' }] }))
  tableId = id
  await drain()
  return { id, rowId: rowId! }
}
type On = 'created' | 'updated' | 'both' | undefined
/** Routine thường (workflow=false) hoặc routine ẩn của workflow có bản đang chạy dùng `values` và `cols`. */
async function listen(o: { on?: On; watch?: string[]; filters?: unknown[]; workflow?: boolean; tid?: string } = {}) {
  const tid = o.tid ?? tableId
  const id = `r${++n}`
  await db.insert(schema.bot).values({ id: `b${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  let workflowId: string | undefined
  if (o.workflow) {
    workflowId = `w${id}`
    const g = { steps: [{ id: 's_trig0001', kind: 'trigger.table_row', name: 'Kích hoạt', config: { tableId: tid, filters: [] }, pos: { x: 0, y: 0 } },
      { id: 's_send0001', kind: 'send.message', name: 'Báo', config: { to: 'member', userIds: ['u1'], text: '{{s_trig0001.values.Khách}} ' + [cName, cTotal, cNote].map((c) => `{{s_trig0001.cols.${c}}} {{s_trig0001.before.cols.${c}}}`).join(' ') }, pos: { x: 0, y: 100 } }],
    edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }] }
    await db.insert(schema.workflow).values({ id: workflowId, orgId: 'o1', spaceId: 's1', name: `Quy trình ${id}`, draft: g as never, createdBy: 'u1', status: 'on', runAs: 'u1' })
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId, version: 1, graph: g as never, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, workflowId))
  }
  await db.insert(schema.routine).values({
    id, orgId: 'o1', spaceId: 's1', botId: `b${id}`, name: `Nghe ${id}`, instruction: workflowId ? '' : 'x', kind: workflowId ? 'workflow' : 'routine', workflowId: workflowId ?? null, enabled: true,
    trigger: { kind: 'table_row', tableId: tid, filters: o.filters ?? [], ...(o.on ? { on: o.on } : {}), ...(o.watch ? { watch: o.watch } : {}) } as never,
    timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1',
  })
  return id
}
const created = (tid: string) => db.transaction((tx) => createRows(tx, { tableId: tid, actor: 'user:u1', rows: [{ [cName]: 'Mới', [cTotal]: 7, [cNote]: 'y' }] }))
/** Sự kiện sửa tới hạn: giá trị cũ của các cột trong `before`; `current` là giá trị dòng hiện tại (cho đúng cột đã đổi thật). */
const updated = (tid: string, rowId: string, before: Record<string, unknown>, o: { chain?: { id: string; depth: number; path: string[] } | null; originRoutineId?: string | null } = {}) =>
  db.transaction((tx) => upsertRowUpdated(tx, master, { orgId: 'o1', spaceId: 's1', tableId: tid, rowId, changed: Object.keys(before), before, now: EARLY, ...o }))
const pending = async () => (await db.select().from(schema.dataTableEvent)).filter((e) => e.dispatchedAt === null)
async function drain() { const d = new TableRowDispatcher({ db, master, fire: async () => {}, now: () => NOW }); for (let i = 0; i < 5 && (await pending()).length; i++) await d.tick() }
function harness() {
  const calls: Array<{ id: string; payload: string; chain: unknown }> = []
  const d = new TableRowDispatcher({ db, master, now: () => NOW, fire: async (id, _t, payload, chain) => { calls.push({ id, payload, chain }) } })
  return { calls, d }
}
const skipped = async (rt: string) => (await db.select().from(schema.routineRun).where(and(eq(schema.routineRun.routineId, rt), eq(schema.routineRun.status, 'skipped'))))

// event: 'created' | 'updated'; changed là mã cột của sự kiện sửa
const CASES: Array<{ name: string; on: On; watch?: string[]; ev: 'created' | 'updated'; changed?: string[]; fires: boolean }> = [
  { name: 'không ghi on (routine thường): dòng mới bắn', on: undefined, ev: 'created', fires: true },
  { name: 'không ghi on: dòng sửa không bắn (hành vi cũ giữ nguyên)', on: undefined, ev: 'updated', changed: [cTotal], fires: false },
  { name: 'created: dòng mới bắn', on: 'created', ev: 'created', fires: true },
  { name: 'created: dòng sửa không bắn', on: 'created', ev: 'updated', changed: [cTotal], fires: false },
  { name: 'updated: dòng mới không bắn', on: 'updated', ev: 'created', fires: false },
  { name: 'updated: dòng sửa bắn (watch trống = mọi cột)', on: 'updated', ev: 'updated', changed: [cNote], fires: true },
  { name: 'both: dòng mới bắn', on: 'both', ev: 'created', fires: true },
  { name: 'both: dòng sửa bắn', on: 'both', ev: 'updated', changed: [cName], fires: true },
  { name: 'updated + watch [Tổng], đổi Khách: không bắn', on: 'updated', watch: ['TOTAL'], ev: 'updated', changed: [cName], fires: false },
  { name: 'updated + watch [Tổng], đổi Khách và Tổng: bắn', on: 'updated', watch: ['TOTAL'], ev: 'updated', changed: [cName, cTotal], fires: true },
  { name: 'both + watch [Tổng]: dòng mới vẫn bắn (watch chỉ áp cho sửa)', on: 'both', watch: ['TOTAL'], ev: 'created', fires: true },
  { name: 'both + watch [Tổng]: sửa Ghi chú không bắn', on: 'both', watch: ['TOTAL'], ev: 'updated', changed: [cNote], fires: false },
  { name: 'watch có cột đã xoá + cột còn: cột đã xoá bị bỏ qua, cột còn vẫn bắn', on: 'updated', watch: ['GONE', 'TOTAL'], ev: 'updated', changed: [cTotal], fires: true },
  { name: 'watch có cột đã xoá + cột còn: sửa cột khác không bắn', on: 'updated', watch: ['GONE', 'TOTAL'], ev: 'updated', changed: [cNote], fires: false },
]
for (const c of CASES) for (const workflow of [false, true]) {
  if (workflow && c.on === undefined) continue
  test(`${workflow ? 'workflow' : 'routine'} · ${c.name}`, async () => {
    const { id, rowId } = await setup()
    const watch = c.watch?.map((w) => (w === 'TOTAL' ? cTotal : w))
    const rt = await listen({ on: c.on, watch, workflow })
    if (c.ev === 'created') await created(id); else await updated(id, rowId, Object.fromEntries(c.changed!.map((k) => [k, k === cTotal ? 50 : 'cũ'])))
    const { calls, d } = harness()
    expect(await d.tick()).toBe(c.fires ? 1 : 0)
    expect(calls.map((x) => x.id)).toEqual(c.fires ? [rt] : [])
    expect(await pending()).toHaveLength(0)
  })
}

test('xoá hết cột theo dõi: KHÔNG bắn (không thành mọi cột), ghi lượt skipped có lời báo cấu hình', async () => {
  const { id, rowId } = await setup()
  const rt = await listen({ on: 'updated', watch: ['GONE_1', 'GONE_2'], workflow: true })
  await updated(id, rowId, { [cTotal]: 50 })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(0)
  expect(calls).toHaveLength(0)
  const sk = await skipped(rt)
  expect(sk).toHaveLength(1)
  expect(sk[0]!.note).toBe('Các cột theo dõi đã bị xoá, hãy chọn lại cột theo dõi')
  // cột lưu trữ cũng coi như đã xoá
  const rt2 = await listen({ on: 'updated', watch: [cNote], workflow: true })
  await db.update(schema.dataTable).set({ columns: COLS.map((c) => (c.id === cNote ? { ...c, archived: true } : c)) }).where(eq(schema.dataTable.id, id))
  await updated(id, rowId, { [cNote]: 'cũ' })
  expect(await d.tick()).toBe(0)
  expect((await skipped(rt2)).length).toBe(1)
})

test('bộ lọc xét giá trị mới của dòng (không phải giá trị cũ)', async () => {
  const { id, rowId } = await setup()
  // Dòng hiện Tổng 100; trước khi sửa là 5. Lọc Tổng > 50: khớp theo giá trị mới.
  const hit = await listen({ on: 'updated', filters: [{ column: cTotal, op: 'gt', value: 50 }] })
  const miss = await listen({ on: 'updated', filters: [{ column: cTotal, op: 'lt', value: 50 }] })
  await updated(id, rowId, { [cTotal]: 5 })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(calls.map((c) => c.id)).toEqual([hit])
  expect(calls.map((c) => c.id)).not.toContain(miss)
})

test('payload workflow dòng sửa: event, changed (mã cột), before.cols (mã cột, giá trị cũ); đổi tên cột sau đó before vẫn đúng mã', async () => {
  const { id, rowId } = await setup()
  await listen({ on: 'updated', workflow: true })
  await updated(id, rowId, { [cTotal]: 50, [cNote]: 'cũ' })
  await db.update(schema.dataTable).set({ columns: COLS.map((c) => (c.id === cTotal ? { ...c, name: 'Thành tiền' } : c)) }).where(eq(schema.dataTable.id, id))
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p).toMatchObject({ rowId, event: 'updated', changed: [cNote, cTotal].sort(), before: { cols: { [cTotal]: 50, [cNote]: 'cũ' } } })
  expect(p.values).toMatchObject({ 'Thành tiền': 100 })
  expect(p.cols).toMatchObject({ [cTotal]: 100 })
})

test('payload workflow dòng mới: event created, changed rỗng, before rỗng (hình ổn định cho kích hoạt "cả hai")', async () => {
  const { id } = await setup()
  await listen({ on: 'both', workflow: true })
  await created(id)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(JSON.parse(calls[0]!.payload)).toMatchObject({ event: 'created', changed: [], before: { cols: {} } })
})

test('payload routine thường (dòng mới): giữ nguyên hình cũ, không có event/changed/before', async () => {
  const { id } = await setup()
  await listen({})
  await created(id)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(Object.keys(JSON.parse(calls[0]!.payload)).sort()).toEqual(['rowId', 'table', 'values'])
})

test('trần giờ chung cho dòng mới và dòng sửa: lượt đã chạy trong giờ qua tính cả hai loại, quá trần ghi skipped', async () => {
  const { id, rowId } = await setup()
  const rt = await listen({ on: 'both', workflow: true })
  for (let i = 0; i < TABLE_ROW_HOURLY_LIMIT - 1; i++) await db.insert(schema.routineRun).values({ routineId: rt, orgId: 'o1', spaceId: 's1', scheduledFor: new Date(NOW.getTime() - 60_000 - i), trigger: 'table_row', status: 'done' } as never)
  await created(id)
  await updated(id, rowId, { [cTotal]: 50 })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(calls).toHaveLength(1)
  const sk = await skipped(rt)
  expect(sk).toHaveLength(1)
  expect(sk[0]!.note).toBe(TABLE_ROW_LIMIT_NOTE)
})

test('sự kiện sửa do chính routine đó ghi (origin_routine_id) thì không kích hoạt lại nó; routine khác vẫn nhận', async () => {
  const { id, rowId } = await setup()
  const a = await listen({ on: 'updated', workflow: true })
  const b = await listen({ on: 'updated', workflow: true })
  await updated(id, rowId, { [cTotal]: 50 }, { originRoutineId: a, chain: { id: 'k1', depth: 0, path: ['wa'] } })
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  expect(calls.map((c) => c.id)).toEqual([b])
  expect(calls[0]!.chain).toMatchObject({ id: 'k1', path: ['wa'] })
})

test('workflow sửa chính dòng kích hoạt nó + người sửa trong 10 giây: sự kiện gộp (origin null, path chứa W) → lần chạy bị chặn "Bị chặn" bởi chuỗi; lần chạy thật là nhiễm khi không bị chặn', async () => {
  const { id, rowId } = await setup()
  const engine = new WorkflowEngine({ db, master, now: () => NOW, svc: { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices })
  const projector: any = { onFinish: () => {}, holdText: () => {}, skipRun: () => {}, postSystem: async () => {}, postText: async () => {}, failRun: async () => {} }
  const sch = new Scheduler({ db, master, projector, now: () => NOW, supervisor: { prompt: async () => {} }, workflows: engine })
  const rt = await listen({ on: 'updated', workflow: true })
  const [r] = await db.select().from(schema.routine).where(eq(schema.routine.id, rt))
  const wid = r!.workflowId!
  const d = new TableRowDispatcher({ db, master, fire: (rid, trig, payload, chain) => sch.fire(rid, trig, payload, chain), now: () => NOW })
  // Người sửa tay: chạy bình thường, nhiễm.
  await updated(id, rowId, { [cTotal]: 50 })
  expect(await d.tick()).toBe(1); await sch.idle()
  const runs = () => db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, wid))
  expect((await runs()).map((x) => x.tainted)).toEqual([true])
  // W ghi (origin = W, chuỗi có W) rồi người sửa tiếp trong 10 giây: gộp, nguồn về null, path giữ W.
  const chain = { id: 'ck', depth: 0, path: [wid] }
  await updated(id, rowId, { [cNote]: 'a' }, { originRoutineId: rt, chain })
  await updated(id, rowId, { [cTotal]: 60 })
  const [ev] = await pending()
  expect(ev!.originRoutineId).toBeNull()
  expect((ev!.chain as { path: string[] }).path).toContain(wid)
  expect(await d.tick()).toBe(1); await sch.idle()
  const all = await runs()
  expect(all).toHaveLength(2)
  const blocked = all.find((x) => x.status === 'failed')!
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, blocked.id))
  expect(steps.map((x) => x.error).join('|')).toMatch(/Bị chặn: Chặn vòng/)
  expect(all.filter((x) => x.status === 'succeeded')).toHaveLength(1)
  await sch.stop()
})

/** Chạy qua engine thật một workflow có bước dùng `before.cols` và `cols` của mọi cột; trả trạng thái các lần chạy và lỗi bước. */
async function throughEngine(rt: string) {
  const engine = new WorkflowEngine({ db, master, now: () => NOW, svc: { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices })
  const projector: any = { onFinish: () => {}, holdText: () => {}, skipRun: () => {}, postSystem: async () => {}, postText: async () => {}, failRun: async () => {} }
  const sch = new Scheduler({ db, master, projector, now: () => NOW, supervisor: { prompt: async () => {} }, workflows: engine })
  const d = new TableRowDispatcher({ db, master, fire: (rid, trig, payload, chain) => sch.fire(rid, trig, payload, chain), now: () => NOW })
  const fired = await d.tick(); await sch.idle(); await sch.stop()
  const [r] = await db.select().from(schema.routine).where(eq(schema.routine.id, rt))
  const runs = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, r!.workflowId!))
  const steps = await db.select().from(schema.workflowStepRun)
  return { fired, status: runs.map((x) => x.status), errors: steps.filter((x) => runs.some((y) => y.id === x.runId) && x.error).map((x) => x.error) }
}

test('before.cols qua engine (a): ô trống được điền lần đầu thì before.cols.<mã> là "" (không VAR_MISSING)', async () => {
  const { id, rowId } = await setup()
  const rt = await listen({ on: 'updated', workflow: true })
  await updated(id, rowId, { [cNote]: null })
  expect(await throughEngine(rt)).toEqual({ fired: 1, status: ['succeeded'], errors: [] })
})

test('before.cols qua engine (b): "Cả hai" với dòng mới thì before.cols có đủ mọi cột, đều ""', async () => {
  const { id } = await setup()
  const rt = await listen({ on: 'both', workflow: true })
  await created(id)
  expect(await throughEngine(rt)).toEqual({ fired: 1, status: ['succeeded'], errors: [] })
})

test('before.cols qua engine (c): theo dõi nhiều cột, chỉ một cột đổi: cột không đổi lấy giá trị hiện tại', async () => {
  const { id, rowId } = await setup()
  const rt = await listen({ on: 'updated', watch: [cTotal, cNote], workflow: true })
  await updated(id, rowId, { [cTotal]: 50 })
  expect(await throughEngine(rt)).toEqual({ fired: 1, status: ['succeeded'], errors: [] })
})

test('payload workflow: before.cols đủ mọi cột còn dùng (đổi: cũ, trống thành ""; không đổi: hiện tại; dòng mới: ""); cols cũng có "" cho ô trống', async () => {
  const { id, rowId } = await setup()
  await db.update(schema.dataTableRow).set({ values: { [cName]: 'An', [cTotal]: 100 } }).where(eq(schema.dataTableRow.id, rowId))
  await listen({ on: 'both', workflow: true })
  await updated(id, rowId, { [cNote]: null })
  const [rid] = await created(id)
  const { calls, d } = harness()
  expect(await d.tick()).toBe(2)
  const ps = calls.map((c) => JSON.parse(c.payload))
  const up = ps.find((p) => p.event === 'updated')!, cr = ps.find((p) => p.event === 'created')!
  expect(up.before.cols).toEqual({ [cName]: 'An', [cTotal]: 100, [cNote]: '' })
  expect(up.cols[cNote]).toBe('')
  expect(cr.rowId).toBe(rid)
  expect(cr.before.cols).toEqual({ [cName]: '', [cTotal]: '', [cNote]: '' })
})

test('quá trần 64 KB: bỏ before trước (values và cols nguyên vẹn), không skipped "Dòng quá lớn"', async () => {
  await db.update(schema.routine).set({ enabled: false })
  const cols: Column[] = Array.from({ length: 12 }, (_, i) => ({ id: newColumnId(), name: `Rộng ${i}`, type: 'text' as const }))
  const tid = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `Rộng ${++n}`, columns: cols, actor: 'user:u1' }))).id
  const [rowId] = await db.transaction((tx) => createRows(tx, { tableId: tid, actor: 'user:u1', rows: [{ [cols[0]!.id]: 'a' }] }))
  // 12 ô x 2400 ký tự: values + cols = ~58 KB (vừa trần), thêm before 12 x 1000 thì vượt.
  const big = Object.fromEntries(cols.map((c) => [c.id, 'a'.repeat(2400)]))
  await db.update(schema.dataTableRow).set({ values: big }).where(eq(schema.dataTableRow.id, rowId!))
  tableId = tid
  await drain()
  const rt = await listen({ on: 'updated', workflow: true, tid })
  await updated(tid, rowId!, Object.fromEntries(cols.map((c) => [c.id, 'b'.repeat(1000)])))
  const { calls, d } = harness()
  expect(await d.tick()).toBe(1)
  const p = JSON.parse(calls[0]!.payload)
  expect(p.before).toBeUndefined()
  expect(p.event).toBe('updated')
  expect(p.cols[cols[0]!.id]).toHaveLength(2400)
  expect(await skipped(rt)).toHaveLength(0)
})

test('xoá hết cột theo dõi: lượt skipped chỉ ghi một lần mỗi giờ dù nhiều sự kiện', async () => {
  const { id, rowId } = await setup()
  const rt = await listen({ on: 'updated', watch: ['GONE'], workflow: true })
  const [r2] = await db.transaction((tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [cName]: 'B' }] }))
  await drain()
  await updated(id, rowId, { [cTotal]: 50 }); await updated(id, r2!, { [cTotal]: 1 })
  const { d } = harness()
  expect(await d.tick()).toBe(0)
  expect(await skipped(rt)).toHaveLength(1)
})
