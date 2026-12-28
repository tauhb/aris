import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { legacyErrorCode, legacyPort, upgradeLegacyGraph, upgradeLegacyItem } from '../src/workflow-legacy.ts'

const load = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8'))

test('nâng đồ thị tên cũ sang tên mới, chạy hai lần vẫn ra cùng kết quả', () => {
  const up = upgradeLegacyGraph(load('legacy-graph.json'))
  expect(up).toEqual(load('legacy-graph.expected.json'))
  expect(upgradeLegacyGraph(up)).toEqual(up)
})

test('cổng và mã lỗi lẻ: chỉ đổi cổng cố định đúng loại, tên lạ giữ nguyên', () => {
  expect(legacyPort('logic.switch', 'loi')).toBe('loi')
  expect(legacyPort('wait.link', 'het_han')).toBe('expired')
  expect(legacyErrorCode('BOT_LOI')).toBe('BOT_ERROR')
  expect(legacyErrorCode('BOT_ERROR')).toBe('BOT_ERROR')
})

test('đầu vào con của bước Lặp ghi trước khi đổi tên', () => {
  expect(upgradeLegacyItem({ ten: 'A', phan_tu: { x: 1 }, thu_tu: 2 })).toEqual({ ten: 'A', item: { x: 1 }, index: 2 })
  expect(upgradeLegacyItem({ phan_tu: 'trường người dùng', item: 1 })).toEqual({ phan_tu: 'trường người dùng', item: 1 })
})
