import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

const m = (id: string, seq: number, role: 'user' | 'bot', text: string) => ({ id, seq, role, runId: 'r1', blocks: [{ type: 'text' as const, text }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null })

test('luồng trống hiện lời chào kèm linh vật', () => {
  render(<Transcript botName="Lan" botMascot="tron" state={{ ...emptyThread, loaded: true }} />)
  expect(screen.getByRole('heading', { name: 'Nhắn cho Lan để bắt đầu' })).toBeTruthy()
})

test('tin người dùng, tin bot và bản nháp đang stream', () => {
  const { container } = render(<Transcript botName="Lan" botMascot="tron" state={{
    ...emptyThread, loaded: true, activeRunId: 'r2',
    messages: [m('m1', 1, 'user', 'xin chào'), m('m2', 2, 'bot', 'Dạ, chào chị')],
    drafts: { r2: 'Em đang kiểm' },
  }} />)
  expect(container.querySelector('.msg.user')?.textContent).toBe('xin chào')
  expect([...container.querySelectorAll('.msg.bot')].map((e) => e.textContent?.trim())).toEqual(['Dạ, chào chị', 'Em đang kiểm'])
  expect(container.querySelector('.msg.draft')).toBeTruthy()
})

test('đang chạy mà chưa có chữ: "Đang làm…"; có lỗi thì hiện lỗi', () => {
  render(<Transcript botName="Lan" botMascot="tron" state={{ ...emptyThread, loaded: true, activeRunId: 'r1', error: 'Bot gặp lỗi: x' }} />)
  expect(screen.getByText('Lan đang làm…')).toBeTruthy()
  expect(screen.getByText('Bot gặp lỗi: x')).toBeTruthy()
})

test('tin bot có nút sao chép cả tin', async () => {
  const writeText = vi.fn(async () => {})
  Object.assign(navigator, { clipboard: { writeText } })
  render(<Transcript botName="Lan" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [m('m2', 2, 'bot', '**Dạ** chị')] }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sao chép tin nhắn' }))
  expect(writeText).toHaveBeenCalledWith('**Dạ** chị')
})

const card = (id: string, seq: number, card: Record<string, unknown>) => ({ id, seq, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null })

test('tin chuyển model và hết chuỗi vẽ bằng dòng, thẻ riêng: không có dòng tin với nút trả lời, sao chép', () => {
  const { container } = render(<Transcript botName="Lan" botMascot="tron" state={{
    ...emptyThread, loaded: true,
    messages: [
      m('m1', 1, 'user', 'xin chào'),
      card('m2', 2, { kind: 'model_switch', to: 'ca/chat-b', causes: [{ kind: 'limit', name: 'chat-a' }], noImage: false }),
      card('m3', 3, { kind: 'model_failed', failures: [{ model: 'ca/chat-a', kind: 'auth' }] }),
      m('m4', 4, 'bot', 'Dạ, chào chị'),
    ],
  }} />)
  expect(container.querySelectorAll('.msg-row')).toHaveLength(2)
  expect(screen.getAllByRole('button', { name: 'Sao chép tin nhắn' })).toHaveLength(2)
  expect(container.querySelector('.ms-line')).toBeTruthy()
  expect(screen.getByRole('alert')).toBeTruthy()
})

test('hai tin subagent cùng workflow gộp một khối ở vị trí đầu, tin chữ ở giữa vẫn còn', () => {
  const sub = (id: string, seq: number, childId: string) => ({ ...m(id, seq, 'bot', ''), blocks: [{ type: 'card' as const, card: { kind: 'subagent', childId, task: `Việc ${childId}`, state: 'running', workflowId: 'w1', workflowName: 'Đọc báo cáo' } }] })
  render(<Transcript botName="Lan" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [sub('m1', 1, 'a'), m('m2', 2, 'bot', 'Em đang làm'), sub('m3', 3, 'b')] }} />)
  expect(screen.getAllByRole('button', { name: /Đọc báo cáo/ })).toHaveLength(1)
  expect(screen.getByText('Em đang làm')).toBeTruthy()
  expect(screen.queryByText('Việc a')).toBeNull()
})
