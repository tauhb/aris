// Tool bảng của bot (NC18): schema bridge, đọc, ghi theo tên, lỗi tự sửa được, đổi cấu trúc, cách ly space.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createRows, createTable, getTable, type IssueTable, insertRun, insertStepRun, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { newColumnId, newOptionId, type Column } from '@aris/contracts/tables'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { CHILD_TOOLS, GUEST_ALLOWED, TABLE_TOOLS } from '../bridge/index.js'
import { TableTools, fileNamesOf, isTableCall, type TableCall } from '../src/table-tools.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, tt: TableTools
let tableId = '', archivedId = '', otherId = ''
const cStatus = newColumnId(), cTotal = newColumnId(), cName = newColumnId(), cOwner = newColumnId(), cFile = newColumnId()
const botFiles = new Map<string, Buffer>()
const reads: string[] = []
const oNew = newOptionId(), oDone = newOptionId()

const call = async (tool: TableCall['tool'], args: Record<string, unknown> = {}, o: { scope?: string; botId?: string; runId?: string } = {}) => {
  const r = await tt.handleCall(o.scope ?? 'space:s1', { type: 'computer.call', callId: 'c1', botId: o.botId ?? 'b1', runId: o.runId, tool, args } as never)
  return { ok: r.ok, text: r.text, json: r.ok ? JSON.parse(r.text) : null }
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'o1' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Na' }])
  const columns: Column[] = [
    { id: cName, name: 'Khách', type: 'text' },
    { id: cStatus, name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: oNew, label: 'Mới', color: 'blue' }, { id: oDone, label: 'Xong', color: 'green' }] } },
    { id: cTotal, name: 'Tổng', type: 'number', number: { decimals: 0 } },
    { id: cOwner, name: 'Phụ trách', type: 'person', person: { multi: false } },
    { id: cFile, name: 'Hoá đơn', type: 'file' },
  ]
  tableId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', description: 'Đơn của khách', columns, actor: 'user:u1' }))).id
  archivedId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Cũ', actor: 'user:u1' }))).id
  await db.update(schema.dataTable).set({ archivedAt: new Date() }).where(eq(schema.dataTable.id, archivedId))
  otherId = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's2', name: 'Riêng s2', actor: 'user:u1' }))).id
  await db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [
    { [cName]: 'An', [cStatus]: oNew, [cTotal]: 100 }, { [cName]: 'Bình', [cStatus]: oDone, [cTotal]: 500 }, { [cName]: 'Chi', [cStatus]: oNew, [cTotal]: 300 },
  ] }))
  tt = new TableTools({ db, master, readBotFile: async (_m, path) => {
    reads.push(path)
    const f = botFiles.get(path)
    if (!f) throw new Error(`không có ${path}`)
    return { name: path.split('/').at(-1)!, mime: 'application/pdf', data: f }
  } })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('schema: TABLE_TOOLS đủ 9 tool; không có trong GUEST_ALLOWED; tool ghi không có trong CHILD_TOOLS', () => {
  expect(TABLE_TOOLS.map((x: { name: string }) => x.name)).toEqual(['list_tables', 'describe_table', 'query_table', 'get_row', 'add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns'])
  expect(TABLE_TOOLS.map((x: { call: string }) => x.call)).toEqual(['table.list', 'table.describe', 'table.query', 'table.get', 'table.add', 'table.update', 'table.delete', 'table.create', 'table.columns'])
  for (const x of TABLE_TOOLS) { expect(x.parameters.additionalProperties).toBe(false); expect(isTableCall(x.call)).toBe(true) }
  const by = (n: string) => TABLE_TOOLS.find((x: { name: string }) => x.name === n).parameters.properties
  expect(by('add_rows').rows.maxItems).toBe(50)
  expect(by('query_table').limit.maximum).toBe(100)
  for (const x of TABLE_TOOLS) expect(GUEST_ALLOWED.has(x.name)).toBe(false)
  for (const n of ['list_tables', 'describe_table', 'query_table', 'get_row']) expect(CHILD_TOOLS.has(n)).toBe(true)
  for (const n of ['add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns']) expect(CHILD_TOOLS.has(n)).toBe(false)
  expect(isTableCall('app.list')).toBe(false)
})

test('list_tables bỏ bảng lưu trữ; describe_table trả nhãn lựa chọn', async () => {
  const l = await call('table.list')
  expect(l.json.map((x: { name: string }) => x.name)).toEqual(['Đơn hàng'])
  expect(l.json[0]).toMatchObject({ rows: 3, columns: ['Khách', 'Trạng thái', 'Tổng', 'Phụ trách', 'Hoá đơn'] })
  expect((await call('table.list', { search: 'zzz' })).json).toEqual([])
  const d = await call('table.describe', { table: 'đơn HÀNG' })
  expect(d.json).toMatchObject({ name: 'Đơn hàng', description: 'Đơn của khách', rows: 3, views: [{ name: 'Tất cả', kind: 'grid' }] })
  expect(d.json.columns.find((x: { name: string }) => x.name === 'Trạng thái')).toEqual({ name: 'Trạng thái', type: 'select', multi: false, options: ['Mới', 'Xong'] })
  expect(d.json.columns.find((x: { name: string }) => x.name === 'Tổng')).toEqual({ name: 'Tổng', type: 'number', decimals: 0 })
  const gone = await call('table.describe', { table: 'Cũ' })
  expect(gone.ok).toBe(false); expect(gone.text).toMatch(/^\[NOT_FOUND\]/)
})

test('query_table theo tên cột và nhãn: lọc Trạng thái = "Mới", sắp xếp Tổng giảm', async () => {
  const q = await call('table.query', { table: tableId, filters: [{ column: 'trạng thái', op: 'is', value: 'Mới' }], sort: [{ column: 'Tổng', dir: 'desc' }] })
  expect(q.json.total).toBe(2)
  expect(q.json.rows.map((r: { values: Record<string, unknown> }) => r.values)).toEqual([
    { Khách: 'Chi', 'Trạng thái': 'Mới', Tổng: 300 }, { Khách: 'An', 'Trạng thái': 'Mới', Tổng: 100 },
  ])
  expect(q.json.rows[0]).toMatchObject({ revision: 1 }); expect(typeof q.json.rows[0].id).toBe('string')
  const one = await call('table.get', { table: 'Đơn hàng', row_id: q.json.rows[0].id })
  expect(one.json.values.Khách).toBe('Chi')
  const miss = await call('table.query', { table: 'Đơn hàng', filters: [{ column: 'Trạng thái', op: 'is', value: 'Không có' }] })
  expect(miss.text).toMatch(/^\[INVALID\].*Các nhãn: Mới, Xong/)
})

test('add_rows theo tên: tạo dòng, actor bot:<id>, sự kiện có originRoutineId khi lượt là routine', async () => {
  const a = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: 'Dũng', 'Trạng thái': 'xong', Tổng: '1.500', 'Phụ trách': 'lan@x.vn' } }] })
  expect(a.ok).toBe(true); expect(a.json.ids).toHaveLength(1)
  const [row] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, a.json.ids[0]))
  expect(row).toMatchObject({ createdBy: 'bot:b1', updatedBy: 'bot:b1', originRoutineId: null })
  expect(row!.values).toMatchObject({ [cName]: 'Dũng', [cStatus]: oDone, [cTotal]: 1500, [cOwner]: 'u1' })
  // lượt routine
  await db.insert(schema.routine).values({ id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Báo cáo', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh', trigger: { kind: 'manual' }, createdBy: 'u1' } as never)
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.run).values({ id: 'run1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' } as never)
  await db.insert(schema.routineRun).values({ id: 'rr1', orgId: 'o1', spaceId: 's1', routineId: 'r1', runId: 'run1', scheduledFor: new Date(), trigger: 'manual' } as never)
  const b = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: 'Em' } }] }, { runId: 'run1' })
  expect(b.ok).toBe(true)
  const [r2] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, b.json.ids[0]))
  expect(r2!.originRoutineId).toBe('r1')
  const ev = await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.rowId, b.json.ids[0]))
  expect(ev[0]).toMatchObject({ kind: 'row_created', originRoutineId: 'r1' })
})

test('add_rows trong lượt bot của bước bot.task: dòng mang mã routine ẩn của workflow (kể cả lượt của lần chạy lại)', async () => {
  await db.insert(schema.workflow).values({ id: 'wf-bt', orgId: 'o1', spaceId: 's1', name: 'Giao bot', draft: { steps: [], edges: [] }, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.routine).values({ id: 'r-wf-bt', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'wf', instruction: '', kind: 'workflow', workflowId: 'wf-bt', enabled: true, trigger: { kind: 'table_row', tableId, filters: [] }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1' })
  await db.insert(schema.thread).values({ id: 'th-bt', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.run).values([{ id: 'bot-run-1', orgId: 'o1', spaceId: 's1', threadId: 'th-bt', botId: 'b1' }, { id: 'bot-run-2', orgId: 'o1', spaceId: 's1', threadId: 'th-bt', botId: 'b1' }] as never)
  await db.transaction(async (tx) => {
    const [w] = await tx.select().from(schema.workflow).where(eq(schema.workflow.id, 'wf-bt'))
    const run = await insertRun(tx, master, { workflow: w!, versionId: null, graphSnapshot: { steps: [], edges: [] }, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', testedStepId: null, status: 'running' })
    const s1 = await insertStepRun(tx, master, { run, stepId: 's_bot00001', input: null })
    await tx.update(schema.workflowStepRun).set({ botRunId: 'bot-run-1' }).where(eq(schema.workflowStepRun.id, s1.id))
    const s2 = await insertStepRun(tx, master, { run, stepId: 's_bot00001', input: null })
    await tx.update(schema.workflowStepRun).set({ botRunId: 'bot-run-2' }).where(eq(schema.workflowStepRun.id, s2.id))
  })
  for (const runId of ['bot-run-1', 'bot-run-2']) {
    const a = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: `bot ${runId}` } }] }, { runId })
    expect(a.ok).toBe(true)
    const [row] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, a.json.ids[0]))
    expect(row!.originRoutineId).toBe('r-wf-bt')
  }
  // Routine ẩn đã lưu trữ thì không mang mã.
  await db.update(schema.routine).set({ archivedAt: new Date() }).where(eq(schema.routine.id, 'r-wf-bt'))
  const b = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: 'sau lưu trữ' } }] }, { runId: 'bot-run-1' })
  expect((await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, b.json.ids[0])))[0]!.originRoutineId).toBeNull()
})

test('update_row khi bảng có kích hoạt nghe sửa: sự kiện row_updated mang chuỗi và routine của lượt; lượt chat thì không', async () => {
  const chain = { id: 'ch-tt', depth: 1, path: ['wa', 'wb'] }
  await db.update(schema.routineRun).set({ chain }).where(eq(schema.routineRun.id, 'rr1'))
  await db.insert(schema.routine).values({ id: 'r-nghe-sua', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Nghe sửa', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh',
    trigger: { kind: 'table_row', tableId, filters: [], on: 'updated' }, createdBy: 'user:u1' })
  const [ra, rb] = await db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [cName]: 'Sửa A' }, { [cName]: 'Sửa B' }] }))
  expect((await call('table.update', { table: 'Đơn hàng', row_id: ra, values: { Tổng: 9 } }, { runId: 'run1' })).ok).toBe(true)
  expect((await call('table.update', { table: 'Đơn hàng', row_id: rb, values: { Tổng: 8 } })).ok).toBe(true)
  const ev = async (rowId: string) => (await db.select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.rowId, rowId))).filter((e) => e.kind === 'row_updated')
  expect(await ev(ra!)).toEqual([expect.objectContaining({ originRoutineId: 'r1', chain, changed: [cTotal] })])
  expect(await ev(rb!)).toEqual([expect.objectContaining({ originRoutineId: null, chain: null, changed: [cTotal] })])
  await db.delete(schema.routine).where(eq(schema.routine.id, 'r-nghe-sua'))
})

test('add_rows tên cột sai: [INVALID] kèm danh sách cột; giá trị tệp chưa hỗ trợ; quá 50 dòng', async () => {
  const bad = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Không có': 1 } }] })
  expect(bad.ok).toBe(false)
  expect(bad.text).toBe('[INVALID] Cột "Không có" không có. Các cột: Khách, Trạng thái, Tổng, Phụ trách, Hoá đơn.')
  const many = await call('table.add', { table: 'Đơn hàng', rows: Array.from({ length: 51 }, () => ({ values: { Khách: 'x' } })) })
  expect(many.text).toMatch(/^\[LIMIT\]/)
  const noTable = await call('table.add', { table: 'Không bảng', rows: [{ values: {} }] })
  expect(noTable.text).toMatch(/^\[NOT_FOUND\].*list_tables/)
})

test('update_row sai expected_revision: [CONFLICT]; đúng thì sửa và tăng revision', async () => {
  const q = await call('table.query', { table: 'Đơn hàng', search: 'Bình' })
  const id = q.json.rows[0].id
  const bad = await call('table.update', { table: 'Đơn hàng', row_id: id, values: { Tổng: 1 }, expected_revision: 99 })
  expect(bad.ok).toBe(false); expect(bad.text).toMatch(/^\[CONFLICT\]/)
  const ok = await call('table.update', { table: 'Đơn hàng', row_id: id, values: { Tổng: 600, 'Trạng thái': 'Mới' }, expected_revision: 1 })
  expect(ok.json).toEqual({ id, revision: 2 })
  const [row] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, id))
  expect(row!.updatedBy).toBe('bot:b1')
  expect((await call('table.get', { table: 'Đơn hàng', row_id: id })).json.values).toMatchObject({ Khách: 'Bình', Tổng: 600, 'Trạng thái': 'Mới' })
  const del = await call('table.delete', { table: 'Đơn hàng', row_ids: [id] })
  expect(del.json).toEqual({ deleted: 1 })
})

test('create_table và change_table_columns (thêm cột, đổi tên, thêm nhãn)', async () => {
  const c = await call('table.create', { name: 'Việc', description: 'Việc cần làm', columns: [
    { name: 'Việc', type: 'text' }, { name: 'Mức', type: 'select', options: ['Cao', 'Thấp'] }, { name: 'Hạn', type: 'date', withTime: true }, { name: 'Điểm', type: 'number', decimals: 1 },
  ] })
  expect(c.ok).toBe(true); expect(c.json.columns).toEqual(['Việc', 'Mức', 'Hạn', 'Điểm'])
  const dup = await call('table.create', { name: 'việc', columns: [{ name: 'A', type: 'text' }] })
  expect(dup.text).toMatch(/^\[CONFLICT\]/)
  const ch = await call('table.columns', { table: 'Việc', add: [{ name: 'Ghi chú', type: 'text' }], rename: [{ from: 'Việc', to: 'Tên việc' }], options: [{ column: 'Mức', add: ['Vừa'], remove: ['Thấp'] }] })
  expect(ch.ok).toBe(true); expect(ch.json.columns).toEqual(['Tên việc', 'Mức', 'Hạn', 'Điểm', 'Ghi chú'])
  const d = await call('table.describe', { table: c.json.id })
  expect(d.json.columns.find((x: { name: string }) => x.name === 'Mức').options).toEqual(['Cao', 'Vừa'])
  expect(d.json.columns.find((x: { name: string }) => x.name === 'Hạn')).toMatchObject({ type: 'date', withTime: true })
  const rm = await call('table.columns', { table: 'Việc', remove: ['Ghi chú'] })
  expect(rm.json.columns).not.toContain('Ghi chú')
  const badCol = await call('table.columns', { table: 'Việc', rename: [{ from: 'Không có', to: 'X' }] })
  expect(badCol.text).toMatch(/^\[INVALID\].*Các cột:/)
})

test('bot ở space khác: [DENIED]; bảng của space khác không thấy', async () => {
  const d = await call('table.list', {}, { scope: 'space:s2' })
  expect(d.text).toBe('[DENIED] bot không thuộc runner này')
  const none = await call('table.describe', { table: otherId })
  expect(none.text).toMatch(/^\[NOT_FOUND\]/)
  const own = await call('table.list', {}, { scope: 'space:s2', botId: 'b2' })
  expect(own.json.map((x: { name: string }) => x.name)).toEqual(['Riêng s2'])
  expect((await call('table.list', {}, { botId: 'nope' })).text).toMatch(/^\[DENIED\]/)
})

test('add_rows tệp: {file_path} đọc từ máy bot, tạo tệp folder bang gắn bot, ô giữ mã tệp; update_row thay tệp', async () => {
  botFiles.set('hd.pdf', Buffer.from('%PDF-hoa-don'))
  botFiles.set('/x/hd2.pdf', Buffer.from('hai'))
  const r = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: 'Đào', 'Hoá đơn': { file_path: 'hd.pdf' } } }] })
  expect(r.ok).toBe(true)
  const [row] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, r.json.ids[0]))
  const ids = (row!.values as Record<string, string[]>)[cFile]!
  expect(ids).toHaveLength(1)
  const [f] = await db.select().from(schema.file).where(eq(schema.file.id, ids[0]!))
  expect(f).toMatchObject({ folder: 'table', botId: 'b1', tableId, name: 'hd.pdf', mime: 'application/pdf', size: 12 })
  const got = await call('table.get', { table: 'Đơn hàng', row_id: r.json.ids[0] })
  expect(got.json.values['Hoá đơn']).toEqual([{ name: 'hd.pdf', size: 12 }])
  const u = await call('table.update', { table: 'Đơn hàng', row_id: r.json.ids[0], values: { 'Hoá đơn': [{ file_path: '/x/hd2.pdf' }, { file_path: 'hd.pdf' }] } })
  expect(u.ok).toBe(true)
  const [row2] = await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.id, r.json.ids[0]))
  expect((row2!.values as Record<string, string[]>)[cFile]).toHaveLength(2)
})

test('add_rows tệp: lỗi đọc, quá 10 MB, cột không phải tệp -> [INVALID]; không tạo dòng', async () => {
  botFiles.set('lon.pdf', Buffer.alloc(11 * 1024 * 1024))
  const before = (await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, tableId))).length
  const big = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': { file_path: 'lon.pdf' } } }] })
  expect(big.ok).toBe(false)
  expect(big.text).toMatch(/^\[INVALID\] Không đọc được tệp lon\.pdf: /)
  const miss = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': { file_path: 'khong-co.pdf' } } }] })
  expect(miss.text).toBe('[INVALID] Không đọc được tệp khong-co.pdf: không có khong-co.pdf')
  const wrong = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: { file_path: 'hd.pdf' } } }] })
  expect(wrong.text).toBe('[INVALID] Cột "Khách" không phải kiểu tệp.')
  expect((await db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, tableId))).length).toBe(before)
})

test('add_rows tệp: kiểm trước khi đọc máy bot (cột không phải tệp, >10 tệp/ô, >20 tệp/lần, phần tử lẫn kiểu)', async () => {
  reads.length = 0
  for (let i = 0; i < 25; i++) botFiles.set(`m${i}.pdf`, Buffer.from('x'))
  const p = (n: number, o = 0) => Array.from({ length: n }, (_, i) => ({ file_path: `m${i + o}.pdf` }))
  const wrong = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: { file_path: 'm0.pdf' } } }] })
  expect(wrong.text).toBe('[INVALID] Cột "Khách" không phải kiểu tệp.')
  const unknown = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Không có': { file_path: 'm0.pdf' } } }] })
  expect(unknown.text).toMatch(/^\[INVALID\] Cột "Không có" không có\./)
  const cell = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': p(11) } }] })
  expect(cell.text).toBe('[LIMIT] Cột "Hoá đơn" tối đa 10 tệp.')
  const many = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': p(10) } }, { values: { 'Hoá đơn': p(10, 10) } }, { values: { 'Hoá đơn': p(1) } }] })
  expect(many.text).toBe('[LIMIT] Mỗi lần tối đa 20 tệp, tổng 50 MB.')
  const mixed = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': [{ file_path: 'm0.pdf' }, 'abc'] } }] })
  expect(mixed.text).toMatch(/^\[INVALID\] Ô "Hoá đơn"/)
  const num = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': { file_path: 123 } } }] })
  expect(num.text).toMatch(/^\[INVALID\] Ô "Hoá đơn"/)
  expect(reads).toEqual([])
})

test('add_rows tệp: tổng quá 50 MB bị chặn khi đang đọc', async () => {
  for (let i = 0; i < 6; i++) botFiles.set(`b${i}.pdf`, Buffer.alloc(9 * 1024 * 1024))
  const r = await call('table.add', { table: 'Đơn hàng', rows: [{ values: { 'Hoá đơn': Array.from({ length: 6 }, (_, i) => ({ file_path: `b${i}.pdf` })) } }] })
  expect(r.text).toBe('[LIMIT] Mỗi lần tối đa 20 tệp, tổng 50 MB.')
})

test('fileNamesOf chỉ trả tệp thuộc đúng bảng (mã tệp của bảng khác bị bỏ)', async () => {
  const [mine] = await db.insert(schema.file).values({ orgId: 'o1', spaceId: 's1', name: 'a.txt', mime: 'text/plain', size: 1, data: 'x', folder: 'table', tableId }).returning()
  const [theirs] = await db.insert(schema.file).values({ orgId: 'o1', spaceId: 's2', name: 'b.txt', mime: 'text/plain', size: 1, data: 'x', folder: 'table', tableId: otherId }).returning()
  const cols: Column[] = [{ id: cFile, name: 'Hoá đơn', type: 'file' }]
  const got = await fileNamesOf(db, tableId, cols, [{ id: 'r', revision: 1, values: { [cFile]: [mine!.id, theirs!.id] } }])
  expect([...got.keys()]).toEqual([mine!.id])
})

test('GĐ 4: lượt việc nền không đặt được Xong trên bảng Issues qua update_row; trạng thái khác thì được', async () => {
  const issues = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Việc GĐ4', template: 'issues', actor: 'user:u1' }))).id
  const title = ((await getTable(db, issues)) as IssueTable).templateMap.columns.title
  const [rowId] = await db.transaction((tx) => createRows(tx, { tableId: issues, actor: 'user:u1', rows: [{ [title]: 'x' }] }))
  await db.insert(schema.thread).values({ id: 'th-w', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'work' })
  await db.insert(schema.run).values({ id: 'run-w', orgId: 'o1', spaceId: 's1', threadId: 'th-w', botId: 'b1', trigger: 'work' })
  const no = await call('table.update', { table: 'Việc GĐ4', row_id: rowId!, values: { 'Trạng thái': 'Xong' } }, { runId: 'run-w' })
  expect(no.ok).toBe(false)
  expect(no.text).toContain('Xong')
  expect((await call('table.update', { table: 'Việc GĐ4', row_id: rowId!, values: { 'Trạng thái': 'Chờ xem' } }, { runId: 'run-w' })).ok).toBe(true)
  await db.delete(schema.run).where(eq(schema.run.id, 'run-w'))
  await db.delete(schema.dataTable).where(eq(schema.dataTable.id, issues))
})

test('GĐ 4: sửa hay xoá dòng qua tool thì báo bộ chạy việc nền quét; chỉ đọc hay thêm dòng thì không', async () => {
  const got: string[] = []
  const tools = new TableTools({ db, master, changed: (s) => { got.push(s) } })
  const run = async (tool: TableCall['tool'], args: Record<string, unknown>) => {
    const r = await tools.handleCall('space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', tool, args } as never)
    expect(r.ok, r.text).toBe(true)
    return JSON.parse(r.text)
  }
  const added = await run('table.add', { table: 'Đơn hàng', rows: [{ values: { Khách: 'Dũng' } }] })
  await run('table.query', { table: 'Đơn hàng' })
  expect(got).toEqual([])
  await run('table.update', { table: 'Đơn hàng', row_id: added.ids[0], values: { Tổng: 1 } })
  await run('table.delete', { table: 'Đơn hàng', row_ids: [added.ids[0]] })
  expect(got).toEqual(['s1', 's1'])
})

test('update_row chỉ trả id và revision: chữ người khác nhập trong dòng không vào lượt (không cần đánh nhiễm)', async () => {
  const [id] = await db.transaction((tx) => createRows(tx, { tableId, actor: 'user:u1', rows: [{ [cName]: 'CHU-NGUOI-KHAC-NHAP', [cTotal]: 1 }] }))
  const r = await call('table.update', { table: 'Đơn hàng', row_id: id, values: { Tổng: 2 } })
  expect(r.ok, r.text).toBe(true)
  expect(r.text).not.toContain('CHU-NGUOI-KHAC-NHAP')
  expect(r.json).toEqual({ id, revision: 2 })
})
