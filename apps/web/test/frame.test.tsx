import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { navigate, useRoute } from '../src/lib/route.ts'
import { closePalette } from '../src/lib/palette.ts'
import { ADMIN_DATA } from './admin-helpers.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'

afterEach(() => { act(() => closePalette()); resetWidth(); history.replaceState(null, '', '/') })
function mount(botId: string | null, w: number) {
  setWidth(w)
  history.replaceState(null, '', botId ? `/app/${botId}` : '/app')
  const f = fakeRpc()
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Shell botId={botId} /></RpcContext.Provider></QueryClientProvider>)
  return f
}
const app = () => document.querySelector('.app') as HTMLElement

test('7A 1440: dải icon + tấm + ô tìm; mở ngăn phải không đổi cột; không còn nút sáng tối ở hàng logo', async () => {
  mount('b1', 1440)
  expect(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).toBeTruthy()
  expect(screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' })).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  expect(app().hasAttribute('data-panel-open')).toBe(true)
  expect(screen.queryByRole('button', { name: /^Chuyển sang giao diện/ })).toBeNull()
})

test('Vịnh 1024: chi tiết trượt đè, cột danh sách giữ nguyên, không có nút Danh sách', async () => {
  mount('b1', 1024)
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  expect(app().hasAttribute('data-panel-float')).toBe(true)
  expect(screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Danh sách' })).toBeNull()
})

test('Vịnh 800: nút Danh sách mở cột trượt; Esc, lớp tối và chọn bot đều đóng', async () => {
  mount('b1', 800)
  const open = await screen.findByRole('button', { name: 'Danh sách' })
  expect(app().hasAttribute('data-list-drawer')).toBe(false)
  await userEvent.click(open)
  expect(app().hasAttribute('data-list-drawer')).toBe(true)
  expect(open.getAttribute('aria-expanded')).toBe('true')
  await userEvent.keyboard('{Escape}')
  expect(app().hasAttribute('data-list-drawer')).toBe(false)
  await userEvent.click(open)
  await userEvent.click(screen.getByRole('button', { name: 'Đóng danh sách' }))
  expect(app().hasAttribute('data-list-drawer')).toBe(false)
  await userEvent.click(open)
  await userEvent.click(await screen.findByRole('link', { name: /^Lan/ }))
  expect(app().hasAttribute('data-list-drawer')).toBe(false)
})

test('7A 800: ngăn phải nổi có lớp tối; bấm lớp tối thì đóng', async () => {
  mount('b1', 800)
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  expect(app().hasAttribute('data-panel-float')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Đóng ngăn' }))
  expect(app().hasAttribute('data-panel-open')).toBe(false)
})

test('7A 390: mở /app là màn danh sách có tiêu đề Bot và thanh dưới; vào chat thì ẩn thanh, nút quay lại về danh sách', async () => {
  mount(null, 390)
  expect(await screen.findByRole('heading', { name: 'Bot' })).toBeTruthy()
  expect(document.querySelector('.rail')).toBeNull()
  const bar = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  expect(within(bar).getByRole('link', { name: 'Bot' }).getAttribute('aria-current')).toBe('page')
  expect(await within(bar).findByRole('button', { name: 'Thêm' })).toBeTruthy()
  await waitFor(() => expect(bar.children).toHaveLength(5))
  await userEvent.click(await screen.findByRole('link', { name: /^Lan/ }))
  expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Quay lại danh sách' }))
  expect(screen.getByRole('navigation', { name: 'Điều hướng chính' })).toBeTruthy()
})

test('7A 390: Thêm mở tấm Memory, Skills và Kết nối, Quản trị, Thông báo, Cài đặt; chọn Memory sang trang Memory', async () => {
  mount(null, 390)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm' }))
  const sheetDlg = screen.getByRole('dialog', { name: 'Thêm' })
  expect(within(sheetDlg).getAllByRole('button').map((b) => b.textContent)).toEqual(['Memory', 'Kho kiến thức', 'Workflow', 'Bảng', 'Trang App', 'Skills và Kết nối', 'Quản trị', 'Thông báo', 'Cài đặt'])
  await userEvent.click(within(sheetDlg).getByRole('button', { name: 'Memory' }))
  expect(location.pathname).toBe('/app/memory')
  expect(screen.queryByRole('dialog', { name: 'Thêm' })).toBeNull()
})

// Review cuối 7A: Shell nhận route như App (một Shell giữa /app và /admin).
function Routed() {
  const r = useRoute()
  return <Shell botId={r.name === 'app' ? r.botId : null} groupId={r.name === 'app' ? r.groupId : undefined} inbox={r.name === 'app' ? r.inbox : undefined} admin={r.name === 'admin' ? r.section : undefined} page={r.name === 'app' ? r.page : undefined} />
}
function mountRouted(path: string, w: number) {
  setWidth(w)
  history.replaceState(null, '', path)
  const f = fakeRpc({ role: 'owner', admin: ADMIN_DATA })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><Routed /></RpcContext.Provider></QueryClientProvider>)
  return f
}
const rail = () => screen.getByRole('navigation', { name: 'Điều hướng chính' })
const openNewBot = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo mới' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Bot mới' }))
  expect(await screen.findByRole('dialog', { name: 'Bot mới' })).toBeTruthy()
}

test('I2 1440: đang ở bot Lan bấm mục Bot không nhảy sang bot đầu; từ Quản trị bấm Bot về lại Lan', async () => {
  mountRouted('/app/b2', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Lan' })
  await userEvent.click(within(rail()).getByRole('link', { name: 'Bot' }))
  await new Promise((r) => setTimeout(r, 30))
  expect(location.pathname).toBe('/app/b2')
  act(() => navigate('/admin'))
  await screen.findByRole('navigation', { name: 'Mục quản trị' })
  const bot = within(rail()).getByRole('link', { name: 'Bot' })
  expect(bot.getAttribute('href')).toBe('/app/b2')
  await userEvent.click(bot)
  await waitFor(() => expect(location.pathname).toBe('/app/b2'))
  expect((await screen.findByRole('heading', { level: 1, name: 'Lan' }))).toBeTruthy()
})

test('Bot mới 1024: hộp thoại giữa màn, cột danh sách không thu, không mở ngăn phải; Esc đóng và trả focus về nút +', async () => {
  mountRouted('/app/b1', 1024)
  await openNewBot()
  expect(app().hasAttribute('data-panel-open')).toBe(false)
  expect(screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Tên bot'))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tạo mới' }))
})

test('Bot mới 1024: bấm nền ngoài hộp hay nút Đóng thì đóng', async () => {
  mountRouted('/app/b1', 1024)
  await openNewBot()
  await userEvent.pointer({ keys: '[MouseLeft]', target: document.querySelector('.ng-overlay') as HTMLElement })
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
  await openNewBot()
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Bot mới' })).getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
})

test('Bot mới 800: không có lớp tối của ngăn nổi', async () => {
  mountRouted('/app/b1', 800)
  await openNewBot()
  expect(screen.queryByRole('button', { name: 'Đóng ngăn' })).toBeNull()
  expect(app().hasAttribute('data-panel-float')).toBe(false)
})

test('Bot mới 390: tấm toàn màn có nút Quay lại thay nút Đóng', async () => {
  mountRouted('/app/b1', 390)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  await userEvent.click(await screen.findByRole('button', { name: 'Quay lại danh sách' }))
  await openNewBot()
  const dlg = screen.getByRole('dialog', { name: 'Bot mới' })
  expect(within(dlg).queryByRole('button', { name: 'Đóng' })).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Quay lại' }))
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
})

test('I3 1024: hộp Bot mới đang mở rồi sang Quản trị thì hộp đóng, quay lại không bật lại hộp', async () => {
  mountRouted('/app/b1', 1024)
  await openNewBot()
  act(() => navigate('/admin'))
  await screen.findByRole('navigation', { name: 'Mục quản trị' })
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
  act(() => navigate('/app/b1'))
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  expect(screen.queryByRole('dialog', { name: 'Bot mới' })).toBeNull()
})

test('minor 1: ⌘K không mở bảng Tìm nhanh, không kéo con trỏ ra khỏi hộp thoại đang mở', async () => {
  mount('b1', 1440)
  await userEvent.click(await screen.findByRole('button', { name: 'Cài đặt' }))
  expect(await screen.findByRole('dialog', { name: 'Cài đặt' })).toBeTruthy()
  const before = document.activeElement
  await userEvent.keyboard('{Meta>}k{/Meta}')
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  expect(document.activeElement).toBe(before)
})

test('minor 1: không có hộp thoại nào thì ⌘K mở bảng Tìm nhanh', async () => {
  mount('b1', 1440)
  await screen.findByRole('heading', { level: 1, name: 'Aris' })
  await userEvent.keyboard('{Meta>}k{/Meta}')
  expect(await screen.findByRole('dialog', { name: 'Tìm nhanh' })).toBeTruthy()
})

test('minor 1 1024: ⌘K khi hộp Bot mới đang mở không đóng hộp, không mở bảng Tìm nhanh, không kéo con trỏ', async () => {
  mount('b1', 1024)
  await openNewBot()
  await userEvent.type(screen.getByLabelText('Tên bot'), 'Hà')
  await userEvent.keyboard('{Meta>}k{/Meta}')
  expect(screen.getByRole('dialog', { name: 'Bot mới' })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Tìm nhanh' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByLabelText('Tên bot'))
  expect((screen.getByLabelText('Tên bot') as HTMLInputElement).value).toMatch(/^Hà/)
})

test('minor 2 1024: chip space ở cột thu gọn có tên đọc được bằng tên space', async () => {
  mount('b1', 1024)
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  expect(screen.getByRole('button', { name: 'Cá nhân' }).classList.contains('space-chip')).toBe(true)
})

test('minor 5 800: ngăn nổi đóng bằng Esc và trả focus về nút đã mở', async () => {
  mount('b1', 800)
  const open = await screen.findByRole('button', { name: /^Mở ngăn của/ })
  await userEvent.click(open)
  expect(app().hasAttribute('data-panel-open')).toBe(true)
  await userEvent.keyboard('{Escape}')
  expect(app().hasAttribute('data-panel-open')).toBe(false)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Mở ngăn của/ })))
})

test('GĐ 7 P1 1440: /app/routines vẽ trang trong tấm (cột Danh sách lịch việc + ô tìm), mục Lịch việc đang mở, không nhảy sang bot đầu', async () => {
  mountRouted('/app/routines', 1440)
  expect(await screen.findByRole('region', { name: 'Danh sách lịch việc' })).toBeTruthy()
  expect(screen.getByRole('searchbox', { name: 'Tìm lịch việc…' })).toBeTruthy()
  expect(within(rail()).getByRole('link', { name: 'Lịch việc tự động' }).getAttribute('aria-current')).toBe('page')
  await new Promise((r) => setTimeout(r, 30))
  expect(location.pathname.startsWith('/app/routines')).toBe(true)
  expect(screen.queryByRole('complementary', { name: 'Nhóm và bot của bạn' })).toBeNull()
  expect(app().hasAttribute('data-panel-open')).toBe(false)
})

test('GĐ 7 P1 390: /app/memory là màn danh sách (tiêu đề Memory, thanh dưới có Thêm đang mở); mở một sổ thì ẩn thanh, có Quay lại danh sách', async () => {
  mountRouted('/app/memory', 390)
  expect(await screen.findByRole('heading', { level: 1, name: 'Memory' })).toBeTruthy()
  const bar = screen.getByRole('navigation', { name: 'Điều hướng chính' })
  expect(within(bar).getByRole('button', { name: 'Thêm' }).getAttribute('aria-current')).toBe('page')
  act(() => navigate('/app/memory/space/s1'))
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull())
  await userEvent.click(await screen.findByRole('button', { name: 'Quay lại danh sách' }))
  expect(location.pathname).toBe('/app/memory')
})

test('GĐ 7 P1 390: Lịch việc ở thanh dưới mở /app/routines và là mục đang mở', async () => {
  mountRouted('/app', 390)
  const bar = await screen.findByRole('navigation', { name: 'Điều hướng chính' })
  await userEvent.click(within(bar).getByRole('link', { name: 'Lịch việc' }))
  expect(location.pathname).toBe('/app/routines')
  expect(await screen.findByRole('heading', { level: 1, name: 'Lịch việc' })).toBeTruthy()
  expect(within(screen.getByRole('navigation', { name: 'Điều hướng chính' })).getByRole('link', { name: 'Lịch việc' }).getAttribute('aria-current')).toBe('page')
})

test('GĐ 7 P1 390: từ trang Lịch việc bấm Xem một lượt chạy (/app/<bot>#msg-…) thì mở màn chat, không về danh sách Bot', async () => {
  mountRouted('/app/routines', 390)
  expect(await screen.findByRole('heading', { level: 1, name: 'Lịch việc' })).toBeTruthy()
  act(() => { navigate('/app/b2#msg-m1'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull())
  expect(screen.getByRole('button', { name: 'Quay lại danh sách' })).toBeTruthy()
})

test('Vịnh 800: mở cột bằng nút thì con trỏ vào ô tìm của cột; Esc trả về nút', async () => {
  mount('b1', 800)
  const open = await screen.findByRole('button', { name: 'Danh sách' })
  await userEvent.click(open)
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Tìm bot, nhóm…' }))
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(open)
})

test('390: từ trang khác mở thẳng một cuộc chat (Mở cuộc chat ở Bảng, Hôm nay) thì ra chat; bấm Bot ở thanh dưới thì ra danh sách', async () => {
  mountRouted('/app/today', 390)
  await screen.findByRole('navigation', { name: 'Điều hướng chính' })
  act(() => navigate('/app/b2?work=w1'))
  await screen.findByRole('heading', { level: 1, name: 'Lan' })
  expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull()
  act(() => navigate('/app/today'))
  await userEvent.click(within(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).getByRole('link', { name: 'Bot' }))
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  expect(screen.getByRole('navigation', { name: 'Điều hướng chính' })).toBeTruthy()
})

test('390: đang ở danh sách Bot sang Hôm nay rồi lùi trình duyệt thì vẫn về danh sách', async () => {
  mountRouted('/app', 390)
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  act(() => navigate('/app/today'))
  await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })
  act(() => history.back())
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  expect(await screen.findByRole('navigation', { name: 'Điều hướng chính' })).toBeTruthy()
})

test('390: lùi trình duyệt giữa hai trang rồi mở một cuộc chat thì vẫn ra chat', async () => {
  mountRouted('/app/today', 390)
  await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })
  act(() => navigate('/app/routines'))
  await screen.findByRole('heading', { level: 1, name: 'Lịch việc' })
  act(() => history.back())
  await screen.findByRole('heading', { level: 1, name: 'Hôm nay' })
  act(() => navigate('/app/b2'))
  await screen.findByRole('heading', { level: 1, name: 'Lan' })
  expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull()
})

test('390: đang ở danh sách Bot mà mở việc nền của chính bot đang chọn thì ra chat', async () => {
  mountRouted('/app', 390)
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
  act(() => navigate('/app/b1?work=w1'))
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Điều hướng chính' })).toBeNull())
})
