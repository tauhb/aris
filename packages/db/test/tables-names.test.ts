// NC18: dịch tên ↔ mã cột, nhãn, người (thuần hàm, không cần database).
import { expect, test } from 'vitest'
import type { Column } from '@aris/contracts/tables'
import { filtersFromNames, namesToPatch, sortFromNames, valuesToNames } from '../src/index.ts'

const COLS: Column[] = [
  { id: 'c_code', name: 'Mã đơn', type: 'text' },
  { id: 'c_tien', name: 'Tiền', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'gray' }, { id: 'o_giao', label: 'Đang giao', color: 'blue' }] } },
  { id: 'c_nhan', name: 'Nhãn', type: 'select', select: { multi: true, options: [{ id: 'o_gap', label: 'Gấp', color: 'red' }, { id: 'o_vip', label: 'VIP', color: 'purple' }] } },
  { id: 'c_nv', name: 'Phụ trách', type: 'person', person: { multi: false } },
  { id: 'c_date', name: 'Ngày giao', type: 'date', date: { withTime: false } },
  { id: 'c_gio', name: 'Hẹn lúc', type: 'date', date: { withTime: true } },
  { id: 'c_file', name: 'Hoá đơn', type: 'file' },
  { id: 'c_cu', name: 'Cũ', type: 'text', archived: true, archivedAt: '2026-11-01T00:00:00.000Z' },
]
const members = [
  { id: 'u1', name: 'Lan', email: 'lan1@x.vn', image: null }, { id: 'u2', name: 'Lan', email: 'lan2@x.vn', image: null },
  { id: 'u3', name: 'Minh', email: 'minh@x.vn', image: null },
]
const ctx = { members }
const invalid = (fn: () => unknown, msg: RegExp | string) => expect(fn).toThrowError(expect.objectContaining({ name: 'TableError', code: 'INVALID', message: expect.stringMatching(msg) }))

test('valuesToNames: khoá theo tên cột, chọn → nhãn, người → tên, tệp → {name,size}, bỏ cột đã xoá', () => {
  const out = valuesToNames(COLS, {
    c_code: 'DH-01', c_tien: 1500000, c_tt: 'o_giao', c_nhan: ['o_gap', 'o_vip'], c_nv: 'u3', c_date: '2026-12-01',
    c_file: ['f1', 'f2'], c_cu: 'bỏ',
  }, { members, fileNames: new Map([['f1', { name: 'hd.pdf', size: 1200 }], ['f2', { name: 'anh.png', size: 30 }]]) })
  expect(out).toEqual({
    'Mã đơn': 'DH-01', 'Tiền': 1500000, 'Trạng thái': 'Đang giao', 'Nhãn': ['Gấp', 'VIP'], 'Phụ trách': 'Minh', 'Ngày giao': '2026-12-01',
    'Hoá đơn': [{ name: 'hd.pdf', size: 1200 }, { name: 'anh.png', size: 30 }],
  })
})

test('valuesToNames: thành viên đã rời là "Người đã rời"; ô trống không có khoá', () => {
  const out = valuesToNames(COLS, { c_nv: 'u99', c_code: 'X' }, ctx)
  expect(out).toEqual({ 'Mã đơn': 'X', 'Phụ trách': 'Người đã rời' })
  const multi: Column[] = [{ id: 'c_p', name: 'Nhóm', type: 'person', person: { multi: true } }]
  expect(valuesToNames(multi, { c_p: ['u1', 'u99'] }, ctx)).toEqual({ 'Nhóm': ['Lan', 'Người đã rời'] })
})

test('namesToPatch: tên cột không phân biệt hoa thường, nhãn → mã, người theo tên/email/mã', () => {
  const p = namesToPatch(COLS, {
    'MÃ ĐƠN': 'DH-02', 'tiền': '1.500.000', 'trạng thái': 'đang GIAO', 'Nhãn': ['gấp', 'vip'], 'Phụ trách': 'Minh',
  }, ctx)
  expect(p).toEqual({ c_code: 'DH-02', c_tien: 1500000, c_tt: 'o_giao', c_nhan: ['o_gap', 'o_vip'], c_nv: 'u3' })
  expect(namesToPatch(COLS, { 'Phụ trách': 'lan2@X.vn' }, ctx)).toEqual({ c_nv: 'u2' })
  expect(namesToPatch(COLS, { 'Phụ trách': 'u1' }, ctx)).toEqual({ c_nv: 'u1' })
  expect(namesToPatch(COLS, { 'Nhãn': 'VIP' }, ctx)).toEqual({ c_nhan: ['o_vip'] })
  expect(namesToPatch(COLS, { 'Trạng thái': null, 'Mã đơn': '' }, ctx)).toEqual({ c_tt: null, c_code: null })
})

test('namesToPatch: ngày nhận YYYY-MM-DD, ISO, dd/mm/yyyy; số nhận số hoặc chuỗi Việt', () => {
  expect(namesToPatch(COLS, { 'Ngày giao': '01/12/2026' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Ngày giao': '2026-12-01' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Ngày giao': '2026-12-01T09:30:00+07:00' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Ngày giao': '2026-11-30T20:00:00Z' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Ngày giao': '2026-12-01T01:00:00+07:00' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Ngày giao': '2026-12-01T23:30' }, ctx)).toEqual({ c_date: '2026-12-01' })
  expect(namesToPatch(COLS, { 'Hẹn lúc': '01/12/2026 14:30' }, ctx)).toEqual({ c_gio: '2026-12-01T14:30' })
  expect(namesToPatch(COLS, { 'Hẹn lúc': '2026-12-01T07:30:00.000Z' }, ctx)).toEqual({ c_gio: '2026-12-01T07:30:00.000Z' })
  expect(namesToPatch(COLS, { 'Tiền': 2500 }, ctx)).toEqual({ c_tien: 2500 })
  expect(namesToPatch(COLS, { 'Tiền': '1,5' }, ctx)).toEqual({ c_tien: 1.5 })
  invalid(() => namesToPatch(COLS, { 'Tiền': 'nhiều' }, ctx), /Cột "Tiền" là số\. "nhiều" không đọc được/)
  invalid(() => namesToPatch(COLS, { 'Ngày giao': '31/02/2026' }, ctx), /Cột "Ngày giao" là ngày/)
})

test('namesToPatch: lỗi kèm danh sách hợp lệ (cột, nhãn); trùng tên người; tệp không nhận', () => {
  invalid(() => namesToPatch(COLS, { 'Trang thai': 'Mới' }, ctx), 'Cột "Trang thai" không có. Các cột: Mã đơn, Tiền, Trạng thái, Nhãn, Phụ trách, Ngày giao, Hẹn lúc, Hoá đơn')
  invalid(() => namesToPatch(COLS, { 'Trạng thái': 'xong' }, ctx), 'Cột "Trạng thái" không có nhãn "xong". Các nhãn: Mới, Đang giao')
  invalid(() => namesToPatch(COLS, { 'Phụ trách': 'Lan' }, ctx), 'Có 2 người tên "Lan", dùng email.')
  invalid(() => namesToPatch(COLS, { 'Phụ trách': 'Hùng' }, ctx), /Không có thành viên "Hùng"/)
  invalid(() => namesToPatch(COLS, { 'Hoá đơn': ['f1'] }, ctx), /Cột "Hoá đơn" là tệp/)
  invalid(() => namesToPatch(COLS, { 'Cũ': 'x' }, ctx), /Cột "Cũ" không có/)
  invalid(() => namesToPatch(COLS, { 'Trạng thái': ['Mới', 'Đang giao'] }, ctx), /chỉ chọn một/)
})

test('filtersFromNames và sortFromNames: tên cột → mã, nhãn → mã, "me" và ngày giữ nguyên', () => {
  const f = filtersFromNames(COLS, [
    { column: 'trạng thái', op: 'is', value: 'đang giao' },
    { column: 'Trạng thái', op: 'any_of', value: ['mới', 'Đang giao'] },
    { column: 'Nhãn', op: 'has_all', value: ['Gấp', 'VIP'] },
    { column: 'Phụ trách', op: 'is', value: 'me' },
    { column: 'Phụ trách', op: 'any_of', value: ['Minh', 'lan1@x.vn'] },
    { column: 'Ngày giao', op: 'before', value: 'today+7' },
    { column: 'Mã đơn', op: 'contains', value: 'dh' },
    { column: 'Hoá đơn', op: 'not_empty' },
  ], ctx)
  expect(f).toEqual([
    { column: 'c_tt', op: 'is', value: 'o_giao' },
    { column: 'c_tt', op: 'any_of', value: ['o_moi', 'o_giao'] },
    { column: 'c_nhan', op: 'has_all', value: ['o_gap', 'o_vip'] },
    { column: 'c_nv', op: 'is', value: 'me' },
    { column: 'c_nv', op: 'any_of', value: ['u3', 'u1'] },
    { column: 'c_date', op: 'before', value: 'today+7' },
    { column: 'c_code', op: 'contains', value: 'dh' },
    { column: 'c_file', op: 'not_empty' },
  ])
  expect(sortFromNames(COLS, [{ column: 'TIỀN', dir: 'desc' }, { column: 'Mã đơn', dir: 'asc' }])).toEqual([{ column: 'c_tien', dir: 'desc' }, { column: 'c_code', dir: 'asc' }])
  invalid(() => filtersFromNames(COLS, [{ column: 'Trạng thái', op: 'is', value: 'xong' }], ctx), /không có nhãn "xong"/)
  invalid(() => sortFromNames(COLS, [{ column: 'Giá', dir: 'asc' }]), /Cột "Giá" không có\. Các cột: Mã đơn/)
})

test('tên bot ↔ mã ở cột cho bot; cột thường không nhận; bot đã xoá; người trùng tên bot', () => {
  const botCol: Column = { id: 'c_ai', name: 'Người nhận', type: 'person', person: { multi: false, bots: true } }
  const cols = [botCol, COLS[4]!]
  const list = [...members,
    { id: 'bot:b1', name: 'Aris', email: '', image: null }, { id: 'bot:b2', name: 'Minh', email: '', image: null },
    { id: 'bot:b3', name: 'Cũ kỹ', email: '', image: null, archived: true }, { id: 'bot:b4', name: 'Aris', email: '', image: null, archived: true }]
  const c = { members: list }
  expect(namesToPatch(cols, { 'Người nhận': 'aris' }, c)).toEqual({ c_ai: 'bot:b1' }) // bot lưu trữ không tranh tên
  expect(namesToPatch(cols, { 'Người nhận': 'bot:b2' }, c)).toEqual({ c_ai: 'bot:b2' })
  expect(namesToPatch(cols, { 'Người nhận': 'Cũ kỹ' }, c)).toEqual({ c_ai: 'bot:b3' }) // lọc theo tên bot đã lưu trữ vẫn được
  invalid(() => namesToPatch(cols, { 'Người nhận': 'Minh' }, c), /email hoặc mã.*bot:\w+/)
  invalid(() => namesToPatch(cols, { 'Phụ trách': 'Aris' }, c), /Không có thành viên/)
  expect(namesToPatch(cols, { 'Phụ trách': 'Minh' }, c)).toEqual({ c_nv: 'u3' })
  expect(valuesToNames(cols, { c_ai: 'bot:b3' }, c)).toEqual({ 'Người nhận': 'Cũ kỹ' })
  expect(valuesToNames(cols, { c_ai: 'bot:het' }, c)).toEqual({ 'Người nhận': 'Bot đã xoá' })
})
