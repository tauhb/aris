import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { NotificationSettings } from '../src/settings/Notifications.tsx'
import { NotificationsAdmin } from '../src/admin/NotificationsAdmin.tsx'
import { fakeRpc } from './fake-rpc.ts'

const push = vi.hoisted(() => ({ state: 'off', enabled: [] as string[], disabled: 0 }))
vi.mock('../src/lib/push.ts', () => ({
  pushState: async (key: string | null) => (key ? push.state : 'unconfigured'),
  enablePush: async (_rpc: unknown, key: string) => { push.enabled.push(key); return (push.state = 'on') },
  disablePush: async () => { push.disabled++; push.state = 'off' },
}))
afterEach(() => { push.state = 'off'; push.enabled = []; push.disabled = 0 })

function wrap(f: ReturnType<typeof fakeRpc>, ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}

describe('Cài đặt → Thông báo', () => {
  it('công tắc cá nhân của trợ lý chủ động gọi today.prefs.set', async () => {
    const f = wrap(fakeRpc(), <NotificationSettings />)
    const sw = await screen.findByRole('switch', { name: 'Nhận đề xuất và báo cáo' })
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(sw)
    await waitFor(() => expect(f.calls).toContainEqual(['today.prefs.set', { enabled: false }]))
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
  })

  it('ô bắt buộc bị khoá có chữ Luôn bật; đổi ô thường gọi setPref; ô đã đổi có nhãn', async () => {
    const f = wrap(fakeRpc(), <NotificationSettings />)
    const locked = await screen.findByRole('switch', { name: 'Đã chạm trần chi tiêu, Trong app' })
    expect(locked.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Luôn bật')).toBeTruthy()
    expect(screen.getByText('Anh đã đổi')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Sắp chạm trần chi tiêu, Email' }))
    await waitFor(() => expect(f.calls).toContainEqual(['notifications.setPref', { type: 'budget.warning', channel: 'email', enabled: true }]))
    fireEvent.click(locked)
    expect(f.calls.filter((c) => c[0] === 'notifications.setPref')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Về mặc định của công ty' }))
    await waitFor(() => expect(f.calls).toContainEqual(['notifications.resetPrefs', {}]))
  })
})

describe('Cài đặt → Thông báo trên thiết bị này', () => {
  const device = () => screen.findByRole('switch', { name: 'Thông báo trên thiết bị này' })

  it('chỉ xin quyền khi bấm; bật rồi tắt', async () => {
    wrap(fakeRpc({ pushKey: 'KEY' }), <NotificationSettings />)
    const sw = await device()
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
    expect(push.enabled).toEqual([])
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'))
    expect(push.enabled).toEqual(['KEY'])
    fireEvent.click(sw)
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'))
    expect(push.disabled).toBe(1)
  })

  it('công tắc thiết bị nằm trước bảng; chưa bật thì nói rõ cột Đẩy chưa có tác dụng ở máy này', async () => {
    wrap(fakeRpc({ pushKey: 'KEY' }), <NotificationSettings />)
    const sw = await device(), table = await screen.findByRole('table')
    expect(sw.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await screen.findByText(/Cột Đẩy bên dưới chỉ có tác dụng trên thiết bị đã bật/)
    await waitFor(() => expect(sw.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(sw)
    await waitFor(() => expect(screen.queryByText(/Cột Đẩy bên dưới/)).toBeNull())
  })

  it.each([
    ['blocked', /Trình duyệt đang chặn thông báo/],
    ['needs-install', /Thêm vào MH chính/],
    ['unsupported', /Trình duyệt này không nhận được thông báo đẩy/],
  ])('trạng thái %s: công tắc khoá, có hướng dẫn', async (state, text) => {
    push.state = state
    wrap(fakeRpc({ pushKey: 'KEY' }), <NotificationSettings />)
    expect(await screen.findByText(text)).toBeTruthy()
    const sw = await device()
    expect(sw.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(sw)
    expect(push.enabled).toEqual([])
  })

  it('máy chủ chưa cấu hình', async () => {
    wrap(fakeRpc(), <NotificationSettings />)
    expect(await screen.findByText(/Máy chủ chưa cấu hình thông báo đẩy/)).toBeTruthy()
    expect((await device()).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('Quản trị → Thông báo', () => {
  it('máy chủ email, giờ tóm tắt, mặc định công ty', async () => {
    const f = wrap(fakeRpc(), <NotificationsAdmin />)
    expect(await screen.findByText('Đã cấu hình')).toBeTruthy()
    expect(screen.getByText(/2 thư lỗi trong 7 ngày/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Giờ gửi email tóm tắt'), { target: { value: '17' } })
    await waitFor(() => expect(f.calls).toContainEqual(['admin.notifications.setDigestHour', { hour: 17 }]))
    fireEvent.click(screen.getByRole('switch', { name: 'Sắp chạm trần chi tiêu, Email' }))
    await waitFor(() => expect(f.calls).toContainEqual(['admin.notifications.setPref', { type: 'budget.warning', channel: 'email', enabled: false }]))
  })
})

describe('Quản trị → Thông báo đang tải', () => {
  it('ghi Đang tải…', () => {
    wrap(fakeRpc(), <NotificationsAdmin />)
    expect(screen.getByText('Đang tải…')).toBeTruthy()
  })
})
