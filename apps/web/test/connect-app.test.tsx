import type { ReactElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { slackManifestUrl } from '@aris/contracts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Channels } from '../src/settings/Channels.tsx'
import { ChannelDetail } from '../src/settings/channels/ChannelDetail.tsx'
import { ConnectApp } from '../src/settings/channels/ConnectApp.tsx'

afterEach(cleanup)
const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const ROW = { id: 'c1', kind: 'telegram' as const, name: 'Shop An Phát', externalRef: '@shop', externalLabel: null, audience: 'guest' as const, status: 'connected' as const, defaultBot: TIN, role: 'owner' as const }
const DETAIL = { ...ROW, autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: ['gặp nhân viên'], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000,
  owner: { id: 'lan', name: 'Lan' }, staff: [], blockedCount: 0, bots: [TIN], canEdit: true, links: [] as unknown[] }
const wrap = (rpc: unknown, ui: ReactElement) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>
const botsRpc = { list: vi.fn(async () => [{ ...TIN, spaceId: 's1', engine: 'dsh', canManage: true }]) }

test('menu Nối kênh có đủ 10 dòng theo bản vẽ', async () => {
  const rpc = { channels: { list: vi.fn(async () => ({ mine: [], staffed: [] })), providers: vi.fn(async () => ({ meta: true, zalo: true })) }, bots: botsRpc }
  render(wrap(rpc, <Channels />))
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Telegram', 'Zalo cá nhân', 'Zalo Bot', 'SSlack', 'LLark', 'Messenger', 'Instagram', 'Zalo OA', 'Website', '@Email'])
})

test('Nối Slack: link manifest mở tab mới; hai ô che chữ; gửi đúng thân; lỗi server hiện nguyên câu', async () => {
  const connect = vi.fn().mockRejectedValueOnce(new Error('Bot token không hợp lệ (cần token bắt đầu bằng xoxb-)')).mockResolvedValue({ channelId: 'c9' })
  const onDone = vi.fn()
  render(wrap({ channels: { connect }, bots: botsRpc }, <ConnectApp kind="slack" onClose={() => {}} onDone={onDone} />))
  const link = screen.getByRole('link', { name: /Tạo app bằng manifest có sẵn/ })
  expect(link.getAttribute('href')).toBe(slackManifestUrl('aris'))
  expect(link.getAttribute('target')).toBe('_blank'); expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  expect(screen.getByLabelText('Bot token (xoxb-…)').getAttribute('type')).toBe('password')
  expect(screen.getByLabelText('App token (xapp-…)').getAttribute('type')).toBe('password')
  fireEvent.change(screen.getByLabelText('Bot token (xoxb-…)'), { target: { value: 'xoxb-1-aaaaaaaaaaaa' } })
  fireEvent.change(screen.getByLabelText('App token (xapp-…)'), { target: { value: 'xapp-1-bbbbbbbbbbbb' } })
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bot token không hợp lệ (cần token bắt đầu bằng xoxb-)')
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('c9'))
  expect(connect).toHaveBeenLastCalledWith({ kind: 'slack', botId: 'b1', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' })
})

test('Nối Lark: ô chọn Lark/Feishu ở đầu hộp (Lark chọn sẵn), App ID hiện chữ, App Secret che; gửi domain', async () => {
  const connect = vi.fn(async () => ({ channelId: 'c3' }))
  render(wrap({ channels: { connect }, bots: botsRpc }, <ConnectApp kind="lark" onClose={() => {}} onDone={() => {}} />))
  const seg = screen.getByRole('group', { name: 'Miền' })
  expect(within(seg).getByRole('button', { name: 'Lark' }).getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByLabelText('App ID').getAttribute('type')).toBe('text')
  expect(screen.getByLabelText('App Secret').getAttribute('type')).toBe('password')
  fireEvent.click(within(seg).getByRole('button', { name: 'Feishu' }))
  fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli_a1b2c3d4e5f6g7h8' } })
  fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'secretsecretsecretsecret' } })
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  await waitFor(() => expect(connect).toHaveBeenCalledWith({ kind: 'lark', appId: 'cli_a1b2c3d4e5f6g7h8', appSecret: 'secretsecretsecretsecret', domain: 'feishu', botId: 'b1' }))
})

test('Nối Zalo Bot nối lại: gửi channelId, không gọi chọn bot', async () => {
  const connect = vi.fn(async () => ({ channelId: 'c5' }))
  const bots = { list: vi.fn() }
  render(wrap({ channels: { connect }, bots }, <ConnectApp kind="zalo_bot" reconnectId="c5" onClose={() => {}} onDone={() => {}} />))
  fireEvent.change(screen.getByLabelText('Token từ Zalo Bot Manager'), { target: { value: 'zb-token-dai-hon-hai-muoi-ky-tu' } })
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  await waitFor(() => expect(connect).toHaveBeenCalledWith({ kind: 'zalo_bot', token: 'zb-token-dai-hon-hai-muoi-ky-tu', channelId: 'c5' }))
  expect(bots.list).not.toHaveBeenCalled()
})

function detail(over: Record<string, unknown>, extra: Record<string, unknown> = {}, role = 'admin') {
  const d = { ...DETAIL, ...over }
  const rpc = { channels: { get: vi.fn(async () => d), update: vi.fn(async (i: { patch: object }) => ({ ...d, ...i.patch })), unlinkMember: vi.fn(async () => ({ ok: true })), ...extra }, bots: botsRpc, me: { get: vi.fn(async () => ({ user: { id: 'lan' }, role })) } }
  render(wrap(rpc, <ChannelDetail channelId="c1" onBack={() => {}} />))
  return rpc
}

test('chi tiết kênh Slack chế độ Thành viên: Người nhắn là, ẩn mục chỉ cho khách, hiện Đã gắn; gỡ gọi unlinkMember', async () => {
  const rpc = detail({ kind: 'slack', audience: 'member', links: [{ externalUserId: 'U1', userId: 'lan', name: 'Lan', email: 'lan@anphat.vn', linkedAt: new Date() }] })
  expect((await screen.findByRole('button', { name: 'Thành viên công ty' })).getAttribute('aria-pressed')).toBe('true')
  for (const t of ['Tự trả lời người lạ', 'Chỉ theo tài liệu', 'Giới hạn mỗi khách', 'Cụm từ chuyển người thật', 'Danh sách chặn']) expect(screen.queryByText(t)).toBeNull()
  expect(screen.getByRole('heading', { name: 'Đã gắn' })).toBeTruthy()
  expect(screen.getByText('Người trực')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Gỡ Lan' }))
  await waitFor(() => expect(rpc.channels.unlinkMember).toHaveBeenCalledWith({ channelId: 'c1', externalUserId: 'U1' }))
})

test('Slack chế độ Khách: có công tắc, không có Đã gắn; đổi sang Thành viên hỏi xác nhận một câu (Huỷ thì không đổi), Bật gọi update audience', async () => {
  const rpc = detail({ kind: 'slack', audience: 'guest' })
  const btn = await screen.findByRole('button', { name: 'Thành viên công ty' })
  expect(screen.queryByRole('heading', { name: 'Đã gắn' })).toBeNull()
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(btn)
  const dlg = await screen.findByRole('alertdialog', { name: 'Bật chế độ Thành viên?' })
  expect(dlg.textContent).toContain('Trong nhóm, bot trả lời bằng dữ liệu riêng của người nhắc và cả nhóm đều thấy.')
  expect(Array.from(dlg.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['Huỷ', 'Bật'])
  fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(rpc.channels.update).not.toHaveBeenCalled()
  fireEvent.click(btn)
  fireEvent.click(await screen.findByRole('button', { name: 'Bật' }))
  await waitFor(() => expect(rpc.channels.update).toHaveBeenCalledWith({ channelId: 'c1', patch: { audience: 'member' } }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
})

test('Messenger không có dòng Người nhắn là; Đã gắn trống ghi "Chưa có ai nhắn bot."', async () => {
  detail({ kind: 'messenger' })
  await screen.findByText('Bot mặc định')
  expect(screen.queryByText('Người nhắn là')).toBeNull()
  cleanup()
  detail({ kind: 'telegram' })
  expect(await screen.findByText('Người nhắn là')).toBeTruthy()
  cleanup()
  detail({ kind: 'lark', audience: 'member' })
  expect(await screen.findByText('Chưa có ai nhắn bot.')).toBeTruthy()
})

test('người nối không phải quản trị: nút Thành viên công ty khoá, có chú thích; đổi về Khách vẫn được', async () => {
  const rpc = detail({ kind: 'slack', audience: 'guest' }, {}, 'member')
  const btn = await screen.findByRole('button', { name: 'Thành viên công ty' })
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true))
  expect(btn.getAttribute('title')).toBe('Chỉ quản trị công ty bật được')
  fireEvent.click(btn)
  expect(rpc.channels.update).not.toHaveBeenCalled()
  cleanup()
  const rpc2 = detail({ kind: 'slack', audience: 'member' }, {}, 'member')
  fireEvent.click(await screen.findByRole('button', { name: 'Khách' }))
  await waitFor(() => expect(rpc2.channels.update).toHaveBeenCalledWith({ channelId: 'c1', patch: { audience: 'guest' } }))
})

test('API từ chối bật Thành viên: hiện nguyên câu lỗi', async () => {
  detail({ kind: 'slack', audience: 'guest' }, { update: vi.fn(async () => { throw new Error('Chỉ quản trị công ty bật được chế độ Thành viên') }) })
  const btn = await screen.findByRole('button', { name: 'Thành viên công ty' })
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(btn)
  fireEvent.click(await screen.findByRole('button', { name: 'Bật' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Chỉ quản trị công ty bật được chế độ Thành viên')
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
