import { fireEvent, act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { useRoute } from '../src/lib/route.ts'
import { closePalette } from '../src/lib/palette.ts'
import { ADMIN_DATA } from './admin-helpers.tsx'
import { type FakeData, fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => {
  cleanup()
  act(() => closePalette())
  resetWidth(); history.replaceState(null, '', '/')
  localStorage.clear(); delete document.documentElement.dataset.theme
})

// Shell nhận route như App (chép từ frame.test).
function Routed() {
  const r = useRoute()
  return <Shell botId={r.name === 'app' ? r.botId : null} groupId={r.name === 'app' ? r.groupId : undefined} inbox={r.name === 'app' ? r.inbox : undefined} admin={r.name === 'admin' ? r.section : undefined} page={r.name === 'app' ? r.page : undefined} />
}
function mountRouted(path: string, w: number, over: Partial<FakeData> = {}) {
  setWidth(w)
  history.replaceState(null, '', path)
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA, ...over })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
  return f
}
const openNewBot = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo mới' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bot mới' }))
  expect(await screen.findByRole('dialog', { name: 'Bot mới' })).toBeTruthy()
}
const openPaletteByKey = async () => {
  await userEvent.keyboard('{Meta>}k{/Meta}')
  return screen.findByRole('dialog', { name: 'Tìm nhanh' })
}
const input = (dlg: HTMLElement) => within(dlg).getByRole('combobox', { name: 'Tìm nhanh' }) as HTMLInputElement
const selected = (dlg: HTMLElement) => within(dlg).getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')
const guest = { id: 't1', channelId: 'c1', channelKind: 'zalo_oa' as const, channelName: 'Zalo OA', kind: 'direct' as const, title: 'Nguyễn Thu Hà', spaceName: null }

test('⌘K mở bảng (combobox, listbox); ⌘K lần nữa hay Esc đóng; focus trả về chỗ cũ', async () => {
  mountRouted('/app/b2', 1440)
  const box = await screen.findByLabelText('Tin nhắn')
  box.focus()
  await userEvent.keyboard('{Meta>}k{/Meta}')
  const dlg = await screen.findByRole('dialog', { name: 'Tìm nhanh' })
  const inp = input(dlg)
  expect(document.activeElement).toBe(inp)
  expect(inp.getAttribute('aria-controls')).toBe(within(dlg).getByRole('listbox').id)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  expect(document.activeElement).toBe(box)
  await userEvent.keyboard('{Control>}k{/Control}')
  expect(await screen.findByRole('dialog', { name: 'Tìm nhanh' })).toBeTruthy()
  await userEvent.keyboard('{Control>}k{/Control}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
})

test('đang có hộp thoại khác thì ⌘K không mở bảng', async () => {
  mountRouted('/app/b1', 1440)
  await openNewBot()
  await userEvent.keyboard('{Meta>}k{/Meta}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Bot mới' })).toBeTruthy()
})

test('chưa gõ: Gần đây (bot vừa mở) rồi Lệnh nhanh; dòng đầu được chọn sẵn', async () => {
  mountRouted('/app/b2', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Lan' })
  const dlg = await openPaletteByKey()
  expect(await within(dlg).findByRole('group', { name: 'Gần đây' })).toBeTruthy()
  const opts = within(dlg).getAllByRole('option')
  expect(opts[0]!.textContent).toMatch(/Lan/)
  expect(opts[0]!.getAttribute('aria-selected')).toBe('true')
  expect(within(within(dlg).getByRole('group', { name: 'Lệnh nhanh' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['Bot mới', 'Nhóm mới', 'Lịch việc mới', 'Skill mới', expect.stringMatching(/^Đổi sang giao diện/), expect.stringMatching(/^Mật độ danh sách/)])
})

test('gõ tên bot không dấu, mũi tên chọn, Enter đi tới bot và đóng bảng', async () => {
  mountRouted('/app/b1', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('lan')
  const lan = await within(dlg).findByRole('option', { name: /^Lan/ })
  const opts = within(dlg).getAllByRole('option')
  expect(opts[0]).toBe(lan)
  expect(lan.getAttribute('aria-selected')).toBe('true')
  expect(input(dlg).getAttribute('aria-activedescendant')).toBe(lan.id)
  // Vòng: ArrowUp từ dòng đầu sang dòng cuối, ArrowDown từ cuối về đầu; Home/End.
  await userEvent.keyboard('{ArrowUp}')
  expect(selected(dlg)).toBe(opts.at(-1))
  expect(input(dlg).getAttribute('aria-activedescendant')).toBe(opts.at(-1)!.id)
  await userEvent.keyboard('{ArrowDown}')
  expect(selected(dlg)).toBe(opts[0])
  await userEvent.keyboard('{End}')
  expect(selected(dlg)).toBe(opts.at(-1))
  await userEvent.keyboard('{Home}')
  expect(selected(dlg)).toBe(lan)
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(location.pathname).toBe('/app/b2'))
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
})

test('Khách: dưới 2 ký tự không gọi server; ≥2 ký tự chờ 200ms rồi gọi; đang tìm; lỗi hiện câu lỗi, nhóm khác vẫn hiện', async () => {
  const f = mountRouted('/app/b1', 1440, { inboxSummary: { show: true }, inboxSearch: () => ({ items: [guest] }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const searched = () => f.calls.filter(([n, i]) => n === 'channels.inboxSearch' && 'q' in (i as object))
  let dlg = await openPaletteByKey()
  await userEvent.keyboard('h')
  await new Promise((r) => setTimeout(r, 260))
  expect(searched()).toEqual([])
  await userEvent.keyboard('a')
  expect(within(dlg).getByText('Đang tìm khách…')).toBeTruthy()
  expect(searched()).toEqual([])
  const row = await within(dlg).findByRole('option', { name: /Nguyễn Thu Hà/ })
  expect(searched()).toEqual([['channels.inboxSearch', { q: 'ha' }]])
  expect(within(dlg).queryByText('Đang tìm khách…')).toBeNull()
  // Khách là nhóm đầu (không bot nào khớp "ha"): dòng khách được chọn sẵn.
  expect(row.getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(location.pathname).toBe('/app/inbox/t1'))
  cleanup(); act(() => closePalette())

  mountRouted('/app/b1', 1440, { inboxSummary: { show: true }, inboxSearchError: true })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  dlg = await openPaletteByKey()
  await userEvent.keyboard('lan')
  expect(await within(dlg).findByText('Không tìm được khách. Thử lại sau.')).toBeTruthy()
  expect(within(within(dlg).getByRole('group', { name: 'Bot và nhóm' })).getAllByRole('option').length).toBeGreaterThan(0)
})

test('Esc còn chữ thì xoá chữ, không đóng; không khớp gì thì "Không thấy gì khớp"', async () => {
  mountRouted('/app/b1', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('zxq')
  // Tin nhắn còn đang tìm thì hiện dòng chờ; tìm xong không có gì mới báo không thấy.
  expect(await within(dlg).findByText('Không thấy gì khớp')).toBeTruthy()
  expect(within(dlg).queryAllByRole('option')).toEqual([])
  await userEvent.keyboard('{Escape}')
  expect(input(dlg).value).toBe('')
  expect(screen.getByRole('dialog', { name: 'Tìm nhanh' })).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
})

test('lệnh: Đổi giao diện áp ngay; Mật độ đổi aris.density; Bot mới mở hộp Bot mới; Lịch việc mới đi tới /app/routines', async () => {
  mountRouted('/app/b1', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  expect(document.documentElement.dataset.theme).toBe('dark')
  let dlg = await openPaletteByKey()
  await userEvent.click(within(dlg).getByRole('option', { name: 'Đổi sang giao diện sáng' }))
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  expect(document.documentElement.dataset.theme).toBe('light')

  dlg = await openPaletteByKey()
  expect(within(dlg).getByRole('option', { name: 'Đổi sang giao diện tối' })).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('option', { name: 'Mật độ danh sách: Gọn' }))
  expect(localStorage.getItem('aris.density')).toBe('compact')
  dlg = await openPaletteByKey()
  expect(within(dlg).getByRole('option', { name: 'Mật độ danh sách: Thường' })).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('option', { name: 'Bot mới' }))
  expect(await screen.findByRole('dialog', { name: 'Bot mới' })).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()

  dlg = await openPaletteByKey()
  await userEvent.keyboard('lich viec moi')
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(location.pathname).toBe('/app/routines'))
})

test('bấm gợi ý ⌘K trong ô tìm đầu cột mở bảng; ô tìm vẫn lọc tại chỗ', async () => {
  mountRouted('/app', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const search = document.querySelector('.list-search') as HTMLElement
  await userEvent.click(within(search).getByRole('button', { name: 'Tìm nhanh' }))
  expect(await screen.findByRole('dialog', { name: 'Tìm nhanh' })).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  const roster = screen.getByRole('complementary', { name: 'Nhóm và bot của bạn' })
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' }), 'lan')
  await waitFor(() => expect(within(roster).queryByRole('link', { name: /^Aris/ })).toBeNull())
  expect(within(roster).getByRole('link', { name: /^Lan/ })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
})

test('Quản trị chỉ hiện khi có quyền', async () => {
  mountRouted('/app/b1', 1440, { role: 'member' })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  let dlg = await openPaletteByKey()
  await userEvent.keyboard('thanh vien')
  await waitFor(() => expect(within(dlg).queryAllByRole('option').length + within(dlg).queryAllByText('Không thấy gì khớp').length).toBeGreaterThan(0))
  expect(within(dlg).queryByRole('option', { name: 'Quản trị › Thành viên và phòng ban' })).toBeNull()
  cleanup(); act(() => closePalette())

  mountRouted('/app/b1', 1440, { role: 'owner' })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  dlg = await openPaletteByKey()
  await userEvent.keyboard('thanh vien')
  expect(await within(dlg).findByRole('option', { name: 'Quản trị › Thành viên và phòng ban' })).toBeTruthy()
})

test('nút Quay lại chỉ vẽ ở điện thoại (không làm chỗ dừng Tab trên máy tính)', async () => {
  mountRouted('/app/b1', 1440)
  let dlg = await openPaletteByKey()
  expect(within(dlg).queryByRole('button', { name: 'Quay lại' })).toBeNull()
  cleanup(); act(() => closePalette()); resetWidth()
  mountRouted('/app/b1', 390)
  dlg = await openPaletteByKey()
  expect(within(dlg).getByRole('button', { name: 'Quay lại' })).toBeTruthy()
})

test('khu Khách chưa biết hiện hay không (summary đang tải) thì không xoá khách khỏi Gần đây', async () => {
  localStorage.setItem('aris.recent', JSON.stringify([{ kind: 'guest', id: 't1' }]))
  setWidth(1440)
  history.replaceState(null, '', '/app/b2')
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA })
  ;(f.rpc.channels as unknown as { summary: () => Promise<never> }).summary = () => new Promise(() => {})
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
  const dlg = await openPaletteByKey()
  await within(dlg).findByRole('group', { name: 'Lệnh nhanh' })
  await new Promise((r) => setTimeout(r, 50))
  expect(JSON.parse(localStorage.getItem('aris.recent') ?? '[]')).toContainEqual({ kind: 'guest', id: 't1' })
})

const hitRow = { messageId: 'm7', seq: 7, kind: 'bot' as const, threadId: 'th1', snippet: '…Ba khách quá 60 ngày là Minh Phát, Hoà Bình…', at: '2026-12-03T10:00:00Z', botId: 'b1', groupId: null, title: 'Tín', mascot: 'tin' }

test('Tin nhắn: dưới 2 ký tự không gọi; chờ 250ms; đoạn trích có mark bỏ dấu; còn tin cũ thì có nút; Enter mở bot kèm neo', async () => {
  const f = mountRouted('/app/b2', 1440, { threadSearch: () => ({ hits: [hitRow], more: true, cursor: 'c' }) })
  await screen.findByRole('heading', { level: 1, name: 'Lan' })
  const searched = () => f.calls.filter(([n]) => n === 'threads.search')
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('m')
  await new Promise((r) => setTimeout(r, 300))
  expect(searched()).toEqual([])
  await userEvent.keyboard('inh phat')
  expect(within(dlg).getByText('Đang tìm tin nhắn…')).toBeTruthy()
  expect(searched()).toEqual([])
  const row = await within(dlg).findByRole('option', { name: /Ba khách/ })
  expect(searched()).toEqual([['threads.search', { q: 'minh phat' }]])
  expect(row.querySelector('mark')?.textContent).toBe('Minh Phát')
  const grp = within(dlg).getByRole('group', { name: 'Tin nhắn' })
  expect(within(grp).getByRole('option', { name: 'Tìm tiếp tin cũ hơn' })).toBeTruthy()
  expect(row.getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  // Mở bot khác: hook tải trang quanh seq 7 (neo mang seq).
  await waitFor(() => expect(f.calls.some(([n, i]) => n === 'threads.history' && (i as { aroundSeq?: number }).aroundSeq === 7)).toBe(true))
})

test('Tin nhắn: gõ tiếp thì chỉ kết quả của chữ mới hiện; lỗi hiện câu lỗi', async () => {
  const f = mountRouted('/app/b1', 1440, { threadSearch: async (i) => { if (i.q === 'xa') await new Promise((r) => setTimeout(r, 400)); return { hits: [{ ...hitRow, snippet: `kết quả ${i.q}` }], more: false, cursor: null } } })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('xa')
  await new Promise((r) => setTimeout(r, 300))
  await userEvent.keyboard('o')
  expect(await within(dlg).findByRole('option', { name: /kết quả xao/ })).toBeTruthy()
  await new Promise((r) => setTimeout(r, 300))
  expect(within(dlg).queryByRole('option', { name: /kết quả xa$/ })).toBeNull()
  expect(f.calls.filter(([n]) => n === 'threads.search').length).toBe(2)
  cleanup(); act(() => closePalette())

  mountRouted('/app/b1', 1440, { threadSearchError: true })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const d2 = await openPaletteByKey()
  await userEvent.keyboard('lan')
  expect(await within(d2).findByText('Không tìm được tin nhắn. Thử lại sau.')).toBeTruthy()
})

test('Tin nhắn: "Tìm tiếp tin cũ hơn" bằng bàn phím nối thêm kết quả, giữ chỗ đang chọn, hết thì nói; đổi chữ thì bỏ kết quả cũ', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  const f = mountRouted('/app/b1', 1440, { threadSearch: async (i) => {
    const c = (i as { cursor?: string }).cursor
    if (i.q !== 'minh') return { hits: [], more: false, cursor: null }
    if (!c) return { hits: [{ ...hitRow, snippet: 'mới nhất' }], more: true, cursor: 'c1' }
    await gate
    return { hits: [{ ...hitRow, messageId: 'm2', snippet: 'tin cũ' }], more: false, cursor: null }
  } })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('minh')
  await within(dlg).findByRole('option', { name: /mới nhất/ })
  await userEvent.keyboard('{ArrowDown}')
  expect(within(dlg).getByRole('option', { name: 'Tìm tiếp tin cũ hơn' }).getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{Enter}')
  const busy = await within(dlg).findByRole('option', { name: 'Đang tìm tin cũ hơn…' })
  expect(busy.getAttribute('aria-disabled')).toBe('true')
  await userEvent.keyboard('{Enter}')
  release()
  const old = await within(dlg).findByRole('option', { name: /tin cũ$/ })
  expect(old.getAttribute('aria-selected')).toBe('true')
  expect(within(dlg).getByRole('option', { name: /mới nhất/ })).toBeTruthy()
  expect(within(grp(dlg)).getByText('Đã tìm hết tin nhắn')).toBeTruthy()
  expect(within(dlg).getByRole('status').textContent).toBe('Tìm thêm được 1 tin. Đã tìm hết tin nhắn')
  expect(within(dlg).queryByRole('option', { name: /Tìm tiếp/ })).toBeNull()
  expect(f.calls.filter(([n]) => n === 'threads.search').map(([, i]) => (i as { cursor?: string }).cursor)).toEqual([undefined, 'c1'])
  await userEvent.keyboard('x')
  expect(within(dlg).queryByRole('option', { name: /mới nhất$|tin cũ$/ })).toBeNull()
  expect(await within(dlg).findByText('Không thấy gì khớp')).toBeTruthy()
})

test('Tin nhắn: bấm (chạm) nút tìm tiếp thì bảng vẫn mở và ô nhập giữ focus', async () => {
  mountRouted('/app/b1', 390, { threadSearch: (i) => ((i as { cursor?: string }).cursor
    ? { hits: [{ ...hitRow, snippet: 'tin cũ' }], more: false, cursor: null }
    : { hits: [], more: true, cursor: 'c1' }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('minh')
  expect(await within(dlg).findByText('Chưa thấy trong các tin đã quét')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('option', { name: 'Tìm tiếp tin cũ hơn' }))
  expect(await within(dlg).findByRole('option', { name: /tin cũ$/ })).toBeTruthy()
  expect(document.activeElement).toBe(within(dlg).getByRole('combobox'))
})

const cursorOf = (i: unknown) => (i as { cursor?: string }).cursor
const grp = (dlg: HTMLElement) => within(dlg).getByRole('group', { name: 'Tin nhắn' })
const picked = (dlg: HTMLElement) => within(dlg).getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')!

test('Tin nhắn: dòng đang chọn đi theo mục, kết quả và nút tìm tiếp hiện ra không đổi lựa chọn; gõ tiếp thì về dòng đầu', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  mountRouted('/app/b1', 1440, { threadSearch: async () => { await gate; return { hits: [hitRow], more: true, cursor: 'c1' } } })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('giao dien')
  const theme = await within(dlg).findByRole('option', { name: /Đổi sang giao diện/ })
  await userEvent.hover(theme)
  expect(picked(dlg)).toBe(theme)
  release()
  await within(dlg).findByRole('option', { name: 'Tìm tiếp tin cũ hơn' })
  expect(picked(dlg).textContent).toContain('Đổi sang giao diện')
  await userEvent.keyboard('{Backspace}')
  expect(picked(dlg)).toBe(within(dlg).getAllByRole('option')[0])
})

test('Tin nhắn: trang cuối rỗng thì dòng mờ "Đã tìm hết tin nhắn" đứng đúng chỗ nút, Enter không chạy lệnh nào; giữ Enter không lặp', async () => {
  const f = mountRouted('/app/b1', 1440, { threadSearch: (i) => (cursorOf(i) ? { hits: [], more: false, cursor: null } : { hits: [hitRow], more: true, cursor: 'c1' }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('giao dien')
  const more = await within(dlg).findByRole('option', { name: 'Tìm tiếp tin cũ hơn' })
  await userEvent.hover(more)
  const at = within(dlg).getAllByRole('option').indexOf(more)
  const theme = document.documentElement.getAttribute('data-theme')
  const input = within(dlg).getByRole('combobox')
  fireEvent.keyDown(input, { key: 'Enter', repeat: true })
  expect(f.calls.filter(([n]) => n === 'threads.search')).toHaveLength(1)
  await userEvent.keyboard('{Enter}')
  const done = await within(dlg).findByRole('option', { name: 'Đã tìm hết tin nhắn' })
  expect(done.getAttribute('aria-disabled')).toBe('true')
  expect(within(dlg).getAllByRole('option').indexOf(done)).toBe(at)
  expect(picked(dlg)).toBe(done)
  expect(within(dlg).getByRole('status').textContent).toBe('Đã tìm hết tin nhắn')
  await userEvent.keyboard('{Enter}')
  await userEvent.click(done)
  expect(screen.getByRole('dialog', { name: 'Tìm nhanh' })).toBeTruthy()
  expect(document.documentElement.getAttribute('data-theme')).toBe(theme)
})

test('Tin nhắn: trang kế rỗng mà còn tin cũ thì nói đã quét tới đâu; có mạng lại không quét lại', async () => {
  const f = mountRouted('/app/b1', 1440, { threadSearch: (i) => (cursorOf(i)
    ? { hits: [], more: true, cursor: 'c2', scannedTo: '2025-03-04T05:00:00.000Z' }
    : { hits: [hitRow], more: true, cursor: 'c1', scannedTo: '2025-12-01T05:00:00.000Z' }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('minh')
  await userEvent.click(await within(dlg).findByRole('option', { name: 'Tìm tiếp tin cũ hơn' }))
  expect(await within(grp(dlg)).findByText('Đã quét tới 04/03/2025, chưa thấy thêm')).toBeTruthy()
  expect(within(dlg).getByRole('status').textContent).toBe('Đã quét tới 04/03/2025, chưa thấy thêm')
  act(() => { onlineManager.setOnline(false); onlineManager.setOnline(true) })
  await new Promise((r) => setTimeout(r, 50))
  expect(f.calls.filter(([n]) => n === 'threads.search')).toHaveLength(2)
})

test('Tin nhắn: chọn tin của chính trang đang mở thì bắn hashchange (pushState không tự bắn); tin nhóm đi /app/g/<id>', async () => {
  mountRouted('/app/b1', 1440, { threadSearch: () => ({ hits: [hitRow], more: false, cursor: null }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const seen: string[] = []
  const on = () => seen.push(location.hash)
  window.addEventListener('hashchange', on)
  const dlg = await openPaletteByKey()
  await userEvent.keyboard('minh')
  await userEvent.click(await within(dlg).findByRole('option', { name: /Ba khách/ }))
  expect(seen).toContain('#msg-m7@7')
  window.removeEventListener('hashchange', on)
  cleanup(); act(() => closePalette())

  mountRouted('/app/b1', 1440, { threadSearch: () => ({ hits: [{ ...hitRow, kind: 'group' as const, botId: null, groupId: 'g9', mascot: null, members: [{ botId: 'b1', mascot: 'tin' }] }], more: false, cursor: null }) })
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  const d2 = await openPaletteByKey()
  await userEvent.keyboard('minh')
  const push = vi.spyOn(history, 'pushState')
  await userEvent.click(await within(d2).findByRole('option', { name: /Ba khách/ }))
  expect(push.mock.calls[0]![2]).toBe('/app/g/g9#msg-m7@7')
  push.mockRestore()
})

test('I1: sang bot khác bằng /app/<bot>?api=<id>#msg-… giữ nguyên api và hash; api còn sót từ URL trước thì bỏ', async () => {
  const f = mountRouted('/app/b1', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  act(() => { history.pushState(null, '', '/app/b2?api=t9#msg-m3@3'); window.dispatchEvent(new PopStateEvent('popstate')) })
  await waitFor(() => expect(f.calls.some(([n, i]) => n === 'threads.history' && (i as { apiThreadId?: string }).apiThreadId === 't9' && (i as { aroundSeq?: number }).aroundSeq === 3)).toBe(true))
  expect(location.search).toBe('?api=t9')
  // Còn sót: từ b2 (api=t9) sang b1 mà URL vẫn mang api=t9 thì bỏ.
  act(() => { history.pushState(null, '', '/app/b1?api=t9'); window.dispatchEvent(new PopStateEvent('popstate')) })
  await waitFor(() => expect(location.search).toBe(''))
})
