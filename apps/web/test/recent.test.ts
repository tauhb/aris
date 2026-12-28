import { afterEach, expect, test } from 'vitest'
import { dropRecent, pushRecent, readRecent } from '../src/lib/recent.ts'

afterEach(() => localStorage.clear())

test('Gần đây: mới nhất đầu, không trùng, tối đa 5, chỉ lưu id', () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) pushRecent({ kind: 'bot', id })
  pushRecent({ kind: 'bot', id: 'c' })
  expect(readRecent().map((r) => r.id)).toEqual(['c', 'f', 'e', 'd', 'b'])
  expect(localStorage.getItem('aris.recent')).not.toMatch(/name/)
})
test('cùng id khác loại hay khác phạm vi sổ là hai mục', () => {
  pushRecent({ kind: 'memory', id: 's1', scope: 'space' }); pushRecent({ kind: 'memory', id: 's1', scope: 'bot' }); pushRecent({ kind: 'bot', id: 's1' })
  expect(readRecent()).toHaveLength(3)
})
test('dropRecent bỏ mục mất; tệp hỏng coi như rỗng', () => {
  pushRecent({ kind: 'bot', id: 'a' }); pushRecent({ kind: 'guest', id: 't' })
  dropRecent([{ kind: 'guest', id: 't' }])
  expect(readRecent()).toEqual([{ kind: 'bot', id: 'a' }])
  localStorage.setItem('aris.recent', '{hỏng'); expect(readRecent()).toEqual([])
  localStorage.setItem('aris.recent', JSON.stringify([{ kind: 'la', id: 1 }, { kind: 'bot', id: 'x' }])); expect(readRecent()).toEqual([{ kind: 'bot', id: 'x' }])
})
