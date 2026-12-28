import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { createPersonaPin } from '../bridge/persona-pin.js'

test('ghim bản đầu; đổi thì nhắc một lần; nén thì thay phần đầu', () => {
  const p = createPersonaPin()
  expect(p.head('b', 'A')).toBe('A')
  expect(p.pending('b', 'A')).toBeUndefined()
  expect(p.head('b', 'B')).toBe('A')
  expect(p.pending('b', 'B')).toContain('B')
  expect(p.pending('b', 'B')).toBeUndefined()
  p.release('b')
  expect(p.head('b', 'B')).toBe('B')
})

test('quá 20 lượt lệch thì thay phần đầu', () => {
  const p = createPersonaPin({ maxTurns: 20 })
  p.head('b', 'A')
  for (let i = 0; i < 20; i++) p.turn('b', 'B')
  expect(p.head('b', 'B')).toBe('A')
  p.turn('b', 'B')
  expect(p.head('b', 'B')).toBe('B')
})
