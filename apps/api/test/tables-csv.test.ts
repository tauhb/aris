// NC18: tables.csv.* (xem trước, nhập, xuất).
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import type { Column } from '@aris/contracts/tables'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>
let aId: string, spaceId: string
const sys = () => api.deps.systemDb
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
let n = 0
const csv3 = 'Tên,Số lượng,Ngày,Trạng thái\r\nAn,"1.200",28/11/2026,Mới\r\nBình,3,01/12/2026,Xong\r\nCường,"1,5",02/12/2026,Mới\r\n'

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  aId = (await a.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho' })).id
})
afterAll(async () => { await api?.close() })

test('preview: mã hoá, dấu phân cách, 20 dòng mẫu, số dòng và kiểu đoán', async () => {
  const p = await a.tables.csv.preview({ fileBase64: b64(csv3) })
  expect(p).toMatchObject({ encoding: 'utf-8', delimiter: ',', header: ['Tên', 'Số lượng', 'Ngày', 'Trạng thái'], rowCount: 3 })
  expect(p.sample).toHaveLength(3)
  expect(p.guesses.map((g) => g.type)).toEqual(['text', 'number', 'date', 'text'])
  // 4 dòng, 2 giá trị lặp 2 lần: đoán là chọn
  const sel = await a.tables.csv.preview({ fileBase64: b64('TT\nMới\nXong\nMới\nXong\n') })
  expect(sel.guesses[0]!.type).toBe('select')
  const big = 'A\n' + Array.from({ length: 30 }, (_, i) => `x${i}`).join('\n')
  const q = await a.tables.csv.preview({ fileBase64: b64(big) })
  expect(q.sample).toHaveLength(20)
  expect(q.rowCount).toBe(30)
})

test('import bảng mới 3 dòng: cột theo kiểu, không có sự kiện row_created, một mục lịch sử import', async () => {
  const name = `Khách ${++n}`
  const mapping = [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3, type: 'select' as const }]
  const r = await a.tables.csv.import({ fileBase64: b64(csv3), fileName: 'khach-hang.csv', target: { kind: 'new', spaceId, name }, mapping })
  expect(r).toMatchObject({ ok: true, rows: 3 })
  if (!r.ok) throw new Error('x')
  const t = await a.tables.get({ tableId: r.tableId })
  expect(t.rowCount).toBe(3)
  expect(t.columns.map((c) => [c.name, c.type])).toEqual([['Tên', 'text'], ['Số lượng', 'number'], ['Ngày', 'date'], ['Trạng thái', 'select']])
  expect(t.columns[1]!.number?.decimals).toBe(1)
  expect(t.columns[3]!.select!.options.map((o) => o.label)).toEqual(['Mới', 'Xong'])
  const page = await a.tables.rows.query({ tableId: r.tableId, query: { filters: [], sort: [] } })
  expect(page.rows).toHaveLength(3)
  expect(page.rows[0]!.values[t.columns[1]!.id]).toBe(1200)
  expect(page.rows[0]!.values[t.columns[2]!.id]).toBe('2026-11-28')
  expect(page.rows[2]!.values[t.columns[1]!.id]).toBe(1.5)
  expect(page.rows[0]!.createdBy).toMatchObject({ kind: 'csv', id: aId })
  const events = await sys().select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.tableId, r.tableId))
  expect(events).toHaveLength(0)
  const h = await a.tables.history.list({ tableId: r.tableId })
  expect(h.items.filter((x) => x.op === 'create')).toHaveLength(0)
  expect(h.items.filter((x) => x.op === 'import')).toHaveLength(1)
  expect(h.items.find((x) => x.op === 'import')!.after).toEqual({ file: 'khach-hang.csv', rows: 3 })
})

test('import có 2 dòng lỗi: ok:false, kèm số dòng, và không tạo bảng', async () => {
  const name = `Lỗi ${++n}`
  const text = 'Tên,Số\r\nAn,1\r\nBình,abc\r\nCường,2\r\nDũng,xyz\r\n'
  const r = await a.tables.csv.import({
    fileBase64: b64(text), fileName: 'loi.csv', target: { kind: 'new', spaceId, name },
    mapping: [{ source: 0, type: 'text' }, { source: 1, type: 'number' }],
  })
  expect(r.ok).toBe(false)
  if (r.ok) throw new Error('x')
  expect(r.errors).toHaveLength(2)
  expect(r.errors.map((e) => [e.line, e.column])).toEqual([[3, 'Số'], [5, 'Số']])
  expect(r.errors[0]!.message).toContain('abc')
  expect((await a.tables.list({ spaceId })).some((t) => t.name === name)).toBe(false)
})

test('import vào bảng có sẵn: tự tạo lựa chọn mới, bỏ qua cột, lỗi thì không ghi gì', async () => {
  const cols: Column[] = [
    { id: 'c_ten', name: 'Tên', type: 'text' },
    { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }] } },
  ]
  const { id } = await a.tables.create({ spaceId, name: `Có sẵn ${++n}`, columns: cols })
  const mapping = [{ source: 0, columnId: 'c_ten' }, { source: 1, skip: true }, { source: 2, skip: true }, { source: 3, columnId: 'c_tt' }]
  // lỗi trước: cột đích sai id
  await expect(a.tables.csv.import({ fileBase64: b64(csv3), fileName: 'k.csv', target: { kind: 'existing', tableId: id }, mapping: [{ source: 0, columnId: 'c_khong_co' }] })).rejects.toThrow()
  expect((await a.tables.get({ tableId: id })).rowCount).toBe(0)
  const r = await a.tables.csv.import({ fileBase64: b64(csv3), fileName: 'k.csv', target: { kind: 'existing', tableId: id }, mapping })
  expect(r).toMatchObject({ ok: true, tableId: id, rows: 3 })
  const t = await a.tables.get({ tableId: id })
  expect(t.rowCount).toBe(3)
  expect(t.schemaRev).toBe(2)
  expect(t.columns.find((c) => c.id === 'c_tt')!.select!.options.map((o) => o.label)).toEqual(['Mới', 'Xong'])
  const page = await a.tables.rows.query({ tableId: id, query: { filters: [], sort: [] } })
  const xong = t.columns.find((c) => c.id === 'c_tt')!.select!.options.find((o) => o.label === 'Xong')!.id
  expect(page.rows.map((x) => x.values.c_tt)).toEqual(['o_moi', xong, 'o_moi'])
  expect((await sys().select().from(schema.dataTableEvent).where(eq(schema.dataTableEvent.tableId, id)))).toHaveLength(0)
})

test('import vào bảng có sẵn: lỗi một ô thì lựa chọn mới cũng không được tạo', async () => {
  const cols: Column[] = [
    { id: 'c_sl', name: 'SL', type: 'number', number: { decimals: 0 } },
    { id: 'c_tt', name: 'TT', type: 'select', select: { multi: false, options: [] } },
  ]
  const { id } = await a.tables.create({ spaceId, name: `Hoàn tác ${++n}`, columns: cols })
  const r = await a.tables.csv.import({
    fileBase64: b64('SL,TT\n1,Mới\nx,Xong\n'), fileName: 'h.csv', target: { kind: 'existing', tableId: id },
    mapping: [{ source: 0, columnId: 'c_sl' }, { source: 1, columnId: 'c_tt' }],
  })
  expect(r.ok).toBe(false)
  const t = await a.tables.get({ tableId: id })
  expect(t.rowCount).toBe(0)
  expect(t.schemaRev).toBe(1)
  expect(t.columns.find((c) => c.id === 'c_tt')!.select!.options).toHaveLength(0)
})

test('import nhiều dòng (6.000) không vượt giới hạn tham số của cơ sở dữ liệu', async () => {
  const lines = ['Tên,Điểm', ...Array.from({ length: 6000 }, (_, i) => `Người ${i},${i}`)].join('\n')
  const r = await a.tables.csv.import({ fileBase64: b64(lines), fileName: 'lon.csv', target: { kind: 'new', spaceId, name: `Lớn ${++n}` }, mapping: [{ source: 0 }, { source: 1 }] })
  expect(r).toMatchObject({ ok: true, rows: 6000 })
}, 60_000)

test('export theo dạng xem có lọc, ẩn cột, tên tệp theo bảng và ngày', async () => {
  const cols: Column[] = [
    { id: 'c_ten', name: 'Tên', type: 'text' },
    { id: 'c_sl', name: 'SL', type: 'number', number: { decimals: 0 } },
    { id: 'c_d', name: 'Ngày', type: 'date', date: { withTime: false } },
  ]
  const { id } = await a.tables.create({ spaceId, name: `Xuất ${++n}`, columns: cols })
  await a.tables.rows.create({ tableId: id, values: { c_ten: 'An, Lê', c_sl: 5, c_d: '2026-11-28' } })
  await a.tables.rows.create({ tableId: id, values: { c_ten: 'Bình', c_sl: 50, c_d: '2026-12-01' } })
  const viewId = await a.tables.views.create({
    tableId: id, name: 'Lớn', kind: 'grid',
    config: { query: { filters: [{ column: 'c_sl', op: 'gte', value: 10 }], sort: [] }, hidden: ['c_d'], order: ['c_sl', 'c_ten', 'c_d'] },
  }).then((x) => x.id)
  const out = await a.tables.csv.export({ tableId: id, viewId })
  expect(out.csv).toBe('﻿SL,Tên\r\n50,Bình\r\n')
  expect(out.fileName).toMatch(/^Xuất \d+-\d{4}-\d{2}-\d{2}\.csv$/)
  const all = (await a.tables.get({ tableId: id })).views[0]!.id
  const full = await a.tables.csv.export({ tableId: id, viewId: all })
  expect(full.csv).toBe('﻿Tên,SL,Ngày\r\n"An, Lê",5,28/11/2026\r\nBình,50,01/12/2026\r\n')
  await expect(a.tables.csv.export({ tableId: id, viewId: 'khong-co' })).rejects.toThrow()
})

test('export dạng xem còn lọc và sắp xếp theo cột đã xoá: bỏ điều kiện hỏng, vẫn xuất được', async () => {
  const cols: Column[] = [{ id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_sl', name: 'SL', type: 'number', number: { decimals: 0 } }]
  const { id } = await a.tables.create({ spaceId, name: `Xuất xoá ${++n}`, columns: cols })
  await a.tables.rows.create({ tableId: id, values: { c_ten: 'An', c_sl: 5 } })
  const viewId = await a.tables.views.create({
    tableId: id, name: 'Theo SL', kind: 'grid',
    config: { query: { filters: [{ column: 'c_sl', op: 'gte', value: 1 }, { column: 'c_ten', op: 'contains', value: 'A' }], sort: [{ column: 'c_sl', dir: 'desc' }] }, hidden: [], order: [] },
  }).then((x) => x.id)
  const d = await a.tables.get({ tableId: id })
  await a.tables.columns.save({ tableId: id, expectedRev: d.schemaRev, columns: d.columns.filter((c) => c.id !== 'c_sl') })
  const out = await a.tables.csv.export({ tableId: id, viewId })
  expect(out.csv).toBe('﻿Tên\r\nAn\r\n')
})

test('bảng Issues: nhập và xuất người nhận bằng tên bot', async () => {
  await a.bots.create({ spaceId, name: 'Trợ Lý', mascot: 'lam' })
  const { id } = await a.tables.create({ spaceId, name: `Issues ${++n}`, template: 'issues' })
  const t = await a.tables.get({ tableId: id })
  const map = t.issues!
  const r = await a.tables.csv.import({ fileBase64: b64('Tiêu đề,Người nhận\nKiểm kho,trợ lý\n'), fileName: 'i.csv', target: { kind: 'existing', tableId: id }, mapping: [{ source: 0, columnId: map.columns.title }, { source: 1, columnId: map.columns.assignee }] })
  expect(r).toMatchObject({ ok: true, rows: 1 })
  const out = await a.tables.csv.export({ tableId: id, viewId: t.views.find((v) => v.kind === 'grid')!.id })
  expect(out.csv).toContain('Kiểm kho,,Trợ Lý')
})
