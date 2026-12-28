import { expect, test } from 'vitest'
import type { Column } from '@aris/contracts/tables'
import { convertValue, normalizePatch, normalizeValue, parseVnNumber, TableError } from '../src/tables/values.ts'

const ctx = { members: new Set(['u1', 'u2']), files: new Set(['f1']) }
const text: Column = { id: 'c_t', name: 'Ghi chú', type: 'text' }
const num: Column = { id: 'c_n', name: 'Tổng', type: 'number', number: { decimals: 0, format: 'vnd' } }
const day: Column = { id: 'c_d', name: 'Ngày', type: 'date', date: { withTime: false } }
const at: Column = { id: 'c_at', name: 'Giờ hẹn', type: 'date', date: { withTime: true } }
const sel: Column = { id: 'c_s', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } }
const tags: Column = { ...sel, id: 'c_tags', name: 'Nhãn', select: { ...sel.select!, multi: true } }
const who: Column = { id: 'c_p', name: 'Phụ trách', type: 'person', person: { multi: false } }
const att: Column = { id: 'c_f', name: 'Tệp', type: 'file' }

test('chữ: bỏ ký tự điều khiển trừ xuống dòng, tab; rỗng là trống; quá 10.000 ký tự lỗi', () => {
  expect(normalizeValue(text, 'a\u0007b\nc\td', ctx)).toBe('ab\nc\td')
  expect(normalizeValue(text, '   ', ctx)).toBeUndefined()
  expect(() => normalizeValue(text, 'x'.repeat(10_001), ctx)).toThrow(TableError)
})

test('số: làm tròn theo decimals, từ chối chuỗi và vô cực', () => {
  expect(normalizeValue(num, 1234.6, ctx)).toBe(1235)
  expect(() => normalizeValue(num, '12', ctx)).toThrow(/Tổng.*số/)
  expect(() => normalizeValue(num, Number.POSITIVE_INFINITY, ctx)).toThrow()
})

test('ngày: YYYY-MM-DD hợp lệ; có giờ thì chuẩn về ISO UTC', () => {
  expect(normalizeValue(day, '2026-12-01', ctx)).toBe('2026-12-01')
  expect(() => normalizeValue(day, '2026-02-31', ctx)).toThrow()
  expect(normalizeValue(at, '2026-12-01T09:30:00+07:00', ctx)).toBe('2026-12-01T02:30:00.000Z')
})

test('chọn: mã lựa chọn phải có; nhiều thì mảng không trùng', () => {
  expect(normalizeValue(sel, 'o_moi', ctx)).toBe('o_moi')
  expect(() => normalizeValue(sel, 'o_la', ctx)).toThrow(/Trạng thái/)
  expect(normalizeValue(tags, ['o_moi', 'o_moi', 'o_xong'], ctx)).toEqual(['o_moi', 'o_xong'])
  expect(normalizeValue(tags, [], ctx)).toBeUndefined()
})

test('người phải là thành viên space; tệp phải thuộc bảng, tối đa 10', () => {
  expect(normalizeValue(who, 'u1', ctx)).toBe('u1')
  expect(() => normalizeValue(who, 'u9', ctx)).toThrow(/thành viên/)
  expect(normalizeValue(att, ['f1'], ctx)).toEqual(['f1'])
  expect(() => normalizeValue(att, ['f9'], ctx)).toThrow()
})

test('normalizePatch: null là xoá ô, cột lạ lỗi', () => {
  expect(normalizePatch([text, num], { c_t: null, c_n: 5 }, ctx)).toEqual({ c_t: null, c_n: 5 })
  expect(() => normalizePatch([text], { c_x: 'a' }, ctx)).toThrow(/không có/)
})

test('convertValue: chữ ↔ số, chữ → chọn theo nhãn, một ↔ nhiều', () => {
  expect(convertValue(text, num, '1.234')).toEqual({ ok: true, value: 1234 })
  expect(convertValue(text, num, 'khoảng 2 triệu')).toEqual({ ok: false })
  expect(convertValue(num, text, 12)).toEqual({ ok: true, value: '12' })
  expect(convertValue(text, sel, 'mới')).toEqual({ ok: true, value: 'o_moi' })
  expect(convertValue(sel, tags, 'o_moi')).toEqual({ ok: true, value: ['o_moi'] })
  expect(convertValue(tags, sel, ['o_moi', 'o_xong'])).toEqual({ ok: false })
  expect(convertValue(day, text, '2026-12-01')).toEqual({ ok: true, value: '01/12/2026' })
  expect(convertValue(text, day, '01/12/2026')).toEqual({ ok: true, value: '2026-12-01' })
  expect(convertValue(text, who, 'Lan')).toEqual({ ok: false })
})

test('parseVnNumber và ngày giờ theo giờ Việt Nam', () => {
  expect(parseVnNumber('1.234.567')).toBe(1234567)
  expect(parseVnNumber('1,5')).toBe(1.5)
  expect(parseVnNumber('1 234')).toBe(1234)
  expect(parseVnNumber('12%')).toBe(12)
  expect(parseVnNumber('2.500đ')).toBe(2500)
  expect(parseVnNumber('1.5')).toBe(1.5)
  expect(parseVnNumber('abc')).toBeNull()
  expect(convertValue(text, at, '01/12/2026 09:30')).toEqual({ ok: true, value: '2026-12-01T02:30:00.000Z' })
  expect(convertValue(at, text, '2026-12-01T02:30:00.000Z')).toEqual({ ok: true, value: '01/12/2026 09:30' })
})

test('ngày giờ chặt chẽ; chữ từ chối đối tượng; số Việt chặt chẽ', () => {
  expect(() => normalizeValue(at, '1', ctx)).toThrow(TableError)
  expect(() => normalizeValue(at, '2026-02-31T10:00', ctx)).toThrow(TableError)
  expect(() => normalizeValue(at, '2026-12-01T24:00', ctx)).toThrow(TableError)
  expect(normalizeValue(at, '2026-12-01T09:30', ctx)).toBe('2026-12-01T02:30:00.000Z')
  expect(() => normalizeValue(text, { a: 1 }, ctx)).toThrow(TableError)
  expect(() => normalizeValue({ ...who, person: { multi: true } }, [1], ctx)).toThrow(/thành viên/)
  expect(parseVnNumber('1đ2')).toBeNull()
  expect(parseVnNumber('1.2.3,4')).toBeNull()
  expect(parseVnNumber('1.234,5')).toBe(1234.5)
  expect(parseVnNumber('VND 1.000')).toBe(1000)
})

test('người là bot: cột có bots nhận bot:<id>, cột thường từ chối; tắt bots khi ô đang giữ bot là FAIL', () => {
  const withBots = { members: new Set(['u1', 'bot:b1']), files: new Set<string>() }
  const botCol: Column = { ...who, person: { multi: false, bots: true } }
  expect(normalizeValue(botCol, 'bot:b1', withBots)).toBe('bot:b1')
  expect(() => normalizeValue(who, 'bot:b1', withBots)).toThrow(/không cho chọn bot/)
  expect(() => normalizeValue(botCol, 'bot:b9', withBots)).toThrow(TableError)
  expect(convertValue(botCol, who, 'bot:b1')).toEqual({ ok: false })
  expect(convertValue(botCol, who, 'u1')).toEqual({ ok: true, value: 'u1' })
  expect(convertValue(who, botCol, 'u1')).toEqual({ ok: true, value: 'u1' })
})
