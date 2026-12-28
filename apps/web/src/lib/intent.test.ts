import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { requestIntent, useIntent } from './intent.ts'

test('ý định không draft (⌘K) chạy một lần', () => {
  const run = vi.fn()
  renderHook(() => useIntent('new-skill', run, true))
  requestIntent({ kind: 'new-skill' })
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0]).toEqual({ kind: 'new-skill' })
})

test('nhận draft của lịch việc, chờ ready rồi mới chạy', () => {
  const run = vi.fn()
  const { rerender } = renderHook(({ ready }) => useIntent('new-routine', run, ready), { initialProps: { ready: false } })
  requestIntent({ kind: 'new-routine', draft: { botId: 'b1', name: 'Tên', instruction: 'Làm việc' } })
  expect(run).not.toHaveBeenCalled()
  rerender({ ready: true })
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0]![0].draft).toEqual({ botId: 'b1', name: 'Tên', instruction: 'Làm việc' })
  rerender({ ready: true })
  expect(run).toHaveBeenCalledTimes(1)
})

test('ý định khác loại thì không chạy', () => {
  const run = vi.fn()
  renderHook(() => useIntent('new-routine', run, true))
  requestIntent({ kind: 'new-skill', draft: { name: 'a', description: 'b', body: 'c', botId: 'b1' } })
  expect(run).not.toHaveBeenCalled()
  // dọn ý định treo
  const clear = vi.fn(); renderHook(() => useIntent('new-skill', clear, true)); expect(clear).toHaveBeenCalledTimes(1)
})
