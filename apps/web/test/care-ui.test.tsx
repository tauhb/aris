import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import type { ChannelDetailT, InboxMessageT, InboxThreadDetailT } from '@aris/contracts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Inbox } from '../src/inbox/Inbox.tsx'
import { HandoffCard } from '../src/inbox/HandoffCard.tsx'
import { VoiceBubble } from '../src/inbox/VoiceBubble.tsx'
import { ModulesAdmin } from '../src/admin/ModulesAdmin.tsx'
import { CareSettings } from '../src/settings/channels/CareSettings.tsx'
import { Channels } from '../src/settings/Channels.tsx'
import { NavRail } from '../src/shell/NavRail.tsx'
import { renderHook } from '@testing-library/react'
import { usePaletteData } from '../src/shell/usePaletteData.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => { cleanup(); resetWidth(); vi.restoreAllMocks() })

type Handoff = NonNullable<InboxThreadDetailT['handoff']>
const HANDOFF: Handoff = {
  reason: 'asked', reasonLabel: 'Khách xin gặp người', source: 'bot', briefState: 'ready', createdAt: new Date('2026-11-21T07:32:00Z'),
  summary: 'Chị Hạnh hỏi đổi áo size L đã mua tuần trước.', suggestedReply: 'Dạ chào chị Hạnh, chị cho em xin mã đơn nhé.', afterHours: false,
}

test('HandoffCard: lý do, tóm tắt, câu gợi ý; "Dùng câu này" chỉ điền, "Bỏ qua" ẩn thẻ', () => {
  const onUse = vi.fn()
  render(<HandoffCard handoff={HANDOFF} onUse={onUse} />)
  expect(screen.getByText('Bot chuyển cho bạn')).toBeTruthy()
  expect(screen.getByText('Khách xin gặp người')).toBeTruthy()
  expect(screen.getByText(HANDOFF.summary!)).toBeTruthy()
  expect(screen.getByText(HANDOFF.suggestedReply!)).toBeTruthy()
  expect(screen.queryByText('Ngoài giờ')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Dùng câu này' }))
  expect(onUse).toHaveBeenCalledWith(HANDOFF.suggestedReply)
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }))
  expect(screen.queryByText('Bot chuyển cho bạn')).toBeNull()
})

test('HandoffCard: đang tóm tắt không có nút dùng; ngoài giờ có nhãn', () => {
  render(<HandoffCard handoff={{ ...HANDOFF, briefState: 'pending', summary: null, suggestedReply: null, afterHours: true }} onUse={() => {}} />)
  expect(screen.getByText('Đang tóm tắt…')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Dùng câu này' })).toBeNull()
  expect(screen.getByText('Ngoài giờ')).toBeTruthy()
})

test('HandoffCard 390: thu gọn còn lý do và "Mở tóm tắt"; mở ra thấy tóm tắt', () => {
  setWidth(390)
  render(<HandoffCard handoff={HANDOFF} onUse={() => {}} />)
  expect(screen.queryByText(HANDOFF.suggestedReply!)).toBeNull()
  expect(screen.getByText('Khách xin gặp người')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Mở tóm tắt/ }))
  expect(screen.getByText(HANDOFF.suggestedReply!)).toBeTruthy()
})

const voiceMsg = (voice: InboxMessageT['voice']): InboxMessageT => ({ id: 'v1', direction: 'in', sender: 'contact', senderName: 'Chị Hạnh', text: null, file: { id: 'f1', name: 'v.ogg', mime: 'audio/ogg', size: 10 }, draft: false, failed: false, pending: false, contactId: 'k1', createdAt: new Date(), failText: null, bot: null, draftMine: true, voice, subject: null, mailFolder: null, ccOnly: null })

test('VoiceBubble: ba trạng thái', () => {
  const { rerender } = render(<VoiceBubble m={voiceMsg({ state: 'done', seconds: 23, transcript: 'Chị muốn đổi áo size M' })} />)
  expect(screen.getByRole('button', { name: 'Nghe lại' })).toBeTruthy()
  expect(screen.getByText('0:23')).toBeTruthy()
  expect(screen.getByText('Chị muốn đổi áo size M')).toBeTruthy()
  expect(screen.getByText('Phiên âm tự động, có thể sai')).toBeTruthy()
  rerender(<VoiceBubble m={voiceMsg({ state: 'pending', seconds: 9, transcript: null })} />)
  expect(screen.getByText('Đang nghe…')).toBeTruthy()
  expect(screen.queryByText('Phiên âm tự động, có thể sai')).toBeNull()
  rerender(<VoiceBubble m={voiceMsg({ state: 'failed', seconds: 41, transcript: null })} />)
  expect(screen.getByText('Không nghe được')).toBeTruthy()
})

function mountRpc(rpc: unknown, ui: React.ReactElement) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc as Rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
}

test('ModulesAdmin: tắt hỏi xác nhận bằng offNote, có liệt kê module tắt theo; bật không hỏi', async () => {
  let enabled = true
  const view = () => ({ features: [{ key: 'customer_care', label: 'Chăm sóc khách', description: 'Hộp thư', icon: 'inbox', enabled, own: enabled, requires: [], uses: ['kb'], offNote: 'Các kênh sẽ ngắt kết nối.', dependents: enabled ? ['email_channel'] : [] }] })
  const set = vi.fn(async (i: { enabled: boolean }) => { enabled = i.enabled; return view() })
  mountRpc({ admin: { features: { get: vi.fn(async () => view()), set } } }, <ModulesAdmin />)
  const sw = await screen.findByRole('switch', { name: /Chăm sóc khách/ })
  expect(screen.getByRole('region', { name: 'Module' })).toBeTruthy()
  fireEvent.click(sw)
  const dlg = await screen.findByRole('alertdialog', { name: 'Tắt Chăm sóc khách?' })
  expect(within(dlg).getByText('Các kênh sẽ ngắt kết nối.')).toBeTruthy()
  expect(within(dlg).getByText(/Kênh Email cũng tắt theo/)).toBeTruthy()
  fireEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  expect(set).not.toHaveBeenCalled()
  fireEvent.click(sw)
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Tắt' }))
  await waitFor(() => expect(set).toHaveBeenCalledWith({ key: 'customer_care', enabled: false }))
  fireEvent.click(await screen.findByRole('switch', { name: /Chăm sóc khách/ }))
  await waitFor(() => expect(set).toHaveBeenLastCalledWith({ key: 'customer_care', enabled: true }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

const DETAIL = {
  id: 'c1', kind: 'telegram', name: 'Shop An Phát', externalRef: null, externalLabel: null, audience: 'guest', status: 'connected', defaultBot: null, role: 'owner',
  autoReplyStrangers: true, docsOnly: false, approveBeforeSend: false, handoffPhrases: [], limitPerHour: 20, limitPerDay: 100, tokenCapDay: 200000,
  hoursFrom: '08:00', hoursTo: '21:00', afterHours: 'rest', afterHoursText: 'Shop đang ngoài giờ làm việc, nhân viên sẽ trả lời bạn từ HH:MM nhé.',
  remindMin: 15, yieldMin: 10, batchSec: 5, voiceListen: true, voiceAvailable: true,
  owner: { id: 'lan', name: 'Lan' }, staff: [], blockedCount: 0, bots: [], canEdit: true, links: [], refreshExpiresAt: null,
} as unknown as ChannelDetailT

test('CareSettings: sáu dòng đúng chữ bản vẽ, mở hộp giờ làm việc và lưu', async () => {
  const onSave = vi.fn(async () => {})
  render(<CareSettings d={DETAIL} edit onSave={onSave} />)
  expect(screen.getByText('Chăm sóc khách')).toBeTruthy()
  for (const l of ['Giờ làm việc', 'Ngoài giờ', 'Câu gửi khách ngoài giờ', 'Nhắc người trực sau', 'Bot nhường khi bạn trả lời', 'Gom tin trong', 'Nghe tin thoại']) expect(screen.getByText(l)).toBeTruthy()
  expect(screen.getByText('08:00 – 21:00')).toBeTruthy()
  expect(screen.getByText('15 phút')).toBeTruthy()
  expect(screen.getByText('10 phút')).toBeTruthy()
  expect(screen.getByText('5 giây')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Giờ làm việc/ }))
  const dlg = screen.getByRole('dialog', { name: 'Giờ làm việc' })
  expect(within(dlg).getByText('Cả ngày')).toBeTruthy()
  fireEvent.change(within(dlg).getByLabelText('Từ'), { target: { value: '09:00' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ hoursFrom: '09:00', hoursTo: '21:00' }))
})

test('CareSettings: nhắc người trực lưu số phút; công tắc Nghe tin thoại khoá khi máy chủ chưa bật', async () => {
  const onSave = vi.fn(async () => {})
  render(<CareSettings d={{ ...DETAIL, voiceAvailable: false, voiceListen: false }} edit onSave={onSave} />)
  fireEvent.click(screen.getByRole('button', { name: /Nhắc người trực sau/ }))
  const dlg = screen.getByRole('dialog', { name: 'Nhắc người trực sau' })
  fireEvent.change(within(dlg).getByLabelText('Số phút'), { target: { value: '20' } })
  fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ remindMin: 20 }))
  const sw = screen.getByRole('switch', { name: /Nghe tin thoại/ }) as HTMLInputElement
  expect(sw.disabled).toBe(true)
  expect(screen.getByText('Máy chủ chưa bật nghe tin thoại')).toBeTruthy()
})

test('CareSettings: bật được công tắc khi máy chủ có whisper', async () => {
  const onSave = vi.fn(async () => {})
  render(<CareSettings d={{ ...DETAIL, voiceListen: false }} edit onSave={onSave} />)
  const sw = screen.getByRole('switch', { name: /Nghe tin thoại/ }) as HTMLInputElement
  expect(sw.disabled).toBe(false)
  expect(screen.getByText('Âm thanh và chữ nghe được không rời máy chủ')).toBeTruthy()
  fireEvent.click(sw)
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ voiceListen: true }))
})

test('Cài đặt → Kênh khi tắt Chăm sóc khách: trạng thái rỗng thay danh sách', async () => {
  const rpc = { channels: { summary: vi.fn(async () => ({ show: false, off: true, unread: 0, needs: 0, alerts: [] })), list: vi.fn(async () => ({ mine: [], staffed: [] })), roomOwnerInvites: vi.fn(async () => []) } }
  mountRpc(rpc, <Channels />)
  expect(await screen.findByText('Chăm sóc khách đang tắt')).toBeTruthy()
  expect(screen.getByText(/Quản trị công ty bật lại ở Quản trị → Module/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Nối kênh' })).toBeNull()
})

test('NavRail không có mục Hội thoại khách khi inbox là null (summary.off); ⌘K cũng không', () => {
  const base = { area: 'bot' as const, me: { name: 'Lan' }, theme: 'light' as const, onToggleTheme() {}, onSettings() {}, onSignOut() {} }
  const { rerender } = render(<NavRail {...base} inbox={{ needs: 1 }} />)
  expect(screen.getByRole('link', { name: /Hội thoại khách/ })).toBeTruthy()
  rerender(<NavRail {...base} inbox={null} />)
  expect(screen.queryByRole('link', { name: /Hội thoại khách/ })).toBeNull()
})

test('⌘K: mục Hội thoại khách và khách tắt cùng summary.off', async () => {
  const summary = (off: boolean) => ({ show: !off, off, unread: 0, needs: 0, alerts: [] })
  const mk = (off: boolean) => ({
    me: { get: async () => ({ role: 'owner' }) }, spaces: { list: async () => [] }, bots: { list: async () => [] }, groups: { list: async () => [] }, routines: { list: async () => ({ items: [] }) },
    memory: { overview: async () => [] }, channels: { summary: async () => summary(off) },
  })
  for (const [off, want] of [[false, true], [true, false]] as const) {
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={mk(off) as unknown as Rpc}>{children}</RpcContext.Provider></QueryClientProvider>
    const { result, unmount } = renderHook(() => usePaletteData(false), { wrapper })
    await waitFor(() => expect(result.current.inboxReady).toBe(true))
    expect(result.current.inbox).toBe(want)
    unmount()
  }
})

// ---- Hộp thư: nhãn lý do, chip lọc, thẻ, dải ngoài giờ, tin thoại, nhịp gõ
const now = new Date()
const BOT = { id: 'b1', name: 'Tín', mascot: 'lam' }
const row = (id: string, title: string, reason: string | null, label: string | null, reminded = false) => ({
  id, channelId: 'c1', channelKind: 'telegram' as const, channelName: 'Shop An Phát', kind: 'direct' as const, title, state: 'needs_human' as const, needsHuman: true, stranger: false,
  lastText: 'Xin chào', lastAt: now, unread: false, assignee: null, avatarFileId: null, roomId: null, reason, reasonLabel: label, reminded,
})
const msg = (id: string, direction: 'in' | 'out', text: string | null, extra: Partial<InboxMessageT> = {}): InboxMessageT => ({
  id, direction, sender: direction === 'in' ? 'contact' : 'bot', senderName: direction === 'in' ? 'Chị Hạnh' : null, text, file: null, draft: false, failed: false, pending: false,
  contactId: 'k1', createdAt: now, failText: null, bot: null, draftMine: true, voice: null, subject: null, mailFolder: null, ccOnly: null, ...extra,
})
function detail(over: Record<string, unknown> = {}, messages: InboxMessageT[] = [msg('m1', 'in', 'Cho chị gặp nhân viên')]) {
  return {
    ...row('t1', 'Chị Hạnh', 'asked', 'Khách xin gặp người'), contact: { id: 'k1', name: 'Chị Hạnh', firstSeenAt: now, state: 'allowed', avatarFileId: null },
    replyWindow: { state: 'none' }, bot: BOT, bots: [BOT], staff: [], humanUntil: null, overrideToday: false, messages, hasOlder: false, room: null, joinRoom: null,
    handoff: HANDOFF, workHours: null, ...over,
  }
}
function inboxSetup(d: ReturnType<typeof detail>) {
  const calls: Array<[string, unknown]> = []
  const rec = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { calls.push([name, i]); return typeof out === 'function' ? (out as (x: unknown) => unknown)(i) : out })
  const rows = [row('t1', 'Chị Hạnh', 'asked', 'Khách xin gặp người', true), row('t2', 'Anh Quân', 'buying', 'Muốn mua')]
  const rpc = { channels: {
    inbox: rec('inbox', (i: { reason?: string }) => ({ items: i.reason ? rows.filter((r) => r.reason === i.reason) : rows, counts: { all: 2, needs: 2, mine: 0, strangers: 0, groups: 0 }, next: null })),
    thread: rec('thread', d), send: rec('send', { ok: true }), typing: rec('typing', { ok: true }), summary: rec('summary', { show: true, off: false, unread: 0, needs: 2, alerts: [] }), markRead: rec('markRead', { ok: true }), takeover: rec('takeover', { ok: true }),
    customerFiles: rec('customerFiles', []), list: rec('list', { mine: [], staffed: [] }),
  } }
  mountRpc(rpc, <Inbox threadId="t1" />)
  return { calls }
}

test('Danh sách: nhãn lý do và "Đã nhắc"; hàng chip lọc gọi inbox với reason', async () => {
  const { calls } = inboxSetup(detail())
  await waitFor(() => expect(document.querySelector('.ib-row')).toBeTruthy())
  const r = document.querySelector('.ib-row') as HTMLElement
  expect(within(r).getByText('Khách xin gặp người')).toBeTruthy()
  expect(within(r).getByText('Đã nhắc')).toBeTruthy()
  const chips = await screen.findByRole('group', { name: 'Lọc theo lý do' })
  expect(within(chips).getByRole('button', { name: 'Mọi lý do' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(within(chips).getByRole('button', { name: 'Muốn mua' }))
  await waitFor(() => expect(calls.some(([n, i]) => n === 'inbox' && (i as { reason?: string }).reason === 'buying')).toBe(true))
  await waitFor(() => expect(screen.queryAllByText('Anh Quân').length).toBeGreaterThan(0))
  expect(screen.queryAllByText('Khách xin gặp người').some((e) => e.closest('.ib-row'))).toBe(false)
})

test('Hội thoại: thẻ chuyển người ở cuối, "Dùng câu này" điền ô soạn mà không gửi; dải Ngoài giờ làm việc', async () => {
  const { calls } = inboxSetup(detail({ workHours: { inside: false, openLabel: '08:00 ngày mai' } }))
  expect(await screen.findByRole('region', { name: 'Bot chuyển cho bạn' })).toBeTruthy()
  expect(screen.getByText('Ngoài giờ làm việc')).toBeTruthy()
  expect(screen.getByText(/mở lại lúc 08:00 ngày mai/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Dùng câu này' }))
  expect((screen.getByPlaceholderText('Trả lời thay bot') as HTMLTextAreaElement).value).toBe(HANDOFF.suggestedReply)
  expect(calls.some(([n]) => n === 'send')).toBe(false)
})

test('Hội thoại: không hiện thẻ khi người trực đã trả lời sau thẻ; tin thoại hiện bong bóng', async () => {
  const later = new Date(now.getTime() + 60_000)
  inboxSetup(detail({ handoff: { ...HANDOFF, createdAt: now } }, [
    msg('m1', 'in', null, { file: { id: 'f1', name: 'v.ogg', mime: 'audio/ogg', size: 9 }, voice: { state: 'done', seconds: 23, transcript: 'Chị muốn đổi áo' } }),
    msg('m2', 'out', 'Dạ em đây', { sender: 'staff', senderName: 'Lan', createdAt: later }),
  ]))
  expect(await screen.findByText('Chị muốn đổi áo')).toBeTruthy()
  expect(screen.getByText('Phiên âm tự động, có thể sai')).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Bot chuyển cho bạn' })).toBeNull()
})

test('Ô soạn: nhịp gõ gọi channels.typing tối đa 5 giây một lần; xoá chữ hoặc gửi thì typing:false; dòng "Bot đang chờ bạn gõ xong"', async () => {
  let t = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => t)
  const { calls } = inboxSetup(detail())
  const box = (await screen.findByPlaceholderText('Trả lời thay bot')) as HTMLTextAreaElement
  const typing = () => calls.filter(([n]) => n === 'typing').map(([, i]) => i)
  expect(screen.queryByText('Bot đang chờ bạn gõ xong')).toBeNull()
  fireEvent.change(box, { target: { value: 'D' } })
  await waitFor(() => expect(typing()).toEqual([{ threadId: 't1', typing: true }]))
  expect(screen.getByText('Bot đang chờ bạn gõ xong')).toBeTruthy()
  t += 2_000
  fireEvent.change(box, { target: { value: 'Dạ' } })
  expect(typing().length).toBe(1)
  t += 4_000
  fireEvent.change(box, { target: { value: 'Dạ em' } })
  await waitFor(() => expect(typing().length).toBe(2))
  fireEvent.change(box, { target: { value: '' } })
  await waitFor(() => expect(typing().at(-1)).toEqual({ threadId: 't1', typing: false }))
  expect(screen.queryByText('Bot đang chờ bạn gõ xong')).toBeNull()
  t += 6_000
  fireEvent.change(box, { target: { value: 'Xin chào' } })
  await waitFor(() => expect(typing().at(-1)).toEqual({ threadId: 't1', typing: true }))
  fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(calls.some(([n]) => n === 'send')).toBe(true))
  await waitFor(() => expect(typing().at(-1)).toEqual({ threadId: 't1', typing: false }))
})

test('ModulesAdmin: đang tải thì ghi Đang tải…', () => {
  mountRpc({ admin: { features: { get: vi.fn(() => new Promise(() => {})) } } }, <ModulesAdmin />)
  expect(screen.getByText('Đang tải…')).toBeTruthy()
})
