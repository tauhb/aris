import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

const card = (id: string, seq: number, c: Record<string, unknown>) => ({ id, seq, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card: c }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null })
const mount = (c: Record<string, unknown>) => render(<Transcript botName="Aris" botMascot="aris" state={{ ...emptyThread, loaded: true, messages: [card('u1', 2, c)] }} />)

test('nhãn unverified-note: một dòng nhỏ có chữ của thẻ và biểu tượng cảnh báo', () => {
  const { container } = mount({ kind: 'unverified-note', state: 'open', text: 'Chưa có kết quả từ Binh', runId: 'r1' })
  const line = container.querySelector('.ms-line.unverified-note') as HTMLElement
  expect(line.textContent).toContain('Chưa có kết quả từ Binh')
  expect(line.querySelector('svg')).toBeTruthy()
})

test('thẻ unverified: dòng dừng có biểu tượng cảnh báo, không bấm được', () => {
  const { container } = mount({ kind: 'unverified', text: 'Bot báo xong nhưng chưa có kết quả, cần bạn xem · Chưa có kết quả từ Binh', runId: 'r1' })
  const line = container.querySelector('p.bm.stop') as HTMLElement
  expect(line.textContent).toContain('Bot báo xong nhưng chưa có kết quả, cần bạn xem')
  expect(line.querySelector('svg')).toBeTruthy()
  expect(container.querySelector('button.bm')).toBeNull()
})
