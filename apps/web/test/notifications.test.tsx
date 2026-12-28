import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { NotificationDrawer } from '../src/notifications/NotificationDrawer.tsx'
import { CriticalBanner } from '../src/notifications/CriticalBanner.tsx'
import { badgeText } from '../src/notifications/useNotifications.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { ADMIN_DATA } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'

function wrap(f: ReturnType<typeof fakeRpc>, ui: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const N = (o: Partial<ReturnType<typeof fakeRpc>['data']['notifications'][number]>) => ({ id: 'n', type: 'budget.warning', severity: 'warning' as const, title: 'T', body: 'B', link: null, actions: [], createdAt: new Date().toISOString(), read: false, resolved: false, ...o })

describe('ngăn thông báo', () => {
  it('chấm số tối đa 9+', () => { expect(badgeText(3)).toBe('3'); expect(badgeText(12)).toBe('9+') })
  it('liệt kê, đánh dấu đã đọc hết, dòng đã xử lý có nhãn', async () => {
    const f = wrap(fakeRpc({ notifications: [
      N({ id: 'a', severity: 'critical', type: 'budget.exceeded', title: 'Phòng Kinh doanh đã chạm trần tháng 11', actions: [{ id: 'raise', label: 'Nâng trần', link: '/admin/budget' }] }),
      N({ id: 'b', title: 'Công ty đã chạm trần tháng 10', read: true, resolved: true }),
    ] }), <NotificationDrawer open onClose={() => {}} onSettings={() => {}} />)
    expect(await screen.findByText('Phòng Kinh doanh đã chạm trần tháng 11')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Nâng trần' }).getAttribute('href')).toBe('/admin/budget')
    expect(screen.getByText('Đã xử lý')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Đánh dấu đã đọc hết' }))
    await waitFor(() => expect(f.calls).toContainEqual(['notifications.markRead', { all: true }]))
  })
  it('bánh răng mở cài đặt thông báo', async () => {
    const seen: string[] = []
    wrap(fakeRpc({ notifications: [] }), <NotificationDrawer open onClose={() => {}} onSettings={(s) => seen.push(s)} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt thông báo' }))
    expect(seen).toEqual(['notifications'])
  })
  it('nút Đóng và phím Escape đóng ngăn', async () => {
    let closed = 0
    wrap(fakeRpc({ notifications: [] }), <NotificationDrawer open onClose={() => { closed++ }} onSettings={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }))
    expect(closed).toBe(1)
    fireEvent.keyDown(screen.getByRole('region', { name: 'Thông báo' }), { key: 'Escape' })
    expect(closed).toBe(2)
  })
  it('trống thì có câu trống', async () => {
    wrap(fakeRpc({ notifications: [] }), <NotificationDrawer open onClose={() => {}} onSettings={() => {}} />)
    expect(await screen.findByText('Chưa có thông báo nào')).toBeTruthy()
  })
})

describe('dải cảnh báo', () => {
  it('hiện thông báo nghiêm trọng mới nhất, đếm thêm, ẩn trong phiên', async () => {
    sessionStorage.clear()
    wrap(fakeRpc({ notifications: [
      N({ id: 'c1', severity: 'critical', type: 'budget.exceeded', title: 'Công ty đã chạm trần chi tiêu tháng 11', actions: [{ id: 'raise', label: 'Nâng trần', link: '/admin/budget' }] }),
      N({ id: 'c2', severity: 'critical', type: 'budget.exceeded', title: 'Phòng A đã chạm trần' }),
    ] }), <CriticalBanner />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Công ty đã chạm trần chi tiêu tháng 11')).toBeTruthy()
    expect(screen.getByText('+1 cảnh báo khác')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn trong phiên này' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(sessionStorage.getItem('aris.banner.hidden')).toContain('c1')
  })
})

describe('khung', () => {
  it('dải cảnh báo hiện ở màn Quản trị và chỉ có một vòng watch', async () => {
    sessionStorage.clear()
    const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA, notifications: [N({ id: 'c1', severity: 'critical', type: 'budget.exceeded', title: 'Công ty đã chạm trần' })] })
    let watches = 0
    f.rpc.notifications.watch = () => { watches++; return new Promise<{ changed: boolean }>(() => {}) }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={null} admin="overview" /></RpcContext.Provider></QueryClientProvider>)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(container.querySelector('.adm-main > .nt-banner')).toBeTruthy()
    expect(screen.getByText('Công ty đã chạm trần')).toBeTruthy()
    expect(watches).toBe(1)
  })
  it('thẻ vừa xử lý ở nơi khác (duyệt trong chat, tab khác): huy hiệu Chờ bạn đếm lại ngay, không đợi vòng 60 giây', async () => {
    const f = fakeRpc({})
    let fire = (_: { changed: boolean }) => {}, counts = 0
    const count = f.rpc.waiting.count
    f.rpc.waiting.count = () => { counts++; return count() }
    f.rpc.notifications.watch = () => new Promise<{ changed: boolean }>((r) => { fire = r })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
    await waitFor(() => expect(counts).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 100))
    const before = counts
    fire({ changed: true })
    await waitFor(() => expect(counts).toBeGreaterThan(before))
  })
  it('màn chat: dải nằm đầu .work', async () => {
    sessionStorage.clear()
    const f = fakeRpc({ notifications: [N({ id: 'c1', severity: 'critical', type: 'budget.exceeded', title: 'Công ty đã chạm trần' })] })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
    await screen.findByRole('alert')
    expect(container.querySelector('.work > .nt-banner')).toBeTruthy()
  })
  it('dải là con trực tiếp của .ib-main (Khách) và .pg-main (trang riêng)', async () => {
    sessionStorage.clear()
    const mk = () => fakeRpc({ notifications: [N({ id: 'c1', severity: 'critical', type: 'budget.exceeded', title: 'Công ty đã chạm trần' })] })
    const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const a = render(<QueryClientProvider client={qc()}><RpcContext.Provider value={mk().rpc}><Shell botId={null} inbox={{ threadId: null }} /></RpcContext.Provider></QueryClientProvider>)
    await screen.findByRole('alert')
    expect(a.container.querySelector('.ib-main > .nt-banner')).toBeTruthy()
    a.unmount()
    const b = render(<QueryClientProvider client={qc()}><RpcContext.Provider value={mk().rpc}><Shell botId={null} page={{ kind: 'routines', id: null }} /></RpcContext.Provider></QueryClientProvider>)
    await screen.findByRole('alert')
    expect(b.container.querySelector('.pg-main > .nt-banner')).toBeTruthy()
  })
})
