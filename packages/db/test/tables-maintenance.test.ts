// NC18: dọn hằng đêm và hàng đợi sự kiện, chạy bằng kết nối hệ thống trên Postgres thật.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Column } from '@aris/contracts/tables'
import { claimRowEvents, cleanupTables, createDb, markDispatched, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const NOW = new Date('2026-12-01T03:00:00.000Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Lan', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const mkTable = async (name: string, columns: Column[]) => {
  const [r] = await sys.insert(schema.dataTable).values({ orgId: 'o1', spaceId: 's1', name, columns }).returning({ id: schema.dataTable.id })
  return r!.id
}
const base = (tableId: string) => ({ orgId: 'o1', spaceId: 's1', tableId })

test('cleanupTables: xoá lịch sử quá 180 ngày, giữ lịch sử mới hơn', async () => {
  const tb = await mkTable('Lịch sử', [{ id: 'c_a', name: 'A', type: 'text' }])
  await sys.insert(schema.dataTableHistory).values([
    { ...base(tb), rowId: 'r_old', op: 'create', actor: 'system', at: ago(181) },
    { ...base(tb), rowId: 'r_edge', op: 'create', actor: 'system', at: ago(179) },
    { ...base(tb), rowId: 'r_new', op: 'create', actor: 'system', at: ago(1) },
  ])
  const r = await cleanupTables(sys, NOW)
  expect(r.history).toBe(1)
  const left = await sys.select().from(schema.dataTableHistory).where(sql`table_id = ${tb}`)
  expect(left.map((h) => h.rowId).sort()).toEqual(['r_edge', 'r_new'])
})

test('cleanupTables: sự kiện đã xử lý quá 3 ngày và chưa xử lý quá 30 ngày bị xoá', async () => {
  const tb = await mkTable('Sự kiện', [{ id: 'c_a', name: 'A', type: 'text' }])
  await sys.insert(schema.dataTableEvent).values([
    { ...base(tb), rowId: 'done_old', kind: 'row_created', createdAt: ago(10), dispatchedAt: ago(4) },
    { ...base(tb), rowId: 'done_new', kind: 'row_created', createdAt: ago(10), dispatchedAt: ago(2) },
    { ...base(tb), rowId: 'pending_old', kind: 'row_created', createdAt: ago(31) },
    { ...base(tb), rowId: 'pending_new', kind: 'row_created', createdAt: ago(29) },
  ])
  const r = await cleanupTables(sys, NOW)
  expect(r.events).toBe(2)
  const left = await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${tb}`)
  expect(left.map((e) => e.rowId).sort()).toEqual(['done_new', 'pending_new'])
})

test('cleanupTables: cột đã xoá quá 30 ngày bị bỏ khỏi columns và khỏi mọi dòng, schema_rev tăng; cột mới xoá giữ lại', async () => {
  const tb = await mkTable('Cột', [
    { id: 'c_ten', name: 'Tên', type: 'text' },
    { id: 'c_cu', name: 'Cũ', type: 'text', archived: true, archivedAt: ago(31).toISOString() },
    { id: 'c_moi', name: 'Mới xoá', type: 'text', archived: true, archivedAt: ago(5).toISOString() },
  ])
  await sys.insert(schema.dataTableRow).values([
    { ...base(tb), values: { c_ten: 'A', c_cu: 'x', c_moi: 'y' }, position: 1, createdBy: 'system', updatedBy: 'system' },
    { ...base(tb), values: { c_ten: 'B', c_cu: 'z' }, position: 2, createdBy: 'system', updatedBy: 'system' },
  ])
  const r = await cleanupTables(sys, NOW)
  expect(r.columns).toBe(1)
  const [row] = await sys.select().from(schema.dataTable).where(sql`id = ${tb}`)
  expect(row!.columns.map((c) => c.id)).toEqual(['c_ten', 'c_moi'])
  expect(row!.schemaRev).toBe(2)
  const rows = await sys.select().from(schema.dataTableRow).where(sql`table_id = ${tb} order by position`)
  expect(rows.map((x) => x.values)).toEqual([{ c_ten: 'A', c_moi: 'y' }, { c_ten: 'B' }])
  expect((await cleanupTables(sys, NOW)).columns).toBe(0)
})

test('cleanupTables: tệp folder=bang quá 7 ngày không ô nào trỏ tới bị xoá; tệp đang dùng (một hay nhiều tệp) và tệp mới được giữ', async () => {
  const tb = await mkTable('Tệp', [{ id: 'c_file', name: 'Tệp', type: 'file' }, { id: 'c_ten', name: 'Tên', type: 'text' }])
  const other = await mkTable('Tệp khác', [{ id: 'c_file', name: 'Tệp', type: 'file' }])
  const f = (id: string, tableId: string, createdAt: Date, folder = 'table') =>
    ({ id, orgId: 'o1', spaceId: 's1', tableId, name: `${id}.pdf`, mime: 'application/pdf', size: 10, data: 'x', createdBy: 'u1', folder, createdAt })
  await sys.insert(schema.file).values([
    f('f_orphan', tb, ago(8)), f('f_used', tb, ago(30)), f('f_multi', tb, ago(30)), f('f_fresh', tb, ago(2)),
    f('f_other_orphan', other, ago(9)), f('f_text_only', tb, ago(20)),
  ])
  await sys.insert(schema.dataTableRow).values([
    { ...base(tb), values: { c_file: ['f_used'] }, position: 1, createdBy: 'system', updatedBy: 'system' },
    { ...base(tb), values: { c_file: ['f_x', 'f_multi'] }, position: 2, createdBy: 'system', updatedBy: 'system' },
    // chữ trùng mã tệp ở bảng khác không giữ tệp của bảng này
    { ...base(other), values: { c_file: ['f_orphan'] }, position: 1, createdBy: 'system', updatedBy: 'system' },
  ])
  const r = await cleanupTables(sys, NOW)
  expect(r.files).toBe(3)
  const left = await sys.select({ id: schema.file.id }).from(schema.file).where(sql`id like 'f\_%'`)
  expect(left.map((x) => x.id).sort()).toEqual(['f_fresh', 'f_multi', 'f_used'])
})

test('cleanupTables: tệp chỉ còn trong dòng đã xoá (lịch sử delete trong 180 ngày) được giữ; không có lịch sử thì xoá', async () => {
  const tb = await mkTable('Tệp xoá dòng', [{ id: 'c_file', name: 'Tệp', type: 'file' }])
  const f = (id: string) => ({ id, orgId: 'o1', spaceId: 's1', tableId: tb, name: `${id}.pdf`, mime: 'application/pdf', size: 10, data: 'x', createdBy: 'u1', folder: 'table', createdAt: ago(10) })
  await sys.insert(schema.file).values([f('g_kept'), f('g_gone'), f('g_oldhist')])
  await sys.insert(schema.dataTableHistory).values([
    { ...base(tb), rowId: 'r1', op: 'delete', actor: 'system', before: { c_file: ['g_kept'] }, at: ago(10) },
    { ...base(tb), rowId: 'r2', op: 'delete', actor: 'system', before: { c_file: ['g_oldhist'] }, at: ago(200) },
  ])
  const r = await cleanupTables(sys, NOW)
  expect(r.files).toBe(2)
  const left = await sys.select({ id: schema.file.id }).from(schema.file).where(sql`table_id = ${tb}`)
  expect(left.map((x) => x.id)).toEqual(['g_kept'])
})

test('cleanupTables: cột bị dọn cũng bị bỏ khỏi cấu hình mọi dạng xem (hidden, order, widths, cardFields, lọc, sắp xếp)', async () => {
  const tb = await mkTable('Dạng xem dọn', [
    { id: 'c_ten', name: 'Tên', type: 'text' },
    { id: 'c_tt', name: 'TT', type: 'select', select: { multi: false, options: [{ id: 'o_a', label: 'A', color: 'gray' }] } },
    { id: 'c_cu', name: 'Cũ', type: 'text', archived: true, archivedAt: ago(40).toISOString() },
  ])
  await sys.insert(schema.dataTableView).values([
    { ...base(tb), name: 'Lưới', kind: 'grid', position: 0, config: {
      query: { filters: [{ column: 'c_cu', op: 'contains', value: 'x' }, { column: 'c_ten', op: 'not_empty' }], sort: [{ column: 'c_cu', dir: 'asc' }, { column: 'c_ten', dir: 'desc' }] },
      hidden: ['c_cu'], order: ['c_ten', 'c_cu'], widths: { c_cu: 100, c_ten: 200 } } },
    { ...base(tb), name: 'Kanban', kind: 'kanban', position: 1, config: {
      query: { filters: [], sort: [] }, hidden: [], order: ['c_cu', 'c_tt'], groupBy: 'c_tt', cardFields: ['c_cu', 'c_ten'] } },
  ])
  await cleanupTables(sys, NOW)
  const vs = await sys.select().from(schema.dataTableView).where(sql`table_id = ${tb} order by position`)
  expect(vs[0]!.config).toEqual({ query: { filters: [{ column: 'c_ten', op: 'not_empty' }], sort: [{ column: 'c_ten', dir: 'desc' }] }, hidden: [], order: ['c_ten'], widths: { c_ten: 200 } })
  expect(vs[1]!.config).toEqual({ query: { filters: [], sort: [] }, hidden: [], order: ['c_tt'], groupBy: 'c_tt', cardFields: ['c_ten'] })
})

test('claimRowEvents: lấy chưa xử lý theo id, tôn trọng limit; markDispatched loại khỏi hàng đợi; SKIP LOCKED bỏ qua dòng đang khoá', async () => {
  const tb = await mkTable('Hàng đợi', [{ id: 'c_a', name: 'A', type: 'text' }])
  const ins = await sys.insert(schema.dataTableEvent).values(['r1', 'r2', 'r3', 'r4'].map((rowId) => ({ ...base(tb), rowId, kind: 'row_created' as const })))
    .returning({ id: schema.dataTableEvent.id, rowId: schema.dataTableEvent.rowId })
  await sys.update(schema.dataTableEvent).set({ dispatchedAt: NOW }).where(sql`row_id = 'r1' and table_id = ${tb}`)
  const mine = (all: Array<{ tableId: string; rowId: string }>) => all.filter((e) => e.tableId === tb).map((e) => e.rowId)

  // dọn sự kiện của các test trước để hàng đợi chỉ còn bảng này
  await sys.delete(schema.dataTableEvent).where(sql`table_id <> ${tb}`)

  const first = await sys.transaction(async (tx) => {
    const got = await claimRowEvents(tx, 2)
    // giao dịch khác thấy hai dòng còn lại, không bị chặn vì SKIP LOCKED
    const other = await sys.transaction((tx2) => claimRowEvents(tx2, 10))
    expect(mine(other)).toEqual(['r4'])
    await markDispatched(tx, got.map((e) => e.id), NOW)
    return got
  })
  expect(mine(first)).toEqual(['r2', 'r3'])
  expect(first.every((e) => e.dispatchedAt === null)).toBe(true)

  expect(mine(await sys.transaction((tx) => claimRowEvents(tx, 10)))).toEqual(['r4'])
  const rows = await sys.select().from(schema.dataTableEvent).where(sql`table_id = ${tb} order by id`)
  expect(rows.map((e) => [e.rowId, e.dispatchedAt !== null])).toEqual([['r1', true], ['r2', true], ['r3', true], ['r4', false]])
  await sys.transaction((tx) => markDispatched(tx, [], NOW))
  expect(ins).toHaveLength(4)
})
