import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { UndoToast } from '../src/shell/UndoToast.tsx'

test('có chữ và Hoàn tác; Hoàn tác gọi onUndo rồi onDone', async () => {
  const undo = vi.fn(), done = vi.fn()
  render(<UndoToast text="Đã lưu trữ Bin" onUndo={undo} onDone={done} />)
  expect(screen.getByRole('status').textContent).toContain('Đã lưu trữ Bin')
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  expect(undo).toHaveBeenCalledOnce(); expect(done).toHaveBeenCalledOnce()
})

test('tự ẩn sau thời gian đặt', () => {
  vi.useFakeTimers()
  const done = vi.fn()
  render(<UndoToast text="Đã lưu trữ Bin" onUndo={() => {}} onDone={done} ms={8000} />)
  act(() => { vi.advanceTimersByTime(7999) }); expect(done).not.toHaveBeenCalled()
  act(() => { vi.advanceTimersByTime(1) }); expect(done).toHaveBeenCalledOnce()
  vi.useRealTimers()
})

test('không có onUndo thì không có nút Hoàn tác', () => {
  render(<UndoToast text="Không lưu trữ được" onDone={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
})
