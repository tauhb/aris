// NC18: module ghi bảng dữ liệu (bảng, cột, dòng, lịch sử, sự kiện) trên Postgres thật, chạy dưới RLS như API.
import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Column } from '@aris/contracts/tables'
import {
  createDb, columnUsage, createRows, createTable, deleteRows, findTable, getRow, getTable, listHistory, moveRow, restoreRow, restoreTable,
  archiveTable, runMigrations, saveColumns, schema, updateRow, updateTableMeta, withTenant, type Db,
} from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const A = 'user:u1'
/** Nguồn sửa của người sửa tay (bảng trong tệp này không có kích hoạt nghe sửa nên khoá không được dùng). */
const SRC = { master: randomBytes(32), chain: null, originRoutineId: null }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'C', ownerId: 'u1' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' },
    { spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u1', orgId: 'o1', role: 'owner' }])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, u1, fn)
const rejects = (p: Promise<unknown>, code: string, message?: RegExp) =>
  expect(p).rejects.toMatchObject({ name: 'TableError', code, ...(message ? { message: expect.stringMatching(message) } : {}) })
const mk = (spaceId: string, name: string, columns?: Column[]) => run((tx) => createTable(tx, { orgId: 'o1', spaceId, name, columns, actor: A }))
const rowsOf = (tableId: string) => sys.select().from(schema.dataTableRow).where(sql`table_id = ${tableId}`)

const COLS: Column[] = [
  { id: 'c_ten', name: 'Tên', type: 'text' },
  { id: 'c_tien', name: 'Tiền', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'gray' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } },
  { id: 'c_nv', name: 'Phụ trách', type: 'person', person: { multi: false } },
]

test('createTable có cột Tên và dạng xem Tất cả; tên trùng CONFLICT; quá 100 bảng LIMIT', async () => {
  const { id, viewId } = await mk('s1', 'Khách hàng')
  const tb = await getTable(sys, id)
  expect(tb!.columns).toHaveLength(1)
  expect(tb!.columns[0]).toMatchObject({ name: 'Tên', type: 'text' })
  expect(tb).toMatchObject({ schemaRev: 1, rowCount: 0, createdBy: 'u1', archivedAt: null, spaceId: 's1', orgId: 'o1' })
  const [v] = await sys.select().from(schema.dataTableView).where(sql`table_id = ${id}`)
  expect(v).toMatchObject({ id: viewId, name: 'Tất cả', kind: 'grid', position: 0, spaceId: 's1', orgId: 'o1' })
  expect(v!.config).toMatchObject({ query: { filters: [], sort: [] }, hidden: [], order: [tb!.columns[0]!.id] })

  await rejects(mk('s1', 'khách HÀNG'), 'CONFLICT', /Đã có bảng tên "khách HÀNG"\./)
  await rejects(mk('s1', '   '), 'INVALID')
  await mk('s2', 'Khách hàng') // space khác dùng lại tên được

  // s3: gieo 98 bảng (một số đã lưu trữ), tạo bảng thứ 99 và 100 được, bảng thứ 101 bị chặn
  await sys.insert(schema.dataTable).values(Array.from({ length: 98 }, (_, i) => ({
    orgId: 'o1', spaceId: 's3', name: `B${i}`, columns: COLS, archivedAt: i < 10 ? new Date() : null })))
  await mk('s3', 'Bảng 99')
  await mk('s3', 'Bảng 100')
  await rejects(mk('s3', 'Bảng 101'), 'LIMIT', /100/)
  expect(await sys.select().from(schema.dataTable).where(sql`space_id = 's3'`)).toHaveLength(100)
})

test('createRows: chuẩn hoá giá trị, row_count tăng, lịch sử create, sự kiện row_created có originRoutineId', async () => {
  const { id } = await mk('s1', 'Đơn hàng', COLS)
  // dòng mang originRoutineId chỉ do runtime ghi (vai chủ bảng); NC25b: RLS không cho aris_app chèn sự kiện có nguồn
  const ids = await sys.transaction((tx) => createRows(tx, { tableId: id, actor: A, originRoutineId: 'rt1', rows: [
    { c_ten: '  Cửa hàng Hoa Mai ', c_tien: 1500000.4, c_tt: 'o_moi', c_nv: 'u2' },
    { c_ten: 'Siêu thị Bình An' }] }))
  expect(ids).toHaveLength(2)
  const rows = await rowsOf(id)
  const r1 = rows.find((r) => r.id === ids[0])!, r2 = rows.find((r) => r.id === ids[1])!
  expect(r1.values).toEqual({ c_ten: 'Cửa hàng Hoa Mai', c_tien: 1500000, c_tt: 'o_moi', c_nv: 'u2' })
  expect(r1).toMatchObject({ position: 1, revision: 1, createdBy: A, updatedBy: A, originRoutineId: 'rt1', spaceId: 's1', orgId: 'o1' })
  expect(r2.position).toBe(2)
  expect((await getTable(sys, id))!.rowCount).toBe(2)
  const hist = await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id} and op = 'create'`)
  expect(hist).toHaveLength(2)
  expect(hist.find((h) => h.rowId === ids[0])!.after).toEqual(r1.values)
  const ev = await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${id}`)
  expect(ev.map((e) => e.rowId).sort()).toEqual([...ids].sort())
  expect(ev.every((e) => e.kind === 'row_created' && e.originRoutineId === 'rt1' && e.dispatchedAt === null && e.spaceId === 's1')).toBe(true)

  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_tien: 'abc' }] })), 'INVALID')
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_nv: 'u9' }] })), 'INVALID', /thành viên/)
  expect((await getTable(sys, id))!.rowCount).toBe(2)
})

test('createRows: dòng quá 64 KB LIMIT; cột bắt buộc để trống INVALID; chèn sau một dòng', async () => {
  const cols: Column[] = [{ id: 'c_a', name: 'A', type: 'text', required: true }, { id: 'c_b', name: 'B', type: 'text' }, { id: 'c_c', name: 'C', type: 'text' },
    { id: 'c_d', name: 'D', type: 'text' }, { id: 'c_e', name: 'E', type: 'text' }, { id: 'c_f', name: 'F', type: 'text' }, { id: 'c_g', name: 'G', type: 'text' }]
  const { id } = await mk('s1', 'Rộng', cols)
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_b: 'x' }] })), 'INVALID', /"A" không được để trống/)
  const big = 'đ'.repeat(10_000) // 2 byte mỗi ký tự: 7 ô > 64 KB
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_a: big, c_b: big, c_c: big, c_d: big, c_e: big, c_f: big, c_g: big }] })), 'LIMIT', /64 KB/)
  const [a, b] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_a: '1' }, { c_a: '2' }] }))
  const [m] = await run((tx) => createRows(tx, { tableId: id, actor: A, after: a, rows: [{ c_a: 'giữa' }] }))
  const order = (await rowsOf(id)).sort((x, y) => x.position - y.position).map((r) => r.id)
  expect(order).toEqual([a, m, b])
  expect((await rowsOf(id)).find((r) => r.id === m)!.position).toBe(1.5)
  expect(await rowsOf(id)).toHaveLength(3)
})

test('createRows emitEvents=false không ghi sự kiện', async () => {
  const { id } = await mk('s1', 'Nhập')
  const col = (await getTable(sys, id))!.columns[0]!.id
  await run((tx) => createRows(tx, { tableId: id, actor: 'csv:u1', emitEvents: false, rows: [{ [col]: 'a' }] }))
  expect(await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${id}`)).toHaveLength(0)
  expect(await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id}`)).toHaveLength(1)
})

test('createRows vượt 20.000 dòng → LIMIT và không ghi gì', async () => {
  const { id } = await mk('s1', 'Lớn')
  const col = (await getTable(sys, id))!.columns[0]!.id
  await sys.update(schema.dataTable).set({ rowCount: 19_999 }).where(sql`id = ${id}`)
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ [col]: 'a' }, { [col]: 'b' }] })), 'LIMIT', /20\.000/)
  expect(await rowsOf(id)).toHaveLength(0)
  expect(await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id}`)).toHaveLength(0)
  expect(await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${id}`)).toHaveLength(0)
  expect((await getTable(sys, id))!.rowCount).toBe(19_999)
  await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ [col]: 'a' }] }))
  expect((await getTable(sys, id))!.rowCount).toBe(20_000)
})

test('updateRow: sai revision CONFLICT kèm dòng mới nhất; lịch sử chỉ khoá đổi; không đổi gì không tăng revision', async () => {
  const { id } = await mk('s1', 'Sửa', COLS)
  const [r] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'Hoa', c_tien: 100, c_tt: 'o_moi' }] }))
  const u = await run((tx) => updateRow(tx, { tableId: id, rowId: r!, expectedRevision: 1, values: { c_tien: 250, c_tt: null }, actor: 'bot:b1', ...SRC }))
  expect(u).toMatchObject({ revision: 2, updatedBy: 'bot:b1', createdBy: A })
  expect(u.values).toEqual({ c_ten: 'Hoa', c_tien: 250 })
  const h = (await listHistory(sys, { tableId: id, rowId: r! }))[0]!
  expect(h).toMatchObject({ op: 'update', actor: 'bot:b1' })
  expect(h.before).toEqual({ c_tien: 100, c_tt: 'o_moi' })
  expect(h.after).toEqual({ c_tien: 250, c_tt: null })

  const err = await run((tx) => updateRow(tx, { tableId: id, rowId: r!, expectedRevision: 1, values: { c_ten: 'Mới' }, actor: A, ...SRC })).catch((e) => e)
  expect(err).toMatchObject({ name: 'TableError', code: 'CONFLICT' })
  expect(err.data.row).toMatchObject({ id: r, revision: 2, values: { c_ten: 'Hoa', c_tien: 250 } })

  const same = await run((tx) => updateRow(tx, { tableId: id, rowId: r!, values: { c_ten: 'Hoa', c_tien: 250, c_tt: null }, actor: A, ...SRC }))
  expect(same.revision).toBe(2)
  expect(await listHistory(sys, { tableId: id, rowId: r! })).toHaveLength(2) // create + update, không thêm
  await rejects(run((tx) => updateRow(tx, { tableId: id, rowId: 'khong-co', values: {}, actor: A, ...SRC })), 'NOT_FOUND')
  await rejects(run((tx) => updateRow(tx, { tableId: id, rowId: r!, values: { c_la: 1 }, actor: A, ...SRC })), 'INVALID')
})

test('moveRow: chèn giữa hai dòng, đổi giá trị cột nhóm cùng lúc; khoảng cách quá nhỏ thì đánh lại', async () => {
  const { id } = await mk('s1', 'Kanban', COLS)
  const [a, b, c] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'a', c_tt: 'o_moi' }, { c_ten: 'b', c_tt: 'o_moi' }, { c_ten: 'c', c_tt: 'o_moi' }] }))
  const moved = await run((tx) => moveRow(tx, { tableId: id, rowId: c!, expectedRevision: 1, after: a, before: b, set: { c_tt: 'o_xong' }, actor: A, ...SRC }))
  expect(moved).toMatchObject({ position: 1.5, revision: 2 })
  expect(moved.values.c_tt).toBe('o_xong')
  const h = (await listHistory(sys, { tableId: id, rowId: c! }))[0]!
  expect(h.before).toEqual({ c_tt: 'o_moi' }); expect(h.after).toEqual({ c_tt: 'o_xong' })
  await rejects(run((tx) => moveRow(tx, { tableId: id, rowId: c!, expectedRevision: 1, after: a, actor: A, ...SRC })), 'CONFLICT')

  // chỉ có before: đứng trước dòng đầu
  const first = await run((tx) => moveRow(tx, { tableId: id, rowId: b!, expectedRevision: 1, before: a, actor: A, ...SRC }))
  expect(first.position).toBeLessThan(1)

  // khoảng cách quá nhỏ → đánh lại 1, 2, 3 theo thứ tự hiện tại rồi tính lại
  const t2 = await mk('s1', 'Dày')
  const col = (await getTable(sys, t2.id))!.columns[0]!.id
  const ids = await run((tx) => createRows(tx, { tableId: t2.id, actor: A, rows: [{ [col]: 'x' }, { [col]: 'y' }, { [col]: 'z' }] }))
  await sys.update(schema.dataTableRow).set({ position: 1 }).where(sql`id = ${ids[0]}`)
  await sys.update(schema.dataTableRow).set({ position: 1 + 1e-10 }).where(sql`id = ${ids[1]}`)
  await sys.update(schema.dataTableRow).set({ position: 7 }).where(sql`id = ${ids[2]}`)
  const z = await run((tx) => moveRow(tx, { tableId: t2.id, rowId: ids[2]!, expectedRevision: 1, after: ids[0], before: ids[1], actor: A, ...SRC }))
  const ordered = (await rowsOf(t2.id)).sort((p, q) => p.position - q.position)
  expect(ordered.map((r) => r.id)).toEqual([ids[0], ids[2], ids[1]])
  expect(ordered.map((r) => r.position)).toEqual([1, 1.5, 2]) // đánh lại 1, 2, 3 theo thứ tự cũ rồi chèn giữa 1 và 2
  expect(z.position).toBe(1.5)
})

test('deleteRows: row_count giảm, lịch sử delete có before; restoreRow tạo lại dòng', async () => {
  const { id } = await mk('s1', 'Xoá', COLS)
  const [a] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'a', c_tt: 'o_moi', c_nv: 'u2' }, { c_ten: 'b' }] }))
  expect(await run((tx) => deleteRows(tx, { tableId: id, rowIds: [a!, a!, 'khong-co'], actor: 'user:u2' }))).toBe(1)
  expect((await getTable(sys, id))!.rowCount).toBe(1)
  expect(await getRow(sys, id, a!)).toBeNull()
  const del = (await listHistory(sys, { tableId: id })).find((h) => h.op === 'delete')!
  expect(del).toMatchObject({ rowId: a, actor: 'user:u2', after: null })
  expect(del.before).toEqual({ c_ten: 'a', c_tt: 'o_moi', c_nv: 'u2' })
  await rejects(run((tx) => deleteRows(tx, { tableId: id, rowIds: Array.from({ length: 201 }, (_, i) => `r${i}`), actor: A })), 'LIMIT')

  // cột Trạng thái bị xoá lựa chọn "Mới" → giá trị đó không còn hợp lệ, bị bỏ khi khôi phục
  const cols = (await getTable(sys, id))!.columns.map((c) => c.id === 'c_tt' ? { ...c, select: { multi: false, options: [{ id: 'o_xong', label: 'Xong', color: 'green' as const }] } } : c)
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: cols, actor: A }))
  const nid = await run((tx) => restoreRow(tx, { tableId: id, historyId: del.id, actor: A }))
  const restored = await getRow(sys, id, nid)
  expect(restored!.values).toEqual({ c_ten: 'a', c_nv: 'u2' })
  expect(restored!.id).not.toBe(a)
  expect((await getTable(sys, id))!.rowCount).toBe(2)
  const created = (await listHistory(sys, { tableId: id, rowId: nid }))[0]!
  expect(created.op).toBe('create')
  await rejects(run((tx) => restoreRow(tx, { tableId: id, historyId: created.id, actor: A })), 'INVALID')
  await rejects(run((tx) => restoreRow(tx, { tableId: id, historyId: 999_999_999, actor: A })), 'NOT_FOUND')
})

test('saveColumns: sai expectedRev CONFLICT; đổi chữ → số hỏng CONVERT kèm 3 ví dụ và count', async () => {
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_price', name: 'Giá', type: 'text' }]
  const { id } = await mk('s1', 'Giá', cols)
  await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [
    { c_ten: 'a', c_price: '1.500.000' }, { c_ten: 'b', c_price: 'hai triệu' }, { c_ten: 'c', c_price: 'ba' }, { c_ten: 'd', c_price: 'bốn' }, { c_ten: 'e', c_price: 'năm' }, { c_ten: 'f', c_price: '12,5' }] }))
  const toNumber = cols.map((c) => c.id === 'c_price' ? { ...c, type: 'number' as const, number: { decimals: 1 as const } } : c)
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 5, columns: toNumber, actor: A })), 'CONFLICT')
  const err = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: toNumber, actor: A })).catch((e) => e)
  expect(err).toMatchObject({ name: 'TableError', code: 'CONVERT' })
  expect(err.data).toMatchObject({ column: 'Giá', count: 4 })
  expect(err.data.examples).toHaveLength(3)
  expect(err.data.examples[0]).toMatchObject({ label: 'b', value: 'hai triệu' })
  expect(err.data.examples[0].rowId).toEqual(expect.any(String))
  // không đổi gì
  expect((await getTable(sys, id))).toMatchObject({ schemaRev: 1 })
  expect((await rowsOf(id)).every((r) => typeof r.values.c_price === 'string')).toBe(true)
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: [cols[0]!, { ...cols[0]!, id: 'c_khac' }], actor: A })), 'INVALID', /trùng/)

  // xoá 4 dòng hỏng → đổi được; các dòng còn lại được viết lại
  await sys.delete(schema.dataTableRow).where(sql`table_id = ${id} and values->>'c_ten' in ('b','c','d','e')`)
  const ok = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: toNumber, actor: A }))
  expect(ok.schemaRev).toBe(2)
  const vals = (await rowsOf(id)).map((r) => r.values.c_price).sort()
  expect(vals).toEqual([12.5, 1500000])
  expect((await rowsOf(id)).every((r) => r.revision === 2)).toBe(true)
})

test('saveColumns: chữ → chọn tạo lựa chọn mới; xoá lựa chọn làm trống ô; một lịch sử schema', async () => {
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_type', name: 'Loại', type: 'text' }]
  const { id } = await mk('s1', 'Loại', cols)
  await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'a', c_type: 'Sỉ' }, { c_ten: 'b', c_type: 'lẻ' }, { c_ten: 'c', c_type: 'sỉ' }, { c_ten: 'd' }] }))
  const toSelect: Column[] = [cols[0]!, { id: 'c_type', name: 'Phân loại', type: 'select', select: { multi: false, options: [{ id: 'o_le', label: 'Lẻ', color: 'blue' }] } }]
  const r1 = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: toSelect, actor: A }))
  const sel = r1.columns.find((c) => c.id === 'c_type')!
  expect(sel.select!.options.map((o) => o.label)).toEqual(['Lẻ', 'Sỉ'])
  const si = sel.select!.options[1]!
  expect(si.id).toMatch(/^o_[a-z0-9]{8}$/)
  expect(si.color).toBe('red') // SELECT_COLORS[1], vì đã có 1 lựa chọn
  const vals = Object.fromEntries((await rowsOf(id)).map((r) => [r.values.c_ten as string, r.values.c_type]))
  expect(vals).toEqual({ a: si.id, b: 'o_le', c: si.id, d: undefined })
  let h = await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id} and op = 'schema'`)
  expect(h).toHaveLength(1)
  expect(h[0]!.rowId).toBeNull()
  expect(h[0]!.after).toMatchObject({ added: [], removed: [], renamed: [['Loại', 'Phân loại']], retyped: [['Phân loại', 'text', 'select']] })

  // xoá lựa chọn "Sỉ": các ô đó trống
  const noSi = r1.columns.map((c) => c.id === 'c_type' ? { ...c, select: { multi: false, options: [c.select!.options[0]!] } } : c)
  const r2 = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 2, columns: noSi, actor: A }))
  expect(r2.schemaRev).toBe(3)
  const after = Object.fromEntries((await rowsOf(id)).map((r) => [r.values.c_ten as string, r.values.c_type]))
  expect(after).toEqual({ a: undefined, b: 'o_le', c: undefined, d: undefined })
  h = await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${id} and op = 'schema'`)
  expect(h).toHaveLength(2)

  // quá 100 lựa chọn
  const many = noSi.map((c) => c.id === 'c_type' ? { ...c, select: { multi: false, options: Array.from({ length: 101 }, (_, i) => ({ id: `o_x${i}`, label: `L${i}`, color: 'gray' as const })) } } : c)
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 3, columns: many, actor: A })), 'LIMIT')
})

test('saveColumns: xoá cột đang là cột nhóm kanban → IN_USE nêu tên dạng xem', async () => {
  const { id } = await mk('s1', 'Nhóm', COLS)
  await sys.insert(schema.dataTableView).values({ orgId: 'o1', spaceId: 's1', tableId: id, name: 'Theo trạng thái', kind: 'kanban', position: 1,
    config: { query: { filters: [], sort: [] }, hidden: [], order: [], groupBy: 'c_tt' } })
  const without = COLS.filter((c) => c.id !== 'c_tt')
  const err = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: without, actor: A })).catch((e) => e)
  expect(err).toMatchObject({ name: 'TableError', code: 'IN_USE' })
  expect(err.data.uses).toHaveLength(1)
  expect(err.data.uses[0]).toContain('Theo trạng thái')
  expect(err.data.uses[0]).toContain('Trạng thái')
  // cũng không đánh archived: true được
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: COLS.map((c) => c.id === 'c_tt' ? { ...c, archived: true } : c), actor: A })), 'IN_USE')

  // trang App và routine
  const usage = { kanbanViews: [], appPages: [{ title: 'Báo cáo tuần', columnIds: ['c_tien'] }], routines: [{ name: 'Nhắc đơn mới', columnIds: ['c_nv'] }] }
  const e2 = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: COLS.filter((c) => c.id !== 'c_tien' && c.id !== 'c_nv'), actor: A, usage })).catch((e) => e)
  expect(e2).toMatchObject({ code: 'IN_USE' })
  expect(e2.data.uses).toEqual(['Trang App "Báo cáo tuần" đang đọc cột "Tiền".', 'Routine "Nhắc đơn mới" đang lọc theo cột "Phụ trách".'])
  const free = COLS.filter((c) => c.id !== 'c_tien')
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: free, actor: A })) // c_tien không ai dùng → xoá được
  const tb = await getTable(sys, id)
  const gone = tb!.columns.find((c) => c.id === 'c_tien')!
  expect(gone.archived).toBe(true)
  expect(gone.archivedAt).toEqual(expect.any(String))
  expect(tb!.schemaRev).toBe(2)
})

test('findTable theo tên không phân biệt hoa thường, bỏ bảng lưu trữ', async () => {
  const { id } = await mk('s2', 'Hợp Đồng')
  expect((await findTable(sys, 's2', 'hợp đồng'))!.id).toBe(id)
  expect((await findTable(sys, 's2', id))!.id).toBe(id)
  expect(await findTable(sys, 's1', 'hợp đồng')).toBeNull()
  await run((tx) => archiveTable(tx, { tableId: id, actor: A }))
  expect(await findTable(sys, 's2', 'hợp đồng')).toBeNull()
  expect(await getTable(sys, id, { includeArchived: false })).toBeNull()
  expect((await getTable(sys, id))!.archivedAt).not.toBeNull()
})

test('restoreTable trùng tên bảng đang dùng → CONFLICT', async () => {
  const a = await mk('s2', 'Kho')
  await run((tx) => archiveTable(tx, { tableId: a.id, actor: A }))
  await mk('s2', 'KHO') // tên được dùng lại sau khi lưu trữ
  await rejects(run((tx) => restoreTable(tx, { tableId: a.id, actor: A })), 'CONFLICT', /Đã có bảng tên "Kho"\./)
  expect((await getTable(sys, a.id))!.archivedAt).not.toBeNull()
})

test('bảng đã lưu trữ: ghi dòng, cột, thông tin đều NOT_FOUND và không có sự kiện', async () => {
  const { id } = await mk('s2', 'Cũ kỹ', COLS)
  const [r] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'a' }] }))
  const evBefore = (await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${id}`)).length
  await run((tx) => archiveTable(tx, { tableId: id, actor: A }))
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'b' }] })), 'NOT_FOUND', /Không tìm thấy bảng/)
  await rejects(run((tx) => updateRow(tx, { tableId: id, rowId: r!, values: { c_ten: 'z' }, actor: A, ...SRC })), 'NOT_FOUND')
  await rejects(run((tx) => moveRow(tx, { tableId: id, rowId: r!, expectedRevision: 1, set: { c_ten: 'z' }, actor: A, ...SRC })), 'NOT_FOUND')
  await rejects(run((tx) => deleteRows(tx, { tableId: id, rowIds: [r!], actor: A })), 'NOT_FOUND')
  await rejects(run((tx) => restoreRow(tx, { tableId: id, historyId: 1, actor: A })), 'NOT_FOUND')
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: COLS.slice(0, 2), actor: A })), 'NOT_FOUND')
  await rejects(run((tx) => updateTableMeta(tx, { tableId: id, name: 'Mới', actor: A })), 'NOT_FOUND')
  expect(await rowsOf(id)).toHaveLength(1)
  expect((await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${id}`)).length).toBe(evBefore)
  await run((tx) => restoreTable(tx, { tableId: id, actor: A })) // lưu trữ, khôi phục vẫn chạy
  await run((tx) => updateTableMeta(tx, { tableId: id, name: 'Mới', actor: A }))
})

test('moveRow: before đứng trước after (mốc mâu thuẫn) → INVALID', async () => {
  const { id } = await mk('s2', 'Mốc', COLS)
  const [a, b, c] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'a' }, { c_ten: 'b' }, { c_ten: 'c' }] }))
  await rejects(run((tx) => moveRow(tx, { tableId: id, rowId: c!, expectedRevision: 1, after: b, before: a, actor: A, ...SRC })), 'INVALID')
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, after: b, rows: [{ c_ten: 'x' }] }).then(() => moveRow(tx, { tableId: id, rowId: c!, expectedRevision: 1, after: a, before: a, actor: A, ...SRC }))), 'INVALID')
  expect((await rowsOf(id)).find((r) => r.id === c)!.revision).toBe(1)
})

test('saveColumns: đổi kiểu làm dòng vượt 64 KB → LIMIT, không ghi gì', async () => {
  // 6 cột chọn nhiều, mỗi cột 100 lựa chọn nhãn ~115 byte: dạng mã ~1 KB mỗi ô, thành chữ ~12 KB mỗi ô (tổng ~71 KB)
  const opts = Array.from({ length: 100 }, (_, i) => ({ id: `o_${i}`, label: `${String(i).padStart(3, '0')}${'Đ'.repeat(55)}`, color: 'gray' as const }))
  const sel = (i: number): Column => ({ id: `c_n${i}`, name: `Nhãn ${i}`, type: 'select', select: { multi: true, options: opts } })
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }, ...[1, 2, 3, 4, 5, 6].map(sel)]
  const { id } = await mk('s2', 'Phình', cols)
  const all = opts.map((o) => o.id)
  await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_n1: all, c_n2: all, c_n3: all, c_n4: all, c_n5: all, c_n6: all }] }))
  const toText = cols.map((c) => (c.id === 'c_ten' ? c : { id: c.id, name: c.name, type: 'text' as const }))
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: toText, actor: A })), 'LIMIT', /64 KB/)
  expect((await getTable(sys, id))!.schemaRev).toBe(1)
  const [row] = await rowsOf(id)
  expect(row!.revision).toBe(1)
  expect(row!.values.c_n1).toEqual(all)
})

test('columnUsage đọc trang App và routine thật; xoá cột đang dùng → IN_USE không cần truyền usage', async () => {
  const { id } = await mk('s2', 'Dùng chung', COLS)
  await sys.insert(schema.bot).values({ id: 'bu1', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Aris' })
  const [pg] = await sys.insert(schema.appPage).values({ orgId: 'o1', spaceId: 's2', botId: 'bu1', slug: 'bao-cao', title: 'Báo cáo tuần' }).returning()
  const [old, cur] = await sys.insert(schema.appVersion).values([
    { pageId: pg!.id, orgId: 'o1', spaceId: 's2', n: 1, html: '<p>cũ</p>', sha256: 'a', size: 1, bindings: [{ name: 'don', tableId: id, columnIds: ['c_nv'], filters: [], sort: [], limit: 10 }] },
    { pageId: pg!.id, orgId: 'o1', spaceId: 's2', n: 2, html: '<p>mới</p>', sha256: 'b', size: 1,
      bindings: [{ name: 'don', tableId: id, columnIds: ['c_ten'], filters: [{ column: 'c_tien', op: 'gt', value: 1 }], sort: [{ column: 'c_tt', dir: 'asc' }], limit: 10 }] }]).returning()
  void old
  await sys.update(schema.appPage).set({ latestVersionId: cur!.id }).where(sql`id = ${pg!.id}`)
  await sys.insert(schema.routine).values([
    { orgId: 'o1', spaceId: 's2', botId: 'bu1', name: 'Nhắc đơn mới', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1',
      trigger: { kind: 'table_row', tableId: id, filters: [{ column: 'c_tt', op: 'is', value: 'o_moi' }] } },
    { orgId: 'o1', spaceId: 's2', botId: 'bu1', name: 'Bảng khác', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1',
      trigger: { kind: 'table_row', tableId: 'tb-khac', filters: [{ column: 'c_nv', op: 'is', value: 'u1' }] } }])
  const u = await run((tx) => columnUsage(tx, id))
  expect(u.appPages).toHaveLength(1)
  expect(u.appPages[0]!.title).toBe('Báo cáo tuần')
  expect([...u.appPages[0]!.columnIds].sort()).toEqual(['c_ten', 'c_tien', 'c_tt']) // bản mới nhất, không lẫn c_nv của bản cũ
  expect(u.routines).toEqual([{ name: 'Nhắc đơn mới', columnIds: ['c_tt'] }])
  expect(u.kanbanViews).toEqual([])

  const err = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: COLS.filter((c) => c.id !== 'c_tt' && c.id !== 'c_nv'), actor: A })).catch((e) => e)
  expect(err).toMatchObject({ code: 'IN_USE' })
  expect(err.data.uses).toEqual(['Trang App "Báo cáo tuần" đang đọc cột "Trạng thái".', 'Routine "Nhắc đơn mới" đang lọc theo cột "Trạng thái".'])
  // c_nv chỉ có ở bản cũ của trang và routine bảng khác → xoá được
  const ok = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: COLS.filter((c) => c.id !== 'c_nv'), actor: A }))
  expect(ok.schemaRev).toBe(2)
})

test('saveColumns: đổi kiểu cột đang dùng (nhóm kanban, routine, trang App) → IN_USE; chưa dùng thì đổi được và bỏ lọc/sắp xếp hỏng của dạng xem', async () => {
  const { id, viewId } = await mk('s1', 'Đổi kiểu', COLS)
  const asText = (cid: string) => COLS.map((c) => c.id === cid ? { id: c.id, name: c.name, type: 'text' as const } : c)
  await sys.insert(schema.dataTableView).values({ orgId: 'o1', spaceId: 's1', tableId: id, name: 'Kanban', kind: 'kanban', position: 1,
    config: { query: { filters: [], sort: [] }, hidden: [], order: [], groupBy: 'c_tt' } })
  const kb = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: asText('c_tt'), actor: A })).catch((e) => e)
  expect(kb).toMatchObject({ code: 'IN_USE' })
  expect(kb.data.uses[0]).toContain('Kanban')
  // chọn một → chọn nhiều cũng là đổi kiểu của cột nhóm
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, actor: A,
    columns: COLS.map((c) => c.id === 'c_tt' ? { ...c, select: { ...c.select!, multi: true } } : c) })), 'IN_USE', /đổi kiểu/)

  const usage = { kanbanViews: [], appPages: [{ title: 'Báo cáo', columnIds: ['c_tien'] }], routines: [{ name: 'Nhắc', columnIds: ['c_nv'] }] }
  const e2 = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: asText('c_tien'), actor: A, usage })).catch((e) => e)
  expect(e2.data.uses).toEqual(['Trang App "Báo cáo" đang đọc cột "Tiền".'])
  const e3 = await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: asText('c_nv'), actor: A, usage })).catch((e) => e)
  expect(e3.data.uses).toEqual(['Routine "Nhắc" đang lọc theo cột "Phụ trách".'])

  // cột ghi chú không ai dùng: lọc số, sắp xếp theo người; đổi số → chữ, người → tệp
  await sys.update(schema.dataTableView).set({ config: { query: {
    filters: [{ column: 'c_tien', op: 'gt', value: 5 }, { column: 'c_ten', op: 'contains', value: 'a' }],
    sort: [{ column: 'c_nv', dir: 'asc' }, { column: 'c_ten', dir: 'asc' }] }, hidden: [], order: [] } }).where(sql`id = ${viewId}`)
  const next = COLS.map((c) => c.id === 'c_tien' ? { id: c.id, name: c.name, type: 'text' as const } : c.id === 'c_nv' ? { id: c.id, name: c.name, type: 'file' as const } : c)
  await run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: next, actor: A }))
  const [v] = await sys.select().from(schema.dataTableView).where(sql`id = ${viewId}`)
  expect((v!.config as { query: unknown }).query).toEqual({ filters: [{ column: 'c_ten', op: 'contains', value: 'a' }], sort: [{ column: 'c_ten', dir: 'asc' }] })
})

test('createRows: cột tệp chỉ nhận tệp thuộc bảng, tra theo mã', async () => {
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_file', name: 'Tệp', type: 'file' }]
  const { id } = await mk('s1', 'Có tệp', cols)
  const other = await mk('s1', 'Bảng khác', cols)
  const [mine] = await sys.insert(schema.file).values({ orgId: 'o1', spaceId: 's1', name: 'a.txt', mime: 'text/plain', size: 1, data: 'x', folder: 'table', tableId: id }).returning()
  const [theirs] = await sys.insert(schema.file).values({ orgId: 'o1', spaceId: 's1', name: 'b.txt', mime: 'text/plain', size: 1, data: 'x', folder: 'table', tableId: other.id }).returning()
  const [rid] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ten: 'x', c_file: [mine!.id] }] }))
  expect((await rowsOf(id)).find((r) => r.id === rid)!.values.c_file).toEqual([mine!.id])
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_file: [theirs!.id] }] })), 'INVALID')
})

test('người nhận là bot: bot khác space hay đã lưu trữ bị từ chối; sửa ô khác của dòng có bot đã lưu trữ vẫn được', async () => {
  await sys.insert(schema.bot).values([
    { id: 'wb1', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Aris' },
    { id: 'wb2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Khác space' },
    { id: 'wb3', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Lưu trữ' }])
  const cols: Column[] = [{ id: 'c_t', name: 'T', type: 'text' }, { id: 'c_ai', name: 'Người nhận', type: 'person', person: { multi: false, bots: true } }]
  const { id } = await mk('s2', 'Giao bot', cols)
  const [r, r3] = await run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ai: 'bot:wb1' }, { c_ai: 'bot:wb3' }] }))
  expect(r).toBeDefined()
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ai: 'bot:wb2' }] })), 'INVALID')
  await sys.update(schema.bot).set({ archivedAt: new Date() }).where(sql`id = 'wb3'`)
  await rejects(run((tx) => createRows(tx, { tableId: id, actor: A, rows: [{ c_ai: 'bot:wb3' }] })), 'INVALID')
  const u = await run((tx) => updateRow(tx, { tableId: id, rowId: r3!, values: { c_t: 'sửa' }, actor: A, ...SRC }))
  expect(u.values).toEqual({ c_t: 'sửa', c_ai: 'bot:wb3' })
  // tắt "cho chọn bot" khi ô đang giữ bot: không đổi được
  await rejects(run((tx) => saveColumns(tx, { tableId: id, expectedRev: 1, columns: [cols[0]!, { ...cols[1]!, person: { multi: false } }], actor: A })), 'CONVERT')
})
