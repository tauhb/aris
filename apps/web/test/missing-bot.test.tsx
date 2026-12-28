import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'

function mount(botId: string, f = fakeRpc()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={botId} /></RpcContext.Provider></QueryClientProvider>)
  return f
}
afterEach(() => { history.replaceState(null, '', '/') })

test('mở bot không còn trong danh sách: màn "Không thấy bot này", tiêu đề aris, nút Về Aris sang bot đầu tiên', async () => {
  history.replaceState(null, '', '/app/b-da-xoa')
  const f = mount('b-da-xoa')
  expect(await screen.findByRole('heading', { name: 'Không thấy bot này' })).toBeTruthy()
  expect(screen.getByText('Bot đã bị xoá, hoặc bạn không còn ở space của bot. Hỏi chủ space nếu bạn cần dùng lại.')).toBeTruthy()
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('aris')
  const first = (await f.rpc.bots.list({}))[0]!.id
  await userEvent.click(screen.getByRole('button', { name: 'Về Aris' }))
  await waitFor(() => expect(location.pathname).toBe(`/app/${first}`))
})

test('đang tải danh sách bot thì chưa báo không thấy bot', async () => {
  const f = fakeRpc()
  ;(f.rpc as any).bots.list = () => new Promise(() => {})
  mount('b-da-xoa', f)
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('heading', { name: 'Không thấy bot này' })).toBeNull()
})

test('bot có trong danh sách thì không hiện màn không thấy bot', async () => {
  mount('b1')
  await screen.findByRole('heading', { name: 'Nhắn cho Aris để bắt đầu' })
  expect(screen.queryByRole('heading', { name: 'Không thấy bot này' })).toBeNull()
})

test('nút Về Aris không mang ?xem= sang bot khác, vẫn giữ tham số khác', async () => {
  history.replaceState(null, '', '/app/b-da-xoa?xem=u-ha&k=1')
  const f = mount('b-da-xoa')
  await screen.findByRole('heading', { name: 'Không thấy bot này' })
  const first = (await f.rpc.bots.list({}))[0]!.id
  await userEvent.click(screen.getByRole('button', { name: 'Về Aris' }))
  await waitFor(() => expect(location.pathname).toBe(`/app/${first}`))
  expect(location.search).toBe('?k=1')
})

test('nút Về Aris về đúng bot Aris của người xem kể cả khi Aris không đứng đầu danh sách', async () => {
  history.replaceState(null, '', '/app/b-da-xoa')
  const base = fakeRpc()
  const f = fakeRpc({ bots: [...base.data.bots].reverse() })
  mount('b-da-xoa', f)
  await screen.findByRole('heading', { name: 'Không thấy bot này' })
  expect((await f.rpc.bots.list({}))[0]!.id).not.toBe('b1')
  await userEvent.click(screen.getByRole('button', { name: 'Về Aris' }))
  await waitFor(() => expect(location.pathname).toBe('/app/b1'))
})
