// NC18: dạng xem trên Postgres thật, chạy dưới RLS như API.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { Column, ViewConfig } from '@aris/contracts/tables'
import { archiveTable, createDb, createTable, createView, deleteView, reorderViews, runMigrations, schema, updateView, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const A = 'user:u1'

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, u1, fn)
const rejects = (p: Promise<unknown>, code: string, message?: RegExp | string) =>
  expect(p).rejects.toMatchObject({ name: 'TableError', code, ...(message ? { message: typeof message === 'string' ? message : expect.stringMatching(message) } : {}) })
const COLS: Column[] = [
  { id: 'c_ten', name: 'Tên', type: 'text' },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_a', label: 'Mới', color: 'gray' }] } },
  { id: 'c_nhan', name: 'Nhãn', type: 'select', select: { multi: true, options: [{ id: 'o_b', label: 'Gấp', color: 'red' }] } },
  { id: 'c_cu', name: 'Cũ', type: 'select', archived: true, select: { multi: false, options: [] } },
]
const cfg = (extra: Partial<ViewConfig> = {}): ViewConfig => ({ query: { filters: [], sort: [] }, hidden: [], order: ['c_ten'], ...extra })
const mk = (name: string) => run((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name, columns: COLS, actor: A }))
const viewsOf = (tableId: string) => sys.select().from(schema.dataTableView).where(sql`table_id = ${tableId} order by position`)

test('createView: position = max + 1, lấy space/org từ bảng; kanban cần groupBy là cột chọn một chưa xoá', async () => {
  const { id } = await mk('Đơn A')
  const k = await run((tx) => createView(tx, { tableId: id, name: ' Theo trạng thái ', kind: 'kanban', config: cfg({ groupBy: 'c_tt' }) }))
  const g = await run((tx) => createView(tx, { tableId: id, name: 'Lưới 2', kind: 'grid', config: cfg() }))
  const vs = await viewsOf(id)
  expect(vs.map((v) => [v.name, v.kind, v.position])).toEqual([['Tất cả', 'grid', 0], ['Theo trạng thái', 'kanban', 1], ['Lưới 2', 'grid', 2]])
  expect(vs[1]).toMatchObject({ id: k, spaceId: 's1', orgId: 'o1' })
  expect(vs[2]!.id).toBe(g)

  await rejects(run((tx) => createView(tx, { tableId: id, name: 'K', kind: 'kanban', config: cfg() })), 'INVALID', /cột chọn một/)
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'K', kind: 'kanban', config: cfg({ groupBy: 'c_ten' }) })), 'INVALID')
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'K', kind: 'kanban', config: cfg({ groupBy: 'c_nhan' }) })), 'INVALID')
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'K', kind: 'kanban', config: cfg({ groupBy: 'c_cu' }) })), 'INVALID')
  await rejects(run((tx) => createView(tx, { tableId: id, name: '  ', kind: 'grid', config: cfg() })), 'INVALID')
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'x'.repeat(41), kind: 'grid', config: cfg() })), 'INVALID', /40/)
  expect(await viewsOf(id)).toHaveLength(3)
})

test('createView: tối đa 20 dạng xem mỗi bảng', async () => {
  const { id } = await mk('Đơn B')
  for (let i = 1; i < 20; i++) await run((tx) => createView(tx, { tableId: id, name: `V${i}`, kind: 'grid', config: cfg() }))
  expect(await viewsOf(id)).toHaveLength(20)
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'V20', kind: 'grid', config: cfg() })), 'LIMIT', /20/)
})

test('updateView: đổi tên, đổi cấu hình; kanban phải giữ groupBy hợp lệ; dạng xem lạ NOT_FOUND', async () => {
  const { id, viewId } = await mk('Đơn C')
  const k = await run((tx) => createView(tx, { tableId: id, name: 'K', kind: 'kanban', config: cfg({ groupBy: 'c_tt' }) }))
  await run((tx) => updateView(tx, { viewId, name: 'Mọi dòng', config: cfg({ hidden: ['c_tt'] }) }))
  const [v] = await sys.select().from(schema.dataTableView).where(sql`id = ${viewId}`)
  expect(v).toMatchObject({ name: 'Mọi dòng', config: { hidden: ['c_tt'] } })
  await rejects(run((tx) => updateView(tx, { viewId: k, config: cfg() })), 'INVALID')
  await rejects(run((tx) => updateView(tx, { viewId: k, name: '' })), 'INVALID')
  await run((tx) => updateView(tx, { viewId: k, config: cfg({ groupBy: 'c_tt', cardFields: ['c_ten'] }) }))
  await rejects(run((tx) => updateView(tx, { viewId: 'nope', name: 'X' })), 'NOT_FOUND')
})

test('deleteView: xoá được khi còn dạng xem khác; dạng xem cuối INVALID', async () => {
  const { id, viewId } = await mk('Đơn D')
  await rejects(run((tx) => deleteView(tx, { viewId })), 'INVALID', 'Bảng phải còn ít nhất một dạng xem.')
  const g = await run((tx) => createView(tx, { tableId: id, name: 'G', kind: 'grid', config: cfg() }))
  await run((tx) => deleteView(tx, { viewId: g }))
  expect((await viewsOf(id)).map((v) => v.id)).toEqual([viewId])
  await rejects(run((tx) => deleteView(tx, { viewId: 'nope' })), 'NOT_FOUND')
})

test('reorderViews: đặt lại position 0..n-1; thiếu, thừa, trùng mã → INVALID', async () => {
  const { id, viewId } = await mk('Đơn E')
  const a = await run((tx) => createView(tx, { tableId: id, name: 'A', kind: 'grid', config: cfg() }))
  const b = await run((tx) => createView(tx, { tableId: id, name: 'B', kind: 'grid', config: cfg() }))
  await run((tx) => reorderViews(tx, { tableId: id, ids: [b, viewId, a] }))
  expect((await viewsOf(id)).map((v) => [v.id, v.position])).toEqual([[b, 0], [viewId, 1], [a, 2]])
  await rejects(run((tx) => reorderViews(tx, { tableId: id, ids: [a, b] })), 'INVALID')
  await rejects(run((tx) => reorderViews(tx, { tableId: id, ids: [a, b, b] })), 'INVALID')
  await rejects(run((tx) => reorderViews(tx, { tableId: id, ids: [a, b, 'x'] })), 'INVALID')
})

test('bảng đã lưu trữ: không đổi được dạng xem (NOT_FOUND)', async () => {
  const { id, viewId } = await mk('Đơn F')
  await run((tx) => archiveTable(tx, { tableId: id, actor: A }))
  await rejects(run((tx) => createView(tx, { tableId: id, name: 'X', kind: 'grid', config: cfg() })), 'NOT_FOUND')
  await rejects(run((tx) => updateView(tx, { viewId, name: 'X' })), 'NOT_FOUND')
  await rejects(run((tx) => deleteView(tx, { viewId })), 'NOT_FOUND')
  await rejects(run((tx) => reorderViews(tx, { tableId: id, ids: [viewId] })), 'NOT_FOUND')
})
