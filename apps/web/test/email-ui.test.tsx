import type { ReactElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Channels } from '../src/settings/Channels.tsx'
import { ChannelDetail } from '../src/settings/channels/ChannelDetail.tsx'
import { ConnectEmail } from '../src/settings/channels/ConnectEmail.tsx'
import { MAIL_PROVIDERS } from '../src/settings/channels/labels.ts'
import { Inbox } from '../src/inbox/Inbox.tsx'

afterEach(cleanup)
const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const wrap = (rpc: unknown, ui: ReactElement) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>
const botsRpc = { list: vi.fn(async () => [{ ...TIN, spaceId: 's1', engine: 'dsh', canManage: true }]) }
const orpcErr = (message: string, field: 'imap' | 'smtp' | 'password' | null) => Object.assign(new Error(message), { code: 'APP_REJECTED', data: { field } })
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

test('menu Nối kênh có dòng Email với ô "@"', async () => {
  const rpc = { channels: { list: vi.fn(async () => ({ mine: [], staffed: [] })), providers: vi.fn(async () => ({ meta: true, zalo: true })) }, bots: botsRpc }
  render(wrap(rpc, <Channels />))
  fireEvent.click(await screen.findByRole('button', { name: 'Nối kênh' }))
  const items = screen.getAllByRole('menuitem')
  expect(items.at(-1)!.textContent).toBe('@Email')
})

test('ConnectEmail: Google ẩn khối máy chủ và có link trợ giúp; Khác hiện IMAP/SMTP; ô mật khẩu che và không gợi ý', () => {
  render(wrap({ channels: { connectEmail: vi.fn() }, bots: botsRpc }, <ConnectEmail onClose={() => {}} onDone={() => {}} />))
  expect(screen.queryByText('Máy chủ nhận thư (IMAP)')).toBeNull()
  const help = screen.getByRole('link', { name: /Cách tạo mật khẩu ứng dụng/ })
  expect(help.getAttribute('href')).toBe(MAIL_PROVIDERS.google.help)
  const pw = screen.getByLabelText('Mật khẩu ứng dụng')
  expect(pw.getAttribute('type')).toBe('password')
  expect(pw.getAttribute('autocomplete')).toBe('new-password')
  fireEvent.click(screen.getByRole('button', { name: 'Khác' }))
  expect(screen.getByText('Máy chủ nhận thư (IMAP)')).toBeTruthy()
  expect(screen.getByText('Máy chủ gửi thư (SMTP)')).toBeTruthy()
  expect(screen.getByLabelText('Tên đăng nhập')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Google' }))
  expect(screen.queryByText('Máy chủ nhận thư (IMAP)')).toBeNull()
})

test('ConnectEmail: nút Kiểm và nối khoá khi thiếu địa chỉ hoặc mật khẩu; gửi đúng thân Google', async () => {
  const connectEmail = vi.fn(async () => ({ channelId: 'c9' }))
  const onDone = vi.fn()
  render(wrap({ channels: { connectEmail }, bots: botsRpc }, <ConnectEmail onClose={() => {}} onDone={onDone} />))
  const go = screen.getByRole('button', { name: 'Kiểm và nối' }) as HTMLButtonElement
  expect(go.disabled).toBe(true)
  fill('Địa chỉ email', 'hotro@anphat.vn')
  expect(go.disabled).toBe(true)
  fill('Mật khẩu ứng dụng', 'abcd efgh ijkl mnop')
  expect(go.disabled).toBe(false)
  fireEvent.click(go)
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('c9'))
  expect(connectEmail).toHaveBeenCalledWith({ botId: 'b1', provider: 'google', address: 'hotro@anphat.vn', password: 'abcd efgh ijkl mnop' })
})

test('ConnectEmail Khác: gửi imap/smtp; lỗi field smtp viền khối SMTP, câu lỗi dưới khối, không viền IMAP', async () => {
  const connectEmail = vi.fn(async () => { throw orpcErr('SMTP: sai mật khẩu', 'smtp') })
  render(wrap({ channels: { connectEmail }, bots: botsRpc }, <ConnectEmail onClose={() => {}} onDone={() => {}} />))
  fireEvent.click(screen.getByRole('button', { name: 'Khác' }))
  fill('Địa chỉ email', 'hotro@anphat.vn'); fill('Mật khẩu ứng dụng', 'mk-bi-mat')
  fill('Máy chủ IMAP', 'mail.anphat.vn'); fill('Máy chủ SMTP', 'mail.anphat.vn')
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  const alert = await screen.findByRole('alert')
  // API chỉ trả "SMTP: sai mật khẩu"; web thêm ý IMAP đã qua (bản vẽ E3).
  expect(alert.textContent).toBe('SMTP: sai mật khẩu. IMAP đã đăng nhập được.')
  const smtp = screen.getByLabelText('Máy chủ SMTP').closest('.em-host') as HTMLElement
  const imap = screen.getByLabelText('Máy chủ IMAP').closest('.em-host') as HTMLElement
  expect(smtp.classList.contains('bad')).toBe(true)
  expect(imap.classList.contains('bad')).toBe(false)
  expect(smtp.parentElement!.contains(alert)).toBe(true)
  expect(connectEmail).toHaveBeenCalledWith({ botId: 'b1', provider: 'other', address: 'hotro@anphat.vn', password: 'mk-bi-mat', imap: { host: 'mail.anphat.vn', port: 993, secure: 'tls' }, smtp: { host: 'mail.anphat.vn', port: 465, secure: 'tls' } })
  // Mật khẩu không bao giờ hiện lại ở chữ nào trong hộp.
  expect(document.body.textContent).not.toContain('mk-bi-mat')
})

test('ConnectEmail: lỗi field password viền ô mật khẩu', async () => {
  const connectEmail = vi.fn(async () => { throw orpcErr('Sai mật khẩu ứng dụng', 'password') })
  render(wrap({ channels: { connectEmail }, bots: botsRpc }, <ConnectEmail onClose={() => {}} onDone={() => {}} />))
  fill('Địa chỉ email', 'a@b.vn'); fill('Mật khẩu ứng dụng', 'x')
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  await screen.findByRole('alert')
  expect(screen.getByLabelText('Mật khẩu ứng dụng').getAttribute('aria-invalid')).toBe('true')
})

test('ConnectEmail nối lại: chỉ hỏi mật khẩu, gọi reconnectEmail', async () => {
  const reconnectEmail = vi.fn(async () => ({ ok: true }))
  const onDone = vi.fn()
  render(wrap({ channels: { reconnectEmail }, bots: botsRpc }, <ConnectEmail reconnectId="c1" address="hotro@anphat.vn" onClose={() => {}} onDone={onDone} />))
  expect(screen.getByRole('dialog', { name: 'Nối lại Email' })).toBeTruthy()
  expect(screen.queryByLabelText('Địa chỉ email')).toBeNull()
  fill('Mật khẩu ứng dụng', 'mat-khau-moi')
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm và nối' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith('c1'))
  expect(reconnectEmail).toHaveBeenCalledWith({ channelId: 'c1', password: 'mat-khau-moi' })
})

// ---------- ChannelDetail ----------
const MAIL_ROW = { id: 'c1', kind: 'email' as const, name: 'Hỗ trợ An Phát', externalRef: 'hotro@anphat.vn', externalLabel: null, audience: 'guest' as const, status: 'connected' as const, statusDetail: null as string | null, defaultBot: TIN, role: 'owner' as const }
const MAIL = { address: 'hotro@anphat.vn', imapHost: 'imap.gmail.com', sentFolder: '[Gmail]/Thư đã gửi' as string | null, signature: 'Hỗ trợ An Phát · 1900 6868' as string | null, aliases: ['sale@anphat.vn', 'info@anphat.vn'] }
const DETAIL = { ...MAIL_ROW, autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: [], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000, owner: { id: 'lan', name: 'Lan' }, staff: [], blockedCount: 0, bots: [TIN], canEdit: true, links: [] as unknown[], mail: MAIL }
const detailRpc = (d: unknown, over: Record<string, unknown> = {}) => ({ channels: { get: vi.fn(async () => d), update: vi.fn(async (i: { patch: object }) => ({ ...(d as object), ...i.patch })), providers: vi.fn(async () => ({})), ...over }, me: { get: vi.fn(async () => ({ role: 'owner' })) }, bots: botsRpc })

test('ChannelDetail email: ba dòng Hộp thư, Chữ ký, Địa chỉ khác; Nối lại có khi kênh nối', async () => {
  render(wrap(detailRpc(DETAIL), <ChannelDetail channelId="c1" onBack={() => {}} />))
  const box = (await screen.findByText('Hộp thư')).closest('.block') as HTMLElement
  expect(within(box).getByText(/hotro@anphat\.vn · imap\.gmail\.com/)).toBeTruthy()
  expect(within(box).getByText('Hỗ trợ An Phát · 1900 6868')).toBeTruthy()
  expect(within(box).getByText('Địa chỉ khác của hộp này')).toBeTruthy()
  expect(within(box).getByText('2')).toBeTruthy()
  expect(within(box).getAllByRole('button', { name: 'Nối lại' })).toHaveLength(1)
  expect(screen.queryByText(/Không tìm thấy thư mục Đã gửi/)).toBeNull()
  expect(screen.getByText('30 giây')).toBeTruthy()
})

test('ChannelDetail email: sentFolder null có dòng cảnh báo; mất kết nối có chấm cảnh báo và đúng một nút Nối lại', async () => {
  const d = { ...DETAIL, status: 'disconnected' as const, statusDetail: 'auth', mail: { ...MAIL, sentFolder: null } }
  render(wrap(detailRpc(d), <ChannelDetail channelId="c1" onBack={() => {}} />))
  expect(await screen.findByText('Không tìm thấy thư mục Đã gửi: bot không biết khi nhân viên trả lời từ hộp thư')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Nối lại' })).toHaveLength(1)
  expect(document.querySelector('.voice-status.warn')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Nối lại' }))
  expect(await screen.findByRole('dialog', { name: 'Nối lại Email' })).toBeTruthy()
})

test('ChannelDetail email: sửa chữ ký và địa chỉ khác gọi update', async () => {
  const rpc = detailRpc(DETAIL)
  render(wrap(rpc, <ChannelDetail channelId="c1" onBack={() => {}} />))
  fireEvent.click(await screen.findByRole('button', { name: /Chữ ký/ }))
  const sig = screen.getByLabelText('Nội dung chữ ký') as HTMLTextAreaElement
  expect(sig.value).toBe('Hỗ trợ An Phát · 1900 6868')
  fireEvent.change(sig, { target: { value: 'Lan · An Phát' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(rpc.channels.update).toHaveBeenCalledWith({ channelId: 'c1', patch: { signature: 'Lan · An Phát' } }))
  fireEvent.click(await screen.findByRole('button', { name: /Địa chỉ khác của hộp này/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Địa chỉ khác của hộp này' })
  expect(within(dlg).getByText('sale@anphat.vn')).toBeTruthy()
  fireEvent.change(within(dlg).getByLabelText('Thêm địa chỉ'), { target: { value: 'Ke.Toan@AnPhat.vn' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Thêm' }))
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(rpc.channels.update).toHaveBeenLastCalledWith({ channelId: 'c1', patch: { mailAliases: ['sale@anphat.vn', 'info@anphat.vn', 'ke.toan@anphat.vn'] } }))
})

// ---------- Hội thoại ----------
const now = new Date('2026-12-06T03:00:00Z')
const row = { roomId: null, id: 't1', channelId: 'c1', channelKind: 'email' as const, channelName: 'Hỗ trợ An Phát', kind: 'direct' as const, title: 'Chị Hạnh', state: 'needs_human' as const, needsHuman: true, stranger: false, lastText: 'Giao trước ngày 15', lastAt: now, unread: false, assignee: null, avatarFileId: null, reason: 'cc_only', reasonLabel: 'Chỉ được CC', reminded: false }
const msg = (id: string, sender: 'contact' | 'bot' | 'staff', text: string, o: Record<string, unknown> = {}) => ({ bot: null, id, direction: sender === 'contact' ? 'in' : 'out', sender, senderName: sender === 'contact' ? 'Chị Hạnh' : sender === 'staff' ? 'Minh' : null, text, file: null, draft: false, failed: false, pending: false, contactId: null, createdAt: now, failText: null, voice: null, subject: null, mailFolder: null, ccOnly: null, ...o })
const thread = (messages: unknown[], over: Record<string, unknown> = {}) => ({ ...row, contact: { id: 'k1', name: 'Chị Hạnh', firstSeenAt: now, state: 'allowed', avatarFileId: null }, replyWindow: { state: 'none', until: null }, bot: TIN, bots: [TIN], staff: [], humanUntil: null, overrideToday: false, messages, hasOlder: false, handoff: null, mailTo: { address: 'hanh.nguyen@vanphongxanh.vn', subject: 'Re: Báo giá máy lọc nước tháng 12' }, ...over })
function inboxSetup(t: unknown, over: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = []
  const rec = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { calls.push([name, i]); return out })
  const rpc = { channels: { inbox: rec('inbox', { items: [row, { ...row, id: 't2', title: 'Thu Trang', reason: 'no_reply', reasonLabel: 'Địa chỉ không nhận trả lời' }, { ...row, id: 't3', title: 'Bình', reason: 'mail_cap', reasonLabel: 'Trả lời thư quá nhiều' }], counts: { all: 3, needs: 3, mine: 0, strangers: 0, groups: 0 }, next: null }),
    thread: rec('thread', t), summary: rec('summary', { show: true, off: false, unread: 0, needs: 3, alerts: [] }), markRead: rec('markRead', { ok: true }), typing: rec('typing', { ok: true }), customerFiles: rec('customerFiles', []), list: rec('list', { mine: [], staffed: [] }), ...over } }
  render(wrap(rpc, <Inbox threadId="t1" />))
  return { calls }
}

test('Danh sách: ba nhãn lý do mới của Email', async () => {
  inboxSetup(thread([msg('m1', 'contact', 'Chào shop', { subject: 'Báo giá' })]))
  await waitFor(() => expect(document.querySelectorAll('.ib-row').length).toBe(3))
  const rows = [...document.querySelectorAll('.ib-row')] as HTMLElement[]
  expect(within(rows[0]!).getByText('Chỉ được CC')).toBeTruthy()
  expect(within(rows[1]!).getByText('Địa chỉ không nhận trả lời')).toBeTruthy()
  expect(within(rows[2]!).getByText('Trả lời thư quá nhiều')).toBeTruthy()
  expect(rows[0]!.querySelector('.ch-logo')?.textContent).toBe('@')
})

test('Hội thoại email: tiêu đề chỉ hiện khi khác tin khách trước; nhãn gửi từ hộp thư; ô soạn và dòng Tới', async () => {
  const t = thread([
    msg('m1', 'contact', 'Cần 12 máy', { subject: 'Báo giá máy lọc nước tháng 12', mailFolder: 'inbox' }),
    msg('m2', 'bot', 'Dạ em gửi báo giá', { mailFolder: 'outbox' }),
    msg('m3', 'contact', 'Giao trước ngày 15 được không', { subject: 'Báo giá máy lọc nước tháng 12', mailFolder: 'inbox' }),
    msg('m4', 'staff', 'Dạ được chị', { mailFolder: 'sent' }),
    msg('m5', 'contact', 'Thêm một việc khác', { subject: 'Hợp đồng bảo trì', mailFolder: 'inbox' }),
  ])
  inboxSetup(t)
  await screen.findByText('Cần 12 máy')
  expect(screen.getAllByText('Báo giá máy lọc nước tháng 12').filter((e) => e.closest('.ib-subject'))).toHaveLength(1)
  expect(screen.getAllByText('Hợp đồng bảo trì').filter((e) => e.closest('.ib-subject'))).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: 'Xem thư gốc' })).toHaveLength(3)
  const sent = screen.getByText('Dạ được chị').closest('.ib-msg') as HTMLElement
  expect(within(sent).getByText('gửi từ hộp thư')).toBeTruthy()
  expect(screen.getByPlaceholderText('Trả lời qua email')).toBeTruthy()
  expect(screen.getByText(/Tới hanh\.nguyen@vanphongxanh\.vn · Re: Báo giá máy lọc nước tháng 12/)).toBeTruthy()
})

test('Hội thoại email: thẻ CC theo cờ ccOnly của từng thư, không theo lý do chuyển người', async () => {
  inboxSetup(thread([
    msg('m1', 'contact', 'Thư chỉ CC', { subject: 'Hợp đồng', mailFolder: 'inbox', ccOnly: true }),
    msg('m2', 'contact', 'Thư gửi thẳng', { subject: 'Hợp đồng', mailFolder: 'inbox', ccOnly: false }),
  ]))
  const m = (await screen.findByText('Thư chỉ CC')).closest('.ib-msg') as HTMLElement
  expect(within(m).getByText('CC')).toBeTruthy()
  expect(within(screen.getByText('Thư gửi thẳng').closest('.ib-msg') as HTMLElement).queryByText('CC')).toBeNull()
})

test('Hội thoại email: Re:/RE: Fwd: không làm tiêu đề hiện lại; tiêu đề mới thật sự thì hiện', async () => {
  inboxSetup(thread([
    msg('m1', 'contact', 'Một', { subject: 'Báo giá máy lọc', mailFolder: 'inbox' }),
    msg('m2', 'contact', 'Hai', { subject: 'Re: Báo giá máy lọc', mailFolder: 'inbox' }),
    msg('m3', 'contact', 'Ba', { subject: 'RE: Fwd: báo giá máy lọc', mailFolder: 'inbox' }),
    msg('m4', 'contact', 'Bốn', { subject: 'Hợp đồng bảo trì', mailFolder: 'inbox' }),
  ]))
  await screen.findByText('Bốn')
  const subs = [...document.querySelectorAll('.ib-subject')].map((e) => e.textContent)
  expect(subs).toEqual(['Báo giá máy lọc', 'Hợp đồng bảo trì'])
})

test('ConnectEmail nối lại: link trợ giúp theo máy chủ IMAP', () => {
  const mount = (host: string) => { cleanup(); render(wrap({ channels: {}, bots: botsRpc }, <ConnectEmail reconnectId="c1" address="a@b.vn" imapHost={host} onClose={() => {}} onDone={() => {}} />)) }
  mount('imap.gmail.com')
  expect(screen.getByRole('link', { name: /Cách tạo mật khẩu ứng dụng/ }).getAttribute('href')).toBe(MAIL_PROVIDERS.google.help)
  mount('imap.zoho.eu')
  expect(screen.getByRole('link', { name: /Cách tạo mật khẩu ứng dụng/ }).getAttribute('href')).toBe(MAIL_PROVIDERS.zoho.help)
  mount('mail.anphat.vn')
  expect(screen.queryByRole('link', { name: /Cách tạo mật khẩu ứng dụng/ })).toBeNull()
})

test('Chữ ký: lỗi lưu hiện trong hộp, hộp không đóng; Địa chỉ khác: địa chỉ đang gõ được thêm khi Lưu, lỗi sai có role alert', async () => {
  const update = vi.fn(async () => { throw new Error('Không lưu được chữ ký') })
  const rpc = detailRpc(DETAIL, { update })
  render(wrap(rpc, <ChannelDetail channelId="c1" onBack={() => {}} />))
  fireEvent.click(await screen.findByRole('button', { name: /Chữ ký/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  const sd = screen.getByRole('dialog', { name: 'Chữ ký' })
  expect((await within(sd).findByRole('alert')).textContent).toBe('Không lưu được chữ ký')
  expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  fireEvent.click(await screen.findByRole('button', { name: /Địa chỉ khác của hộp này/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Địa chỉ khác của hộp này' })
  fireEvent.change(within(dlg).getByLabelText('Thêm địa chỉ'), { target: { value: 'sai' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  expect((await within(dlg).findByRole('alert')).textContent).toBe('Địa chỉ email chưa đúng')
  expect(update).toHaveBeenCalledTimes(1)
  fireEvent.change(within(dlg).getByLabelText('Thêm địa chỉ'), { target: { value: 'moi@anphat.vn' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(update).toHaveBeenLastCalledWith({ channelId: 'c1', patch: { mailAliases: ['sale@anphat.vn', 'info@anphat.vn', 'moi@anphat.vn'] } }))
})

test('Xem thư gốc: gọi mailOriginal, hiện chữ thuần có chú thích; không render HTML', async () => {
  const mailOriginal = vi.fn(async () => ({ from: 'Nguyễn Thị Hạnh <hanh.nguyen@vanphongxanh.vn>', to: ['hotro@anphat.vn'], cc: ['ketoan@vanphongxanh.vn'], at: '2026-12-06T03:20:00.000Z', subject: 'Re: Báo giá', text: 'Giao trước ngày 15\n<b>đậm</b>\n> trích dẫn', files: [{ id: 'f1', name: 'yeu-cau.pdf' }] }))
  inboxSetup(thread([msg('m1', 'contact', 'Giao trước ngày 15', { subject: 'Re: Báo giá', mailFolder: 'inbox' })]), { mailOriginal })
  fireEvent.click(await screen.findByRole('button', { name: 'Xem thư gốc' }))
  const dlg = await screen.findByRole('dialog', { name: 'Thư gốc' })
  expect(mailOriginal).toHaveBeenCalledWith({ messageId: 'm1' })
  await within(dlg).findByText('ketoan@vanphongxanh.vn')
  expect(within(dlg).getByText('Nguyễn Thị Hạnh <hanh.nguyen@vanphongxanh.vn>')).toBeTruthy()
  expect(dlg.querySelector('b')).toBeNull()
  expect(dlg.textContent).toContain('<b>đậm</b>')
  expect(within(dlg).getByText(/Bot chỉ đọc phần mới \(đoạn trên cùng\)/)).toBeTruthy()
  expect(within(dlg).getByText('yeu-cau.pdf')).toBeTruthy()
  fireEvent.click(within(dlg).getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('dialog', { name: 'Thư gốc' })).toBeNull()
})

test('Hội thoại email: tin có cả chữ và tệp hiện chữ cùng thẻ tệp; tin chỉ có tệp vẫn chỉ hiện thẻ tệp', async () => {
  const t = thread([
    msg('m1', 'contact', 'Báo giá giúp mình, hợp đồng mẫu ở file đính kèm', { subject: 'Hỏi báo giá', mailFolder: 'inbox', file: { id: 'f1', name: 'hop-dong.pdf' } }),
    msg('m2', 'contact', '', { mailFolder: 'inbox', file: { id: 'f2', name: 'bang-gia.xlsx' } }),
  ])
  inboxSetup(t)
  const withText = (await screen.findByText('Báo giá giúp mình, hợp đồng mẫu ở file đính kèm')).closest('.msg') as HTMLElement
  expect(within(withText).getByText('hop-dong.pdf')).toBeTruthy()
  const onlyFile = screen.getByText('bang-gia.xlsx').closest('.msg') as HTMLElement
  expect(onlyFile.querySelector('p')).toBeNull()
})

test('Hội thoại kênh khác: tin "[Ảnh]" kèm tệp chỉ hiện thẻ tệp, không hiện chữ "[Ảnh]"', async () => {
  const t = thread([msg('m1', 'contact', '[Ảnh]', { file: { id: 'f9', name: 'anh.jpg' } })])
  inboxSetup(t)
  const chip = (await screen.findByText('anh.jpg')).closest('.msg') as HTMLElement
  expect(within(chip).queryByText('[Ảnh]')).toBeNull()
  expect(chip.querySelector('p')).toBeNull()
})
