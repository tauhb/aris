import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SessionDivider } from '../src/shell/SessionDivider.tsx'

describe('vạch chia phiên', () => {
  it('lý do và ghi chú mở ra', () => {
    render(<SessionDivider botName="Minh" at={new Date(2026, 10, 28, 9, 12)} card={{ kind: 'session_divider', reason: 'idle', segment: 2, startedAt: new Date(2026, 10, 28, 9, 12).toISOString(), handoff: ['Đã gửi báo giá cho anh Tùng'], handoffSource: 'helper' }} />)
    expect(screen.getByText(/nghỉ hơn 6 giờ/)).toBeTruthy()
    expect(screen.getByRole('separator', { name: 'Phiên mới' }).textContent).toContain('Phiên mới · 28/11 09:12 ·')
    fireEvent.click(screen.getByRole('button', { name: /Xem ghi chú bàn giao/ }))
    expect(screen.getByText('Ghi chú bàn giao')).toBeTruthy()
    expect(screen.getByText('Đã gửi báo giá cho anh Tùng')).toBeTruthy()
    expect(screen.getByText('Minh viết khi mở phiên này')).toBeTruthy()
  })
  it('không có ghi chú: không có liên kết', () => {
    render(<SessionDivider botName="Minh" at={new Date()} card={{ kind: 'session_divider', reason: 'route', segment: 3, startedAt: new Date().toISOString() }} />)
    expect(screen.queryByRole('button', { name: /ghi chú bàn giao/ })).toBeNull()
    expect(screen.getByText(/đổi model/)).toBeTruthy()
  })
})
