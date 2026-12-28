import { expect, test, vi } from 'vitest'
import { defaultMaxRunners, fairTurns, MAX_TURNS_PER_SPACE, RunnerSlots } from '../src/runner-slots.ts'

const flush = () => new Promise((r) => setTimeout(r, 0))
const never = async () => false

test('đầy chỗ thì chờ tới khi có chỗ trả; người vào trước việc nền dù tới sau', async () => {
  const s = new RunnerSlots(2, never)
  await s.acquire('s1', 'person'); await s.acquire('s2', 'person')
  const got: string[] = []
  void s.acquire('bg', 'background').then(() => got.push('bg'))
  void s.acquire('nguoi', 'person').then(() => got.push('nguoi'))
  await flush()
  expect(got).toEqual([])
  expect(s.contended).toBe(true)
  s.release('s1'); await flush()
  expect(got).toEqual(['nguoi'])
  s.release('s2'); await flush()
  expect(got).toEqual(['nguoi', 'bg'])
  expect(s.contended).toBe(false)
})

test('mỗi space một chỗ trong hàng dù gọi nhiều lần; space đang giữ chỗ gọi lại không tốn thêm', async () => {
  const s = new RunnerSlots(1, never)
  await s.acquire('s1', 'person'); await s.acquire('s1', 'background')
  let n = 0
  for (let i = 0; i < 5; i++) void s.acquire('s2', 'background').then(() => n++)
  void s.acquire('s3', 'background')
  s.release('s1'); await flush()
  expect(n).toBe(5)
  // s2 chỉ chiếm một lượt hàng: trả chỗ một lần là tới s3.
  expect(s.tryAcquire('s2')).toBe(true)
  s.release('s2')
  expect(s.tryAcquire('s3')).toBe(true)
})

test('tryAcquire khi đầy trả false và không nhường chỗ', async () => {
  const free = vi.fn(never)
  const s = new RunnerSlots(1, free)
  await s.acquire('s1', 'person')
  expect(s.tryAcquire('s2')).toBe(false)
  expect(free).not.toHaveBeenCalled()
})

test('nhường chỗ: mỗi lúc một lần, lặp tới khi hết hàng', async () => {
  let running = 0, most = 0
  const held = ['s1', 's2']
  const s: RunnerSlots = new RunnerSlots(2, async () => {
    most = Math.max(most, ++running)
    await flush()
    running--
    const x = held.shift()
    if (x) s.release(x)
    return !!x
  })
  await s.acquire('s1', 'person'); await s.acquire('s2', 'person')
  await Promise.all([s.acquire('s3', 'person'), s.acquire('s4', 'person')])
  expect(most).toBe(1)
})

test('mặc định theo RAM máy, chia đều khi có space chờ', () => {
  expect(defaultMaxRunners(16 * 1024 ** 3)).toBe(20)
  expect(defaultMaxRunners(1024 ** 3)).toBe(2)
  expect(fairTurns(false)).toBe(MAX_TURNS_PER_SPACE)
  expect(fairTurns(true)).toBe(12)
})

test('có lượt xong đúng lúc đang tìm chỗ nhường: tìm lại, không đợi tới sweep', async () => {
  let idle = false, open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const s: RunnerSlots = new RunnerSlots(1, async () => { const can = idle; await gate; if (can) s.release('a'); return can })
  await s.acquire('a', 'person')
  const b = s.acquire('b', 'person')
  idle = true
  void s.makeRoom()
  open()
  expect(await Promise.race([b.then(() => 'có chỗ'), new Promise((r) => setTimeout(() => r('kẹt'), 500))])).toBe('có chỗ')
})
