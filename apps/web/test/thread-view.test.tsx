import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Message } from '@aris/contracts'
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

const at = new Date(); at.setHours(10, 16, 0, 0)
const msg = (id: string, seq: number, text: string, extra: Partial<Message> = {}): Message => ({
  id, seq, role: 'user', runId: null, blocks: [{ type: 'text', text }], createdAt: at, replyToId: null, reactions: [], via: null, rating: null, authorId: 'u-ha', ...extra,
})
const waitingCard: Message = {
  id: 'm-card', seq: 3, role: 'bot', runId: 'r1', createdAt: at, replyToId: null, reactions: [], via: null, rating: null, authorId: null,
  blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'write_file', summary: '/home/a/cong-no-an-phat.xlsx', source: 'mode', reason: null, state: 'waiting', since: at.toISOString() } }],
} as Message
const people = { canView: true, people: [{ userId: 'u-ha', name: 'Thu Hà', messages: 8, lastAt: at, waiting: 1 }] }

test('quản trị xem thread của Thu Hà chỉ đọc, không đánh dấu đã đọc, về thread của mình', async () => {
  const f = mount('b1', fakeRpc({ people, history: { 'b1:u-ha': [msg('m1', 1, 'Em cập nhật giúp chị bảng công nợ'), waitingCard] } }))
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  const panel = document.querySelector('.panel') as HTMLElement
  expect(await within(panel).findByText('Thread của người khác')).toBeTruthy()
  expect(within(panel).getByText('Chủ bot và quản trị space thấy mục này. Mở ra để đọc, không nhắn thay.')).toBeTruthy()
  expect(within(panel).getByText('Ghi chú của bạn')).toBeTruthy()
  const row = await within(panel).findByRole('button', { name: /Thu Hà/ })
  expect(row.textContent).toContain('8 tin · 10:16 · 1 thẻ đang chờ')
  await userEvent.click(row)
  const bar = await screen.findByRole('status')
  expect(bar.textContent).toContain('Bạn đang xem thread của Thu Hà với Aris.')
  expect(await screen.findByText('Em cập nhật giúp chị bảng công nợ')).toBeTruthy()
  expect(document.querySelector('.topbar')?.textContent).toContain('Thread của Thu Hà')
  expect(screen.queryByLabelText('Tin nhắn', { exact: true })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull()
  // Người xem điều khiển được bot (canManage): thẻ cần chủ bot hay quản trị vẫn bấm được, kể cả "Luôn cho phép".
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Trả lời' })).toBeNull()
  expect(f.calls.some(([k, v]) => k === 'threads.history' && (v as { userId?: string }).userId === 'u-ha')).toBe(true)
  expect(f.calls.some(([k]) => k === 'threads.markRead')).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Về thread của tôi' }))
  expect(await screen.findByLabelText('Tin nhắn', { exact: true })).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
  expect(f.calls.some(([k]) => k === 'threads.markRead')).toBe(false)
})

test('thành viên thường không có mục xem thread người khác', async () => {
  mount('b1', fakeRpc({ people: { canView: false, people: [] } }))
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  const panel = document.querySelector('.panel') as HTMLElement
  await within(panel).findByText('Ghi chú của bạn')
  expect(within(panel).queryByRole('button', { name: /Thu Hà/ })).toBeNull()
  expect(within(panel).queryByText('Thread của người khác')).toBeNull()
})

test('mở thẳng ?xem= mà API báo không có quyền: câu lỗi và nút về thread của mình', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha')
  mount('b1', fakeRpc({ viewForbidden: true }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Chỉ chủ bot hoặc quản trị space xem được thread của người khác')
  expect(screen.queryByLabelText('Tin nhắn', { exact: true })).toBeNull()
  await userEvent.click(within(alert).getByRole('button', { name: 'Về thread của tôi' }))
  expect(await screen.findByLabelText('Tin nhắn', { exact: true })).toBeTruthy()
  await waitFor(() => expect(location.search).toBe(''))
})

test('mở tin cũ khi đang xem thread người khác: tải tin cũ của đúng thread đó', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha#msg-m0')
  const f = mount('b1', fakeRpc({ people, history: { 'b1:u-ha': [msg('m5', 5, 'Tin mới')] } }))
  await screen.findByText('Tin mới')
  await waitFor(() => expect(f.calls.some(([k, v]) => k === 'threads.history' && (v as { beforeSeq?: number }).beforeSeq === 5)).toBe(true))
  const older = f.calls.filter(([k, v]) => k === 'threads.history' && (v as { beforeSeq?: number }).beforeSeq)
  expect(older.every(([, v]) => (v as { userId?: string }).userId === 'u-ha')).toBe(true)
})

test('mở lại ngăn bot thì số tin và thẻ chờ của người khác được làm mới', async () => {
  const f = mount('b1', fakeRpc({ people: { canView: true, people: [{ userId: 'u-ha', name: 'Thu Hà', messages: 2, lastAt: at, waiting: 0 }] } }))
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  const panel = document.querySelector('.panel') as HTMLElement
  expect((await within(panel).findByRole('button', { name: /Thu Hà/ })).textContent).toContain('2 tin · 10:16')
  await userEvent.click(screen.getByRole('button', { name: /^Đóng ngăn của/ }))
  f.data.people = { canView: true, people: [{ userId: 'u-ha', name: 'Thu Hà', messages: 6, lastAt: at, waiting: 1 }] }
  await userEvent.click(screen.getByRole('button', { name: /^Mở ngăn của/ }))
  await waitFor(() => expect(within(panel).getByRole('button', { name: /Thu Hà/ }).textContent).toContain('6 tin · 10:16 · 1 thẻ đang chờ'))
})

test('đang xem thread người khác: có tin mới trong thread đó thì mục người khác làm mới', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha')
  const f = mount('b1', fakeRpc({ people: { canView: true, people: [{ userId: 'u-ha', name: 'Thu Hà', messages: 1, lastAt: at, waiting: 0 }] }, history: { 'b1:u-ha': [msg('m1', 1, 'Tin một')] } }))
  await screen.findByText('Tin một')
  await userEvent.click(await screen.findByRole('button', { name: /^Mở ngăn của/ }))
  const panel = document.querySelector('.panel') as HTMLElement
  expect((await within(panel).findByRole('button', { name: /Thu Hà/ })).textContent).toContain('1 tin')
  f.data.people = { canView: true, people: [{ userId: 'u-ha', name: 'Thu Hà', messages: 2, lastAt: at, waiting: 0 }] }
  act(() => { f.push('b1', { seq: 2, event: { type: 'thread.message.created', message: msg('m2', 2, 'Tin hai') } }) })
  await waitFor(() => expect(within(panel).getByRole('button', { name: /Thu Hà/ }).textContent).toContain('2 tin'))
})

test('thanh chỉ đọc khi xem thread của Thu Hà: không còn nói "không duyệt được"', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha')
  mount('b1', fakeRpc({ people, history: { 'b1:u-ha': [msg('m1', 1, 'Tin một')] } }))
  await screen.findByText('Tin một')
  const bar = await waitFor(() => { const b = document.querySelector('.readonly-bar'); expect(b).toBeTruthy(); return b as HTMLElement })
  expect(bar.textContent).toContain('Bạn đang xem thread của Thu Hà với Aris. Chỉ đọc, không nhắn được ở đây.')
  expect(bar.textContent).not.toContain('không duyệt')
})

test('người xem không điều khiển được bot: thẻ duyệt chỉ có câu chờ, không nút', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha')
  const f = fakeRpc({ people, history: { 'b1:u-ha': [msg('m1', 1, 'Em cập nhật giúp chị'), waitingCard] } })
  f.data.bots[0]!.canManage = false
  mount('b1', f)
  expect(await screen.findByText('Chờ Thu Hà, chủ bot hoặc quản trị space duyệt. Không ai bấm trong 24 giờ thì thao tác bị từ chối.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cho phép một lần' })).toBeNull()
})

test('chủ bot xem thread của Thu Hà: thẻ duyệt đang chờ vẫn có nút Luôn cho phép', async () => {
  history.replaceState(null, '', '/app/b1?xem=u-ha')
  mount('b1', fakeRpc({ people, history: { 'b1:u-ha': [msg('m1', 1, 'Em cập nhật giúp chị'), waitingCard] } }))
  expect(await screen.findByRole('button', { name: 'Luôn cho phép' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
})
