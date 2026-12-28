import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ChannelDetailT } from '@aris/contracts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { WidgetBlocks } from '../src/settings/channels/WidgetBlocks.tsx'
import { ConnectWidget } from '../src/settings/channels/ConnectWidget.tsx'
import { Channels } from '../src/settings/Channels.tsx'

afterEach(cleanup)
const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const WIDGET = { title: 'Tư vấn An Phát', subtitle: 'Thường trả lời trong vài giây', greeting: 'Chào anh/chị, em là Lan.', accent: '#0f5fc2', position: 'right' as const,
  quickReplies: ['Giá máy AP-900?', 'Chính sách bảo hành', 'Đặt lịch lắp đặt'], contactForm: 'off' as const, contactFields: ['name', 'phone'] as Array<'name' | 'phone' | 'email'>, allowFiles: false, hideStaffName: false }
const CH = { id: 'c1', kind: 'web_widget', name: 'Website an-phat.vn', publicKey: 'k7QmX2key', allowedOrigins: ['https://an-phat.vn', 'https://*.an-phat.vn'], widget: WIDGET, channelsPublicUrl: 'https://kenh.aris.vn', canEdit: true } as unknown as ChannelDetailT
const wrap = (rpc: unknown, ui: React.ReactElement) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>
const rpcOf = (over: Record<string, unknown> = {}) => ({ channels: { updateWidget: vi.fn(async () => ({ ok: true })), rotateWidgetKey: vi.fn(async () => ({ publicKey: 'moiMoiKey1' })), connectWidget: vi.fn(async () => ({ channelId: 'c9', publicKey: 'k' })), ...over }, bots: { list: vi.fn(async () => [{ ...TIN, spaceId: 's1', engine: 'dsh', canManage: true }]) } })

test('báo dòng website sai và không cho lưu', () => {
  render(wrap(rpcOf(), <WidgetBlocks channel={CH} />))
  const box = screen.getByLabelText(/Website được nhúng/)
  fireEvent.change(box, { target: { value: 'http://an-phat.vn' } })
  expect(screen.getByText(/Dòng 1 chưa đúng/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(box, { target: { value: 'https://an-phat.vn\nhttp://localhost:3000' } })
  expect(screen.queryByText(/chưa đúng/)).toBeNull()
})

test('tối đa 4 câu gợi ý: đủ 4 thì nút Thêm câu ẩn', () => {
  const four = { ...CH, widget: { ...WIDGET, quickReplies: ['a', 'b', 'c', 'd'] } } as unknown as ChannelDetailT
  const { unmount } = render(wrap(rpcOf(), <WidgetBlocks channel={four} />))
  expect(screen.queryByRole('button', { name: 'Thêm câu' })).toBeNull()
  unmount()
  render(wrap(rpcOf(), <WidgetBlocks channel={CH} />))
  fireEvent.click(screen.getByRole('button', { name: 'Thêm câu' }))
  expect(screen.queryByRole('button', { name: 'Thêm câu' })).toBeNull()
})

test('Đổi khoá hỏi lại rồi gọi rotateWidgetKey, mã nhúng đổi sang khoá mới', async () => {
  const rpc = rpcOf()
  render(wrap(rpc, <WidgetBlocks channel={CH} />))
  expect(screen.getByText('<script src="https://kenh.aris.vn/w/k7QmX2key/loader.js" async></script>')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Đổi khoá' }))
  expect(rpc.channels.rotateWidgetKey).not.toHaveBeenCalled()
  const dlg = screen.getByRole('alertdialog')
  fireEvent.click(within(dlg).getByRole('button', { name: 'Đổi khoá' }))
  await waitFor(() => expect(rpc.channels.rotateWidgetKey).toHaveBeenCalledWith({ channelId: 'c1' }))
  await screen.findByText('<script src="https://kenh.aris.vn/w/moiMoiKey1/loader.js" async></script>')
})

test('Lưu gọi updateWidget với cấu hình và website đã sửa', async () => {
  const rpc = rpcOf()
  render(wrap(rpc, <WidgetBlocks channel={CH} />))
  fireEvent.change(screen.getByLabelText('Tiêu đề'), { target: { value: 'Hỗ trợ khách' } })
  fireEvent.change(screen.getByLabelText(/Website được nhúng/), { target: { value: 'https://an-phat.vn\n\nhttps://shop.an-phat.vn' } })
  fireEvent.click(screen.getByRole('button', { name: 'Bắt buộc trước khi chat' }))
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(rpc.channels.updateWidget).toHaveBeenCalledTimes(1))
  expect(rpc.channels.updateWidget).toHaveBeenCalledWith({ channelId: 'c1', widget: { ...WIDGET, ratings: true, title: 'Hỗ trợ khách', contactForm: 'required' }, origins: ['https://an-phat.vn', 'https://shop.an-phat.vn'] })
})

test('lỗi server hiện nguyên câu tiếng Việt', async () => {
  const rpc = rpcOf({ updateWidget: vi.fn(async () => { throw new Error('Website không hợp lệ.') }) })
  render(wrap(rpc, <WidgetBlocks channel={CH} />))
  fireEvent.change(screen.getByLabelText('Tiêu đề'), { target: { value: 'X' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Website không hợp lệ.')
})

test('xem trước: iframe ?preview=1 và gửi cấu hình đang sửa qua postMessage', async () => {
  render(wrap(rpcOf(), <WidgetBlocks channel={CH} />))
  const frame = screen.getByTitle('Xem trước khung chat') as HTMLIFrameElement
  expect(frame.getAttribute('src')).toBe('https://kenh.aris.vn/w/k7QmX2key/frame?preview=1')
  const post = vi.fn()
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage: post } })
  fireEvent.load(frame)
  fireEvent.change(screen.getByLabelText('Tiêu đề'), { target: { value: 'Mới' } })
  await waitFor(() => expect(post).toHaveBeenLastCalledWith({ type: 'aris:preview', config: expect.objectContaining({ title: 'Mới', quickReplies: WIDGET.quickReplies }) }, 'https://kenh.aris.vn'))
})

test('chưa có địa chỉ công khai của dịch vụ kênh: báo rõ, không có iframe', () => {
  render(wrap(rpcOf(), <WidgetBlocks channel={{ ...CH, channelsPublicUrl: null } as unknown as ChannelDetailT} />))
  expect(screen.getByText(/ARIS_CHANNELS_PUBLIC_URL/)).toBeTruthy()
  expect(screen.queryByTitle('Xem trước khung chat')).toBeNull()
})

test('Nối Website: tên, website; gọi connectWidget với bot đang chọn rồi mở kênh', async () => {
  const rpc = rpcOf(); const onDone = vi.fn()
  render(wrap(rpc, <ConnectWidget onClose={() => {}} onDone={onDone} />))
  await screen.findByRole('option', { name: 'Tín' })
  fireEvent.change(screen.getByLabelText('Tên kênh'), { target: { value: 'Website an-phat.vn' } })
  fireEvent.change(screen.getByLabelText(/Website được nhúng/), { target: { value: 'https://an-phat.vn' } })
  fireEvent.click(screen.getByRole('button', { name: 'Nối kênh' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('c9'))
  expect(rpc.channels.connectWidget).toHaveBeenCalledWith({ botId: 'b1', name: 'Website an-phat.vn', origins: ['https://an-phat.vn'] })
})

test('menu Nối kênh có mục Website', async () => {
  const rpc = { channels: { list: vi.fn(async () => ({ mine: [], staffed: [] })), providers: vi.fn(async () => ({ meta: true, zalo: true })), summary: vi.fn(async () => ({ off: false })) }, bots: { list: vi.fn(async () => []) } }
  render(wrap(rpc, <Channels />))
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toContain('Website')
})

test('hộp thư: khách từ widget có Tên, Điện thoại, Email (— khi trống), Đang xem, Kênh, Lần đầu và câu riêng tư', async () => {
  const { ThreadSide } = await import('../src/inbox/ThreadSide.tsx')
  const t = { id: 'tw', channelId: 'c1', channelKind: 'web_widget', channelName: 'Website an-phat.vn', kind: 'direct', title: 'Nguyễn Thu', state: 'bot', needsHuman: false, stranger: false, assignee: null, roomId: null,
    contact: { id: 'k1', name: 'Nguyễn Thu', firstSeenAt: new Date(), state: 'allowed', avatarFileId: null }, contactInfo: { name: 'Nguyễn Thu', phone: '0903 123 456' }, lastPage: 'https://an-phat.vn/may-loc/ap-900',
    bot: TIN, bots: [TIN], staff: [], messages: [], hasOlder: false, humanUntil: null, overrideToday: false, room: null, joinRoom: null, handoff: null, workHours: null, replyWindow: { state: 'none' } }
  const rpc = { channels: { thread: vi.fn(async () => t) } }
  const { container } = render(wrap(rpc, <ThreadSide threadId="tw" drawer={false} onCloseDrawer={() => {}} />))
  await screen.findByText('Đang xem')
  const rows = Object.fromEntries([...container.querySelectorAll('.ib-line')].map((r) => [r.querySelector('.l')?.textContent, r.querySelector('.v')?.textContent]))
  expect(rows).toMatchObject({ Tên: 'Nguyễn Thu', 'Điện thoại': '0903 123 456', Email: '—', 'Đang xem': 'https://an-phat.vn/may-loc/ap-900', Kênh: 'Website an-phat.vn' })
  expect(rows['Lần đầu']).toBeTruthy()
  expect(screen.getByText(/Chỉ người trực của kênh thấy/)).toBeTruthy()
})

test('xem trước của khung chat không gửi một yêu cầu POST nào, nút đính kèm chỉ để nhìn', async () => {
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const src = readFileSync(resolve(process.cwd(), '../channels/static/frame.js'), 'utf8')
  document.body.innerHTML = '<div id="aris-frame"></div>'
  history.pushState({}, '', '/w/k7QmX2key/frame?preview=1')
  const calls: Array<[string, string]> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => { calls.push([init?.method ?? 'GET', String(url)]); return { ok: true, status: 200, json: async () => ({ title: 'T', accent: '#0f5fc2', position: 'right', quickReplies: ['a'], contactForm: 'required', contactFields: ['name'], allowFiles: true, greeting: 'Chào', state: 'bot' }) } }))
  new Function(src)()
  await waitFor(() => expect(document.querySelector('.attach')).toBeTruthy())
  expect(document.querySelector('input[type="file"]')).toBeNull()
  fireEvent.click(document.querySelector('.attach')!)
  fireEvent.click(document.querySelector('.quick button')!)
  expect(calls.every(([m, u]) => m === 'GET' && u.endsWith('/config'))).toBe(true)
  vi.unstubAllGlobals(); history.pushState({}, '', '/')
})

test('công tắc "Cho khách đánh giá câu trả lời": cấu hình cũ thiếu trường coi như bật; tắt rồi lưu gửi ratings=false', async () => {
  const rpc = rpcOf()
  render(wrap(rpc, <WidgetBlocks channel={CH} />))
  const sw = screen.getByRole('switch', { name: 'Cho khách đánh giá câu trả lời' }) as HTMLInputElement
  expect(sw.checked).toBe(true)
  expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(sw)
  expect(sw.checked).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(rpc.channels.updateWidget).toHaveBeenCalledTimes(1))
  expect(rpc.channels.updateWidget).toHaveBeenCalledWith({ channelId: 'c1', widget: { ...WIDGET, ratings: false }, origins: ['https://an-phat.vn', 'https://*.an-phat.vn'] })
})
