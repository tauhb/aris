import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { GoalCard, goalLine, type GoalCardData } from '../src/shell/GoalCard.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'

const base: GoalCardData = { kind: 'goal', goalId: 'g1', objective: 'Rà lại 12 hợp đồng tháng 10', round: 3, maxRounds: 10, state: 'running' }

test('đang chạy: dòng "Mục tiêu · Vòng 3/10", quay tròn, có nút Dừng riêng gọi onStop', async () => {
  const onStop = vi.fn()
  const { container } = render(<GoalCard card={base} onStop={onStop} />)
  expect(screen.getByText('Rà lại 12 hợp đồng tháng 10')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('Mục tiêu · Vòng 3/10')
  expect(container.querySelector('.spin')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Dừng mục tiêu' }))
  expect(onStop).toHaveBeenCalledTimes(1)
  // Dừng xong, tiêu điểm về thẻ để người dùng bàn phím không mất chỗ khi nút biến mất.
  expect(document.activeElement).toBe(container.querySelector('section.goal'))
})

test('mỗi trạng thái cuối đúng chữ của bản vẽ và không có nút Dừng', () => {
  const cases: Array<[GoalCardData['state'], Partial<GoalCardData>, string]> = [
    ['done', { round: 4 }, 'Mục tiêu · Xong ở vòng 4/10'],
    ['blocked', { round: 2 }, 'Mục tiêu · Bị chặn ở vòng 2/10'],
    ['stopped', { round: 5 }, 'Mục tiêu · Đã dừng ở vòng 5/10'],
    ['exhausted', { round: 10 }, 'Mục tiêu · Hết số vòng, 10/10'],
    ['timeout', { round: 5 }, 'Mục tiêu · Hết giờ ở vòng 5/10, quá 60 phút'],
  ]
  for (const [state, extra, line] of cases) {
    const { unmount, container } = render(<GoalCard card={{ ...base, state, ...extra }} onStop={() => {}} />)
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.querySelector('.spin')).toBeNull()
    expect(container.querySelector('section')?.getAttribute('data-goal')).toBe(state)
    unmount()
  }
})

test('bị chặn ghi kèm lý do; trạng thái khác không có dòng lý do', () => {
  const { rerender } = render(<GoalCard card={{ ...base, state: 'blocked', round: 2, blockedReason: 'Cổng ngân hàng đòi mã OTP.' }} />)
  expect(screen.getByText('Cổng ngân hàng đòi mã OTP.')).toBeTruthy()
  rerender(<GoalCard card={{ ...base, state: 'stopped', round: 2, blockedReason: 'Cổng ngân hàng đòi mã OTP.' }} />)
  expect(screen.queryByText('Cổng ngân hàng đòi mã OTP.')).toBeNull()
})

test('xong ngay trong lượt đầu (0 vòng tự động): chỉ "Xong", không có "vòng 0/10"', () => {
  expect(goalLine({ state: 'done', round: 0, maxRounds: 10 })).toBe('Mục tiêu · Xong')
  expect(goalLine({ state: 'blocked', round: 0, maxRounds: 10 })).toBe('Mục tiêu · Bị chặn')
  expect(goalLine({ state: 'stopped', round: 0, maxRounds: 10 })).toBe('Mục tiêu · Đã dừng')
  expect(goalLine({ state: 'timeout', round: 0, maxRounds: 10 })).toBe('Mục tiêu · Hết giờ, quá 60 phút')
  expect(goalLine({ state: 'running', round: 0, maxRounds: 10 })).not.toMatch(/0\/10/)
  render(<GoalCard card={{ ...base, state: 'done', round: 0 }} />)
  expect(screen.queryByText(/vòng 0/)).toBeNull()
})

test('không có onStop thì đang chạy cũng không hiện nút', () => {
  render(<GoalCard card={base} />)
  expect(screen.queryByRole('button')).toBeNull()
})

test('trong chat: thẻ goal render đúng chỗ và nút Dừng của thẻ gọi onStop của Transcript', async () => {
  const onStop = vi.fn()
  const msg = { id: 'g-msg', seq: 1, role: 'bot' as const, runId: 'r1', blocks: [{ type: 'card' as const, card: base as unknown as Record<string, unknown> }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  render(<Transcript botName="Lan" botMascot="tron" state={{ ...emptyThread, loaded: true, messages: [msg] }} onStop={onStop} />)
  await userEvent.click(screen.getByRole('button', { name: 'Dừng mục tiêu' }))
  expect(onStop).toHaveBeenCalledTimes(1)
})

test('hết giờ dùng cùng biểu tượng cảnh báo với "Hết số vòng", không có nút Dừng', () => {
  const icon = (state: GoalCardData['state']) => {
    const { container, unmount } = render(<GoalCard card={{ ...base, state, round: 5 }} onStop={() => {}} />)
    const html = container.querySelector('.goal-i')!.outerHTML
    unmount()
    return html
  }
  expect(icon('timeout')).toBe(icon('exhausted'))
  expect(icon('timeout')).toContain('warn')
})
