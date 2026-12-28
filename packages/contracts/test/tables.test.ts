import { expect, test } from 'vitest'
import { ColumnZ, OPS_BY_TYPE, TableQueryZ, ViewConfigZ, AppBindingZ, TABLE_LIMITS, columnsCheck, newColumnId, newOptionId, type Column } from '../src/tables.ts'

const sel: Column = { id: 'c_trangthai', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }] } }

test('mã cột và mã lựa chọn có tiền tố và 8 ký tự', () => {
  expect(newColumnId()).toMatch(/^c_[a-z0-9]{8}$/)
  expect(newOptionId()).toMatch(/^o_[a-z0-9]{8}$/)
})

test('ColumnZ nhận cột chọn hợp lệ, từ chối tên rỗng và tên quá 48 ký tự', () => {
  expect(ColumnZ.parse(sel)).toEqual(sel)
  expect(ColumnZ.safeParse({ ...sel, name: ' ' }).success).toBe(false)
  expect(ColumnZ.safeParse({ ...sel, name: 'x'.repeat(49) }).success).toBe(false)
})

test('columnsCheck bắt tên trùng không phân biệt hoa thường và quá giới hạn cột', () => {
  expect(columnsCheck([sel, { id: 'c_b', name: 'TRẠNG THÁI', type: 'text' }])).toMatch(/trùng/)
  const many = Array.from({ length: TABLE_LIMITS.columns + 1 }, (_, i): Column => ({ id: `c_${i}`, name: `Cột ${i}`, type: 'text' }))
  expect(columnsCheck(many)).toMatch(/50 cột/)
  expect(columnsCheck([sel])).toBeNull()
})

test('toán tử theo kiểu: file chỉ có empty/not_empty', () => {
  expect(OPS_BY_TYPE.file).toEqual(['empty', 'not_empty'])
  expect(OPS_BY_TYPE.number).toContain('gte')
})

test('TableQueryZ: tối đa 20 điều kiện, 3 sắp xếp, tìm 200 ký tự', () => {
  expect(TableQueryZ.safeParse({ filters: Array(21).fill({ column: 'c_a', op: 'empty' }), sort: [] }).success).toBe(false)
  expect(TableQueryZ.safeParse({ filters: [], sort: Array(4).fill({ column: 'c_a', dir: 'asc' }) }).success).toBe(false)
  expect(TableQueryZ.safeParse({ filters: [], sort: [], search: 'x'.repeat(201) }).success).toBe(false)
  expect(TableQueryZ.parse({ filters: [], sort: [{ column: '_created', dir: 'desc' }] }).sort[0]!.column).toBe('_created')
})

test('ViewConfigZ và AppBindingZ', () => {
  expect(ViewConfigZ.parse({ query: { filters: [], sort: [] }, hidden: [], order: [] }).hidden).toEqual([])
  expect(AppBindingZ.safeParse({ name: 'Don Hang', table: 'Đơn hàng', columns: ['Mã'] }).success).toBe(false)
  expect(AppBindingZ.parse({ name: 'orders', table: 'Đơn hàng', columns: ['Mã'] }).limit).toBe(100)
  expect(AppBindingZ.safeParse({ name: 'orders', table: 'x', columns: ['Mã'], limit: 501 }).success).toBe(false)
})
