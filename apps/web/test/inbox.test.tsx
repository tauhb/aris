import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import type { InboxThreadT } from '@aris/contracts'
import { RpcContext, type Rpc } from '../src/lib/rpc.ts'
import { Inbox } from '../src/inbox/Inbox.tsx'
import { resetWidth, setWidth } from './media.ts'

afterEach(resetWidth)

const TIN = { id: 'b1', name: 'Tín', mascot: 'lam' }
const now = new Date()
const hanh = { roomId: null as string | null, id: 't1', channelId: 'c1', channelKind: 'telegram' as const, channelName: 'Shop An Phát', kind: 'direct' as InboxThreadT['kind'], title: 'Chị Hạnh', state: 'needs_human' as InboxThreadT['state'], needsHuman: true, stranger: false, lastText: 'Cho chị gặp nhân viên', lastAt: now, unread: true, assignee: { id: 'lan', name: 'Lan' } as InboxThreadT['assignee'] }
const anh = { ...hanh, id: 't2', title: 'Ngọc Ánh', state: 'bot' as const, needsHuman: false, stranger: true, assignee: null }
const quan = { ...hanh, id: 't3', title: 'Anh Quân' }
const msg = (id: string, sender: 'contact' | 'bot' | 'staff' | 'system', text: string, o: Partial<{ draft: boolean; failed: boolean; senderName: string }> = {}) =>
  ({ bot: null as { id: string; name: string; mascot: string } | null, id, direction: sender === 'contact' ? 'in' : 'out', sender, senderName: o.senderName ?? (sender === 'contact' ? 'Chị Hạnh' : null), text, file: null, draft: !!o.draft, failed: !!o.failed, pending: false, contactId: null as string | null, createdAt: now, failText: null as string | null })
const detail = (t: Omit<typeof hanh, 'channelKind'> & { channelKind: InboxThreadT['channelKind'] }, messages: ReturnType<typeof msg>[]) => ({ ...t, contact: { id: 'k1', name: t.title, firstSeenAt: now, state: t.stranger ? 'new' : 'allowed', avatarFileId: null }, avatarFileId: null, replyWindow: { state: 'none', until: null }, bot: TIN, bots: [TIN], staff: [{ id: 'lan', name: 'Lan' }, { id: 'minh', name: 'Minh' }], humanUntil: null, overrideToday: false, messages, hasOlder: false })

function setup(threadId: string | null, over: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown]> = []
  const rec = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { calls.push([name, i]); return typeof out === 'function' ? (out as (x: unknown) => unknown)(i) : out })
  const threads: Record<string, unknown> = {
    t1: detail(hanh, [msg('m1', 'contact', 'Cho chị hỏi giá'), msg('m2', 'bot', 'Dạ bàn gỗ sồi 4,5 triệu ạ')]),
    t2: detail(anh, [msg('m3', 'contact', 'Shop ơi', { senderName: 'Ngọc Ánh' })]),
    t3: detail(quan, [msg('m4', 'bot', 'Tin lỗi', { failed: true }), msg('m5', 'bot', 'Nháp trả lời', { draft: true })]),
  }
  const rpc = { channels: {
    inbox: rec('inbox', (i: { filter: string }) => ({ items: i.filter === 'strangers' ? [anh] : i.filter === 'needs' ? [hanh, quan] : [hanh, anh, quan], counts: { all: 3, needs: 2, mine: 0, strangers: 1, groups: 0 }, next: null })),
    thread: rec('thread', (i: { threadId: string }) => threads[i.threadId]),
    send: rec('send', { ok: true }), takeover: rec('takeover', { ok: true }), release: rec('release', { ok: true }), assign: rec('assign', { ok: true }), setBot: rec('setBot', { ok: true }),
    allowStranger: rec('allowStranger', { ok: true }), block: rec('block', { ok: true }), approveGroup: rec('approveGroup', { ok: true }), rejectGroup: rec('rejectGroup', { ok: true }),
    overrideToday: rec('overrideToday', { ok: true }), retry: rec('retry', { ok: true }), draftSend: rec('draftSend', { ok: true }), draftDiscard: rec('draftDiscard', { ok: true }),
    markRead: rec('markRead', { ok: true }), typing: rec('typing', { ok: true }), summary: rec('summary', { show: true, off: false, unread: 0, needs: 2, alerts: [] }), customerFiles: rec('customerFiles', []), list: rec('list', { mine: [], staffed: [] }), ...over,
  } } as unknown as Rpc
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc}><Inbox threadId={threadId} /></RpcContext.Provider></QueryClientProvider>)
  return { calls }
}

test('1440: tiêu đề, tab Cần người, dòng Chị Hạnh có logo Telegram và nhãn Cần người; mở hội thoại thì đánh dấu đã đọc', async () => {
  const { calls } = setup('t1')
  expect(screen.getByRole('heading', { name: 'Hội thoại khách' })).toBeTruthy()
  await waitFor(() => expect(screen.getByRole('tab', { name: /Cần người/ }).getAttribute('aria-selected')).toBe('true'))
  const row = (await screen.findAllByText('Chị Hạnh'))[0]!.closest('.ib-row') as HTMLElement
  expect(within(row).getByText('Cần người')).toBeTruthy()
  expect(row.querySelector('.ch-logo svg path')).toBeTruthy()
  expect(await screen.findByText('Dạ bàn gỗ sồi 4,5 triệu ạ')).toBeTruthy()
  expect(screen.getByPlaceholderText('Trả lời thay bot')).toBeTruthy()
  expect(screen.getByText('Phụ trách')).toBeTruthy()
  await waitFor(() => expect(calls.some(([n, i]) => n === 'markRead' && (i as { threadId: string }).threadId === 't1')).toBe(true))
})

test('đang tải: danh sách và hội thoại hiện "Đang tải…", không hiện câu trống', () => {
  const never = () => new Promise(() => {})
  setup('t1', { inbox: never, thread: never })
  expect(within(screen.getByRole('region', { name: 'Danh sách hội thoại' })).getByText('Đang tải…')).toBeTruthy()
  expect(within(document.querySelector('.ib-conv') as HTMLElement).getByText('Đang tải…')).toBeTruthy()
  expect(screen.queryByText('Chưa có hội thoại nào.')).toBeNull()
})

test('Tiếp quản, Chặn, trả lời thay bot', async () => {
  const { calls } = setup('t1')
  // Nút ở đầu hội thoại (390) và ở cột phải (1440) cùng chữ; bấm nút cột phải.
  fireEvent.click((await screen.findAllByRole('button', { name: 'Tiếp quản' })).at(-1)!)
  await waitFor(() => expect(calls.some(([n]) => n === 'takeover')).toBe(true))
  fireEvent.change(screen.getByPlaceholderText('Trả lời thay bot'), { target: { value: 'Dạ em Lan đây' } })
  fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'send')?.[1]).toEqual({ threadId: 't1', text: 'Dạ em Lan đây' }))
  fireEvent.click(screen.getByRole('button', { name: 'Chặn' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'block')?.[1]).toEqual({ threadId: 't1' }))
})

test('nháp chờ duyệt có Bỏ, Sửa, Gửi; tin lỗi có Gửi lại; Tiếp quản thành nút phụ', async () => {
  const { calls } = setup('t3')
  const draft = (await screen.findByText('Nháp chờ duyệt')).closest('.ib-draft') as HTMLElement
  for (const b of ['Bỏ', 'Sửa', 'Gửi']) expect(within(draft.parentElement!).getByRole('button', { name: b })).toBeTruthy()
  fireEvent.click(within(draft.parentElement!).getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'draftSend')?.[1]).toEqual({ messageId: 'm5' }))
  fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'retry')?.[1]).toEqual({ messageId: 'm4' }))
  expect(screen.getAllByRole('button', { name: 'Tiếp quản' }).some((b) => b.className.includes('btn-primary'))).toBe(false)
})

test('review cuối N2: nháp do bot kênh người xem không trực (draftMine=false) không có Bỏ/Sửa/Gửi', async () => {
  const other = { ...msg('m6', 'bot', 'Nháp của Mai', { draft: true }), draftMine: false }
  setup('t3', { thread: vi.fn(async () => detail(quan, [other])) })
  const draft = (await screen.findByText('Nháp chờ duyệt')).closest('.ib-draft') as HTMLElement
  expect(within(draft.parentElement!).queryByRole('button', { name: 'Gửi' })).toBeNull()
  expect(within(draft.parentElement!).queryByRole('button', { name: 'Bỏ' })).toBeNull()
  expect(within(draft.parentElement!).queryByRole('button', { name: 'Sửa' })).toBeNull()
})

test('Ai đang nhắn tới: chọn bot rồi Cho bot trả lời; Chặn', async () => {
  const { calls } = setup('t2')
  fireEvent.click(await screen.findByRole('button', { name: 'Cho bot trả lời' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'allowStranger')?.[1]).toEqual({ threadId: 't2', botId: 'b1' }))
  expect(screen.getByRole('button', { name: 'Chặn' })).toBeTruthy()
})

test('nhóm chờ duyệt chỉ có Duyệt/Từ chối; không Tiếp quản, không Trả cho bot, ô soạn khoá', async () => {
  const nhom = { ...hanh, id: 't4', kind: 'group' as const, title: 'Nhóm Sỉ', state: 'pending_group' as const, needsHuman: false }
  const { calls } = setup('t4', { thread: vi.fn(async () => ({ ...detail(nhom, []), contact: null })) })
  fireEvent.click(await screen.findByRole('button', { name: 'Duyệt' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'approveGroup')?.[1]).toEqual({ threadId: 't4', botId: 'b1' }))
  expect(screen.getByRole('button', { name: 'Từ chối' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Tiếp quản' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Trả cho bot' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Cho bot trả lời' })).toBeNull()
  expect((screen.getByPlaceholderText('Trả lời thay bot') as HTMLTextAreaElement).disabled).toBe(true)
})

test('Trả cho bot chỉ khi đang do người tiếp quản', async () => {
  setup('t1')
  await screen.findAllByRole('button', { name: 'Tiếp quản' })
  expect(screen.queryByRole('button', { name: 'Trả cho bot' })).toBeNull()
})

test('đang tiếp quản: Trả cho bot là nút chính, không còn Tiếp quản', async () => {
  const human = { ...hanh, state: 'human' as const, needsHuman: false }
  const { calls } = setup('t1', { thread: vi.fn(async () => detail(human, [msg('m1', 'staff', 'Dạ em Lan đây', { senderName: 'Lan' })])) })
  fireEvent.click(await screen.findByRole('button', { name: 'Trả cho bot' }))
  await waitFor(() => expect(calls.some(([n]) => n === 'release')).toBe(true))
  expect(screen.queryByRole('button', { name: 'Tiếp quản' })).toBeNull()
})

test('API từ chối gán bot: hiện câu lỗi tiếng Việt của API', async () => {
  setup('t2', { allowStranger: vi.fn(async () => { throw new Error('Chỉ chủ bot hoặc quản trị gán được bot') }) })
  fireEvent.click(await screen.findByRole('button', { name: 'Cho bot trả lời' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Chỉ chủ bot hoặc quản trị gán được bot')
})

test('phân trang hộp thư: Tải thêm gửi before là mốc dòng cuối, nối trang khử trùng theo id', async () => {
  const next = new Date('2026-11-10T00:00:00Z')
  const seen: Array<Date | undefined> = []
  setup(null, {
    inbox: vi.fn(async (i: { before?: Date }) => {
      seen.push(i.before)
      return i.before ? { items: [quan, { ...anh, id: 't9', title: 'Chị Mai' }], counts: { all: 4, needs: 0, mine: 0, strangers: 0, groups: 0 }, next: null }
        : { items: [hanh, quan], counts: { all: 4, needs: 0, mine: 0, strangers: 0, groups: 0 }, next }
    }),
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Tải thêm' }))
  expect(await screen.findByText('Chị Mai')).toBeTruthy()
  expect(seen).toContainEqual(next)
  expect(screen.getAllByText('Anh Quân')).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Tải thêm' })).toBeNull()
})

test('Cho khách: ghi chú, Thêm tệp chỉ nhận loại khách đọc được, xoá tệp đang chờ gửi hiện lỗi của API', async () => {
  const { CustomerFiles } = await import('../src/shell/CustomerFiles.tsx')
  const list = vi.fn(async () => ({ items: [{ id: 'f1', name: 'bang-gia.pdf', mime: 'application/pdf', size: 10, createdAt: now }], total: 1 }))
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: 'Tệp đang nằm trong tin chờ gửi, thử lại sau' }), { status: 409 }))
  vi.stubGlobal('fetch', fetchMock)
  const rpc = { files: { list } } as unknown as Rpc
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc}><CustomerFiles bot={{ id: 'b1' }} canEdit /></RpcContext.Provider></QueryClientProvider>)
  expect(screen.getByText('Khách đọc được các tệp này')).toBeTruthy()
  expect(list).toHaveBeenCalledWith({ botId: 'b1', folder: 'guest-docs', limit: 100 })
  expect(screen.getByRole('button', { name: 'Thêm tệp' })).toBeTruthy()
  expect((document.querySelector('input[type=file]') as HTMLInputElement).accept).toContain('.pdf')
  fireEvent.click(await screen.findByRole('button', { name: 'Xoá bang-gia.pdf' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Tệp đang nằm trong tin chờ gửi, thử lại sau')
  expect(fetchMock).toHaveBeenCalledWith('/api/files/f1', { method: 'DELETE', credentials: 'include' })
  vi.unstubAllGlobals()
})

test('từ chối nhóm thành công thì quay về danh sách', async () => {
  history.pushState(null, '', '/app/inbox/t4')
  const nhom = { ...hanh, id: 't4', kind: 'group' as const, title: 'Nhóm Sỉ', state: 'pending_group' as const, needsHuman: false }
  const { calls } = setup('t4', { thread: vi.fn(async () => ({ ...detail(nhom, []), contact: null })) })
  fireEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  await waitFor(() => expect(calls.some(([n]) => n === 'rejectGroup')).toBe(true))
  await waitFor(() => expect(location.pathname).toBe('/app/inbox'))
})

test('hội thoại không còn (NOT_FOUND): không thử lại, quay về danh sách', async () => {
  history.pushState(null, '', '/app/inbox/t9')
  const thread = vi.fn(async () => { throw Object.assign(new Error('Không có hội thoại này'), { code: 'NOT_FOUND' }) })
  setup('t9', { thread })
  await waitFor(() => expect(location.pathname).toBe('/app/inbox'))
  expect(thread.mock.calls.length).toBeLessThanOrEqual(2)
})

test('"Chọn bot" chỉ mở cột thông tin (bấm lần hai vẫn mở); nút tên khách có aria-expanded và bật/tắt', async () => {
  setup('t2')
  const name = await screen.findByTitle('Thông tin khách')
  expect(name.getAttribute('aria-expanded')).toBe('false')
  const choose = screen.getByRole('button', { name: 'Chọn bot' })
  fireEvent.click(choose); fireEvent.click(choose)
  expect(name.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector('.inbox')!.className).toContain('side-open')
  fireEvent.click(name)
  expect(name.getAttribute('aria-expanded')).toBe('false')
})

test('ngăn nổi (768–899): mở thì focus nút ×, Escape đóng và trả focus về nút tên khách', async () => {
  setWidth(800)
  setup('t1')
  const name = await screen.findByTitle('Thông tin khách')
  await screen.findByText('Phụ trách')
  name.focus()
  fireEvent.click(name)
  const x = within(document.getElementById('ib-side')!).getByRole('button', { name: 'Đóng' })
  await waitFor(() => expect(document.activeElement).toBe(x))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(name.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(name)
})

test('hội thoại không có bot: ô Bot để trống "—"; giới hạn đã cho tiếp hôm nay thì ẩn nút Cho tiếp hôm nay', async () => {
  const lim = { ...hanh, state: 'limited' as const, needsHuman: false }
  setup('t1', { thread: vi.fn(async () => ({ ...detail(lim, []), bot: null, overrideToday: true })) })
  const sel = await screen.findByRole('combobox', { name: 'Bot' }) as HTMLSelectElement
  expect(sel.value).toBe('')
  expect(sel.options[0]!.textContent).toBe('—')
  expect(screen.queryByRole('button', { name: 'Cho tiếp hôm nay' })).toBeNull()
})

test('nhiều kênh: ô lọc kênh là menu có số Zalo che; chọn từng kênh gửi đúng channelId, "Mọi kênh" bỏ channelId; dòng có tên kênh', async () => {
  const ch = (id: string, kind: 'telegram' | 'zalo_personal', name: string, externalLabel: string | null) => ({ id, kind, name, externalRef: null, externalLabel, status: 'connected', defaultBot: TIN, role: 'owner' })
  const kho = { ...hanh, channelId: 'z2', channelKind: 'zalo_personal' as const, channelName: 'An Phát Kho' }
  const { calls } = setup(null, {
    list: vi.fn(async () => ({ mine: [ch('c1', 'telegram', 'Shop An Phát', null), ch('z1', 'zalo_personal', 'An Phát Shop', '0912 *** 456'), ch('z2', 'zalo_personal', 'An Phát Kho', '0987 *** 321'), ch('z3', 'zalo_personal', 'An Phát CSKH', '0988 *** 120')], staffed: [] })),
    inbox: vi.fn(async (i: unknown) => { calls.push(['inbox', i]); return { items: [kho], counts: { all: 1, needs: 1, mine: 0, strangers: 0, groups: 0 }, next: null } }),
  })
  const btn = await screen.findByRole('button', { name: 'Kênh' })
  expect(btn.textContent).toBe('Mọi kênh')
  const row = (await screen.findByText('Chị Hạnh')).closest('.ib-row') as HTMLElement
  expect(within(row).getByText('An Phát Kho')).toBeTruthy()
  const open = () => { fireEvent.click(screen.getByRole('button', { name: 'Kênh' })); return screen.getByRole('menu') }
  const lastChannel = () => (calls.filter(([n]) => n === 'inbox').at(-1)?.[1] as { channelId?: string })
  let menu = open()
  expect(within(menu).getAllByRole('menuitemradio').map((o) => o.textContent)).toEqual(['Mọi kênh', 'Shop An Phát', 'An Phát Shop · 0912 *** 456', 'An Phát Kho · 0987 *** 321', 'An Phát CSKH · 0988 *** 120'])
  expect(within(menu).getByRole('menuitemradio', { name: 'Mọi kênh' }).getAttribute('aria-checked')).toBe('true')
  for (const [name, id] of [[/An Phát Shop/, 'z1'], [/An Phát Kho/, 'z2'], [/An Phát CSKH/, 'z3'], [/Shop An Phát/, 'c1']] as const) {
    fireEvent.click(within(menu).getByRole('menuitemradio', { name }))
    await waitFor(() => expect(lastChannel().channelId).toBe(id))
    expect(screen.queryByRole('menu')).toBeNull()
    menu = open()
    expect(within(menu).getByRole('menuitemradio', { name }).getAttribute('aria-checked')).toBe('true')
  }
  fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Mọi kênh' }))
  await waitFor(() => expect(lastChannel().channelId).toBeUndefined())
  open()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
})

test('review cuối: hai kênh trùng tên: dòng hội thoại và nút lọc kèm số che; phím: mở focus mục chọn, mũi tên, Esc/chọn trả focus về nút', async () => {
  const ch = (id: string, name: string, externalLabel: string) => ({ id, kind: 'zalo_personal', name, externalRef: null, externalLabel, status: 'connected', defaultBot: TIN, role: 'owner' })
  const kho = { ...hanh, channelId: 'z2', channelKind: 'zalo_personal' as const, channelName: 'An Phát' }
  setup(null, {
    list: vi.fn(async () => ({ mine: [ch('z1', 'An Phát', '0912 *** 456'), ch('z2', 'An Phát', '0987 *** 321'), ch('z3', 'An Phát Sỉ', '0988 *** 120')], staffed: [] })),
    inbox: vi.fn(async () => ({ items: [kho], counts: { all: 1, needs: 1, mine: 0, strangers: 0, groups: 0 }, next: null })),
  })
  const row = (await screen.findByText('Chị Hạnh')).closest('.ib-row') as HTMLElement
  await waitFor(() => expect(within(row).getByText('An Phát · 0987 *** 321')).toBeTruthy())
  const btn = screen.getByRole('button', { name: 'Kênh' })
  fireEvent.click(btn)
  const menu = screen.getByRole('menu')
  await waitFor(() => expect(document.activeElement).toBe(within(menu).getByRole('menuitemradio', { name: 'Mọi kênh' })))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(within(menu).getByRole('menuitemradio', { name: 'An Phát · 0912 *** 456' }))
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
  fireEvent.click(btn)
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'An Phát · 0987 *** 321' }))
  expect(document.activeElement).toBe(btn)
  await waitFor(() => expect(btn.textContent).toBe('An Phát · 0987 *** 321'))
  fireEvent.click(btn)
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitemradio', { name: 'An Phát Sỉ · 0988 *** 120' }))
  await waitFor(() => expect(btn.textContent).toBe('An Phát Sỉ'))
})

test('nhãn loại kênh Zalo: Zalo Bot hiện cạnh tên ở danh sách và đầu hội thoại (logo Zalo dùng chung nên cần chữ phân biệt)', async () => {
  setup('t1', { inbox: vi.fn(async () => ({ items: [{ ...hanh, channelKind: 'zalo_bot' as const }], counts: { all: 1, needs: 1, mine: 0, strangers: 0, groups: 0 }, next: null })), thread: vi.fn(async () => detail({ ...hanh, channelKind: 'zalo_bot' as const }, [msg('m1', 'contact', 'Chị hỏi')])) })
  await waitFor(() => expect(screen.getAllByText('Zalo Bot').length).toBeGreaterThanOrEqual(2))
})

test('6E2: dòng thời hạn dưới đầu hội thoại; hết hạn thì khoá ô soạn', async () => {
  const until = new Date(Date.now() + 4.5 * 86_400_000)
  setup('t1', { thread: vi.fn(async () => ({ ...detail({ ...hanh, channelKind: 'messenger' as const }, [msg('m1', 'contact', 'Chị hỏi')]), replyWindow: { state: 'human', until } })) })
  expect(await screen.findByText('Chỉ người trực trả lời được, còn 5 ngày')).toBeTruthy()
  cleanup()
  setup('t1', { thread: vi.fn(async () => ({ ...detail({ ...hanh, channelKind: 'messenger' as const }, []), replyWindow: { state: 'closed', until: null } })) })
  expect(await screen.findByText('Đã hết hạn trả lời')).toBeTruthy()
  expect((screen.getByPlaceholderText('Trả lời thay bot') as HTMLTextAreaElement).disabled).toBe(true)
})

test('6E2: Zalo OA ngoài khoảng miễn phí: Gửi mở hộp "Tin này Zalo tính phí"; Huỷ không gửi; Gửi gửi kèm paid', async () => {
  const until = new Date(Date.now() + 6 * 86_400_000)
  const { calls } = setup('t1', { thread: vi.fn(async () => ({ ...detail({ ...hanh, channelKind: 'zalo_oa' as const }, [msg('m1', 'contact', 'Chị hỏi')]), replyWindow: { state: 'paid', until } })) })
  fireEvent.change(await screen.findByPlaceholderText('Trả lời thay bot'), { target: { value: 'Dạ em gửi báo giá' } })
  fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  const box = await screen.findByRole('alertdialog', { name: 'Tin này Zalo tính phí' })
  expect(within(box).getByText('Khách nhắn đã quá 48 giờ, hoặc OA đã gửi đủ 8 tin miễn phí.')).toBeTruthy()
  fireEvent.click(within(box).getByRole('button', { name: 'Huỷ' }))
  expect(calls.some(([n]) => n === 'send')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Tin này Zalo tính phí' })).getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(calls.find(([n]) => n === 'send')?.[1]).toEqual({ threadId: 't1', text: 'Dạ em gửi báo giá', paid: true }))
  expect(screen.getAllByText('Zalo OA').length).toBeGreaterThan(0)
})

test('6E2: tin gửi lỗi có câu riêng: khách chặn thì hiện câu kèm "Gửi lại"; hết hạn thì không có "Gửi lại"', async () => {
  setup('t1', { thread: vi.fn(async () => detail(hanh, [{ ...msg('m9', 'bot', 'Tin bot', { failed: true }), failText: 'Khách không nhận tin nữa' }, { ...msg('m10', 'staff', 'Tin cũ', { failed: true }), failText: 'Đã hết hạn trả lời' }])) })
  expect(await screen.findByText('Khách không nhận tin nữa')).toBeTruthy()
  expect(screen.getByText('Đã hết hạn trả lời')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Gửi lại' })).toHaveLength(1)
})

const MAI = { id: 'b2', name: 'Mai', mascot: 'tron' }
const room = { id: 'r1', audience: 'guest' as const, title: 'Khách sỉ An Phát', platform: 'telegram' as const, listen: 'all' as const, instructions: 'Chỉ báo giá sỉ', autoPolicy: 'digest' as const, digestHours: 6 as const,
  bots: [{ channelId: 'c2', channelName: 'Mai An Phát', bot: MAI, primary: true }, { channelId: 'c1', channelName: 'Shop An Phát', bot: TIN, primary: false }],
  automated: [{ contactId: 'k9', name: 'Bot đơn hàng', source: 'manual' as const }], owner: null, canEdit: true, privacyHint: true }
const group = { ...hanh, id: 'tg', kind: 'group' as const, title: 'Khách sỉ An Phát', state: 'bot' as const, needsHuman: false, roomId: 'r1' }
const roomDetail = () => ({ ...detail(group, [
  { ...msg('g1', 'contact', 'máy in lỗi', { senderName: 'Anh Quân' }), contactId: 'k1' },
  { ...msg('g2', 'bot', 'Để @Tín bên kỹ thuật giúp anh'), bot: MAI },
  { ...msg('g3', 'bot', 'Dạ em xem giúp anh'), bot: TIN },
  { ...msg('g4', 'staff', 'Tóm tắt tin tự động\n2 đơn đã giao'), sender: 'system' as const, direction: 'out' as const },
]), contact: null, room, joinRoom: null })

/** Thủ tục ghi đè của setup không đi qua bộ ghi `rec`: tự ghi vào `seen`. */
const seen: Array<[string, unknown]> = []
const fn = (name: string, out: unknown) => vi.fn(async (i?: unknown) => { seen.push([name, i]); return out })

test('6E3: khối Phòng — bot chính, đổi bot chính qua menu, Mọi tin + dòng privacy, hướng dẫn, gom 6 giờ, bỏ đánh dấu; tên bot trên bong bóng; ghi chú hệ thống', async () => {
  seen.length = 0
  setup('tg', { thread: fn('thread', roomDetail()), roomUpdate: fn('roomUpdate', room), markAutomated: fn('markAutomated', { ok: true }) })
  const calls = seen
  const side = await screen.findByRole('region', { name: 'Phòng' })
  expect(within(side).getByText('Bot chính')).toBeTruthy()
  expect(within(side).getByRole('button', { name: 'Mọi tin' }).getAttribute('aria-pressed')).toBe('true')
  expect(within(side).getByText('Bot chính cần tắt privacy mode (BotFather) hoặc là quản trị nhóm để đọc mọi tin.')).toBeTruthy()
  expect((within(side).getByLabelText('Hướng dẫn phòng') as HTMLTextAreaElement).value).toBe('Chỉ báo giá sỉ')
  expect((within(side).getByLabelText('Người gửi tự động') as HTMLSelectElement).value).toBe('digest:6')
  fireEvent.click(within(side).getByRole('button', { name: /Tín/ }))
  fireEvent.click(await within(side).findByRole('menuitem', { name: 'Đặt làm bot chính' }))
  await waitFor(() => expect(calls.filter(([n]) => n === 'roomUpdate').length).toBe(1))
  await waitFor(() => expect((within(side).getByLabelText('Người gửi tự động') as HTMLSelectElement).disabled).toBe(false))
  fireEvent.change(within(side).getByLabelText('Người gửi tự động'), { target: { value: 'digest:3' } })
  await waitFor(() => expect(calls.filter(([n]) => n === 'roomUpdate').length).toBe(2))
  await waitFor(() => expect((within(side).getByRole('button', { name: 'Bỏ đánh dấu Bot đơn hàng' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(within(side).getByRole('button', { name: 'Bỏ đánh dấu Bot đơn hàng' }))
  await waitFor(() => expect(calls.filter(([n]) => n === 'roomUpdate').map(([, i]) => (i as { patch: unknown }).patch)).toEqual([{ primaryChannelId: 'c1' }, { autoPolicy: 'digest', digestHours: 3 }]))
  await waitFor(() => expect(calls.some(([n, i]) => n === 'markAutomated' && (i as { automated: boolean }).automated === false)).toBe(true))
  expect(screen.getAllByText('Mai').length).toBeGreaterThan(0)
  expect(screen.getByText('@Tín').className).toContain('ib-at')
  expect(screen.getByRole('note').textContent).toContain('2 đơn đã giao')
  fireEvent.click(screen.getByRole('button', { name: 'Đánh dấu là tự động' }))
  await waitFor(() => expect(calls.some(([n, i]) => n === 'markAutomated' && (i as { automated: boolean; contactId: string }).automated && (i as { contactId: string }).contactId === 'k1')).toBe(true))
})

test('6E3: nhóm chờ duyệt của bot mới vào phòng sẵn có: khối "Vào phòng sẵn có Khách sỉ An Phát" trên ô chọn bot', async () => {
  const pend = { ...detail({ ...group, state: 'pending_group' as const, roomId: null }, []), contact: null, room: null, joinRoom: { title: 'Khách sỉ An Phát' } }
  setup('tg', { thread: vi.fn(async () => pend) })
  expect(await screen.findByText('Vào phòng sẵn có Khách sỉ An Phát')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Duyệt' })).toBeTruthy()
})

test('6E3: linh vật cạnh bong bóng là của bot gửi tin đó (Mai và Tín), không phải bot của hội thoại', async () => {
  seen.length = 0
  setup('tg', { thread: fn('thread', roomDetail()) })
  await screen.findByRole('region', { name: 'Phòng' })
  const rows = Array.from(document.querySelectorAll('.ib-msg.from-bot'))
  expect(rows.length).toBe(2)
  const labels = rows.map((r) => r.querySelector('svg[role="img"]')?.getAttribute('aria-label'))
  expect(labels).toEqual(['Mai', 'Tín'])
})

test('7A: ô "Tìm khách…" lọc tại chỗ theo tên không dấu; không khớp thì có câu và Xoá tìm kiếm', async () => {
  setup(null)
  await waitFor(() => expect(screen.getByRole('tab', { name: /Cần người/ }).getAttribute('aria-selected')).toBe('true'))
  await screen.findAllByText('Chị Hạnh')
  const rows = () => [...document.querySelectorAll('.ib-row .n')].map((e) => e.textContent)
  const before = rows()
  const box = screen.getByRole('searchbox', { name: 'Tìm khách…' })
  fireEvent.change(box, { target: { value: 'hanh' } })
  expect(rows()).toEqual(['Chị Hạnh'])
  fireEvent.change(box, { target: { value: 'zzz' } })
  expect(screen.getByText('Không có khách nào khớp')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(rows()).toEqual(before)
  expect(screen.getByRole('heading', { name: 'Hội thoại khách' }).className).toBe('visually-hidden')
})

test('7A: chỉ một nút Tiếp quản — đầu hội thoại khi ngăn thông tin đóng, trong ngăn khi mở; có dòng "Hôm nay"', async () => {
  setup('t1')
  const conv = await screen.findByRole('region', { name: 'Hội thoại với Chị Hạnh' })
  expect(within(conv).getByRole('button', { name: 'Tiếp quản' })).toBeTruthy()
  expect(within(conv).getByText('Hôm nay').className).toContain('day')
  fireEvent.click(within(conv).getByTitle('Thông tin khách'))
  expect(within(conv).queryByRole('button', { name: 'Tiếp quản' })).toBeNull()
  expect(within(document.getElementById('ib-side')!).getAllByRole('button', { name: 'Tiếp quản' })).toHaveLength(1)
})

test('Vịnh 1024: mở ngăn thông tin thì cột khách giữ nguyên (ngăn trượt đè)', async () => {
  setWidth(1024)
  setup('t1')
  const conv = await screen.findByRole('region', { name: 'Hội thoại với Chị Hạnh' })
  fireEvent.click(within(conv).getByTitle('Thông tin khách'))
  expect(document.querySelector('.inbox')!.classList.contains('side-open')).toBe(true)
  expect(screen.getByRole('searchbox', { name: 'Tìm khách…' })).toBeTruthy()
  expect(screen.getAllByRole('tab').length).toBeGreaterThan(0)
})

test('7A 390: danh sách có tiêu đề to "Hội thoại khách"; màn hội thoại có h1 tên khách', async () => {
  setWidth(390)
  setup('t1')
  expect(screen.getByRole('heading', { name: 'Hội thoại khách' }).className).toBe('list-title')
  expect(await screen.findByRole('heading', { level: 1, name: 'Chị Hạnh' })).toBeTruthy()
})

test('GĐ 7 P1 dọn sót 7A (d): mở hội thoại thì chỉ còn một h1 (tên khách); chưa mở thì h1 là Hội thoại khách', async () => {
  setup('t1')
  await screen.findByRole('region', { name: 'Hội thoại với Chị Hạnh' })
  expect([...document.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Chị Hạnh'])
  expect(screen.getByRole('heading', { name: 'Hội thoại khách' }).tagName).toBe('H2')
  cleanup()
  setup(null)
  expect([...document.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Hội thoại khách'])
})
