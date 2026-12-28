import { expect, test } from 'vitest'
import { Activity } from '../src/computers/activity.ts'

test('hold giữ bận, nhả xong thì idleMs tính từ lúc nhả', () => {
  const a = new Activity(); let now = 1000; a.now = () => now
  const done = a.hold('c1', 'b1', 'stream')
  now = 999_000; expect(a.busy('c1')).toBe(true); expect(a.busy('c1', 'b1')).toBe(true); expect(a.busy('c1', 'b2')).toBe(false)
  done(); now = 1_009_000; expect(a.busy('c1')).toBe(false); expect(a.idleMs('c1', 'b1')).toBe(10_000)
})
test('nhả hai lần không làm âm bộ đếm', () => { const a = new Activity(); const d = a.hold('c', null, 'call'); d(); d(); expect(a.busy('c')).toBe(false) })
test('máy chưa từng thấy thì idleMs là Infinity', () => expect(new Activity().idleMs('x')).toBe(Infinity))
test('touch làm mới idleMs nhưng không giữ bận', () => {
  const a = new Activity(); let now = 0; a.now = () => now
  a.touch('c', 'b'); now = 500; expect(a.busy('c')).toBe(false); expect(a.idleMs('c')).toBe(500); expect(a.idleMs('c', 'b')).toBe(500)
})
