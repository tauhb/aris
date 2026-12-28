import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { Message } from '@aris/contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

const OPS = [
  { op: 'add', id: 'aa11', text: 'Thích báo cáo gạch đầu dòng ngắn' },
  { op: 'update', id: 'bb22', text: 'Gửi báo cáo trước 9 giờ sáng', before: 'Gửi báo cáo trước 8 giờ sáng' },
]
const msg = (card: Record<string, unknown>) => ({
  id: 'card-1', seq: 3, role: 'bot', runId: 'r1', createdAt: new Date(2026, 10, 10, 9, 0), replyToId: null, reactions: [], via: null, rating: null, authorId: null,
  blocks: [{ type: 'card', card: { kind: 'memory_saved', id: 'card-1', botId: 'b1', revisionBefore: 4, revisionAfter: 5, ops: OPS, ownerUserId: 'u1', ...card } }],
}) as unknown as Message

function mount(card: Record<string, unknown> = {}, o: { meId?: string; readOnly?: boolean; over?: Parameters<typeof fakeRpc>[0] } = {}) {
  const f = fakeRpc(o.over)
  render(
    <RpcContext.Provider value={f.rpc}>
      <ThreadAccess.Provider value={{ readOnly: !!o.readOnly, personName: o.readOnly ? 'Lan' : null, canControl: true }}>
        <Transcript botName="Tín" botMascot="tin" meId={o.meId ?? 'u1'} state={{ ...emptyThread, loaded: true, messages: [msg(card)] }} />
      </ThreadAccess.Provider>
    </RpcContext.Provider>,
  )
  return f
}
afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, '', '/') })

test('"Đã nhớ 2 điều · Xem · Hoàn tác"; Xem mở ô ngay dưới dòng với dấu thêm, sửa; bấm lại thì gập', async () => {
  mount()
  expect(document.querySelector('.mem-saved-line')!.textContent).toBe('Đã nhớ 2 điều·Xem·Hoàn tác')
  expect(document.getElementById('msg-card-1')?.querySelector('.mem-saved')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem' }))
  const list = screen.getByRole('list', { name: 'Đã nhớ 2 điều' })
  expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['ThêmThích báo cáo gạch đầu dòng ngắn', 'SửaGửi báo cáo trước 9 giờ sáng'])
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Xem' }))
  expect(screen.queryByRole('list', { name: 'Đã nhớ 2 điều' })).toBeNull()
})

test('Hoàn tác gọi memory.undoReview đúng id thẻ; xong thì dòng thành "Đã hoàn tác", hết nút', async () => {
  const f = mount()
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.undoReview', { cardId: 'card-1' }]))
  expect(document.querySelector('.mem-saved-line')!.textContent).toBe('Đã hoàn tác')
  expect(screen.queryByRole('button', { name: 'Xem' })).toBeNull()
})

test('thẻ đã hoàn tác; người không phải chủ bot hay chế độ chỉ đọc chỉ có Xem', () => {
  mount({ undone: true })
  expect(document.querySelector('.mem-saved-line')!.textContent).toBe('Đã hoàn tác')
  document.body.innerHTML = ''
  mount({}, { meId: 'u2' })
  expect(screen.getByRole('button', { name: 'Xem' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  document.body.innerHTML = ''
  mount({}, { readOnly: true })
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
})

test('hoàn tác lỗi: câu ngắn, nút còn', async () => {
  mount({}, { over: { undoReviewError: Object.assign(new Error('x'), { code: 'NOT_FOUND' }) } })
  await userEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Không còn lần nhớ này để hoàn tác.')
  expect(screen.getByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
})

test('điện thoại: Xem mở tấm dưới có tiêu đề, nút Đóng và nút Hoàn tác', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('640'), media: q, addEventListener() {}, removeEventListener() {} }))
  const f = mount()
  await userEvent.click(screen.getByRole('button', { name: 'Xem' }))
  const sheet = screen.getByRole('dialog', { name: 'Đã nhớ 2 điều' })
  expect(within(sheet).getByText('Đã nhớ 2 điều')).toBeTruthy()
  expect(within(sheet).getAllByRole('listitem')).toHaveLength(2)
  await userEvent.click(within(sheet).getByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls).toContainEqual(['memory.undoReview', { cardId: 'card-1' }]))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('điện thoại: Đóng gập tấm dưới', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('640'), media: q, addEventListener() {}, removeEventListener() {} }))
  mount()
  await userEvent.click(screen.getByRole('button', { name: 'Xem' }))
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
