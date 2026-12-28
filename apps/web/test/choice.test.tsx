import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

const card = { kind: 'choice', question: 'Chào Minh Anh, em là Aris. Anh/chị muốn em lo việc gì trước?', options: ['Hộp thư và email', 'Nghiên cứu và viết', 'Việc hằng ngày', 'Mỗi thứ một chút'] }
const cardMsg = { id: 'm1', seq: 1, role: 'bot' as const, runId: null, blocks: [{ type: 'card' as const, card }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }

test('thẻ lựa chọn: nút đầu là nút chính; bấm thì gửi đúng nội dung lựa chọn', async () => {
  const onChoose = vi.fn()
  const { container } = render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [cardMsg] }} onChoose={onChoose} />)
  expect(screen.getByRole('heading', { name: card.question })).toBeTruthy()
  expect(container.querySelector('.option.primary')?.textContent).toContain('Hộp thư và email')
  await userEvent.click(screen.getByRole('button', { name: /Việc hằng ngày/ }))
  expect(onChoose).toHaveBeenCalledWith('Việc hằng ngày')
})

test('đã có tin người dùng sau thẻ thì thẻ thu lại thành "Đã chọn"', () => {
  const reply = { id: 'm2', seq: 2, role: 'user' as const, runId: 'r', blocks: [{ type: 'text' as const, text: 'Việc hằng ngày' }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [cardMsg, reply] }} onChoose={() => {}} />)
  expect(screen.queryByRole('button', { name: /Hộp thư/ })).toBeNull()
  expect(screen.getByText('Đã chọn')).toBeTruthy()
})

test('NC23a: tin thông báo "Đã nhớ" sau tin bot có thẻ suggest không che chip; tin người mới thì ẩn', () => {
  const base = { runId: 'r', createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  const bot = { ...base, id: 'b1', seq: 1, role: 'bot' as const, blocks: [{ type: 'text' as const, text: 'Xong' }, { type: 'card' as const, card: { kind: 'suggest', items: ['Tóm tắt lại'] } }] }
  const notice = { ...base, id: 'b2', seq: 2, role: 'bot' as const, blocks: [{ type: 'card' as const, card: { kind: 'memory_saved', id: 'b2', botId: 'x', ops: [] } }] }
  const user = { ...base, id: 'u3', seq: 3, role: 'user' as const, blocks: [{ type: 'text' as const, text: 'Tiếp' }] }
  const { unmount } = render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [bot, notice] }} onChoose={() => {}} />)
  expect(screen.getByRole('button', { name: 'Tóm tắt lại' })).toBeTruthy()
  unmount()
  render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [bot, notice, user] }} onChoose={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Tóm tắt lại' })).toBeNull()
})
