import { expect, test } from 'vitest'
import type { Column, Member } from '@aris/contracts/tables'
import { actorText, colorVars, fmtCell, isAutomated, opLabel, typeLabel } from '../src/tables/format.ts'

const members = new Map<string, Member>([['u1', { id: 'u1', name: 'Minh', email: 'm@x.vn', image: null }]])
const ctx = { members }
const col = (c: Partial<Column> & Pick<Column, 'type'>): Column => ({ id: 'c_a', name: 'Cột', ...c })

test('trống thì chuỗi rỗng', () => {
  expect(fmtCell(col({ type: 'text' }), null, ctx)).toBe('')
  expect(fmtCell(col({ type: 'number' }), undefined, ctx)).toBe('')
  expect(fmtCell(col({ type: 'select' }), [], ctx)).toBe('')
})
test('chữ', () => { expect(fmtCell(col({ type: 'text' }), 'Áo thun', ctx)).toBe('Áo thun') })
test('số theo vi-VN, vnd và percent', () => {
  expect(fmtCell(col({ type: 'number', number: { decimals: 0 } }), 1234567, ctx)).toBe('1.234.567')
  expect(fmtCell(col({ type: 'number', number: { decimals: 2 } }), 1234.5, ctx)).toBe('1.234,50')
  expect(fmtCell(col({ type: 'number', number: { decimals: 0, format: 'vnd' } }), 1500000, ctx)).toBe('1.500.000 ₫')
  expect(fmtCell(col({ type: 'number', number: { decimals: 1, format: 'percent' } }), 12.5, ctx)).toBe('12,5%')
})
test('ngày dd/mm/yyyy, có giờ thêm HH:mm giờ máy', () => {
  expect(fmtCell(col({ type: 'date', date: { withTime: false } }), '2026-12-01', ctx)).toBe('01/12/2026')
  const iso = new Date(2026, 11, 1, 9, 5).toISOString()
  expect(fmtCell(col({ type: 'date', date: { withTime: true } }), iso, ctx)).toBe('01/12/2026 09:05')
})
test('chọn → nhãn, nhiều lựa chọn nối bằng dấu phẩy', () => {
  const c = col({ type: 'select', select: { multi: true, options: [{ id: 'o_1', label: 'Mới', color: 'blue' }, { id: 'o_2', label: 'Gấp', color: 'red' }] } })
  expect(fmtCell(c, ['o_1', 'o_2'], ctx)).toBe('Mới, Gấp')
  expect(fmtCell(c, 'o_2', ctx)).toBe('Gấp')
})
test('người → tên hoặc "Người đã rời"', () => {
  const c = col({ type: 'person', person: { multi: true } })
  expect(fmtCell(c, ['u1'], ctx)).toBe('Minh')
  expect(fmtCell(c, ['u1', 'u9'], ctx)).toBe('Minh, Người đã rời')
})
test('tệp → "n tệp" hoặc tên khi một tệp', () => {
  const c = col({ type: 'file' })
  expect(fmtCell(c, [{ id: 'f1', name: 'hoa-don.pdf' }], ctx)).toBe('hoa-don.pdf')
  expect(fmtCell(c, ['f1'], ctx)).toBe('1 tệp')
  expect(fmtCell(c, ['f1', 'f2', 'f3'], ctx)).toBe('3 tệp')
})
test('opLabel, typeLabel', () => {
  expect(opLabel('contains')).toBe('chứa')
  expect(opLabel('on_or_after')).toBe('từ ngày')
  expect(opLabel('has_all')).toBe('có tất cả')
  expect(typeLabel('person')).toBe('Người')
})
test('colorVars: cặp nền/chữ chỉ đọc biến của tokens.css, không mã màu dự phòng', () => {
  expect(colorVars('blue')).toEqual({ background: 'var(--tb-blue-bg)', color: 'var(--tb-blue-fg)' })
  expect(colorVars('pink').color).toBe('var(--tb-pink-fg)')
})

test('actorText và isAutomated: workflow ghi "Workflow <tên>" và tính là máy ghi như bot, người thì không', () => {
  expect(actorText({ kind: 'workflow', name: 'Ghi đơn' })).toBe('Workflow Ghi đơn')
  expect(actorText({ kind: 'workflow', name: 'đã xoá' })).toBe('Workflow đã xoá')
  expect(actorText({ kind: 'bot', name: 'Kho' })).toBe('Bot Kho')
  expect(isAutomated({ kind: 'workflow' })).toBe(true)
  expect(isAutomated({ kind: 'bot' })).toBe(true)
  expect(isAutomated({ kind: 'user' })).toBe(false)
  expect(isAutomated({ kind: 'csv' })).toBe(false)
})
