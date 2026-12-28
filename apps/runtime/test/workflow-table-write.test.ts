// NC19 Task 13: bước "Ghi vào bảng".
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { archiveTable, createDb, createRoutine, createRows, createTable, deleteRows, lockTable, updateRow, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, type Db } from '@aris/db'
import { newColumnId, newOptionId, type Column } from '@aris/contracts/tables'
import type { Graph } from '@aris/contracts/workflows'
import type { Chain } from '@aris/contracts/workflow-chain'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'
import { tableWrite } from '../src/workflows/steps/table-write.ts'
import type { StepCtx, StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine

const cName = newColumnId(), cTotal = newColumnId(), cStatus = newColumnId(), cNote = newColumnId()
const oNew = newOptionId(), oDone = newOptionId()
let tableId = '', otherSpaceTable = '', requiredTable = '', cReq = ''

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', WR = 's_write001'
const graph = (cfg: Record<string, unknown>) => ({
  steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(WR, 'table.write', 'Ghi đơn', cfg)],
  edges: [edge(TRIG, 'next', WR)],
}) as Graph

let n = 0
let lastWorkflow = ''
async function go(cfg: Record<string, unknown>, o: { mode?: 'real' | 'test'; hidden?: boolean; on?: 'updated' | 'both'; chain?: Chain } = {}) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  lastWorkflow = id
  const g = graph(cfg)
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Ghi đơn', draft: g, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  if (o.hidden) {
    await db.insert(schema.bot).values({ id: `b-${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${id}` })
    await db.insert(schema.routine).values({
      id: `r-${id}`, orgId: 'o1', spaceId: 's1', botId: `b-${id}`, name: `wf ${id}`, instruction: '', kind: 'workflow', workflowId: id, enabled: true,
      trigger: { kind: 'table_row', tableId, filters: [], ...(o.on ? { on: o.on } : {}) }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1',
    })
  }
  const r = await engine.start({ workflowId: id, mode: o.mode ?? 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', ...(o.chain ? { chain: o.chain } : {}) })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, r.runId)).orderBy(asc(schema.workflowStepRun.seq))
  const wr = steps.find((s) => s.stepId === WR)!
  const out = (await db.transaction(async (tx) => (await stepRunsOf(tx, master, run!)).find((x) => x.stepId === WR)!.outputData)) as { rowId?: string } | null
  return { wr, out, run: run! }
}
const rowsOf = (tid = tableId) => db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, tid)).orderBy(asc(schema.dataTableRow.createdAt), asc(schema.dataTableRow.id))
const seed = async (vals: Record<string, unknown>[], at?: Date) => {
  const ids = await db.transaction((tx) => createRows(tx, { tableId, rows: vals, actor: 'user:u1' }))
  if (at) for (const id of ids) await db.update(schema.dataTableRow).set({ createdAt: at }).where(eq(schema.dataTableRow.id, id))
  return ids
}
const rowOf = async (id: string) => (await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, id)))[0]!

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 's2', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.spaceKey).values(['s1', 's2'].map((s) => ({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })))
  const columns: Column[] = [
    { id: cName, name: 'Khách', type: 'text' },
    { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oNew, label: 'Mới', color: 'blue' }, { id: oDone, label: 'Xong', color: 'green' }] } },
    { id: cNote, name: 'Ghi chú', type: 'text' },
  ]
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns, actor: 'user:u1' }))).id
  otherSpaceTable = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's2', name: 'Bảng space khác', columns, actor: 'user:u1' }))).id
  cReq = newColumnId()
  requiredTable = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Bảng bắt buộc', columns: [{ id: cReq, name: 'Mã', type: 'text', required: true }, { id: cNote, name: 'Ghi chú', type: 'text' }], actor: 'user:u1' }))).id
  engine = new WorkflowEngine({ db, master, svc })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('add: có dòng mới, giá trị chữ chuẩn hoá theo kiểu cột, lịch sử actor workflow:<id>, đầu ra { rowId }', async () => {
  const before = (await rowsOf()).length
  const r = await go({ tableId, mode: 'add', values: { [cName]: 'An Phát', [cTotal]: '7.000.000', [cStatus]: 'xong' } })
  expect(r.wr.status).toBe('succeeded')
  const rows = await rowsOf()
  expect(rows).toHaveLength(before + 1)
  const row = rows.find((x) => x.id === r.out!.rowId)!
  expect(row.values).toEqual({ [cName]: 'An Phát', [cTotal]: 7_000_000, [cStatus]: oDone })
  expect(row.createdBy).toBe(`workflow:${lastWorkflow}`)
  const [h] = await db.select().from(schema.dataTableHistory).where(and(eq(schema.dataTableHistory.rowId, row.id), eq(schema.dataTableHistory.op, 'create')))
  expect(h!.actor).toBe(`workflow:${lastWorkflow}`)
})

test('add: ô trống ở cột không bắt buộc bị bỏ (như tool bot); cột bắt buộc trống → INVALID_VALUE, không có dòng', async () => {
  const r = await go({ tableId, mode: 'add', values: { [cName]: 'Bình', [cNote]: '' } })
  expect(r.wr.status).toBe('succeeded')
  expect((await rowOf(r.out!.rowId!)).values).toEqual({ [cName]: 'Bình' })
  const reqBefore = (await rowsOf(requiredTable)).length
  const bad = await go({ tableId: requiredTable, mode: 'add', values: { [cReq]: '', [cNote]: 'x' } })
  expect(bad.wr).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(bad.wr.error).toMatch(/^Cột Mã: /)
  expect(await rowsOf(requiredTable)).toHaveLength(reqBefore)
})

test('sự kiện row_created mang origin_routine_id = routine ẩn; dispatcher thật không kích hoạt lại workflow, routine thường vẫn nhận', async () => {
  // Làm sạch các sự kiện còn treo của các test trước.
  await new TableRowDispatcher({ db, master, fire: async () => {} }).tick()
  await db.insert(schema.bot).values({ id: 'b-norm', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  const normal = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b-norm', name: 'Xử lý đơn', instruction: 'Xử lý', trigger: { kind: 'table_row', tableId, filters: [] }, createdBy: 'user:u1', now: new Date() }))
  const r = await go({ tableId, mode: 'add', values: { [cName]: 'Có routine ẩn' } }, { hidden: true })
  const events = (await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.rowId, r.out!.rowId!)))
  expect(events).toHaveLength(1)
  expect(events[0]!.originRoutineId).toBe(`r-${lastWorkflow}`)
  const calls: string[] = []
  await new TableRowDispatcher({ db, master, fire: async (id) => { calls.push(id) } }).tick()
  expect(calls).not.toContain(`r-${lastWorkflow}`)
  expect(calls).toContain(normal.id)
  // Không có routine ẩn (workflow chưa có kích hoạt kiểu bảng): origin null.
  const r2 = await go({ tableId, mode: 'add', values: { [cName]: 'Không routine ẩn' } })
  expect((await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.rowId, r2.out!.rowId!)))[0]!.originRoutineId).toBeNull()
})

test('NC25b: sửa dòng khi bảng có kích hoạt nghe sửa: sự kiện row_updated mang routine ẩn và chuỗi của lần chạy', async () => {
  const [id] = await seed([{ [cName]: 'Sửa bởi workflow', [cTotal]: 1 }])
  const chain: Chain = { id: randomUUID(), depth: 0, path: ['w-goc'] }
  const r = await go({ tableId, mode: 'update_by_id', rowId: id, values: { [cTotal]: '2' } }, { hidden: true, on: 'both', chain })
  expect(r.wr.status).toBe('succeeded')
  expect(r.run.chain).toBeTruthy()
  const ev = (await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.rowId, id!))).filter((e) => e.kind === 'row_updated')
  expect(ev).toEqual([expect.objectContaining({ originRoutineId: `r-${lastWorkflow}`, chain: r.run.chain, changed: [cTotal] })])
  await db.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, `r-${lastWorkflow}`))
})

test('cột chọn nhận giá trị lạ → INVALID_VALUE có tên cột, không ghi dòng', async () => {
  const before = (await rowsOf()).length
  const r = await go({ tableId, mode: 'add', values: { [cName]: 'X', [cStatus]: 'Không có nhãn này' } })
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(r.wr.error).toMatch(/^Cột Trạng thái: /)
  // B4: lời lỗi lên bước không chứa giá trị người dùng điền, vẫn nêu các nhãn cho phép.
  expect(r.wr.error).not.toContain('Không có nhãn này')
  expect(r.wr.error).toContain('Các nhãn:')
  expect(await rowsOf()).toHaveLength(before)
})

test('số không đọc được → INVALID_VALUE', async () => {
  const r = await go({ tableId, mode: 'add', values: { [cTotal]: 'nhiều lắm' } })
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(r.wr.error).toMatch(/^Cột Tổng: /)
  expect(r.wr.error).not.toContain('nhiều lắm')
})

test('N4: giá trị chứa dấu nháy kép (Nguyễn "Tèo") cũng bị che hết, không lòi nửa sau', async () => {
  const r = await go({ tableId, mode: 'add', values: { [cTotal]: 'Nguyễn "Tèo" bí mật' } })
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  expect(r.wr.error).not.toContain('Tèo')
  expect(r.wr.error).not.toContain('bí mật')
  expect(r.wr.error).not.toContain('Nguyễn')
})

test('update_by_match: hai dòng cùng giá trị khớp → sửa dòng mới hơn, dòng cũ giữ nguyên', async () => {
  const [oldId] = await seed([{ [cName]: 'Trùng Tên', [cNote]: 'cũ' }], new Date('2026-01-01T00:00:00Z'))
  const [newId] = await seed([{ [cName]: 'Trùng Tên', [cNote]: 'mới' }], new Date('2026-06-01T00:00:00Z'))
  const r = await go({ tableId, mode: 'update_by_match', match: { columnId: cName, value: 'Trùng Tên' }, values: { [cStatus]: 'Xong', [cNote]: 'đã sửa' } })
  expect(r.wr.status).toBe('succeeded')
  expect(r.out).toEqual({ rowId: newId })
  expect((await rowOf(newId!)).values).toMatchObject({ [cStatus]: oDone, [cNote]: 'đã sửa' })
  expect((await rowOf(oldId!)).values).toEqual({ [cName]: 'Trùng Tên', [cNote]: 'cũ' })
  const [h] = await db.select().from(schema.dataTableHistory).where(and(eq(schema.dataTableHistory.rowId, newId!), eq(schema.dataTableHistory.op, 'update')))
  expect(h!.actor).toBe(`workflow:${lastWorkflow}`)
})

test('update_by_match không khớp dòng nào → ROW_NOT_FOUND', async () => {
  const r = await go({ tableId, mode: 'update_by_match', match: { columnId: cName, value: 'Không ai tên này' }, values: { [cNote]: 'x' } })
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'ROW_NOT_FOUND' })
})

test('update_by_id: sửa đúng dòng, ô trống xoá giá trị ô; mã lạ → ROW_NOT_FOUND', async () => {
  const [id] = await seed([{ [cName]: 'Theo mã', [cNote]: 'sẽ xoá' }])
  const r = await go({ tableId, mode: 'update_by_id', rowId: id, values: { [cTotal]: '15', [cNote]: '' } })
  expect(r.wr.status).toBe('succeeded')
  expect(r.out).toEqual({ rowId: id })
  expect((await rowOf(id!)).values).toEqual({ [cName]: 'Theo mã', [cTotal]: 15 })
  const lost = await go({ tableId, mode: 'update_by_id', rowId: randomUUID(), values: { [cNote]: 'x' } })
  expect(lost.wr).toMatchObject({ status: 'failed', errorCode: 'ROW_NOT_FOUND' })
})

test('bảng đã lưu trữ, bảng space khác, bảng không có, cột không còn → TABLE_CHANGED', async () => {
  const arch = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Sắp lưu trữ', columns: [{ id: cName, name: 'Khách', type: 'text' }], actor: 'user:u1' }))).id
  await db.transaction((tx) => archiveTable(tx, { tableId: arch, actor: 'user:u1' }))
  for (const tid of [arch, otherSpaceTable, 'khong-co-bang']) {
    const r = await go({ tableId: tid, mode: 'add', values: { [cName]: 'x' } })
    expect(r.wr, tid).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  }
  expect(await rowsOf(otherSpaceTable)).toHaveLength(0)
  const col = await go({ tableId, mode: 'add', values: { c_da_xoa: 'x' } })
  expect(col.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  expect(col.wr.error).toMatch(/^Bảng hoặc cột không còn: .*c_da_xoa/)
  const mcol = await go({ tableId, mode: 'update_by_match', match: { columnId: 'c_da_xoa', value: 'x' }, values: { [cNote]: 'x' } })
  expect(mcol.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
})

test('chạy thử (mode test) cũng ghi thật', async () => {
  const before = (await rowsOf()).length
  const r = await go({ tableId, mode: 'add', values: { [cName]: 'Chạy thử' } }, { mode: 'test' })
  expect(r.wr.status).toBe('succeeded')
  expect(await rowsOf()).toHaveLength(before + 1)
})

test('update_by_match: giá trị match qua chuẩn hoá dạng lưu (chữ có khoảng trắng và \\u0000, số làm tròn, ngày giờ, nhãn chọn, chọn nhiều)', async () => {
  const cT = newColumnId(), cN = newColumnId(), cD = newColumnId(), cS = newColumnId(), cM = newColumnId(), cX = newColumnId()
  const oa = newOptionId(), ob = newOptionId(), m1 = newOptionId(), m2 = newOptionId()
  const cols: Column[] = [
    { id: cT, name: 'Tên', type: 'text' }, { id: cN, name: 'SL', type: 'number', number: { decimals: 0 } },
    { id: cD, name: 'Hẹn', type: 'date', date: { withTime: true } },
    { id: cS, name: 'Loại', type: 'select', select: { multi: false, options: [{ id: oa, label: 'Xong', color: 'green' }, { id: ob, label: 'Mới', color: 'blue' }] } },
    { id: cM, name: 'Nhãn', type: 'select', select: { multi: true, options: [{ id: m1, label: 'Nóng', color: 'red' }, { id: m2, label: 'Gấp', color: 'blue' }] } },
    { id: cX, name: 'Cột cũ', type: 'text' },
  ]
  const tid = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Bảng match', columns: cols, actor: 'user:u1' }))).id
  const [target] = await db.transaction((tx) => createRows(tx, { tableId: tid, actor: 'user:u1', rows: [{ [cT]: 'Nguyễn', [cN]: 8, [cD]: '2026-12-01T09:00', [cS]: oa, [cM]: [m1, m2] }] }))
  await db.transaction((tx) => createRows(tx, { tableId: tid, actor: 'user:u1', rows: [{ [cT]: 'Khác', [cN]: 1, [cS]: ob }] }))
  // \u0000 không lưu được trong đồ (jsonb), chỉ đến được bước qua biến đã giải: gọi handler thẳng với config đã giải.
  const direct = (match: { columnId: string; value: string }) => db.transaction((tx) => tableWrite.run({
    tx, workflow: { id: 'w-direct', spaceId: 's1' }, config: { tableId: tid, mode: 'update_by_match', match, values: { [cX]: 'ok' } },
  } as unknown as StepCtx))
  const hit = async (match: { columnId: string; value: string }) => {
    if (!match.value.includes('\u0000')) return (await go({ tableId: tid, mode: 'update_by_match', match, values: { [cX]: 'ok' } })).wr
    const r = await direct(match)
    return 'error' in r ? { status: 'failed', errorCode: r.error.code, error: r.error.message } : { status: 'succeeded' as const }
  }
  for (const m of [{ columnId: cT, value: '  Nguyễn  ' }, { columnId: cT, value: 'Nguy\u0000ễn' }, { columnId: cN, value: '7,6' }, { columnId: cD, value: '01/12/2026 09:00' },
    { columnId: cS, value: 'xong' }, { columnId: cM, value: 'nóng' }, { columnId: cM, value: 'Gấp' }]) {
    expect(await hit(m), JSON.stringify(m)).toMatchObject({ status: 'succeeded' })
    expect((await rowOf(target!)).values[cX]).toBe('ok')
    await db.update(schema.dataTableRow).set({ values: { ...(await rowOf(target!)).values, [cX]: undefined } }).where(eq(schema.dataTableRow.id, target!))
  }
  // Chỉ có \u0000 → rỗng sau chuẩn hoá → không khớp, không lỗi Postgres.
  expect(await hit({ columnId: cT, value: '\u0000' })).toMatchObject({ status: 'failed', errorCode: 'ROW_NOT_FOUND' })
  // Giá trị match sai kiểu / nhãn lạ → INVALID_VALUE có tiền tố tên cột.
  const badNum = await hit({ columnId: cN, value: 'nhiều' })
  expect(badNum).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' }); expect(badNum.error).toMatch(/^Cột SL: /)
  expect((await hit({ columnId: cS, value: 'Lạ' })).error).toMatch(/^Cột Loại: /)
  // Nhánh sửa: giá trị sai ở update_by_id.
  const upd = await go({ tableId: tid, mode: 'update_by_id', rowId: target, values: { [cN]: 'abc' } })
  expect(upd.wr).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' }); expect(upd.wr.error).toMatch(/^Cột SL: /)
  // Cột xoá mềm: TABLE_CHANGED, in tên cột.
  await db.update(schema.dataTable).set({ columns: cols.map((c) => (c.id === cX ? { ...c, archived: true } : c)) }).where(eq(schema.dataTable.id, tid))
  const arch = await go({ tableId: tid, mode: 'add', values: { [cX]: 'x' } })
  expect(arch.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' }); expect(arch.wr.error).toBe('Bảng hoặc cột không còn: cột Cột cũ')
  const archMatch = await go({ tableId: tid, mode: 'update_by_match', match: { columnId: cX, value: 'x' }, values: { [cT]: 'y' } })
  expect(archMatch.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
})

/** Giao dịch khác giữ khoá bảng, làm `change`, rồi commit sau khi bước đã bị chặn chờ khoá. */
async function concurrently<T>(tid: string, change: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<void>, step: () => Promise<T>): Promise<T> {
  let release!: () => void, locked!: () => void
  const gate = new Promise<void>((r) => { release = r }), ready = new Promise<void>((r) => { locked = r })
  const holder = db.transaction(async (tx) => { await lockTable(tx, tid); await change(tx); locked(); await gate })
  await ready
  const running = step()
  await new Promise((r) => setTimeout(r, 400))
  release(); await holder
  return running
}
async function freshTable() {
  const cols: Column[] = [{ id: cName, name: 'Khách', type: 'text' }, { id: cNote, name: 'Ghi chú', type: 'text' }]
  const id = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: `Khoá ${++n}`, columns: cols, actor: 'user:u1' }))).id
  return { id, cols }
}

test('khoá bảng trước khi đọc: bảng bị giao dịch khác lưu trữ lúc bước chờ khoá → TABLE_CHANGED', async () => {
  const { id } = await freshTable()
  const r = await concurrently(id, (tx) => archiveTable(tx, { tableId: id, actor: 'user:u1' }), () => go({ tableId: id, mode: 'add', values: { [cName]: 'x' } }))
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  expect(await rowsOf(id)).toHaveLength(0)
})

test('khoá bảng trước khi đọc: cột bị giao dịch khác xoá mềm lúc bước chờ khoá → TABLE_CHANGED, không ghi', async () => {
  const { id, cols } = await freshTable()
  const r = await concurrently(id, async (tx) => { await tx.update(schema.dataTable).set({ columns: cols.map((c) => (c.id === cNote ? { ...c, archived: true } : c)) }).where(eq(schema.dataTable.id, id)) },
    () => go({ tableId: id, mode: 'add', values: { [cName]: 'x', [cNote]: 'y' } }))
  expect(r.wr).toMatchObject({ status: 'failed', errorCode: 'TABLE_CHANGED' })
  expect(await rowsOf(id)).toHaveLength(0)
})

test('khoá bảng trước khi tìm dòng: dòng bị giao dịch khác đổi giá trị hoặc xoá lúc bước chờ khoá → ROW_NOT_FOUND', async () => {
  const { id } = await freshTable()
  const [a, b] = await db.transaction((tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [cName]: 'Cũ' }, { [cName]: 'Sẽ xoá' }] }))
  const byMatch = await concurrently(id, async (tx) => { await updateRow(tx, { tableId: id, rowId: a!, values: { [cName]: 'Đã đổi' }, actor: 'user:u1', master, chain: null, originRoutineId: null }) },
    () => go({ tableId: id, mode: 'update_by_match', match: { columnId: cName, value: 'Cũ' }, values: { [cNote]: 'x' } }))
  expect(byMatch.wr).toMatchObject({ status: 'failed', errorCode: 'ROW_NOT_FOUND' })
  const byId = await concurrently(id, async (tx) => { await deleteRows(tx, { tableId: id, rowIds: [b!], actor: 'user:u1' }) },
    () => go({ tableId: id, mode: 'update_by_id', rowId: b, values: { [cNote]: 'x' } }))
  expect(byId.wr).toMatchObject({ status: 'failed', errorCode: 'ROW_NOT_FOUND' })
  expect((await rowOf(a!)).values[cNote]).toBeUndefined()
})
