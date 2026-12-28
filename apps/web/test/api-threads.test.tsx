import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'
import type { Message } from '@aris/contracts'
import { RpcContext } from '../src/lib/rpc.ts'
import { ApiThreads } from '../src/shell/ApiThreads.tsx'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'

function mountWith(f: ReturnType<typeof fakeRpc>, ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
}
afterEach(() => { history.replaceState(null, '', '/') })

test('ẩn khi chưa có hội thoại API', async () => {
  const { container } = mountWith(fakeRpc({ apiThreads: {} }), <ApiThreads botId="b1" onOpen={() => {}} />)
  await new Promise((r) => setTimeout(r, 20))
  expect(container.textContent).toBe('')
})

test('liệt kê hội thoại, bấm thì mở đúng thread', async () => {
  const onOpen = vi.fn()
  mountWith(fakeRpc({ apiThreads: { b1: [{ threadId: 't1', title: 'Báo giá cho đơn #4821', at: new Date(), keyPrefix: 'k7Qm2xPa', status: 'completed' }] } }), <ApiThreads botId="b1" onOpen={onOpen} />)
  await userEvent.click(await screen.findByRole('button', { name: /Báo giá cho đơn #4821/ }))
  expect(onOpen).toHaveBeenCalledWith('t1')
  expect(screen.getByText(/aris_k7Qm2xPa… .* Xong/)).toBeTruthy()
})

const at = new Date()
const waitingCard = {
  id: 'm-card', seq: 3, role: 'bot', runId: 'r1', createdAt: at, replyToId: null, reactions: [], via: null, rating: null, authorId: null,
  blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'write_file', summary: '/home/a/x.xlsx', source: 'mode', reason: null, state: 'waiting', since: at.toISOString() } }],
} as Message

test('mở /app/b1?api=t1: không có ô nhắn, có dải API, thẻ duyệt bấm được, history gọi với apiThreadId, không đánh dấu đã đọc', async () => {
  history.replaceState(null, '', '/app/b1?api=t1')
  const f = fakeRpc({ history: { 'api:t1': [waitingCard] } })
  mountWith(f, <Shell botId="b1" />)
  expect(await screen.findByText(/Hội thoại này do khoá API tạo/)).toBeTruthy()
  expect(screen.queryByLabelText('Tin nhắn', { exact: true })).toBeNull()
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(f.calls.some(([k, v]) => k === 'threads.history' && (v as { apiThreadId?: string }).apiThreadId === 't1' && (v as { botId?: string }).botId === 'b1')).toBe(true)
  expect(f.calls.some(([k]) => k === 'threads.markRead')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Về chat của tôi' }))
  expect(await screen.findByLabelText('Tin nhắn', { exact: true })).toBeTruthy()
})
