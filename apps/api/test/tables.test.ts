// NC18: RPC tables.* (bảng, cột, dòng, dạng xem, lịch sử, xoá).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { createRows, schema } from '@aris/db'
import type { Column } from '@aris/contracts/tables'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'
import type { createNoopRuntime } from '../src/runtime-client.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>, d: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string
const sys = () => api.deps.systemDb
let n = 0
const mk = async (columns?: Column[]) => {
  const { id } = await a.tables.create({ spaceId, name: `Bảng ${++n}`, columns })
  return { id, detail: () => a.tables.get({ tableId: id }) }
}
const cols: Column[] = [
  { id: 'c_ten', name: 'Tên', type: 'text' },
  { id: 'c_sl', name: 'Số lượng', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } },
]
const q = { filters: [], sort: [] }

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho' })).id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  await sys().insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

test('create → list → get: có cột Tên và dạng xem Tất cả', async () => {
  const { id, viewId } = await a.tables.create({ spaceId, name: 'Đơn hàng', description: 'Đơn tháng 12' })
  const list = await a.tables.list({ spaceId })
  expect(list.find((t) => t.id === id)).toMatchObject({ spaceId: expect.any(String), name: 'Đơn hàng', description: 'Đơn tháng 12', rowCount: 0, columnCount: 1, canDelete: true, archivedAt: null, createdBy: { kind: 'user', id: aId, name: 'Minh Anh' } })
  const t = await a.tables.get({ tableId: id })
  expect(t.columns).toHaveLength(1)
  expect(t.columns[0]).toMatchObject({ name: 'Tên', type: 'text' })
  expect(t.schemaRev).toBe(1)
  expect(t.views).toHaveLength(1)
  expect(t.views[0]).toMatchObject({ id: viewId, name: 'Tất cả', kind: 'grid', position: 0 })
  // c là thành viên (không tạo, không quản trị): thấy bảng nhưng không xoá được
  expect((await c.tables.list({ spaceId })).find((x) => x.id === id)?.canDelete).toBe(false)
  await a.tables.archive({ tableId: id })
  expect((await a.tables.list({ spaceId })).some((x) => x.id === id)).toBe(false)
  expect((await a.tables.list({ spaceId, archived: true })).find((x) => x.id === id)?.archivedAt).toBeInstanceOf(Date)
  await a.tables.restore({ tableId: id })
  expect((await a.tables.list({ spaceId })).some((x) => x.id === id)).toBe(true)
  expect((await a.tables.members({ spaceId })).map((m) => m.name).sort()).toEqual(['Bảo', 'Minh Anh'])
  await a.tables.update({ tableId: id, name: 'Đơn hàng 2' })
  expect((await a.tables.get({ tableId: id })).name).toBe('Đơn hàng 2')
  const audits = await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, id)))
  expect(audits.map((x) => x.action).sort()).toEqual(['tables.archive', 'tables.create', 'tables.restore'])
})

test('người ngoài space: get NOT_FOUND, rows.query NOT_FOUND', async () => {
  const { id } = await mk()
  await expect(d.tables.get({ tableId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.tables.rows.query({ tableId: id, query: q })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.tables.rows.create({ tableId: id, values: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.tables.list({ spaceId })).resolves.toEqual([])
  await expect(a.tables.get({ tableId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('rows.create/update: CONFLICT khi sai revision, data.row là bản mới nhất', async () => {
  const t = await mk(cols)
  const r = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'Áo', c_sl: 3 } })
  expect(r).toMatchObject({ values: { c_ten: 'Áo', c_sl: 3 }, revision: 1, createdBy: { kind: 'user', id: aId, name: 'Minh Anh' } })
  const r2 = await c.tables.rows.update({ tableId: t.id, rowId: r.id, expectedRevision: 1, values: { c_sl: 5 } })
  expect(r2.revision).toBe(2)
  await expect(a.tables.rows.update({ tableId: t.id, rowId: r.id, expectedRevision: 1, values: { c_sl: 9 } })).rejects.toMatchObject({
    code: 'CONFLICT', data: { code: 'CONFLICT', row: { id: r.id, revision: 2, values: { c_sl: 5 } } },
  })
  const page = await a.tables.rows.query({ tableId: t.id, query: q })
  expect(page.total).toBe(1)
  expect(page.rows[0]).toMatchObject({ id: r.id, updatedBy: { kind: 'user', name: 'Bảo' } })
  expect((await a.tables.rows.get({ tableId: t.id, rowId: r.id })).revision).toBe(2)
})

test('rows.update giá trị sai kiểu: BAD_REQUEST data.code INVALID, data.field là mã cột', async () => {
  const t = await mk(cols)
  const r = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'Quần' } })
  await expect(a.tables.rows.update({ tableId: t.id, rowId: r.id, expectedRevision: 1, values: { c_sl: 'abc' } })).rejects.toMatchObject({
    code: 'BAD_REQUEST', data: { code: 'INVALID', field: 'c_sl' },
  })
})

test('columns.save đổi kiểu hỏng: BAD_REQUEST data.code CONVERT, data.count, data.examples', async () => {
  const t = await mk(cols)
  await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'Mũ' } })
  await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'Giày' } })
  const d0 = await t.detail()
  const next = d0.columns.map((x) => (x.id === 'c_ten' ? { id: 'c_ten', name: 'Tên', type: 'number' as const, number: { decimals: 0 as const } } : x))
  await expect(a.tables.columns.save({ tableId: t.id, expectedRev: d0.schemaRev, columns: next })).rejects.toMatchObject({
    code: 'BAD_REQUEST', data: { code: 'CONVERT', count: 2, examples: [{ label: expect.any(String) }, { label: expect.any(String) }] },
  })
  // sai expectedRev: CONFLICT
  await expect(a.tables.columns.save({ tableId: t.id, expectedRev: 99, columns: d0.columns })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'CONFLICT', schemaRev: d0.schemaRev } })
  // thêm cột hợp lệ
  const ok = await a.tables.columns.save({ tableId: t.id, expectedRev: d0.schemaRev, columns: [...d0.columns, { id: 'c_note', name: 'Ghi chú', type: 'text' }] })
  expect(ok.schemaRev).toBe(d0.schemaRev + 1)
  expect(ok.columns.map((x) => x.id)).toContain('c_note')
})

test('rows.move đổi làn kanban', async () => {
  const t = await mk(cols)
  const r1 = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'A', c_tt: 'o_moi' } })
  const r2 = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'B', c_tt: 'o_moi' }, after: r1.id })
  expect(r2.position).toBeGreaterThan(r1.position)
  const moved = await a.tables.rows.move({ tableId: t.id, rowId: r2.id, expectedRevision: 1, before: r1.id, set: { c_tt: 'o_xong' } })
  expect(moved.values.c_tt).toBe('o_xong')
  expect(moved.revision).toBe(2)
  expect(moved.position).toBeLessThan(r1.position)
  const page = await a.tables.rows.query({ tableId: t.id, query: { filters: [{ column: 'c_tt', op: 'is', value: 'o_xong' }], sort: [] } })
  expect(page.rows.map((x) => x.id)).toEqual([r2.id])
})

test('NC25b: bảng có kích hoạt nghe sửa: rows.update/rows.move gộp vào một sự kiện row_updated (niêm, người sửa tay không chuỗi)', async () => {
  const t = await mk(cols)
  const r1 = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'A', c_tt: 'o_moi' } })
  const r2 = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'B', c_tt: 'o_moi' } })
  const ev = async () => (await sys().select().from(schema.dataTableEvent).where(and(eq(schema.dataTableEvent.tableId, t.id), eq(schema.dataTableEvent.kind, 'row_updated'))))
  // chưa ai nghe: không ghi
  await a.tables.rows.update({ tableId: t.id, rowId: r1.id, expectedRevision: 1, values: { c_sl: 1 } })
  expect(await ev()).toEqual([])
  await sys().insert(schema.bot).values({ id: `b-nghe-${t.id}`, orgId, spaceId, ownerId: aId, name: 'Nghe' })
  await sys().insert(schema.routine).values({ orgId, spaceId, botId: `b-nghe-${t.id}`, name: 'Nghe sửa', instruction: 'x', timezone: 'Asia/Ho_Chi_Minh', createdBy: `user:${aId}`,
    trigger: { kind: 'table_row', tableId: t.id, filters: [], on: 'both' } })
  await a.tables.rows.update({ tableId: t.id, rowId: r1.id, expectedRevision: 2, values: { c_ten: 'A2' } })
  await a.tables.rows.update({ tableId: t.id, rowId: r1.id, expectedRevision: 3, values: { c_sl: 5 } })
  await a.tables.rows.move({ tableId: t.id, rowId: r2.id, expectedRevision: 1, before: r1.id })
  await a.tables.rows.move({ tableId: t.id, rowId: r2.id, expectedRevision: 2, set: { c_tt: 'o_xong' } })
  const got = await ev()
  expect(got.map((e) => [e.rowId, e.changed, e.chain, e.originRoutineId]).sort()).toEqual([[r1.id, ['c_sl', 'c_ten'], null, null], [r2.id, ['c_tt'], null, null]].sort())
  expect(got.every((e) => e.before && !e.before.includes('o_moi'))).toBe(true)
})

test('history.list và rows.restore', async () => {
  const t = await mk(cols)
  const r = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'Khăn', c_sl: 2 } })
  await a.tables.rows.update({ tableId: t.id, rowId: r.id, expectedRevision: 1, values: { c_sl: 4 } })
  expect(await a.tables.rows.delete({ tableId: t.id, rowIds: [r.id] })).toEqual({ deleted: 1 })
  const h = await a.tables.history.list({ tableId: t.id })
  expect(h.items.map((x) => x.op)).toEqual(['delete', 'update', 'create'])
  expect(h.next).toBeNull()
  expect(h.items[0]).toMatchObject({ rowId: r.id, restorable: true, actor: { kind: 'user', name: 'Minh Anh' }, before: { c_ten: 'Khăn', c_sl: 4 } })
  expect(typeof h.items[0]!.id).toBe('string')
  expect(h.items[1]!.restorable).toBe(false)
  expect((await a.tables.history.list({ tableId: t.id, rowId: r.id })).items).toHaveLength(3)
  const older = await a.tables.history.list({ tableId: t.id, before: h.items[0]!.id })
  expect(older.items.map((x) => x.op)).toEqual(['update', 'create'])
  const { rowId } = await a.tables.rows.restore({ tableId: t.id, historyId: h.items[0]!.id })
  expect((await a.tables.rows.get({ tableId: t.id, rowId })).values).toMatchObject({ c_ten: 'Khăn', c_sl: 4 })
  await expect(a.tables.rows.restore({ tableId: t.id, historyId: h.items[1]!.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID' } })
  await expect(a.tables.rows.restore({ tableId: t.id, historyId: 'abc' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(d.tables.history.list({ tableId: t.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('delete: c (không tạo, không quản trị) NOT_FOUND; a cần confirmName đúng; xong thì lịch sử bị xoá', async () => {
  const t = await mk(cols)
  const name = (await t.detail()).name
  const r = await a.tables.rows.create({ tableId: t.id, values: { c_ten: 'X' } })
  await a.tables.rows.delete({ tableId: t.id, rowIds: [r.id] })
  await expect(a.tables.delete({ tableId: t.id, confirmName: name })).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'INVALID' } }) // chưa lưu trữ
  await a.tables.archive({ tableId: t.id })
  await expect(c.tables.delete({ tableId: t.id, confirmName: name })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.tables.delete({ tableId: t.id, confirmName: 'sai tên' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await a.tables.list({ spaceId, archived: true })).some((x) => x.id === t.id)).toBe(true)
  const hist = () => sys().select().from(schema.dataTableHistory).where(eq(schema.dataTableHistory.tableId, t.id))
  expect((await hist()).length).toBeGreaterThan(0)
  await expect(a.tables.delete({ tableId: t.id, confirmName: name.toUpperCase() })).resolves.toEqual({ ok: true })
  expect(await hist()).toEqual([])
  expect(await sys().select().from(schema.dataTable).where(eq(schema.dataTable.id, t.id))).toEqual([])
  await expect(a.tables.get({ tableId: t.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const audit = await sys().select().from(schema.auditEvent).where(eq(schema.auditEvent.targetId, t.id))
  expect(audit.map((x) => x.action)).toContain('tables.delete')
})

test('views: tạo kanban thiếu groupBy BAD_REQUEST; xoá dạng xem cuối BAD_REQUEST', async () => {
  const t = await mk(cols)
  const base = { query: { filters: [], sort: [] }, hidden: [], order: ['c_ten', 'c_sl', 'c_tt'] }
  await expect(a.tables.views.create({ tableId: t.id, name: 'Bảng nhóm', kind: 'kanban', config: base })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const { id } = await a.tables.views.create({ tableId: t.id, name: 'Bảng nhóm', kind: 'kanban', config: { ...base, groupBy: 'c_tt' } })
  let detail = await t.detail()
  expect(detail.views.map((v) => v.name)).toEqual(['Tất cả', 'Bảng nhóm'])
  await a.tables.views.update({ viewId: id, name: 'Kanban' })
  await a.tables.views.reorder({ tableId: t.id, ids: [id, detail.views[0]!.id] })
  detail = await t.detail()
  expect(detail.views.map((v) => v.name)).toEqual(['Kanban', 'Tất cả'])
  await a.tables.views.delete({ viewId: id })
  detail = await t.detail()
  expect(detail.views).toHaveLength(1)
  await expect(a.tables.views.delete({ viewId: detail.views[0]!.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(d.tables.views.delete({ viewId: id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('rowView: dòng do bot tạo hiện tên bot', async () => {
  const t = await mk(cols)
  const bot = await a.bots.create({ spaceId, name: 'Bot Kho', mascot: 'lam' })
  const [rowId] = await sys().transaction((tx) => createRows(tx, { tableId: t.id, rows: [{ c_ten: 'Do bot' }], actor: `bot:${bot.id}` }))
  const row = await a.tables.rows.get({ tableId: t.id, rowId: rowId! })
  expect(row.createdBy).toEqual({ kind: 'bot', id: bot.id, name: 'Bot Kho' })
  const [csvId] = await sys().transaction((tx) => createRows(tx, { tableId: t.id, rows: [{ c_ten: 'Do CSV' }], actor: `csv:${aId}` }))
  expect((await a.tables.rows.get({ tableId: t.id, rowId: csvId! })).createdBy).toEqual({ kind: 'csv', id: aId, name: 'Nhập CSV · Minh Anh' })
  const [gone] = await sys().transaction((tx) => createRows(tx, { tableId: t.id, rows: [{ c_ten: 'Người cũ' }], actor: 'user:nguoi-da-roi' }))
  expect((await a.tables.rows.get({ tableId: t.id, rowId: gone! })).createdBy).toEqual({ kind: 'user', id: 'nguoi-da-roi', name: 'Người đã rời' })
})

test('rowView và history: dòng do workflow ghi hiện tên workflow (đã xoá thì "đã xoá")', async () => {
  const t = await mk(cols)
  await sys().insert(schema.workflow).values({ id: 'wf-ghi', orgId, spaceId, name: 'Ghi đơn', draft: { steps: [], edges: [] }, createdBy: aId })
  const [rowId] = await sys().transaction((tx) => createRows(tx, { tableId: t.id, rows: [{ c_ten: 'Do workflow' }], actor: 'workflow:wf-ghi' }))
  expect((await a.tables.rows.get({ tableId: t.id, rowId: rowId! })).createdBy).toEqual({ kind: 'workflow', id: 'wf-ghi', name: 'Ghi đơn' })
  expect((await a.tables.history.list({ tableId: t.id, rowId: rowId! })).items[0]!.actor).toEqual({ kind: 'workflow', id: 'wf-ghi', name: 'Ghi đơn' })
  const [other] = await sys().transaction((tx) => createRows(tx, { tableId: t.id, rows: [{ c_ten: 'Workflow đã xoá' }], actor: 'workflow:wf-mat' }))
  expect((await a.tables.rows.get({ tableId: t.id, rowId: other! })).createdBy).toEqual({ kind: 'workflow', id: 'wf-mat', name: 'đã xoá' })
})

test('bảng Issues: tạo từ mẫu, members có bot, TEMPLATE_ROLE kèm roles, báo modulesChanged đúng lúc, giao cho bot không tạo lượt', async () => {
  const calls = (api.deps.runtime as ReturnType<typeof createNoopRuntime>).calls
  const changed = () => calls.filter((x) => x[0] === 'modulesChanged').length
  const botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  calls.length = 0
  await expect(a.tables.create({ spaceId, name: 'Sai', template: 'issues', columns: cols })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const { id } = await a.tables.create({ spaceId, name: 'Issues', template: 'issues' })
  expect(changed()).toBe(1)
  expect(calls).toContainEqual(['modulesChanged', orgId])
  const t = await a.tables.get({ tableId: id })
  const map = t.issues!
  expect(t.views.map((v) => v.kind)).toEqual(['kanban', 'grid'])
  expect(await a.tables.members({ spaceId })).toContainEqual({ id: `bot:${botId}`, name: 'Kiểm Kho', email: '', image: null })

  const runs = async () => (await sys().select({ id: schema.run.id }).from(schema.run)).length
  const before = await runs()
  const row = await a.tables.rows.create({ tableId: id, values: { [map.columns.title]: 'Kiểm tồn' } })
  const u = await a.tables.rows.update({ tableId: id, rowId: row.id, expectedRevision: 1, values: { [map.columns.assignee]: `bot:${botId}` } })
  expect(u.values[map.columns.assignee]).toBe(`bot:${botId}`)
  expect(await runs()).toBe(before)

  await expect(a.tables.columns.save({ tableId: id, expectedRev: 1, columns: t.columns.filter((x) => x.id !== map.columns.due) }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', data: { code: 'TEMPLATE_ROLE', roles: ['due'] } })
  calls.length = 0
  await a.tables.archive({ tableId: id })
  await a.tables.restore({ tableId: id })
  expect(changed()).toBe(2)
  await a.tables.columns.save({ tableId: id, expectedRev: 1, columns: t.columns, templateMap: null })
  expect(changed()).toBe(3)
  expect((await a.tables.get({ tableId: id })).issues).toBeUndefined()
  // bảng thường thì không báo
  calls.length = 0
  const plain = await mk()
  await a.tables.archive({ tableId: plain.id })
  await a.tables.restore({ tableId: plain.id })
  await a.tables.columns.save({ tableId: plain.id, expectedRev: 1, columns: (await plain.detail()).columns, templateMap: null })
  expect(changed()).toBe(0)
})
