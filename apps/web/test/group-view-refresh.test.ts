// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ProductEventT } from '@aris/contracts'
import { sidebarRefresher } from '../src/shell/GroupView.tsx'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const ev = (type: string) => ({ type }) as unknown as ProductEventT

test('nhiều sự kiện trong 2 giây chỉ làm mới danh sách nhóm một lần, ở cuối khoảng', () => {
  const invalidate = vi.fn()
  const r = sidebarRefresher(invalidate, 2000)
  r.onEvent(ev('run.started'))
  r.onEvent(ev('thread.message.created'))
  r.onEvent(ev('thread.message.updated'))
  expect(invalidate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1999)
  expect(invalidate).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(invalidate).toHaveBeenCalledTimes(1)
  // Sự kiện sau đó mở khoảng mới.
  r.onEvent(ev('run.completed'))
  vi.advanceTimersByTime(2000)
  expect(invalidate).toHaveBeenCalledTimes(2)
})

test('chỉ sự kiện đổi dòng nhóm ở sidebar mới làm mới: lượt bắt đầu, kết thúc, tin mới, tin sửa', () => {
  const invalidate = vi.fn()
  const r = sidebarRefresher(invalidate, 2000)
  for (const t of ['run.delta', 'run.tool', 'message.reactions', 'run.usage']) r.onEvent(ev(t))
  vi.advanceTimersByTime(5000)
  expect(invalidate).not.toHaveBeenCalled()
  for (const t of ['run.started', 'run.completed', 'run.cancelled', 'run.failed', 'thread.message.created', 'thread.message.updated']) {
    r.onEvent(ev(t))
    vi.advanceTimersByTime(2000)
  }
  expect(invalidate).toHaveBeenCalledTimes(6)
})

test('cancel bỏ lần làm mới đang chờ (đổi nhóm, rời trang)', () => {
  const invalidate = vi.fn()
  const r = sidebarRefresher(invalidate, 2000)
  r.onEvent(ev('run.started'))
  r.cancel()
  vi.advanceTimersByTime(5000)
  expect(invalidate).not.toHaveBeenCalled()
})
