import { expect, test } from 'vitest'
import { fmtDayLine, fmtListTime, fmtUntil } from '../src/lib/time.ts'
const now = new Date(2026, 10, 1, 15, 0) // Chủ nhật 01/11/2026
test('giờ trong ngày, hôm qua, thứ trong tuần, ngày tháng', () => {
  expect(fmtListTime(new Date(2026, 10, 1, 9, 12), now)).toBe('09:12')
  expect(fmtListTime(new Date(2026, 9, 31, 22, 0), now)).toBe('Hôm qua')
  expect(fmtListTime(new Date(2026, 9, 30, 8, 0), now)).toBe('Thứ 6')
  expect(fmtListTime(new Date(2026, 9, 26, 8, 0), now)).toBe('Thứ 2')
  expect(fmtListTime(new Date(2026, 9, 12, 8, 0), now)).toBe('12/10')
})

test('7A fmtDayLine: Hôm nay, Hôm qua, rồi ngày/tháng', () => {
  const now = new Date(2026, 10, 13, 10)
  expect(fmtDayLine(new Date(2026, 10, 13, 8), now)).toBe('Hôm nay')
  expect(fmtDayLine(new Date(2026, 10, 12, 23), now)).toBe('Hôm qua')
  expect(fmtDayLine(new Date(2026, 10, 2, 9), now)).toBe('02/11')
})

test('fmtUntil: cùng ngày chỉ giờ, khác ngày thêm thứ', () => {
  const now = new Date(2026, 10, 15, 14, 0) // Chủ nhật
  expect(fmtUntil(new Date(2026, 10, 15, 15, 30), now)).toBe('15:30')
  expect(fmtUntil(new Date(2026, 10, 16, 9, 0), now)).toBe('09:00 thứ Hai')
  expect(fmtUntil(new Date(2026, 10, 16, 9, 0).getTime(), now)).toBe('09:00 thứ Hai')
})
