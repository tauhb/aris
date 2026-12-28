// NC18: bộ dịch truy vấn bảng dữ liệu (lọc, sắp xếp, tìm không dấu, con trỏ) trên Postgres thật.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Column, Filter, TableQuery } from '@aris/contracts/tables'
import { createDb, queryRows, rowMatches, runMigrations, schema, todayIn, unaccent, withTenant, type Db, type QueryCtx } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

const COLUMNS: Column[] = [
  { id: 'c_customer', name: 'Khách', type: 'text' },
  { id: 'c_tien', name: 'Tiền', type: 'number', number: { decimals: 0 } },
  { id: 'c_due', name: 'Hạn', type: 'date', date: { withTime: false } },
  { id: 'c_gio', name: 'Giờ giao', type: 'date', date: { withTime: true } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [
    { id: 'o_moi', label: 'Mới', color: 'gray' }, { id: 'o_giao', label: 'Đang giao', color: 'blue' }, { id: 'o_xong', label: 'Hoàn tất', color: 'green' }] } },
  { id: 'c_tag', name: 'Nhãn', type: 'select', select: { multi: true, options: [
    { id: 'o_gap', label: 'Gấp', color: 'red' }, { id: 'o_si', label: 'Khách sỉ', color: 'purple' }, { id: 'o_le', label: 'Khách lẻ', color: 'orange' }] } },
  { id: 'c_nv', name: 'Phụ trách', type: 'person', person: { multi: false } },
  { id: 'c_nvs', name: 'Cùng làm', type: 'person', person: { multi: true } },
  { id: 'c_file', name: 'Tệp', type: 'file' },
  { id: 'c_cu', name: 'Cũ', type: 'text', archived: true },
]
const T = { id: 'tb1', columns: COLUMNS }
const ctx: QueryCtx = { viewerId: 'u2', today: '2026-12-01' }

// Gieo 8 dòng. position: r8 đứng đầu (0.5); createdAt/updatedAt: r1 mới nhất, r8 cũ nhất.
const ROWS: Array<{ id: string; position: number; values: Record<string, unknown> }> = [
  { id: 'r1', position: 1, values: { c_customer: 'Cửa hàng Hoa Mai', c_tien: 1500000, c_due: '2026-11-20', c_gio: '2026-11-30T18:00:00.000Z', c_tt: 'o_moi', c_tag: ['o_gap'], c_nv: 'u1' } },
  { id: 'r2', position: 2, values: { c_customer: 'Siêu thị Bình An', c_tien: 250000, c_due: '2026-11-28', c_gio: '2026-12-01T10:00:00.000Z', c_tt: 'o_giao', c_tag: ['o_si', 'o_gap'], c_nv: 'u2' } },
  { id: 'r3', position: 3, values: { c_customer: 'Quán cà phê Hòa', c_tien: 800000, c_due: '2026-12-01', c_gio: '2026-12-01T20:00:00.000Z', c_tt: 'o_xong', c_tag: ['o_le'], c_nv: 'u3' } },
  { id: 'r4', position: 4, values: { c_customer: 'Cửa hàng hoa tươi', c_tien: 99000, c_due: '2026-12-05', c_tt: 'o_giao', c_nv: 'u1' } },
  { id: 'r5', position: 5, values: { c_customer: 'Nhà sách Phương Nam', c_due: '2026-10-01', c_tt: 'o_moi', c_tag: ['o_si'] } },
  { id: 'r6', position: 6, values: { c_tien: 1500000, c_nv: 'u2' } },
  { id: 'r7', position: 7, values: { c_customer: 'Tạp hóa Lan', c_tien: 40000, c_due: '2026-12-20', c_tt: 'o_moi', c_tag: ['o_le'] } },
  { id: 'r8', position: 0.5, values: { c_customer: 'Đại lý Hạ Long', c_tien: 2500000, c_due: '2026-12-08', c_tt: 'o_xong', c_tag: ['o_gap', 'o_le'], c_nv: 'u3' } },
]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Hà', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.dataTable).values({ id: 'tb1', orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns: COLUMNS, createdBy: 'u1' })
  await sys.insert(schema.dataTableRow).values(ROWS.map((r, i) => ({
    id: r.id, orgId: 'o1', spaceId: 's1', tableId: 'tb1', values: r.values, position: r.position, createdBy: 'user:u1', updatedBy: 'user:u1',
    createdAt: new Date(Date.UTC(2026, 0, 20 - i, 3, 0, 0, 123)), updatedAt: new Date(Date.UTC(2026, 1, 20 - i, 3, 0, 0, 456)) })))
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const ids = async (q: Partial<TableQuery>, c: QueryCtx = ctx) => (await queryRows(sys, T, { filters: [], sort: [], ...q }, c, 200)).rows.map((x) => x.id)
const f = (column: string, op: Filter['op'], value?: unknown): Filter => ({ column, op, value })
const invalid = (q: Partial<TableQuery>, c: QueryCtx = ctx) => expect(queryRows(sys, T, { filters: [], sort: [], ...q }, c, 200)).rejects.toMatchObject({ name: 'TableError', code: 'INVALID' })

test('lọc chữ contains không dấu, không phân biệt hoa thường', async () => {
  expect(await ids({ filters: [f('c_customer', 'contains', 'hoa mai')] })).toEqual(['r1'])
  expect(await ids({ filters: [f('c_customer', 'contains', 'HOA MAI')] })).toEqual(['r1'])
  expect(await ids({ filters: [f('c_customer', 'contains', 'hoa')] })).toEqual(['r1', 'r3', 'r4', 'r7'])
  expect(await ids({ filters: [f('c_customer', 'not_contains', 'hoa')] })).toEqual(['r8', 'r2', 'r5', 'r6'])
  expect(await ids({ filters: [f('c_customer', 'starts_with', 'cua')] })).toEqual(['r1', 'r4'])
  expect(await ids({ filters: [f('c_customer', 'eq', 'QUÁN CÀ PHÊ HÒA')] })).toEqual(['r3'])
  expect(await ids({ filters: [f('c_customer', 'neq', 'cửa hàng hoa tươi')] })).toEqual(['r8', 'r1', 'r2', 'r3', 'r5', 'r6', 'r7'])
  expect(await ids({ filters: [f('c_customer', 'empty')] })).toEqual(['r6'])
  expect(await ids({ filters: [f('c_customer', 'not_empty')] })).toHaveLength(7)
})

test('ký tự % _ và dấu nháy trong giá trị lọc là chữ thường, không phải ký tự đại diện hay SQL', async () => {
  expect(await ids({ filters: [f('c_customer', 'contains', '%')] })).toEqual([])
  expect(await ids({ filters: [f('c_customer', 'contains', 'h_a')] })).toEqual([])
  expect(await ids({ filters: [f('c_customer', 'contains', "' OR 1=1 --")] })).toEqual([])
  expect(await ids({ search: '%' })).toEqual([])
})

test('số gte, ngày mốc tương đối today-7, chọn none_of, người me', async () => {
  expect(await ids({ filters: [f('c_tien', 'gte', 800000)] })).toEqual(['r8', 'r1', 'r3', 'r6'])
  expect(await ids({ filters: [f('c_tien', 'eq', 1500000)] })).toEqual(['r1', 'r6'])
  expect(await ids({ filters: [f('c_tien', 'lt', 100000)] })).toEqual(['r4', 'r7'])
  expect(await ids({ filters: [f('c_tien', 'lte', 99000)] })).toEqual(['r4', 'r7'])
  expect(await ids({ filters: [f('c_tien', 'gt', 1500000)] })).toEqual(['r8'])
  expect(await ids({ filters: [f('c_tien', 'neq', 1500000)] })).toEqual(['r8', 'r2', 'r3', 'r4', 'r5', 'r7'])
  expect(await ids({ filters: [f('c_tien', 'empty')] })).toEqual(['r5'])
  expect(await ids({ filters: [f('c_tien', 'gte', '800.000')] })).toEqual(['r8', 'r1', 'r3', 'r6'])

  expect(await ids({ filters: [f('c_due', 'on_or_after', 'today-7')] })).toEqual(['r8', 'r2', 'r3', 'r4', 'r7'])
  expect(await ids({ filters: [f('c_due', 'before', 'today')] })).toEqual(['r1', 'r2', 'r5'])
  expect(await ids({ filters: [f('c_due', 'eq', 'today')] })).toEqual(['r3'])
  expect(await ids({ filters: [f('c_due', 'on_or_before', '2026-11-28')] })).toEqual(['r1', 'r2', 'r5'])
  expect(await ids({ filters: [f('c_due', 'after', 'today+7')] })).toEqual(['r7'])
  expect(await ids({ filters: [f('c_due', 'after', 'today+30')] })).toEqual([])
  expect(await ids({ filters: [f('c_due', 'empty')] })).toEqual(['r6'])
  // ngày giờ: so theo ngày ở múi giờ Asia/Ho_Chi_Minh (r1 18:00Z = 01:00 ngày 01/12, r3 20:00Z = 03:00 ngày 02/12)
  expect(await ids({ filters: [f('c_gio', 'eq', 'today')] })).toEqual(['r1', 'r2'])
  expect(await ids({ filters: [f('c_gio', 'after', 'today')] })).toEqual(['r3'])

  expect(await ids({ filters: [f('c_tt', 'is', 'o_xong')] })).toEqual(['r8', 'r3'])
  expect(await ids({ filters: [f('c_tt', 'is_not', 'o_xong')] })).toEqual(['r1', 'r2', 'r4', 'r5', 'r6', 'r7'])
  expect(await ids({ filters: [f('c_tt', 'any_of', ['o_moi', 'o_xong'])] })).toEqual(['r8', 'r1', 'r3', 'r5', 'r7'])
  expect(await ids({ filters: [f('c_tt', 'none_of', ['o_giao'])] })).toEqual(['r8', 'r1', 'r3', 'r5', 'r6', 'r7'])
  expect(await ids({ filters: [f('c_tt', 'empty')] })).toEqual(['r6'])
  expect(await ids({ filters: [f('c_tag', 'has_any', ['o_gap'])] })).toEqual(['r8', 'r1', 'r2'])
  expect(await ids({ filters: [f('c_tag', 'has_all', ['o_gap', 'o_si'])] })).toEqual(['r2'])
  expect(await ids({ filters: [f('c_tag', 'has_none', ['o_gap'])] })).toEqual(['r3', 'r4', 'r5', 'r6', 'r7'])
  expect(await ids({ filters: [f('c_tag', 'empty')] })).toEqual(['r4', 'r6'])
  expect(await ids({ filters: [f('c_tag', 'not_empty')] })).toEqual(['r8', 'r1', 'r2', 'r3', 'r5', 'r7'])

  expect(await ids({ filters: [f('c_nv', 'is', 'me')] })).toEqual(['r2', 'r6'])
  expect(await ids({ filters: [f('c_nv', 'is', 'me')] }, { viewerId: 'u3', today: ctx.today })).toEqual(['r8', 'r3'])
  expect(await ids({ filters: [f('c_nv', 'is_not', 'me')] })).toEqual(['r8', 'r1', 'r3', 'r4', 'r5', 'r7'])
  expect(await ids({ filters: [f('c_nv', 'any_of', ['me', 'u3'])] })).toEqual(['r8', 'r2', 'r3', 'r6'])
  expect(await ids({ filters: [f('c_nv', 'empty')] })).toEqual(['r5', 'r7'])
  expect(await ids({ filters: [f('c_file', 'empty')] })).toHaveLength(8)
  expect(await ids({ filters: [f('c_file', 'not_empty')] })).toEqual([])
  // nhiều điều kiện: phải thoả tất cả
  expect(await ids({ filters: [f('c_tt', 'is', 'o_giao'), f('c_tien', 'gt', 100000)] })).toEqual(['r2'])
})

test('tìm trên chữ và nhãn chọn', async () => {
  expect(await ids({ search: 'đang giao' })).toEqual(['r2', 'r4'])
  expect(await ids({ search: 'DANG GIAO' })).toEqual(['r2', 'r4'])
  expect(await ids({ search: 'gap' })).toEqual(['r8', 'r1', 'r2'])
  // r8 khớp nhờ nhãn "Hoàn tất" của cột chọn
  expect(await ids({ search: 'hoa' })).toEqual(['r8', 'r1', 'r3', 'r4', 'r7'])
  expect(await ids({ search: 'khach si' })).toEqual(['r2', 'r5'])
  expect(await ids({ search: '  hoa mai ' })).toEqual(['r1'])
  expect(await ids({ search: 'khong co gi' })).toEqual([])
  expect(await ids({ search: 'hoa', filters: [f('c_tt', 'is', 'o_giao')] })).toEqual(['r4'])
})

test('sắp xếp: trống luôn cuối cả tăng lẫn giảm; select theo thứ tự lựa chọn; person theo tên', async () => {
  expect(await ids({})).toEqual(['r8', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'])
  expect(await ids({ sort: [{ column: 'c_tien', dir: 'asc' }] })).toEqual(['r7', 'r4', 'r2', 'r3', 'r1', 'r6', 'r8', 'r5'])
  expect(await ids({ sort: [{ column: 'c_tien', dir: 'desc' }] })).toEqual(['r8', 'r1', 'r6', 'r3', 'r2', 'r4', 'r7', 'r5'])
  expect(await ids({ sort: [{ column: 'c_due', dir: 'asc' }] })).toEqual(['r5', 'r1', 'r2', 'r3', 'r4', 'r8', 'r7', 'r6'])
  expect(await ids({ sort: [{ column: 'c_due', dir: 'desc' }] })).toEqual(['r7', 'r8', 'r4', 'r3', 'r2', 'r1', 'r5', 'r6'])
  expect(await ids({ sort: [{ column: 'c_tt', dir: 'asc' }] })).toEqual(['r1', 'r5', 'r7', 'r2', 'r4', 'r3', 'r8', 'r6'])
  expect(await ids({ sort: [{ column: 'c_tt', dir: 'desc' }] })).toEqual(['r3', 'r8', 'r2', 'r4', 'r1', 'r5', 'r7', 'r6'])
  expect(await ids({ sort: [{ column: 'c_nv', dir: 'asc' }] })).toEqual(['r3', 'r8', 'r1', 'r4', 'r2', 'r6', 'r5', 'r7'])
  expect(await ids({ sort: [{ column: 'c_nv', dir: 'desc' }] })).toEqual(['r2', 'r6', 'r1', 'r4', 'r3', 'r8', 'r5', 'r7'])
  expect(await ids({ sort: [{ column: 'c_tt', dir: 'asc' }, { column: 'c_tien', dir: 'desc' }] })).toEqual(['r1', 'r7', 'r5', 'r2', 'r4', 'r8', 'r3', 'r6'])
  expect(await ids({ sort: [{ column: '_created', dir: 'asc' }] })).toEqual(['r8', 'r7', 'r6', 'r5', 'r4', 'r3', 'r2', 'r1'])
  expect(await ids({ sort: [{ column: '_updated', dir: 'desc' }] })).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'])
})

const SORTS: Array<TableQuery['sort']> = [
  [], [{ column: 'c_tien', dir: 'asc' }], [{ column: 'c_tien', dir: 'desc' }], [{ column: 'c_due', dir: 'desc' }],
  [{ column: 'c_tt', dir: 'asc' }, { column: 'c_tien', dir: 'desc' }], [{ column: 'c_nv', dir: 'desc' }, { column: 'c_customer', dir: 'asc' }],
  [{ column: '_created', dir: 'asc' }], [{ column: '_updated', dir: 'desc' }, { column: 'c_tt', dir: 'asc' }, { column: 'c_due', dir: 'desc' }],
]
async function walk(q: TableQuery, pageSize: number) {
  const got: string[] = [], totals: number[] = []
  let cursor: string | undefined
  for (let i = 0; i < 20; i++) {
    const r = await queryRows(sys, T, { ...q, limit: pageSize, cursor }, ctx, 200)
    got.push(...r.rows.map((x) => x.id)); totals.push(r.total)
    if (!r.nextCursor) return { got, totals, pages: i + 1 }
    cursor = r.nextCursor
  }
  throw new Error('con trỏ không dừng')
}

test('withTotal:false: cùng rows và nextCursor với gọi thường, total = 0', async () => {
  for (const sort of SORTS) {
    const q = { filters: [f('c_tien', 'gte', 100)], sort, limit: 3 }
    const a = await queryRows(sys, T, q, ctx, 200)
    const b = await queryRows(sys, T, { ...q, withTotal: false }, ctx, 200)
    expect(b.rows.map((x) => x.id)).toEqual(a.rows.map((x) => x.id))
    expect(b.nextCursor).toBe(a.nextCursor)
    expect(a.total).toBeGreaterThan(0)
    expect(b.total).toBe(0)
    const p2 = await queryRows(sys, T, { ...q, withTotal: false, cursor: b.nextCursor ?? undefined }, ctx, 200)
    expect(p2.rows.map((x) => x.id)).toEqual((await queryRows(sys, T, { ...q, cursor: a.nextCursor ?? undefined }, ctx, 200)).rows.map((x) => x.id))
  }
})

test('con trỏ: trang 3 dòng, đi hết không lặp, không sót; total đúng', async () => {
  for (const sort of SORTS) {
    const all = await ids({ sort })
    const w = await walk({ filters: [], sort }, 3)
    expect(w.got).toEqual(all)
    expect(new Set(w.got).size).toBe(8)
    expect(w.pages).toBe(3)
    expect(w.totals).toEqual([8, 8, 8])
  }
  const filtered = await walk({ filters: [f('c_tien', 'gte', 800000)], sort: [{ column: 'c_tien', dir: 'desc' }] }, 3)
  expect(filtered.got).toEqual(['r8', 'r1', 'r6', 'r3'])
  expect(filtered.totals).toEqual([4, 4])
  const exact = await walk({ filters: [], sort: [] }, 4)
  expect(exact.pages).toBe(2) // 8 dòng chia đúng 2 trang 4, trang cuối không có con trỏ
  const none = await queryRows(sys, T, { filters: [f('c_customer', 'eq', 'không có')], sort: [] }, ctx, 200)
  expect(none).toEqual({ rows: [], nextCursor: null, total: 0 })
})

test('limit: mặc định 50, bị chặn bởi maxLimit', async () => {
  expect((await queryRows(sys, T, { filters: [], sort: [] }, ctx, 200)).rows).toHaveLength(8)
  const r = await queryRows(sys, T, { filters: [], sort: [], limit: 100 }, ctx, 5)
  expect(r.rows).toHaveLength(5)
  expect(r.nextCursor).not.toBeNull()
  expect(r.total).toBe(8)
})

test('mã cột lạ, op không hợp kiểu, sắp xếp cột tệp → TableError INVALID', async () => {
  await invalid({ filters: [f('c_khong_co', 'eq', 'a')] })
  await invalid({ filters: [f('c_cu', 'empty')] })
  await invalid({ filters: [f("c_customer' OR 1=1 --", 'empty')] })
  await invalid({ filters: [f('c_customer', 'gt', 'a')] })
  await invalid({ filters: [f('c_tien', 'contains', '1')] })
  await invalid({ filters: [f('c_tt', 'has_any', ['o_moi'])] })
  await invalid({ filters: [f('c_tag', 'is', 'o_gap')] })
  await invalid({ filters: [f('c_file', 'eq', 'x')] })
  await invalid({ filters: [f('c_tien', 'gte', 'abc')] })
  await invalid({ filters: [f('c_due', 'eq', 'hôm qua')] })
  await invalid({ filters: [f('c_due', 'eq', '2026-02-30')] })
  await invalid({ filters: [f('c_customer', 'contains', 5)] })
  await invalid({ filters: [f('c_tt', 'any_of', 'o_moi')] })
  await invalid({ filters: [f('c_nv', 'is', 'me')] }, { viewerId: null, today: ctx.today })
  await invalid({ sort: [{ column: 'c_file', dir: 'asc' }] })
  await invalid({ sort: [{ column: 'c_nvs', dir: 'asc' }] })
  await invalid({ sort: [{ column: 'c_khong_co', dir: 'asc' }] })
  await invalid({ sort: [{ column: 'c_cu', dir: 'asc' }] })
  await invalid({ cursor: 'khong-phai-con-tro' })
  const other = (await queryRows(sys, T, { filters: [], sort: [{ column: 'c_tien', dir: 'asc' }], limit: 2 }, ctx, 200)).nextCursor!
  await invalid({ sort: [{ column: 'c_tien', dir: 'asc' }, { column: 'c_due', dir: 'asc' }], cursor: other })
  // cùng số khoá nhưng khác cách sắp xếp (ngày dùng lại trên số) và giá trị bị sửa
  const han = (await queryRows(sys, T, { filters: [], sort: [{ column: 'c_due', dir: 'asc' }], limit: 2 }, ctx, 200)).nextCursor!
  await invalid({ sort: [{ column: 'c_tien', dir: 'asc' }], cursor: han })
  await invalid({ sort: [{ column: 'c_due', dir: 'desc' }], cursor: han })
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const sig = JSON.stringify([['c_tien', 'asc']])
  await invalid({ sort: [{ column: 'c_tien', dir: 'asc' }], cursor: enc({ k: ['abc'], id: 'x', s: sig }) })
  await invalid({ sort: [{ column: 'c_tien', dir: 'asc' }], cursor: enc({ k: ['1; drop table x'], id: 'x', s: sig }) })
  await invalid({ sort: [{ column: '_created', dir: 'asc' }], cursor: enc({ k: ['hôm qua'], id: 'x', s: JSON.stringify([['_created', 'asc']]) }) })
  await invalid({ sort: [{ column: 'c_tien', dir: 'asc' }], cursor: enc({ k: [5], id: 'x', s: sig }) })
  await expect(queryRows(sys, T, { filters: [f('c_khong_co', 'eq', 'a')], sort: [] }, ctx, 200)).rejects.toMatchObject({ data: { field: 'c_khong_co' } })
  // viewer null vẫn dùng được khi không có "me"
  expect(await ids({ filters: [f('c_nv', 'is', 'u1')] }, { viewerId: null, today: ctx.today })).toEqual(['r1', 'r4'])
})

test('rowMatches khớp với kết quả SQL cho cùng bộ lọc', async () => {
  const CASES: Filter[][] = [
    [f('c_customer', 'contains', 'hoa')], [f('c_customer', 'not_contains', 'hoa')], [f('c_customer', 'starts_with', 'cửa')], [f('c_customer', 'eq', 'đại lý hạ long')],
    [f('c_customer', 'neq', 'Tạp hóa Lan')], [f('c_customer', 'empty')], [f('c_customer', 'not_empty')],
    [f('c_tien', 'eq', 1500000)], [f('c_tien', 'neq', 1500000)], [f('c_tien', 'lt', 100000)], [f('c_tien', 'lte', 99000)], [f('c_tien', 'gt', 800000)], [f('c_tien', 'gte', 800000)], [f('c_tien', 'empty')],
    [f('c_due', 'eq', 'today')], [f('c_due', 'before', 'today')], [f('c_due', 'after', 'today+7')], [f('c_due', 'on_or_before', 'today-3')], [f('c_due', 'on_or_after', 'today-7')], [f('c_due', 'not_empty')],
    [f('c_gio', 'eq', 'today')], [f('c_gio', 'after', 'today')], [f('c_gio', 'before', '2026-12-02')], [f('c_gio', 'empty')],
    [f('c_tt', 'is', 'o_xong')], [f('c_tt', 'is_not', 'o_xong')], [f('c_tt', 'any_of', ['o_moi', 'o_xong'])], [f('c_tt', 'none_of', ['o_giao'])], [f('c_tt', 'none_of', [])], [f('c_tt', 'any_of', [])], [f('c_tt', 'empty')],
    [f('c_tag', 'has_any', ['o_gap'])], [f('c_tag', 'has_all', ['o_gap', 'o_si'])], [f('c_tag', 'has_none', ['o_gap'])], [f('c_tag', 'has_all', [])], [f('c_tag', 'empty')], [f('c_tag', 'not_empty')],
    [f('c_nv', 'is', 'me')], [f('c_nv', 'is_not', 'me')], [f('c_nv', 'any_of', ['me', 'u3'])], [f('c_nv', 'empty')], [f('c_file', 'empty')], [f('c_file', 'not_empty')],
    [f('c_tt', 'is', 'o_giao'), f('c_tien', 'gt', 100000)], [],
  ]
  for (const filters of CASES) {
    const sqlIds = await ids({ filters })
    const jsIds = ROWS.slice().sort((a, b) => a.position - b.position).filter((r) => rowMatches(COLUMNS, filters, r.values, ctx)).map((r) => r.id)
    expect(jsIds, JSON.stringify(filters)).toEqual(sqlIds)
  }
  // đảm bảo bộ so sánh không rỗng ý nghĩa: vài kết quả cụ thể
  expect(rowMatches(COLUMNS, [f('c_customer', 'contains', 'hoa mai')], ROWS[0]!.values, ctx)).toBe(true)
  expect(rowMatches(COLUMNS, [f('c_customer', 'contains', 'hoa mai')], ROWS[3]!.values, ctx)).toBe(false)
  expect(() => rowMatches(COLUMNS, [f('c_nv', 'is', 'me')], {}, { viewerId: null, today: ctx.today })).toThrowError(expect.objectContaining({ code: 'INVALID' }))
})

test('ô ngày giờ hỏng không làm rowMatches văng lỗi, chỉ không khớp', () => {
  expect(rowMatches(COLUMNS, [f('c_gio', 'eq', 'today')], { c_gio: 'không phải ngày giờ' }, ctx)).toBe(false)
  expect(rowMatches(COLUMNS, [f('c_gio', 'before', 'today')], { c_gio: '2026-13-45T99:00:00Z' }, ctx)).toBe(false)
})

test('chạy dưới aris_app qua withTenant: tìm và lọc chữ dùng được aris_unaccent', async () => {
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  const a = createDb(t.appUrl); ends.push(() => a.pool.end())
  const r = await withTenant(a.db, { userId: 'u1', orgId: 'o1' }, (tx) =>
    queryRows(tx, T, { filters: [f('c_customer', 'contains', 'hoa mai')], sort: [], search: 'cua hang' }, ctx, 200))
  expect(r.rows.map((x) => x.id)).toEqual(['r1'])
  expect(r.total).toBe(1)
})

test('unaccent JS khớp hàm SQL aris_unaccent; todayIn theo múi giờ', async () => {
  const samples = ['Cửa hàng Hoa Mai', 'ĐẠI LÝ Hạ Long', 'àáạảãâầấậẩẫăằắặẳẵ ÈÉẸẺẼÊỀẾỆỂỄ ìíịỉĩ ÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠ ùúụủũưừứựửữ ỳýỵỷỹ đĐ', 'Hello World 123 %_', 'Của hàng']
  for (const s of samples) {
    const r = await sys.execute(sql`select aris_unaccent(${s}) as v`)
    expect(unaccent(s)).toBe((r.rows[0] as { v: string }).v)
  }
  expect(unaccent('Đại Lý Hạ Long')).toBe('dai ly ha long')
  expect(unaccent('Của')).toBe('cua')
  expect(todayIn('Asia/Ho_Chi_Minh', new Date('2026-11-30T18:00:00Z'))).toBe('2026-12-01')
  expect(todayIn('UTC', new Date('2026-11-30T18:00:00Z'))).toBe('2026-11-30')
  expect(todayIn('Asia/Ho_Chi_Minh', new Date('2026-12-01T16:59:00Z'))).toBe('2026-12-01')
  expect(todayIn('Asia/Ho_Chi_Minh', new Date('2026-12-01T17:00:00Z'))).toBe('2026-12-02')
})

// NC24: match 'any' chỉ áp cho bộ lọc.
const ANY = [f('c_tt', 'is', 'o_moi'), f('c_tien', 'gte', 2000000)] // r1, r5, r7 (Mới) và r8 (2,5 triệu)
async function walkAny(q: TableQuery & { match?: 'all' | 'any' }, pageSize: number, table = T) {
  const got: string[] = [], totals: number[] = []
  let cursor: string | undefined
  for (let i = 0; i < 20; i++) {
    const r = await queryRows(sys, table, { ...q, limit: pageSize, cursor }, ctx, 200)
    got.push(...r.rows.map((x) => x.id)); totals.push(r.total)
    if (!r.nextCursor) return { got, totals }
    cursor = r.nextCursor
  }
  throw new Error('con trỏ không dừng')
}

test('match any: hợp hai bộ lọc; mặc định và all vẫn là "và"', async () => {
  const any = await queryRows(sys, T, { filters: ANY, sort: [] }, ctx, 200) // thiếu match: như all
  expect(any.rows.map((r) => r.id)).toEqual([])
  const r = await queryRows(sys, T, { filters: ANY, sort: [], match: 'any' }, ctx, 200)
  expect(r.rows.map((x) => x.id)).toEqual(['r8', 'r1', 'r5', 'r7'])
  expect(r.total).toBe(4)
  const all = await queryRows(sys, T, { filters: [f('c_tt', 'is', 'o_moi'), f('c_tien', 'gte', 1000000)], sort: [], match: 'all' }, ctx, 200)
  expect(all.rows.map((x) => x.id)).toEqual(['r1'])
})

test('match any: không bộ lọc thì mọi dòng; một bộ lọc như all', async () => {
  const none = await queryRows(sys, T, { filters: [], sort: [], match: 'any' }, ctx, 200)
  expect(none.rows).toHaveLength(8)
  expect(none.total).toBe(8)
  const one = await queryRows(sys, T, { filters: [f('c_tt', 'is', 'o_xong')], sort: [], match: 'any' }, ctx, 200)
  expect(one.rows.map((x) => x.id).sort()).toEqual(['r3', 'r8'])
})

test('match any: search và tableId vẫn là "và"; nhóm any có ngoặc nên không rò sang bảng khác', async () => {
  const s = await queryRows(sys, T, { filters: ANY, sort: [], match: 'any', search: 'hoa' }, ctx, 200)
  expect(s.rows.map((x) => x.id)).toEqual(['r8', 'r1', 'r7']) // r5 (không có "hoa") rơi; r8 vì nhãn "Hoàn tất"
  expect(s.total).toBe(3)
  await sys.insert(schema.dataTable).values({ id: 'tb2', orgId: 'o1', spaceId: 's1', name: 'Bảng khác', columns: COLUMNS, createdBy: 'u1' })
  await sys.insert(schema.dataTableRow).values([
    { id: 'x1', orgId: 'o1', spaceId: 's1', tableId: 'tb2', values: { c_tt: 'o_moi', c_tien: 5 }, position: 1, createdBy: 'user:u1', updatedBy: 'user:u1' },
    { id: 'x2', orgId: 'o1', spaceId: 's1', tableId: 'tb2', values: { c_tien: 9000000 }, position: 2, createdBy: 'user:u1', updatedBy: 'user:u1' }])
  const a = await queryRows(sys, T, { filters: ANY, sort: [], match: 'any' }, ctx, 200)
  expect(a.rows.every((x) => x.tableId === 'tb1')).toBe(true)
  expect(a.total).toBe(4)
  const b = await queryRows(sys, { id: 'tb2', columns: COLUMNS }, { filters: ANY, sort: [], match: 'any' }, ctx, 200)
  expect(b.rows.map((x) => x.id).sort()).toEqual(['x1', 'x2'])
  expect(b.total).toBe(2)
})

test('match any: phân trang hai trang không trùng, không sót; total đúng', async () => {
  for (const sort of SORTS) {
    const full = (await queryRows(sys, T, { filters: ANY, sort, match: 'any' }, ctx, 200)).rows.map((x) => x.id)
    const w = await walkAny({ filters: ANY, sort, match: 'any' }, 2)
    expect(w.got).toEqual(full)
    expect(new Set(w.got).size).toBe(4)
    expect(w.totals).toEqual([4, 4])
  }
})

test('rowMatches nhận match any và mặc định vẫn là "và"', () => {
  const v = { c_tt: 'o_moi', c_tien: 5 }
  expect(rowMatches(COLUMNS, ANY, v, ctx)).toBe(false)
  expect(rowMatches(COLUMNS, ANY, v, ctx, 'all')).toBe(false)
  expect(rowMatches(COLUMNS, ANY, v, ctx, 'any')).toBe(true)
  expect(rowMatches(COLUMNS, [], v, ctx, 'any')).toBe(true)
})
