import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { threadReducer, emptyThread } from '../src/chat/reducer.ts'
import { groupReducer, emptyGroup } from '../src/chat/groupReducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

const msg = (id: string, seq: number, role: 'user' | 'bot', text: string, extra = {}) =>
  ({ id, seq, role, runId: 'r1', blocks: [{ type: 'text' as const, text }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null, ...extra })

type Call = [string, 1 | -1 | null, string | undefined]
const setup = (extra = {}) => {
  const calls: Call[] = []
  const onRate = async (id: string, v: 1 | -1 | null, c?: string) => { calls.push([id, v, c]); return v ? { value: v, comment: c ?? null } : null }
  render(<Transcript botName="Lan" botMascot="tron" meId="u1" onRate={onRate}
    state={{ ...emptyThread, loaded: true, messages: [msg('m1', 1, 'bot', 'Dạ, đơn đã giao', extra), msg('m2', 2, 'user', 'Cảm ơn em')] }} />)
  return calls
}

test('tin bot có 👍/👎; tin user không; không truyền onRate thì không có', () => {
  setup()
  expect(screen.getAllByRole('button', { name: 'Câu trả lời tốt' })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: 'Câu trả lời chưa ổn' })).toHaveLength(1)
  render(<Transcript botName="Lan" botMascot="tron" meId="u1" state={{ ...emptyThread, loaded: true, messages: [msg('m3', 1, 'bot', 'x')] }} />)
  expect(screen.getAllByRole('button', { name: 'Câu trả lời tốt' })).toHaveLength(1)
})

test('bấm 👎 gọi onRate(-1) rồi mở ô nhận xét; Gửi gọi onRate(-1, text)', async () => {
  const calls = setup()
  await userEvent.click(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }))
  expect(calls).toEqual([['m1', -1, undefined]])
  const box = await screen.findByRole('textbox')
  await waitFor(() => expect(document.activeElement).toBe(box))
  expect(screen.getByText('Chưa ổn ở đâu? (không bắt buộc)')).toBeTruthy()
  await userEvent.type(box, 'Sai ngày')
  expect(screen.getByText(/8\/2000 · Người quản lý bot sẽ đọc nhận xét này/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  expect(calls.at(-1)).toEqual(['m1', -1, 'Sai ngày'])
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
})

test('Bỏ qua và Esc đóng ô; mở lại 👎 đã chọn có nhận xét cũ và Gỡ đánh giá', async () => {
  const calls = setup({ rating: { value: -1, comment: 'Sai giá' } })
  const down = screen.getByRole('button', { name: 'Câu trả lời chưa ổn' })
  expect(down.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(down)
  expect((await screen.findByRole('textbox') as HTMLTextAreaElement).value).toBe('Sai giá')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('textbox')).toBeNull()
  await userEvent.click(down)
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(calls).toEqual([])
  await userEvent.click(down)
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ đánh giá' }))
  expect(calls).toEqual([['m1', null, undefined]])
})

test('bấm lại 👍 đã chọn thì gỡ', async () => {
  const calls = setup({ rating: { value: 1, comment: null } })
  const up = screen.getByRole('button', { name: 'Câu trả lời tốt' })
  expect(up.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(up)
  expect(calls).toEqual([['m1', null, undefined]])
})

test('RPC lỗi thì hoàn lại và báo lỗi, không mở ô', async () => {
  render(<Transcript botName="Lan" botMascot="tron" meId="u1" onRate={async () => { throw new Error('x') }}
    state={{ ...emptyThread, loaded: true, messages: [msg('m1', 1, 'bot', 'a')] }} />)
  const down = screen.getByRole('button', { name: 'Câu trả lời chưa ổn' })
  await userEvent.click(down)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Chưa gửi được/)
  expect(down.getAttribute('aria-pressed')).toBe('false')
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('reducer local.rating và message.updated giữ rating (chat riêng và nhóm)', () => {
  const rating = { value: 1 as const, comment: null }
  for (const [reduce, empty] of [[threadReducer, emptyThread], [groupReducer, emptyGroup]] as const) {
    let s = reduce(empty as never, { type: 'history', messages: [msg('m1', 1, 'bot', 'a')], eventSeq: 0, ...(empty === emptyGroup ? { runBots: {}, active: [], people: {} } : {}) } as never)
    s = reduce(s as never, { type: 'local.rating', messageId: 'm1', rating } as never) as never
    expect(s.messages[0].rating).toEqual(rating)
    s = reduce(s as never, { type: 'event', seq: 3, event: { type: 'thread.message.updated', message: msg('m1', 1, 'bot', 'a2') } } as never) as never
    expect(s.messages[0].rating).toEqual(rating)
    expect(s.messages[0].blocks[0]).toMatchObject({ text: 'a2' })
  }
})

test('xoá hết nhận xét cũ rồi Gửi thì gửi chuỗi rỗng', async () => {
  const calls = setup({ rating: { value: -1, comment: 'Sai giá' } })
  await userEvent.click(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }))
  await userEvent.clear(await screen.findByRole('textbox'))
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  expect(calls).toEqual([['m1', -1, '']])
})

test('đang gửi thì khoá nút; bấm đúp chỉ gọi một lần', async () => {
  let release!: () => void; let n = 0
  const onRate = (_id: string, v: 1 | -1 | null) => { n++; return new Promise<null>((r) => { release = () => r(v ? null : null) }) }
  render(<Transcript botName="Lan" botMascot="tron" meId="u1" onRate={onRate}
    state={{ ...emptyThread, loaded: true, messages: [msg('m1', 1, 'bot', 'a')] }} />)
  const up = screen.getByRole('button', { name: 'Câu trả lời tốt' })
  await userEvent.dblClick(up)
  expect(n).toBe(1)
  expect((up as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }) as HTMLButtonElement).disabled).toBe(true)
  release()
  await waitFor(() => expect((up as HTMLButtonElement).disabled).toBe(false))
})

test('👎 lần đầu không có Gỡ đánh giá dù prop rating đã cập nhật; trả focus về 👎 khi đóng', async () => {
  const messages = [msg('m1', 1, 'bot', 'a')]
  const el = (rating: unknown) => <Transcript botName="Lan" botMascot="tron" meId="u1"
    onRate={async (_i, v, c) => { r.rerender(el(v ? { value: v, comment: c ?? null } : null)); return null }}
    state={{ ...emptyThread, loaded: true, messages: messages.map((m) => ({ ...m, rating })) as never }} />
  const r = render(el(null))
  const down = screen.getByRole('button', { name: 'Câu trả lời chưa ổn' })
  await userEvent.click(down)
  await screen.findByRole('textbox')
  expect(screen.queryByRole('button', { name: 'Gỡ đánh giá' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }))
  await userEvent.click(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }))
  expect(screen.getByRole('button', { name: 'Gỡ đánh giá' })).toBeTruthy()
})

test('Gửi qua RPC xong thì focus về 👎', async () => {
  setup()
  await userEvent.click(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' }))
  await screen.findByRole('textbox')
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Câu trả lời chưa ổn' })))
})
