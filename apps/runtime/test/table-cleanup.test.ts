import { expect, test } from 'vitest'
import { shouldRunDaily } from '../src/table-cleanup.ts'

const TZ = 'Asia/Ho_Chi_Minh'
// 03:30 giờ Việt Nam = 20:30 UTC hôm trước
const at = (iso: string) => new Date(iso)

test('chưa chạy lần nào và đã qua 3 giờ: chạy', () => {
  expect(shouldRunDaily(null, at('2026-12-01T20:30:00Z'), TZ, 3)).toBe(true)
})
test('chưa chạy lần nào nhưng chưa tới 3 giờ: không chạy', () => {
  expect(shouldRunDaily(null, at('2026-12-01T19:30:00Z'), TZ, 3)).toBe(false)
})
test('đã chạy trong ngày hôm nay: không chạy', () => {
  expect(shouldRunDaily(at('2026-12-01T20:10:00Z'), at('2026-12-02T02:00:00Z'), TZ, 3)).toBe(false)
})
test('lần chạy cuối là hôm qua và đã qua 3 giờ: chạy', () => {
  expect(shouldRunDaily(at('2026-12-01T20:10:00Z'), at('2026-12-02T20:30:00Z'), TZ, 3)).toBe(true)
})
test('lần chạy cuối là hôm qua nhưng chưa tới 3 giờ: không chạy', () => {
  expect(shouldRunDaily(at('2026-12-01T20:10:00Z'), at('2026-12-02T19:30:00Z'), TZ, 3)).toBe(false)
})
