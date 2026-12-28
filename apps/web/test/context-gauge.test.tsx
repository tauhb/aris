import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ContextGauge, GaugeNotice } from '../src/shell/ContextGauge.tsx'

const g = (used: number, level: 'ok' | 'warn' | 'full') => ({ usedTokens: used, window: 131_072, sessionStartedAt: '2026-11-28T02:12:00.000Z', level })

describe('đồng hồ ngữ cảnh', () => {
  it('nhãn theo phần trăm, mở hộp, bấm Phiên mới', () => {
    const onNew = vi.fn()
    render(<ContextGauge gauge={g(83_900, 'warn')} sessionStartedAt="2026-11-28T02:12:00.000Z" onNewSession={onNew} busy={false} />)
    const btn = screen.getByRole('button', { name: 'Ngữ cảnh phiên: đã dùng 64%' })
    fireEvent.click(btn)
    expect(screen.getByText(/Đã dùng 83\.900 \/ 131\.072 token ngữ cảnh · phiên bắt đầu/)).toBeTruthy()
    expect(screen.getByText('Tin sau sẽ tự sang phiên mới.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Phiên mới' }))
    expect(onNew).toHaveBeenCalled()
  })
  it('mức đầy có ", gần đầy" và dòng báo', () => {
    render(<><ContextGauge gauge={g(115_000, 'full')} sessionStartedAt="2026-11-28T02:12:00.000Z" onNewSession={() => {}} busy={false} /><GaugeNotice gauge={g(115_000, 'full')} /></>)
    expect(screen.getByRole('button', { name: 'Ngữ cảnh phiên: đã dùng 88%, gần đầy' })).toBeTruthy()
    expect(screen.getByText('Ngữ cảnh phiên đã dùng 88%. Tin sau sẽ tự sang phiên mới, kèm ghi chú bàn giao.')).toBeTruthy()
  })
  it('chưa có lượt: không có %, hộp ghi chưa có lượt', () => {
    render(<ContextGauge gauge={null} sessionStartedAt="2026-11-28T02:12:00.000Z" onNewSession={() => {}} busy={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ngữ cảnh phiên' }))
    expect(screen.getByText('Phiên này chưa có lượt nào.')).toBeTruthy()
  })
  it('mức ok không có dòng báo', () => {
    const { container } = render(<GaugeNotice gauge={g(10_000, 'ok')} />)
    expect(container.textContent).toBe('')
  })
})
