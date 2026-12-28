import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TopBar } from '../src/shell/TopBar.tsx'

const base = { bot: { name: 'Minh', mascot: 'a' }, spaceName: 'S', onBack: () => {} }
describe('nút Phiên mới ở thanh đầu', () => {
  it('bấm được khi rảnh, khoá khi bot đang chạy, ẩn khi không phải chat riêng', () => {
    const fn = vi.fn()
    const { rerender } = render(<TopBar {...base} onNewSession={fn} />)
    fireEvent.click(screen.getByRole('button', { name: 'Phiên mới' }))
    expect(fn).toHaveBeenCalledTimes(1)
    rerender(<TopBar {...base} onNewSession={fn} newSessionBusy />)
    expect((screen.getByRole('button', { name: 'Phiên mới' }) as HTMLButtonElement).disabled).toBe(true)
    rerender(<TopBar {...base} />)
    expect(screen.queryByRole('button', { name: 'Phiên mới' })).toBeNull()
  })
})
