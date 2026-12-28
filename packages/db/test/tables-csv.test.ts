// NC18: CSV thuần (đọc, đoán kiểu, chuyển ô, xuất), không cần cơ sở dữ liệu.
import { expect, test } from 'vitest'
import type { Column } from '@aris/contracts/tables'
import { csvCell, decodeCsv, inferColumns, parseCsv, toCsv, TableError } from '../src/tables/index.ts'

test('decodeCsv: bỏ BOM UTF-8', () => {
  const r = decodeCsv(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Tên,Tuổi\nAn,3', 'utf8')]))
  expect(r).toEqual({ text: 'Tên,Tuổi\nAn,3', encoding: 'utf-8' })
})

test('decodeCsv: Windows-1258 khi không phải UTF-8 hợp lệ ("Hà Nội")', () => {
  // H, à (0xE0), cách, N, ô (0xF4) + dấu nặng rời (0xF2), i
  const r = decodeCsv(Buffer.from([0x48, 0xe0, 0x20, 0x4e, 0xf4, 0xf2, 0x69]))
  expect(r.encoding).toBe('windows-1258')
  expect(r.text).toBe('Hà Nội')
})

test('decodeCsv: không phải UTF-8 lẫn Windows-1258 thì INVALID', () => {
  // 0x81 không hợp lệ trong UTF-8 và cũng không có trong Windows-1258.
  expect(() => decodeCsv(Buffer.from([0x61, 0x81, 0x62]))).toThrow(TableError)
})

test('parseCsv: ngoặc kép, "" và xuống dòng trong ô, \\r\\n, bỏ dòng trống cuối', () => {
  const r = parseCsv('Tên,Ghi chú\r\n"Lê, An","Dòng 1\nDòng ""2"""\r\nBình,x\r\n\r\n')
  expect(r.delimiter).toBe(',')
  expect(r.header).toEqual(['Tên', 'Ghi chú'])
  expect(r.rows).toEqual([['Lê, An', 'Dòng 1\nDòng "2"'], ['Bình', 'x']])
})

test('parseCsv: nhận ; và tab theo dòng đầu (bỏ qua dấu trong ngoặc)', () => {
  const a = parseCsv('Tên;Giá\nAn;1,5\n')
  expect(a.delimiter).toBe(';')
  expect(a.rows).toEqual([['An', '1,5']])
  const b = parseCsv('Tên\tGiá\nAn\t2')
  expect(b.delimiter).toBe('\t')
  const c = parseCsv('"A,B,C";D\nx;y')
  expect(c.delimiter).toBe(';')
  expect(c.header).toEqual(['A,B,C', 'D'])
})

test('parseCsv: tên cột trống thành "Cột n", trùng thêm (2)', () => {
  const r = parseCsv('Tên,,Tên,Tên\na,b,c,d')
  expect(r.header).toEqual(['Tên', 'Cột 2', 'Tên (2)', 'Tên (3)'])
})

test('inferColumns: số 1.234.567, 1,5, 12%', () => {
  const g = inferColumns(['A', 'B', 'C'], [['1.234.567', '1,5', '12%'], ['2.000', '2', '5%'], ['', '', '']])
  expect(g.map((x) => x.type)).toEqual(['number', 'number', 'number'])
  expect(g[1]!.decimals).toBe(1)
})

test('inferColumns: ngày dd/mm/yyyy, có giờ thì withTime', () => {
  const g = inferColumns(['Ngày', 'Giờ'], [['28/11/2026', '28/11/2026 09:30'], ['01/12/2026', '2026-12-01']])
  expect(g[0]).toMatchObject({ type: 'date' })
  expect(g[0]!.withTime ?? false).toBe(false)
  expect(g[1]).toMatchObject({ type: 'date', withTime: true })
})

test('inferColumns: chọn khi ≤ 20 giá trị và lặp trung bình ≥ 2; ngược lại chữ', () => {
  const rows = [['Mới'], ['Xong'], ['Mới'], ['Xong'], ['mới'], ['']]
  const g = inferColumns(['Trạng thái'], rows)
  expect(g[0]).toMatchObject({ type: 'select', options: ['Mới', 'Xong'] })
  const uniq = inferColumns(['Tên'], [['a'], ['b'], ['c']])
  expect(uniq[0]!.type).toBe('text')
})

test('inferColumns: cột điện thoại và mã luôn là chữ, số 0 đầu giữ nguyên', () => {
  const g = inferColumns(['Điện thoại', 'SĐT', 'Phone', 'Mã KH', 'Số'], [['0912345678', '0987', '0123', '007', '5'], ['0912345679', '0988', '0124', '008', '6']])
  expect(g.map((x) => x.type)).toEqual(['text', 'text', 'text', 'text', 'number'])
})

const sel: Column = { id: 'c_s', name: 'TT', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }] } }
const multi: Column = { id: 'c_m', name: 'Nhãn', type: 'select', select: { multi: true, options: [{ id: 'o_a', label: 'A', color: 'blue' }, { id: 'o_b', label: 'B', color: 'red' }] } }
const num: Column = { id: 'c_n', name: 'Số', type: 'number', number: { decimals: 1 } }
const day: Column = { id: 'c_d', name: 'Ngày', type: 'date', date: { withTime: false } }
const at: Column = { id: 'c_at', name: 'Giờ', type: 'date', date: { withTime: true } }
const who: Column = { id: 'c_p', name: 'Người', type: 'person', person: { multi: false } }
const cctx = { members: [{ id: 'u1', name: 'Minh Anh', email: 'a@x.vn', image: null }] }

test('csvCell: số, ngày, chọn, người; trống là undefined; lỗi trả { error }', () => {
  expect(csvCell(num, '1,5', cctx)).toBe(1.5)
  expect(csvCell(num, '', cctx)).toBeUndefined()
  expect(csvCell(num, 'abc', cctx)).toMatchObject({ error: expect.stringContaining('abc') })
  expect(csvCell(day, '28/11/2026', cctx)).toBe('2026-11-28')
  expect(csvCell(at, '28/11/2026 09:30', cctx)).toBe('2026-11-28T02:30:00.000Z')
  expect(csvCell(sel, 'mới', cctx)).toBe('o_moi')
  expect(csvCell(sel, 'Lạ', cctx)).toMatchObject({ error: expect.any(String) })
  expect(csvCell(multi, 'A; B', cctx)).toEqual(['o_a', 'o_b'])
  expect(csvCell(who, 'minh anh', cctx)).toBe('u1')
  expect(csvCell(who, 'a@x.vn', cctx)).toBe('u1')
  expect(csvCell(who, 'Ai đó', cctx)).toMatchObject({ error: expect.any(String) })
})

test('toCsv: BOM, thoát ngoặc kép, ngày dd/mm/yyyy, giờ theo múi giờ, chọn nhiều, người, tệp', () => {
  const file: Column = { id: 'c_f', name: 'Tệp', type: 'file' }
  const text: Column = { id: 'c_t', name: 'Ghi chú', type: 'text' }
  const row = (values: Record<string, unknown>) => ({ values }) as never
  const out = toCsv([text, num, day, at, multi, who, file], [
    row({ c_t: 'Lê, "An"\nxuống dòng', c_n: 12.5, c_d: '2026-11-28', c_at: '2026-11-28T02:30:00.000Z', c_m: ['o_a', 'o_b'], c_p: 'u1', c_f: ['f1', 'f2'] }),
    row({}),
  ], { members: cctx.members, fileNames: new Map([['f1', 'a.pdf'], ['f2', 'b.png']]), tz: 'Asia/Ho_Chi_Minh' })
  expect(out.charCodeAt(0)).toBe(0xfeff)
  expect(out).toBe('﻿Ghi chú,Số,Ngày,Giờ,Nhãn,Người,Tệp\r\n"Lê, ""An""\nxuống dòng",12.5,28/11/2026,28/11/2026 09:30,A; B,Minh Anh,a.pdf; b.png\r\n,,,,,,\r\n')
  // đọc lại được
  const back = parseCsv(out.slice(1))
  expect(back.rows[0]![0]).toBe('Lê, "An"\nxuống dòng')
})

test('toCsv: ô chữ, chọn, người, tệp và tên cột bắt đầu bằng = + - @ tab CR được thêm dấu \'; ô số âm giữ nguyên', () => {
  const row = (values: Record<string, unknown>) => ({ values }) as never
  const cols: Column[] = [
    { id: 'c_t', name: '=Tên', type: 'text' }, num,
    { id: 'c_s', name: '+Nhãn', type: 'select', select: { multi: false, options: [{ id: 'o_x', label: '@x', color: 'gray' }] } },
    { id: 'c_f', name: 'Tệp', type: 'file' },
  ]
  const out = toCsv(cols, [row({ c_t: '=HYPERLINK("http://x")', c_n: -5, c_s: 'o_x', c_f: ['f1'] }), row({ c_t: '\tx' }), row({ c_t: '-1+2' }), row({ c_t: 'a=b' })],
    { members: [], fileNames: new Map([['f1', '-a.pdf']]), tz: 'Asia/Ho_Chi_Minh' })
  expect(out).toBe('﻿\'=Tên,Số,\'+Nhãn,Tệp\r\n"\'=HYPERLINK(""http://x"")",-5,\'@x,\'-a.pdf\r\n\'\tx,,,\r\n\'-1+2,,,\r\na=b,,,\r\n')
})

test('CSV với bot: nhập tên bot ở cột cho bot, cột thường từ chối; xuất tên bot, bot đã xoá', () => {
  const botCol: Column = { id: 'c_ai', name: 'Người nhận', type: 'person', person: { multi: false, bots: true } }
  const plain: Column = { id: 'c_nv', name: 'Phụ trách', type: 'person', person: { multi: false } }
  const members = [
    { id: 'u1', name: 'Lan', email: 'l@x.vn', image: null }, { id: 'bot:b1', name: 'Aris', email: '', image: null },
    { id: 'bot:b2', name: 'Lan', email: '', image: null }, { id: 'bot:b3', name: 'Cũ', email: '', image: null, archived: true }]
  expect(csvCell(botCol, 'aris', { members })).toBe('bot:b1')
  expect(csvCell(botCol, 'Lan', { members })).toMatchObject({ error: expect.stringMatching(/email hoặc mã/) })
  expect(csvCell(botCol, 'Cũ', { members })).toMatchObject({ error: expect.any(String) })
  expect(csvCell(plain, 'Aris', { members })).toMatchObject({ error: expect.any(String) })
  expect(csvCell(plain, 'Lan', { members })).toBe('u1')
  const csv = toCsv([botCol], [{ values: { c_ai: 'bot:b1' } }, { values: { c_ai: 'bot:het' } }], { members, fileNames: new Map(), tz: 'Asia/Ho_Chi_Minh' })
  expect(csv.split('\r\n').slice(1, 3)).toEqual(['Aris', 'Bot đã xoá'])
})
