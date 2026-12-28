import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Channels } from '../src/settings/Channels.tsx'
import { ChannelDetail } from '../src/settings/channels/ChannelDetail.tsx'
import { ConnectOAuth } from '../src/settings/channels/ConnectOAuth.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const wrap = (rpc: unknown, ui: ReactElement) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>
const botsRpc = { list: vi.fn(async () => [{ ...TIN, spaceId: 's1', engine: 'dsh', canManage: true }]) }
const PAGES = [
  { pageId: '1001', name: 'An Phát Shop', connected: false, instagram: { id: '17841400000000001', username: 'anphat.shop', connected: false } },
  { pageId: '1002', name: 'An Phát Outlet', connected: false, instagram: null },
  { pageId: '1003', name: 'Kho Bình Dương', connected: true, instagram: null },
]
const post = (data: unknown, origin = window.location.origin) => act(() => { window.dispatchEvent(new MessageEvent('message', { origin, data })) })
/** Cửa sổ giả: mở about:blank ngay trong lượt bấm, chọn bot xong mới gán địa chỉ. */
const fakeWin = () => ({ closed: false, close: vi.fn(), location: { href: '' } })
const startUrl = (w: { location: { href: string } }) => w.location.href.replace(/&bc=[A-Za-z0-9_-]{16,64}$/, '')

test('menu Nối kênh đủ 10 mục theo bản vẽ; app chưa cấu hình thì mục xám "Chưa cấu hình"', async () => {
  const rpc = { channels: { list: vi.fn(async () => ({ mine: [], staffed: [] })), providers: vi.fn(async () => ({ meta: true, zalo: false })) }, bots: botsRpc }
  render(wrap(rpc, <Channels />))
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  await waitFor(() => expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Telegram', 'Zalo cá nhân', 'Zalo Bot', 'SSlack', 'LLark', 'Messenger', 'Instagram', 'Zalo OAChưa cấu hình', 'Website', '@Email']))
  const oa = screen.getByRole('menuitem', { name: /Zalo OA/ })
  expect(oa.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(oa)
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('Nối Messenger: một nút "Nối bằng Facebook" mở cửa sổ đăng nhập; quay về thì danh sách Page, Instagram dưới Page, Page đã nối xám; nối đúng mục đã tích', async () => {
  const w = fakeWin()
  const open = vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window)
  const oauthConnect = vi.fn(async () => ({ channelIds: ['c-ms', 'c-ig'], failed: [] }))
  const onDone = vi.fn()
  render(wrap({ channels: { oauthPages: vi.fn(async () => PAGES), oauthConnect }, bots: botsRpc }, <ConnectOAuth kind="messenger" onClose={() => {}} onDone={onDone} />))
  const dlg = screen.getByRole('dialog', { name: 'Nối Messenger' })
  expect(within(dlg).queryByRole('textbox')).toBeNull()
  fireEvent.click(within(dlg).getByRole('button', { name: 'Nối bằng Facebook' }))
  // Cửa sổ mở đồng bộ trong lượt bấm (trước khi chọn bot).
  expect(open).toHaveBeenCalledWith('about:blank', 'aris-oauth', 'popup,width=600,height=720')
  await waitFor(() => expect(startUrl(w)).toBe('/api/channels/oauth/meta/start?botId=b1'))
  // Tin từ origin khác: bỏ qua.
  post({ type: 'aris-channel-oauth', provider: 'meta', result: { status: 'pages', oauthId: 'oa-1' } }, 'https://evil.example')
  expect(screen.queryByRole('checkbox')).toBeNull()
  post({ type: 'aris-channel-oauth', provider: 'meta', result: { status: 'pages', oauthId: 'oa-1' } })
  const shop = await screen.findByRole('checkbox', { name: 'An Phát Shop' })
  const ig = screen.getByRole('checkbox', { name: '@anphat.shop · Instagram' })
  const kho = screen.getByRole('checkbox', { name: /Kho Bình Dương/ })
  expect((kho as HTMLInputElement).disabled).toBe(true); expect((kho as HTMLInputElement).checked).toBe(true); expect(within(kho.closest('label')!).getByText('Đã nối')).toBeTruthy()
  const go = screen.getByRole('button', { name: 'Nối các kênh đã chọn' })
  expect((go as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(shop); fireEvent.click(ig)
  fireEvent.click(go)
  await waitFor(() => expect(oauthConnect).toHaveBeenCalledWith({ oauthId: 'oa-1', pages: ['1001'], instagram: ['17841400000000001'] }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('c-ms'))
})

test('huỷ đăng nhập: quay về hộp nối, không báo lỗi; lỗi: hiện nguyên câu; lỗi nối một phần: hiện câu của mục lỗi', async () => {
  vi.spyOn(window, 'open').mockReturnValue(fakeWin() as unknown as Window)
  const oauthConnect = vi.fn(async () => ({ channelIds: [], failed: [{ ref: '1001', message: 'Page này đã nối với aris ở nơi khác.' }] }))
  render(wrap({ channels: { oauthPages: vi.fn(async () => PAGES), oauthConnect }, bots: botsRpc }, <ConnectOAuth kind="instagram" onClose={() => {}} onDone={() => {}} />))
  expect(screen.getByRole('dialog', { name: 'Nối Instagram' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Facebook' }))
  post({ type: 'aris-channel-oauth', provider: 'meta', result: { status: 'cancelled' } })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Nối bằng Facebook' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Facebook' }))
  post({ type: 'aris-channel-oauth', provider: 'meta', result: { status: 'error', message: 'Tài khoản này không quản trị Page nào' } })
  expect((await screen.findByRole('alert')).textContent).toBe('Tài khoản này không quản trị Page nào')
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Facebook' }))
  post({ type: 'aris-channel-oauth', provider: 'meta', result: { status: 'pages', oauthId: 'oa-2' } })
  fireEvent.click(await screen.findByRole('checkbox', { name: 'An Phát Shop' }))
  fireEvent.click(screen.getByRole('button', { name: 'Nối các kênh đã chọn' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Page này đã nối với aris ở nơi khác.')
})

test('cửa sổ bị chặn: câu hướng dẫn; Nối Zalo OA: cấp quyền xong hiện tên OA và "Đã nối", đóng thì mở kênh', async () => {
  const w = fakeWin()
  const open = vi.spyOn(window, 'open').mockReturnValueOnce(null).mockReturnValue(w as unknown as Window)
  const onDone = vi.fn()
  render(wrap({ channels: {}, bots: botsRpc }, <ConnectOAuth kind="zalo_oa" onClose={() => {}} onDone={onDone} />))
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Zalo' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Trình duyệt chặn cửa sổ đăng nhập. Cho phép cửa sổ bật lên rồi bấm lại.')
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Zalo' }))
  expect(open).toHaveBeenLastCalledWith('about:blank', 'aris-oauth', 'popup,width=600,height=720')
  await waitFor(() => expect(startUrl(w)).toBe('/api/channels/oauth/zalo/start?botId=b1'))
  post({ type: 'aris-channel-oauth', provider: 'zalo', result: { status: 'connected', channelId: 'c-oa', name: 'An Phát CSKH' } })
  expect(await screen.findByText('An Phát CSKH')).toBeTruthy(); expect(screen.getByText('Đã nối')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đóng' }))
  expect(onDone).toHaveBeenCalledWith('c-oa')
})

test('chi tiết Zalo OA: nhãn "Zalo OA", dòng "Mã Zalo hết hạn sau 6 ngày" có dấu cảnh báo và nút "Nối lại" mở hộp nối lại', async () => {
  const D = { id: 'c-oa', kind: 'zalo_oa' as const, name: 'An Phát CSKH', externalRef: '4300000001', externalLabel: null, audience: 'guest' as const, status: 'connected' as const, defaultBot: TIN, role: 'owner' as const,
    autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: [], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000, owner: { id: 'lan', name: 'Lan' }, staff: [], blockedCount: 0,
    bots: [TIN], canEdit: true, links: [], refreshExpiresAt: new Date(Date.now() + 5.5 * 86_400_000) }
  const w = fakeWin()
  vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window)
  render(wrap({ channels: { get: vi.fn(async () => D) }, me: { get: vi.fn(async () => ({ role: 'owner' })) }, bots: botsRpc }, <ChannelDetail channelId="c-oa" onBack={() => {}} />))
  expect(await screen.findByText('Mã Zalo hết hạn sau 6 ngày')).toBeTruthy()
  expect(screen.getByText('Zalo OA')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Nối lại' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Nối lại' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Nối Zalo OA' })).getByRole('button', { name: 'Nối bằng Zalo' }))
  await waitFor(() => expect(startUrl(w)).toBe('/api/channels/oauth/zalo/start?channelId=c-oa'))
})

test('review cuối M7: kết quả qua BroadcastChannel (opener bị cắt): kênh tên gắn với lượt, chỉ nhận đúng origin aris, cùng dạng dữ liệu; không xử lý hai lần', async () => {
  const chans: Array<{ name: string; onmessage: ((e: MessageEvent) => void) | null; close: () => void; closed: boolean }> = []
  vi.stubGlobal('BroadcastChannel', class { name: string; onmessage: ((e: MessageEvent) => void) | null = null; closed = false
    constructor(n: string) { this.name = n; chans.push(this) } close() { this.closed = true } postMessage() {} })
  const w = fakeWin()
  vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window)
  const oauthPages = vi.fn(async () => PAGES)
  render(wrap({ channels: { oauthPages, oauthConnect: vi.fn() }, bots: botsRpc }, <ConnectOAuth kind="messenger" onClose={() => {}} onDone={() => {}} />))
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Facebook' }))
  await waitFor(() => expect(w.location.href).toMatch(/&bc=[A-Za-z0-9_-]{16,64}$/))
  const nonce = /&bc=([A-Za-z0-9_-]+)$/.exec(w.location.href)![1]
  expect(chans).toHaveLength(1); expect(chans[0]!.name).toBe(`aris-channel-oauth:${nonce}`)
  const data = { type: 'aris-channel-oauth', provider: 'meta', result: { status: 'pages', oauthId: 'oa-bc' } }
  act(() => { chans[0]!.onmessage!(new MessageEvent('message', { origin: 'https://evil.example', data })) })
  expect(screen.queryByRole('checkbox')).toBeNull()
  act(() => { chans[0]!.onmessage!(new MessageEvent('message', { origin: window.location.origin, data })) })
  expect(await screen.findByRole('checkbox', { name: 'An Phát Shop' })).toBeTruthy()
  expect(chans[0]!.closed).toBe(true)
  // postMessage tới sau (cùng kết quả) không xử lý lại.
  post({ ...data, result: { status: 'pages', oauthId: 'oa-khac' } })
  await waitFor(() => expect(oauthPages).toHaveBeenCalledTimes(1))
  expect(oauthPages).toHaveBeenCalledWith({ oauthId: 'oa-bc' })
  vi.unstubAllGlobals()
})

test('review cuối M7: không có bot dùng được: đóng cửa sổ vừa mở, báo câu cần bot', async () => {
  const w = fakeWin()
  vi.spyOn(window, 'open').mockReturnValue(w as unknown as Window)
  render(wrap({ channels: {}, bots: { list: vi.fn(async () => []) } }, <ConnectOAuth kind="zalo_oa" onClose={() => {}} onDone={() => {}} />))
  fireEvent.click(screen.getByRole('button', { name: 'Nối bằng Zalo' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Cần một bot của bạn để trả lời khách')
  expect(w.close).toHaveBeenCalled()
  expect(w.location.href).toBe('')
})

test('review cuối M1: đầu trang chi tiết: tên, nhãn loại và trạng thái nằm trong khối tiêu đề (điện thoại: hai dòng); kênh không nhãn thì không has-kind', async () => {
  const base = { externalRef: 'x', externalLabel: null, audience: 'guest' as const, status: 'connected' as const, defaultBot: TIN, role: 'owner' as const,
    autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: [], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000, owner: { id: 'lan', name: 'Lan' }, staff: [], blockedCount: 0,
    bots: [TIN], canEdit: true, links: [], refreshExpiresAt: null }
  render(wrap({ channels: { get: vi.fn(async () => ({ ...base, id: 'c-oa', kind: 'zalo_oa' as const, name: 'An Phát Chăm Sóc Khách Hàng Toàn Quốc' })) }, me: { get: vi.fn(async () => ({ role: 'owner' })) }, bots: botsRpc }, <ChannelDetail channelId="c-oa" onBack={() => {}} />))
  const h = await screen.findByRole('heading', { name: 'An Phát Chăm Sóc Khách Hàng Toàn Quốc' })
  const title = h.closest('.ch-title')!
  expect(title.classList.contains('has-kind')).toBe(true)
  expect(title.querySelector('.ch-meta')!.textContent).toBe('Zalo OAĐã nối')
  cleanup()
  render(wrap({ channels: { get: vi.fn(async () => ({ ...base, id: 'c-ms', kind: 'messenger' as const, name: 'An Phát Shop' })) }, me: { get: vi.fn(async () => ({ role: 'owner' })) }, bots: botsRpc }, <ChannelDetail channelId="c-ms" onBack={() => {}} />))
  expect((await screen.findByRole('heading', { name: 'An Phát Shop' })).closest('.ch-title')!.classList.contains('has-kind')).toBe(false)
})
