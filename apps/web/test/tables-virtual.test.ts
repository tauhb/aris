import { expect, test } from 'vitest'
import { visibleRange } from '../src/tables/virtual.ts'

test('visibleRange(720, 360, 36, 1000) cộng 10 dòng đệm mỗi phía', () => {
  expect(visibleRange(720, 360, 36, 1000)).toEqual({ start: 10, end: 40 })
})
test('đầu danh sách không âm, cuối danh sách không quá số dòng', () => {
  expect(visibleRange(0, 360, 36, 1000)).toEqual({ start: 0, end: 20 })
  expect(visibleRange(36_000, 360, 36, 1000)).toEqual({ start: 990, end: 1000 })
  expect(visibleRange(0, 360, 36, 5)).toEqual({ start: 0, end: 5 })
})
