import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { SubagentCard, SubagentGroup, subagentGroups, type SubagentCardData } from '../src/shell/SubagentCard.tsx'

const base = { kind: 'subagent' as const, childId: 'c1', task: 'Đọc báo cáo' }

test('đang chạy; xong bấm mở tóm tắt; lỗi ghi rõ', async () => {
  const { rerender } = render(<SubagentCard card={{ ...base, state: 'running' }} />)
  expect(screen.getByText(/Đang chạy/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<SubagentCard card={{ ...base, state: 'done', summary: 'Có 3 ý' }} />)
  expect(screen.queryByText('Có 3 ý')).toBeNull()
  const btn = screen.getByRole('button', { name: /Đọc báo cáo/ })
  expect(btn.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(btn)
  expect(screen.getByText('Có 3 ý')).toBeTruthy()
  expect(btn.getAttribute('aria-expanded')).toBe('true')
  rerender(<SubagentCard card={{ ...base, state: 'failed' }} />)
  expect(screen.getByText(/Lỗi/)).toBeTruthy()
})

const wf = (id: string, state: SubagentCardData['state'], summary?: string): SubagentCardData => ({ kind: 'subagent', childId: id, task: `Việc ${id}`, state, summary, workflowId: 'w1', workflowName: 'Đọc báo cáo' })
const msg = (id: string, card: SubagentCardData) => ({ id, blocks: [{ type: 'card', card }] })
const base2: SubagentCardData = { kind: 'subagent', childId: 'x', task: 'Lẻ', state: 'done' }

test('gộp từ hai thẻ cùng workflow, ở vị trí thẻ đầu; một thẻ hay thẻ thường thì không', () => {
  const g = subagentGroups([msg('m1', wf('a', 'done')), msg('m2', base2), msg('m3', wf('b', 'running')), msg('m4', { ...wf('c', 'running'), workflowId: 'w2' })])
  expect([...g.groups.keys()]).toEqual(['m1'])
  expect(g.groups.get('m1')!.map((c) => c.childId)).toEqual(['a', 'b'])
  expect([...g.hidden]).toEqual(['m3'])
})

test('khối gộp: số việc xong, số lỗi, bấm mở từng việc rồi xem tóm tắt', async () => {
  render(<SubagentGroup cards={[wf('a', 'done', 'Có 3 ý'), wf('b', 'failed'), wf('c', 'running')]} />)
  const head = screen.getByRole('button', { name: /Đọc báo cáo/ })
  expect(head.textContent).toContain('1/3 xong')
  expect(head.textContent).toContain('1 lỗi')
  expect(head.querySelector('.s .bad')?.textContent).toBe('1 lỗi')
  expect(screen.queryByText('Việc a')).toBeNull()
  await userEvent.click(head)
  await userEvent.click(screen.getByRole('button', { name: /Việc a/ }))
  expect(screen.getByText('Có 3 ý')).toBeTruthy()
})

test('mẫu số chỉ đếm con đã bắt đầu; khối đang mở vẫn mở khi workflow xong', async () => {
  const { rerender } = render(<SubagentGroup cards={[wf('a', 'done'), wf('b', 'running')]} />)
  const head = screen.getByRole('button', { name: /Đọc báo cáo/ })
  expect(head.textContent).toContain('1/2 xong')
  await userEvent.click(head)
  rerender(<SubagentGroup cards={[wf('a', 'done'), wf('b', 'done')]} />)
  expect(screen.getByRole('button', { name: /Đọc báo cáo/ }).textContent).toContain('2/2 xong')
  expect(screen.getByRole('button', { name: /Đọc báo cáo/ }).getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Việc a')).toBeTruthy()
})
