import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'

const never = () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) })
function mount(f = fakeRpc(), ask = vi.fn(async () => ({ chatId: 'c1', entryId: 'e1' }))) {
  Object.assign(f.rpc, { side: { list: async () => [], ask, cancel: async () => ({ ok: true }), close: async () => ({ ok: true }), subscribe: async () => never() } })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId="b1" /></RpcContext.Provider></QueryClientProvider>)
  return { f, ask }
}
const sideButtons = () => screen.queryAllByRole('button', { name: 'Hỏi ngang' })
const mm = window.matchMedia
function float() {
  window.matchMedia = ((q: string) => ({ matches: q.includes('max-width: 1279px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never
}
afterEach(() => { cleanup(); window.matchMedia = mm; history.replaceState(null, '', '/'); localStorage.clear() })

test('/hoi abc qua Shell gọi side.ask, mở khung và không gọi threads.send', async () => {
  history.replaceState(null, '', '/app/b1')
  const { f, ask } = mount()
  const box = await screen.findByLabelText('Tin nhắn', { exact: true })
  await userEvent.type(box, '/hoi abc{Enter}')
  await waitFor(() => expect(ask).toHaveBeenCalledWith({ botId: 'b1', chatId: undefined, question: 'abc' }))
  expect(await screen.findByRole('complementary', { name: 'Hỏi ngang' })).toBeTruthy()
  expect(f.calls.some(([k]) => k === 'threads.send')).toBe(false)
})

test('/hoi lỗi giữ nguyên chữ ở ô chính', async () => {
  history.replaceState(null, '', '/app/b1')
  mount(fakeRpc(), vi.fn(async () => { throw new Error('Chờ câu trả lời trước, hoặc huỷ nó.') }))
  const box = await screen.findByLabelText('Tin nhắn', { exact: true }) as HTMLTextAreaElement
  await userEvent.type(box, '/hoi abc{Enter}')
  await waitFor(() => expect(box.value).toBe('/hoi abc'))
  expect((await screen.findByRole('alert')).textContent).toContain('Chờ câu trả lời trước')
})

test('chat riêng thường có hai nút Hỏi ngang; chỉ đọc, API, bot CLI thì không có', async () => {
  history.replaceState(null, '', '/app/b1')
  mount()
  await screen.findByLabelText('Tin nhắn', { exact: true })
  expect(sideButtons()).toHaveLength(2)
  cleanup()
  history.replaceState(null, '', '/app/b1?xem=u2')
  mount()
  await screen.findAllByText(/chỉ đọc/i)
  expect(sideButtons()).toHaveLength(0)
  cleanup()
  history.replaceState(null, '', '/app/b1?api=t1')
  mount()
  await screen.findByText(/Hội thoại này do khoá API tạo/)
  expect(sideButtons()).toHaveLength(0)
  cleanup()
  history.replaceState(null, '', '/app/b1')
  const f = fakeRpc()
  f.data.bots[0]!.engine = 'agent' as never
  mount(f)
  await screen.findByRole('heading', { name: 'Aris' })
  await new Promise((r) => setTimeout(r, 30))
  expect(sideButtons()).toHaveLength(0)
})

test('mở ngăn bot thì Hỏi ngang đóng; mở Hỏi ngang thì ngăn bot đóng và × không làm ngăn cũ hiện lại', async () => {
  history.replaceState(null, '', '/app/b1')
  mount()
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  expect(await screen.findByRole('complementary', { name: /^Ngăn của/ })).toBeTruthy()
  await userEvent.click(sideButtons()[0]!)
  expect(await screen.findByRole('complementary', { name: 'Hỏi ngang' })).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: /^Ngăn của/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Đóng Hỏi ngang' }))
  expect(screen.queryByRole('complementary', { name: 'Hỏi ngang' })).toBeNull()
  // BotPanel vẫn nằm trong DOM nhưng cột phải phải đóng (ẩn bằng CSS khi không có data-panel-open).
  expect(document.querySelector('.app')?.hasAttribute('data-panel-open')).toBe(false)
})

test('768–1279: Esc và lớp tối đóng khung Hỏi ngang', async () => {
  float()
  history.replaceState(null, '', '/app/b1')
  mount()
  await userEvent.click((await screen.findAllByRole('button', { name: 'Hỏi ngang' }))[0]!)
  expect(await screen.findByRole('complementary', { name: 'Hỏi ngang' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Đóng ngăn' }))
  expect(screen.queryByRole('complementary', { name: 'Hỏi ngang' })).toBeNull()
  await userEvent.click(sideButtons()[0]!)
  expect(await screen.findByRole('complementary', { name: 'Hỏi ngang' })).toBeTruthy()
  ;(document.activeElement as HTMLElement | null)?.blur()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('complementary', { name: 'Hỏi ngang' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Đóng ngăn' })).toBeNull()
})

test('nút ngăn máy và nút Hỏi ngang không cùng aria-pressed=true', async () => {
  history.replaceState(null, '', '/app/b1')
  mount()
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  await userEvent.click(sideButtons()[0]!)
  expect(screen.queryAllByRole('button', { pressed: true }).filter((b) => /ngăn của/.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0)
})
