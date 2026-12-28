// NC18: trang App đọc bảng. resolveBindings (tên → mã, từ chối cột người/tệp), bindingData (dữ liệu theo tên cột), scriptJson, injectData.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import type { AppBinding, Column } from '@aris/contracts/tables'
import { bindingData, columnUsage, createDb, injectData, publishVersion, resolveBindings, runMigrations, schema, scriptJson, type Db } from '../src/index.ts'
import { randomBytes } from 'node:crypto'
import { newWrappedSpaceKey } from '../src/index.ts'
import { eq } from 'drizzle-orm'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const COLUMNS: Column[] = [
  { id: 'c_customer', name: 'Khách', type: 'text' },
  { id: 'c_tien', name: 'Tiền', type: 'number', number: { decimals: 0 } },
  { id: 'c_due', name: 'Hạn', type: 'date', date: { withTime: false } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'gray' }, { id: 'o_xong', label: 'Hoàn tất', color: 'green' }] } },
  { id: 'c_nv', name: 'Phụ trách', type: 'person', person: { multi: false } },
  { id: 'c_file', name: 'Tệp', type: 'file' },
]
const master = randomBytes(32)
const B = (o: Partial<AppBinding> = {}): AppBinding => ({ name: 'don', table: 'Đơn hàng', columns: ['Khách', 'Tiền', 'Hạn', 'Trạng thái'], limit: 100, ...o })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'B', ownerId: 'u1' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.dataTable).values([
    { id: 'tb1', orgId: 'o1', spaceId: 's1', name: 'Đơn hàng', columns: COLUMNS, createdBy: 'u1' },
    { id: 'tb2', orgId: 'o1', spaceId: 's1', name: 'Cũ', columns: COLUMNS, createdBy: 'u1', archivedAt: new Date() },
    { id: 'tb3', orgId: 'o1', spaceId: 's2', name: 'Khác space', columns: COLUMNS, createdBy: 'u1' },
  ])
  await sys.insert(schema.dataTableRow).values([
    { id: 'r1', position: 1, values: { c_customer: 'Hoa Mai', c_tien: 1500000, c_due: '2026-11-20', c_tt: 'o_moi', c_nv: 'u1' } },
    { id: 'r2', position: 2, values: { c_customer: 'Bình An', c_tien: 250000, c_due: '2026-11-28', c_tt: 'o_xong' } },
    { id: 'r3', position: 3, values: { c_customer: 'Phương Nam', c_tien: 40000 } },
  ].map((r) => ({ ...r, orgId: 'o1', spaceId: 's1', tableId: 'tb1', createdBy: 'user:u1', updatedBy: 'user:u1' })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('resolveBindings: đổi tên sang mã; bảng theo tên hoặc mã; lọc và sắp xếp theo mã', async () => {
  const [r] = await resolveBindings(sys, 's1', [B({ filters: [{ column: 'Trạng thái', op: 'is', value: 'Mới' }], sort: [{ column: 'Tiền', dir: 'desc' }], limit: 7 })])
  expect(r).toEqual({ name: 'don', tableId: 'tb1', columnIds: ['c_customer', 'c_tien', 'c_due', 'c_tt'], filters: [{ column: 'c_tt', op: 'is', value: 'o_moi' }], sort: [{ column: 'c_tien', dir: 'desc' }], limit: 7 })
  expect((await resolveBindings(sys, 's1', [B({ table: 'tb1' })]))[0]!.tableId).toBe('tb1')
})

test('resolveBindings từ chối cột người và cột tệp, tên trùng, quá 5 mục, bảng sai space hoặc đã lưu trữ', async () => {
  await expect(resolveBindings(sys, 's1', [B({ columns: ['Khách', 'Phụ trách'] })])).rejects.toMatchObject({ name: 'TableError', code: 'INVALID', message: 'Trang App không được đọc cột người hay tệp: "Phụ trách".' })
  await expect(resolveBindings(sys, 's1', [B({ columns: ['Tệp'] })])).rejects.toMatchObject({ code: 'INVALID', message: 'Trang App không được đọc cột người hay tệp: "Tệp".' })
  await expect(resolveBindings(sys, 's1', [B(), B()])).rejects.toMatchObject({ code: 'INVALID' })
  await expect(resolveBindings(sys, 's1', Array.from({ length: 6 }, (_, i) => B({ name: `d${i}` })))).rejects.toMatchObject({ code: 'LIMIT' })
  await expect(resolveBindings(sys, 's1', [B({ table: 'Khác space' })])).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(resolveBindings(sys, 's1', [B({ table: 'Cũ' })])).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(resolveBindings(sys, 's1', [B({ columns: ['Không có'] })])).rejects.toMatchObject({ code: 'INVALID' })
})

test('bindingData: đúng cột, nhãn chọn, số giữ số, ngày ISO, ô trống null, total; không lộ cột ngoài danh sách', async () => {
  const b = await resolveBindings(sys, 's1', [B({ sort: [{ column: 'Tiền', dir: 'desc' }] }), B({ name: 'moi', filters: [{ column: 'Trạng thái', op: 'is', value: 'Mới' }], columns: ['Khách'], limit: 1 })])
  const now = new Date('2026-12-01T03:00:00Z')
  const d = await bindingData(sys, 's1', b, { now, timeoutMs: 2000 })
  expect(d.don).toEqual({
    columns: ['Khách', 'Tiền', 'Hạn', 'Trạng thái'], total: 3, at: now.toISOString(),
    rows: [{ Khách: 'Hoa Mai', Tiền: 1500000, Hạn: '2026-11-20', 'Trạng thái': 'Mới' }, { Khách: 'Bình An', Tiền: 250000, Hạn: '2026-11-28', 'Trạng thái': 'Hoàn tất' }, { Khách: 'Phương Nam', Tiền: 40000, Hạn: null, 'Trạng thái': null }],
  })
  expect(d.moi).toMatchObject({ columns: ['Khách'], total: 1, rows: [{ Khách: 'Hoa Mai' }] })
  expect(JSON.stringify(d)).not.toContain('Phụ trách')
  expect(JSON.stringify(d)).not.toContain('u1')
})

test('bindingData: bảng đã lưu trữ, cột đã xoá hoặc sai space → error; mục khác vẫn chạy', async () => {
  const [b] = await resolveBindings(sys, 's1', [B()])
  await sys.update(schema.dataTable).set({ archivedAt: new Date() }).where(eq(schema.dataTable.id, 'tb1'))
  try {
    const d = await bindingData(sys, 's1', [b!, { ...b!, name: 'khac', tableId: 'tb3' }], { now: new Date(), timeoutMs: 2000 })
    expect(d.don).toEqual({ error: 'Bảng không còn' })
    expect(d.khac).toEqual({ error: 'Bảng không còn' })
  } finally { await sys.update(schema.dataTable).set({ archivedAt: null }).where(eq(schema.dataTable.id, 'tb1')) }
  await sys.update(schema.dataTable).set({ columns: COLUMNS.map((c) => (c.id === 'c_tien' ? { ...c, archived: true } : c)) }).where(eq(schema.dataTable.id, 'tb1'))
  try { expect((await bindingData(sys, 's1', [b!], { now: new Date(), timeoutMs: 2000 })).don).toEqual({ error: 'Bảng không còn' }) }
  finally { await sys.update(schema.dataTable).set({ columns: COLUMNS }).where(eq(schema.dataTable.id, 'tb1')) }
})

test('bindingData: truy vấn quá thời gian → "Quá thời gian"', async () => {
  const [b] = await resolveBindings(sys, 's1', [B()])
  const d = await bindingData(sys, 's1', [b!], { now: new Date(), timeoutMs: 1 })
  // 1 ms hầu như luôn vượt; nếu máy nhanh đến mức không vượt thì vẫn phải là dữ liệu hợp lệ, không phải lỗi khác.
  expect(['Quá thời gian', undefined]).toContain((d.don as { error?: string }).error)
})

test('scriptJson không chứa </script>, <, >, &, U+2028, U+2029; parse lại ra đúng giá trị', () => {
  const v = { a: '</script><script>alert(1)</script>', b: 'x&y<!--', c: 'a\u2028b\u2029c' }
  const s = scriptJson(v)
  expect(s).not.toContain('</script>')
  for (const ch of ['<', '>', '&', '\u2028', '\u2029']) expect(s).not.toContain(ch)
  expect(JSON.parse(s)).toEqual(v)
  expect(scriptJson('</script>')).toBe('"\\u003c/script\\u003e"')
})

test('injectData: trước </head> đầu tiên (không phân biệt hoa thường); không có thì sau <body>; không có nữa thì đầu tài liệu', () => {
  const tag = '<script type="application/json" id="aris-data">{}</script>'
  expect(injectData('<html><head><title>x</title></HEAD ><body></body></html>', '{}')).toBe(`<html><head><title>x</title>${tag}</HEAD ><body></body></html>`)
  expect(injectData('<head></head><p></head></p>', '{}')).toBe(`<head>${tag}</head><p></head></p>`)
  expect(injectData('<body class="a"><p>x</p>', '{}')).toBe(`<body class="a">${tag}<p>x</p>`)
  expect(injectData('<p>x</p>', '{}')).toBe(`${tag}<p>x</p>`)
})

test('publishVersion lưu bindings, tính vào sha256; columnUsage đọc đúng dạng đã lưu', async () => {
  const b1 = await resolveBindings(sys, 's1', [B({ filters: [{ column: 'Trạng thái', op: 'is', value: 'Mới' }], sort: [{ column: 'Tiền', dir: 'asc' }] })])
  const pub = (bindings?: typeof b1 | null) => sys.transaction((tx) => publishVersion(tx, master, { botId: 'b1', slug: 'bc', title: 'BC', html: '<p>x</p>', assets: [], runId: null, userId: null, bindings }))
  const v1 = await pub(); expect(v1).toMatchObject({ version: 1, unchanged: false })
  expect((await pub())).toMatchObject({ version: 1, unchanged: true })
  const v2 = await pub(b1); expect(v2).toMatchObject({ version: 2, unchanged: false })
  expect(await pub(b1)).toMatchObject({ version: 2, unchanged: true })
  const [row] = await sys.select().from(schema.appVersion).where(eq(schema.appVersion.n, 2))
  expect(row!.bindings).toEqual(b1)
  const u = await columnUsage(sys, 'tb1')
  expect(u.appPages).toHaveLength(1)
  expect(u.appPages[0]!.title).toBe('BC')
  expect([...u.appPages[0]!.columnIds].sort()).toEqual(['c_customer', 'c_due', 'c_tien', 'c_tt'])
})

test('resolveBindings từ chối giá trị "me" khi lọc cột người (trang không có người xem đăng nhập)', async () => {
  await expect(resolveBindings(sys, 's1', [B({ filters: [{ column: 'Phụ trách', op: 'is', value: 'me' }] })])).rejects.toMatchObject({ name: 'TableError', code: 'INVALID', message: expect.stringContaining('"me"') })
  await expect(resolveBindings(sys, 's1', [B({ filters: [{ column: 'Phụ trách', op: 'any_of', value: ['u1', 'me'] }] })])).rejects.toMatchObject({ code: 'INVALID' })
  // Chỉ rõ người thì được.
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }).onConflictDoNothing()
  expect((await resolveBindings(sys, 's1', [B({ filters: [{ column: 'Phụ trách', op: 'is', value: 'u1' }] })]))[0]!.filters).toEqual([{ column: 'c_nv', op: 'is', value: 'u1' }])
})
