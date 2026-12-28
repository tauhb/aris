import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { ChatLinks } from '../src/settings/ChatLinks.tsx'
import { NotificationSettings } from '../src/settings/Notifications.tsx'
import { fakeRpc } from './fake-rpc.ts'

const tg = { channelId: 'c1', kind: 'telegram' as const, channelName: 'Bot Aris', botHandle: '@aris_bot', linked: false, linkedAt: null, byCode: true }
const lark = { channelId: 'c2', kind: 'lark' as const, channelName: 'Lark công ty', botHandle: null, linked: false, linkedAt: null, byCode: false }

function wrap(f: ReturnType<typeof fakeRpc>, ui = <ChatLinks />) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('Kênh chat của bạn', () => {
  it('không có kênh nào', async () => {
    wrap(fakeRpc())
    expect(await screen.findByText('Công ty chưa bật kênh chat nào cho nhân viên.')).toBeTruthy()
    expect(screen.getByText('Kênh chat của bạn')).toBeTruthy()
  })

  it('Lấy mã hiện mã, hướng dẫn và đồng hồ; Lark chỉ có hướng dẫn', async () => {
    const f = wrap(fakeRpc({ chatLinks: [tg, lark], chatLinkIssue: { code: '482913', expiresAt: new Date(Date.now() + 600_000).toISOString() } }))
    expect(await screen.findByText('Nhắn bot một lần, Aris nhận ra bạn qua email công ty.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Lấy mã' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Lấy mã' }))
    expect(await screen.findByText('482913')).toBeTruthy()
    expect(f.calls).toContainEqual(['notifications.chatLinks.issue', { channelId: 'c1' }])
    expect(screen.getByText('Nhắn mã này cho bot @aris_bot trong 10 phút.')).toBeTruthy()
    expect(screen.getByText(/^(09:5\d|10:00)$/)).toBeTruthy()
  })

  it('hết giờ thì ẩn mã và hiện lại Lấy mã', async () => {
    const f = wrap(fakeRpc({ chatLinks: [tg] }))
    await screen.findByText('Telegram')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.click(screen.getByRole('button', { name: 'Lấy mã' }))
    expect(await screen.findByText('123456')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(601_000) })
    expect(screen.queryByText('123456')).toBeNull()
    expect(screen.getByRole('button', { name: 'Lấy mã' })).toBeTruthy()
    expect(f.calls.filter((c) => c[0] === 'notifications.chatLinks.list').length).toBeGreaterThan(1)
  })

  it('Đã nối: Gỡ hỏi xác nhận rồi gọi unlink', async () => {
    const f = wrap(fakeRpc({ chatLinks: [{ ...tg, linked: true, linkedAt: '2026-11-29T01:00:00.000Z' }] }))
    expect(await screen.findByText('Đã nối')).toBeTruthy()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ' }))
    expect(confirm).toHaveBeenCalledWith('Gỡ nối kênh này?')
    await waitFor(() => expect(f.calls).toContainEqual(['notifications.chatLinks.unlink', { channelId: 'c1' }]))
    expect(await screen.findByRole('button', { name: 'Lấy mã' })).toBeTruthy()
  })

  it('không gỡ khi từ chối xác nhận', async () => {
    const f = wrap(fakeRpc({ chatLinks: [{ ...tg, linked: true, linkedAt: 'x' }] }))
    await screen.findByText('Đã nối')
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ' }))
    expect(f.calls.some((c) => c[0] === 'notifications.chatLinks.unlink')).toBe(false)
  })

  it('bảng thông báo có cột Kênh chat và khối kênh chat', async () => {
    wrap(fakeRpc({ chatLinks: [tg] }), <NotificationSettings />)
    expect(await screen.findByText('Kênh chat')).toBeTruthy()
    expect(await screen.findByText('Kênh chat của bạn')).toBeTruthy()
  })
})
