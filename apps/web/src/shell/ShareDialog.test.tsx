import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeRpc } from '../../test/fake-rpc.ts'
import { RpcContext } from '../lib/rpc.ts'
import { ShareDialog } from './ShareDialog.tsx'

const share = (id: string, over: Record<string, unknown> = {}) => ({ id, scope: 'session', createdAt: '2026-12-03T08:00:00.000Z', expiresAt: null, viewCount: 5, url: `https://aris.test/share/${id}`, ...over })
type Over = { preview?: (a: { scope: string }) => unknown; create?: (a: unknown) => unknown; list?: unknown[]; revoke?: (a: unknown) => unknown }
function setup(o: Over = {}) {
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  const api = {
    preview: vi.fn(async (a: { scope: string }) => (o.preview ? o.preview(a) : { messages: a.scope === 'session' ? 42 : 318, hiddenCards: a.scope === 'session' ? 3 : 0, secrets: 0, from: '2026-12-06T08:40:00.000Z' })),
    create: vi.fn(async (a: unknown) => (o.create ? o.create(a) : { ...share('new1'), secrets: 0 })),
    list: vi.fn(async () => o.list ?? []),
    revoke: vi.fn(async (a: unknown) => (o.revoke ? o.revoke(a) : { ok: true })),
  }
  ;(f.rpc as unknown as { threads: Record<string, unknown> }).threads.shares = api
  const onClose = vi.fn()
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><ShareDialog botId="b1" botName="Tín" onClose={onClose} /></RpcContext.Provider></QueryClientProvider>)
  return { api, onClose }
}
beforeEach(() => { Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } }) })
afterEach(() => { cleanup(); document.body.innerHTML = '' })

test('hai phạm vi hiện số từ preview, tạo link gọi create với scope và expiry', async () => {
  const { api } = setup()
  expect(await screen.findByText(/42 tin · 3 thẻ không hiện/)).toBeTruthy()
  expect(await screen.findByText(/318 tin/)).toBeTruthy()
  await userEvent.click(screen.getByRole('radio', { name: /Toàn bộ hội thoại/ }))
  await userEvent.click(screen.getByRole('button', { name: '7 ngày' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tạo link' }))
  await waitFor(() => expect(api.create).toHaveBeenCalledWith({ botId: 'b1', scope: 'all', expiry: '7d' }))
  expect((await screen.findByLabelText('Link chia sẻ') as HTMLInputElement).value).toBe('https://aris.test/share/new1')
  await userEvent.click(screen.getByRole('button', { name: 'Chép' }))
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('https://aris.test/share/new1')
})

test('mặc định phiên hiện tại và 30 ngày', async () => {
  const { api } = setup()
  await screen.findByText(/42 tin/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo link' }))
  await waitFor(() => expect(api.create).toHaveBeenCalledWith({ botId: 'b1', scope: 'session', expiry: '30d' }))
})

test('secrets=2 hiện cảnh báo vàng đúng chữ', async () => {
  setup({ preview: () => ({ messages: 5, hiddenCards: 0, secrets: 2, from: '2026-12-06T08:40:00.000Z' }) })
  expect(await screen.findByText('Có 2 chỗ trông như khoá hoặc mật khẩu. Link sẽ che các chỗ này.')).toBeTruthy()
})

test('không có bí mật thì không có cảnh báo', async () => {
  setup()
  await screen.findByText(/42 tin/)
  expect(screen.queryByText(/trông như khoá/)).toBeNull()
})

test('thu hồi hỏi lại rồi gọi revoke', async () => {
  const { api } = setup({ list: [share('s-1', { viewCount: 12 })] })
  await screen.findByText(/12 lượt xem/)
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi' }))
  expect(api.revoke).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  await waitFor(() => expect(api.revoke).toHaveBeenCalledWith({ id: 's-1' }))
})

test('giữ lại thì không thu hồi', async () => {
  const { api } = setup({ list: [share('s-1')] })
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }))
  await userEvent.click(screen.getByRole('button', { name: 'Giữ lại' }))
  expect(api.revoke).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Thu hồi' })).toBeTruthy()
})

test('create lỗi FORBIDDEN hiện câu lỗi role=alert, không nuốt', async () => {
  setup({ create: () => { throw new Error('Tổ chức đã tắt chia sẻ hội thoại bằng link.') } })
  await screen.findByText(/42 tin/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo link' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Tổ chức đã tắt chia sẻ hội thoại bằng link.')
})

test('revoke lỗi hiện role=alert', async () => {
  setup({ list: [share('s-1')], revoke: () => { throw new Error('Không tìm thấy link') } })
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Không tìm thấy link')
})

test('chưa có tin nào thì nút Tạo link khoá; Esc đóng hộp', async () => {
  const { onClose } = setup({ preview: () => ({ messages: 0, hiddenCards: 0, secrets: 0, from: '2026-12-06T08:40:00.000Z' }) })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Tạo link' }) as HTMLButtonElement).disabled).toBe(true))
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalled()
})

test('thu hồi: focus vào Giữ lại; Giữ lại trả focus về nút Thu hồi của hàng', async () => {
  setup({ list: [share('s-1'), share('s-2')] })
  const rows = await screen.findAllByRole('button', { name: 'Thu hồi' })
  await userEvent.click(rows[1]!)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Giữ lại' }))
  await userEvent.click(screen.getByRole('button', { name: 'Giữ lại' }))
  expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'Thu hồi' })[1])
})

test('Esc khi dải xác nhận mở chỉ đóng dải, không đóng hộp', async () => {
  const { onClose } = setup({ list: [share('s-1')] })
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }))
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Thu hồi link' })).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thu hồi' }))
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('thu hồi xong: focus sang hàng kế; hết hàng thì vào tiêu đề danh sách', async () => {
  const links = [share('s-1'), share('s-2')]
  setup({ list: links, revoke: (a) => { const i = links.findIndex((l) => l.id === (a as { id: string }).id); links.splice(i, 1); return { ok: true } } })
  await userEvent.click((await screen.findAllByRole('button', { name: 'Thu hồi' }))[0]!)
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Thu hồi' }).length).toBe(1))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Thu hồi' })))
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  await waitFor(() => expect(document.activeElement?.textContent).toBe('Link đang có'))
})

test('thu hồi đúng link vừa tạo thì ẩn ô link; đổi phạm vi xoá lỗi create', async () => {
  const links: ReturnType<typeof share>[] = []
  setup({ list: links, create: () => { const s = { ...share('new1'), secrets: 0 }; links.push(s); return s }, revoke: () => { links.splice(0); return { ok: true } } })
  await screen.findByText(/42 tin/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo link' }))
  await screen.findByLabelText('Link chia sẻ')
  await userEvent.click(await screen.findByRole('button', { name: 'Thu hồi' }))
  await userEvent.click(screen.getByRole('button', { name: 'Thu hồi link' }))
  await waitFor(() => expect(screen.queryByLabelText('Link chia sẻ')).toBeNull())
})

test('đổi phạm vi xoá lỗi create cũ', async () => {
  setup({ create: () => { throw new Error('Lỗi tạo') } })
  await screen.findByText(/42 tin/)
  await userEvent.click(screen.getByRole('button', { name: 'Tạo link' }))
  await screen.findByRole('alert')
  await userEvent.click(screen.getByRole('radio', { name: /Toàn bộ hội thoại/ }))
  expect(screen.queryByRole('alert')).toBeNull()
})
