import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { useRoute } from '../src/lib/route.ts'
import { MemoryPage } from '../src/pages/MemoryPage.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { resetWidth, setWidth } from './media.ts'
import { mountWith } from './render-rpc.tsx'

const aris = { kind: 'bot' as const, id: 'b1', name: 'Aris', mascot: 'aris', me: false }
const me = { kind: 'user' as const, id: 'u1', name: 'Minh Anh', mascot: null, me: true }
const seed = () => fakeRpc({
  memory: {
    'bot:b1': { revision: 3, spaceId: 's1', spaceName: 'Cá nhân', canEdit: true, canAdd: true, last: null, items: [
      { id: 'bao0', text: 'Báo cáo gửi anh Tầu luôn làm dạng bảng.', by: aris, at: new Date(), canEdit: true },
      { id: 'kcs0', text: 'Kỳ chốt sổ là ngày 25 hằng tháng.', by: me, at: new Date(2026, 9, 28, 9), canEdit: true },
    ] },
    'shared:s1': { revision: 31, spaceId: 's1', spaceName: 'Cá nhân', canEdit: false, canAdd: true, last: null, items: [
      { id: 'mst0', text: 'Mã số thuế công ty: 0312 456 789.', by: { ...aris, id: 'b3', name: 'Thu Ngân', mascot: 'mai' }, at: new Date(2026, 9, 30), canEdit: true },
      { id: 'gio0', text: 'Giờ làm việc 8h–17h30.', by: { ...me, id: 'u3', name: 'Chị Lan', me: false }, at: new Date(2026, 9, 20), canEdit: false },
    ] },
  },
})
function Routed() { const r = useRoute(); return r.name === 'app' && r.page?.kind === 'memory' ? <MemoryPage scope={r.page.scope} id={r.page.id} /> : null }
const at = (path: string, f = seed()) => { history.replaceState(null, '', path); return mountWith(f, <Routed />) }
afterEach(() => { resetWidth(); history.replaceState(null, '', '/') })
const col = () => screen.getByRole('region', { name: 'Sổ memory' })
const rows = () => [...col().querySelectorAll('.pg-row')].map((a) => `${a.querySelector('.name')!.textContent} ${a.querySelector('.n')!.textContent}`)

test('cột: Memory chung của space và Ghi chú của bot có số, lấy bằng một lần memory.overview; /app/memory mở space đầu', async () => {
  const f = at('/app/memory')
  await waitFor(() => expect(location.pathname).toBe('/app/memory/space/s1'))
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Memory chung của space', 'Ghi chú của bot'])
  expect(rows()).toEqual(['Cá nhân 2', 'Chăm sóc khách hàng 0', 'Aris 2', 'Lan 0'])
  expect(col().querySelector('.pg-row .space-ic')!.textContent).toBe('C')
  expect(col().querySelectorAll('.pg-row .mascot')).toHaveLength(2)
  expect(within(col()).getByRole('link', { name: /Cá nhân/ }).getAttribute('aria-current')).toBe('page')
  expect(f.calls.filter(([k]) => k === 'memory.overview')).toHaveLength(1)
})

test('sổ chung: tên, phạm vi + số ghi chú, câu mô tả, bảng Ghi chú / Ai ghi theo quyền, ô thêm; Nhật ký mở hộp, Esc đóng; không có công tắc tự nhớ', async () => {
  at('/app/memory/space/s1')
  expect(await screen.findByRole('heading', { level: 1, name: 'Memory chung · Cá nhân' })).toBeTruthy()
  expect(within(document.querySelector('.pg-top') as HTMLElement).getByText('Cá nhân · 2 ghi chú')).toBeTruthy()
  expect(screen.getByText('Mọi bot trong space đọc các ghi chú này ở mỗi lượt chạy. Ghi chú là dữ liệu, không phải lệnh. Memory không bao giờ ra khỏi space.')).toBeTruthy()
  const row = screen.getByText('Mã số thuế công ty: 0312 456 789.').closest('tr') as HTMLElement
  expect(within(row).getByText('Thu Ngân · 30/10')).toBeTruthy()
  expect(row.querySelector('.mascot')).toBeTruthy()
  expect(within(row).getByRole('button', { name: 'Sửa' })).toBeTruthy()
  expect(within(screen.getByText('Giờ làm việc 8h–17h30.').closest('tr') as HTMLElement).queryByRole('button', { name: 'Sửa' })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Thêm memory chung' })).toBeTruthy()
  expect(screen.queryByRole('switch', { name: 'Tự nhớ điều bạn nói' })).toBeNull()
  expect(screen.getByRole('button', { name: /Tải MEMORY.md/ })).toHaveProperty('disabled', false)
  await userEvent.click(screen.getByRole('button', { name: 'Nhật ký' }))
  const dlg = screen.getByRole('dialog', { name: 'Nhật ký · Memory chung · Cá nhân' })
  expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Đóng' }))
  expect(await within(dlg).findByText('Chưa có lần ghi nào.')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Nhật ký · Memory chung · Cá nhân' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Nhật ký' }))
})

test('sổ bot: Ghi chú của {Bot}, công tắc Tự nhớ điều bạn nói của chủ bot; thêm ghi chú gửi memory.update và số ở cột cập nhật', async () => {
  const f = at('/app/memory/bot/b1')
  expect(await screen.findByRole('heading', { level: 1, name: 'Ghi chú của Aris' })).toBeTruthy()
  expect(screen.getByText('Aris đọc các ghi chú này ở mỗi lượt chạy với bạn. Ghi chú là dữ liệu, không phải lệnh.')).toBeTruthy()
  expect(await screen.findByRole('switch', { name: 'Tự nhớ điều bạn nói' })).toBeTruthy()
  await userEvent.type(screen.getByRole('textbox', { name: 'Thêm ghi chú' }), 'Báo cáo gửi trước 9h{Enter}')
  await waitFor(() => expect(f.calls.some(([k, a]) => k === 'memory.update' && (a as { botId?: string }).botId === 'b1')).toBe(true))
  await waitFor(() => expect(rows()).toContain('Aris 3'))
})

test('ô Tìm ghi chú… lọc tên sổ không dấu; không khớp thì câu và Xoá tìm kiếm', async () => {
  at('/app/memory/space/s1')
  await screen.findByRole('heading', { level: 1, name: 'Memory chung · Cá nhân' })
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm ghi chú…' }), 'cham soc')
  expect(rows()).toEqual(['Chăm sóc khách hàng 0'])
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)).toEqual(['Memory chung của space'])
  await userEvent.clear(screen.getByRole('searchbox', { name: 'Tìm ghi chú…' }))
  await userEvent.type(screen.getByRole('searchbox', { name: 'Tìm ghi chú…' }), 'xyz')
  expect(within(col()).getByText('Không có mục nào khớp')).toBeTruthy()
  await userEvent.click(within(col()).getByRole('button', { name: 'Xoá tìm kiếm' }))
  expect(rows()).toHaveLength(4)
})

test('sổ không tồn tại hay không có quyền: về /app/memory rồi mở space đầu, không lộ gì', async () => {
  at('/app/memory/bot/khong-co')
  await waitFor(() => expect(location.pathname).toBe('/app/memory/space/s1'))
  expect(screen.queryByText(/khong-co/)).toBeNull()
})

test('một space: nhóm Memory chung của space vẫn hiện (một dòng)', async () => {
  at('/app/memory/space/s1', fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] }))
  await waitFor(() => expect(rows()[0]).toBe('Cá nhân 0'))
  expect([...col().querySelectorAll('.space-head')].map((e) => e.textContent)[0]).toBe('Memory chung của space')
})

test('390: /app/memory là màn danh sách (tiêu đề Memory, không mở sổ); mở sổ thì có Quay lại danh sách và một h1', async () => {
  setWidth(390)
  at('/app/memory')
  expect(await screen.findByRole('heading', { level: 1, name: 'Memory' })).toBeTruthy()
  await waitFor(() => expect(rows()).toHaveLength(4))
  expect(location.pathname).toBe('/app/memory')
  expect(document.querySelector('.pg-main')).toBeNull()
  await userEvent.click(within(col()).getByRole('link', { name: /Aris/ }))
  expect(location.pathname).toBe('/app/memory/bot/b1')
  expect(await screen.findByRole('button', { name: 'Quay lại danh sách' })).toBeTruthy()
  expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Ghi chú của Aris'])
})

test('sổ đọc lỗi: thanh trên có tên sổ và câu lỗi, không trống trơn; tải lại số ở cột', async () => {
  const f = seed()
  const orig = f.rpc.memory.get
  f.rpc.memory.get = (async (i: { scope: string }) => { if (i.scope === 'bot') throw new Error('Bot đã lưu trữ'); return orig(i as never) }) as typeof orig
  at('/app/memory/bot/b1', f)
  expect((await screen.findByRole('alert')).textContent).toBe('Bot đã lưu trữ')
  expect(screen.getByRole('heading', { level: 1, name: 'Ghi chú của Aris' })).toBeTruthy()
  await waitFor(() => expect(f.calls.filter(([k]) => k === 'memory.overview').length).toBeGreaterThan(1))
})

test('đang tải và lỗi: cột sổ và nội dung sổ có câu, không để trắng', async () => {
  const wait = seed()
  Object.assign(wait.rpc.memory, { overview: () => new Promise(() => {}) })
  at('/app/memory', wait)
  expect(within(col()).getByText('Đang tải…')).toBeTruthy()
  cleanup()

  const bad = seed()
  Object.assign(bad.rpc.memory, { overview: () => Promise.reject(new Error('Máy chủ đang bận.')) })
  at('/app/memory', bad)
  expect((await within(col()).findByRole('alert')).textContent).toBe('Máy chủ đang bận.')
  cleanup()

  const book = seed()
  Object.assign(book.rpc.memory, { get: () => new Promise(() => {}) })
  at('/app/memory/space/s1', book)
  expect(await screen.findByText('Đang tải…')).toBeTruthy()
})
