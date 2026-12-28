import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { Message } from '@aris/contracts'
import { emptyThread } from '../chat/reducer.ts'
import { Transcript } from './Transcript.tsx'

afterEach(() => cleanup())
const msg = (id: string, seq: number): Message => ({ id, seq, role: 'user', runId: null, blocks: [{ type: 'text', text: id }], createdAt: new Date(2026, 11, 6), replyToId: null, reactions: [], via: null, rating: null, authorId: null } as unknown as Message)

test('Transcript hiện dòng chia "Còn tin ở giữa chưa tải" ngay trên tin đầu đoạn đuôi; Tải thêm gọi loadGap', async () => {
  const gap = { afterSeq: 11, beforeSeq: 500 }
  const loadGap = vi.fn()
  const state = { ...emptyThread, loaded: true, messages: [msg('m10', 10), msg('m11', 11), msg('m500', 500)], gaps: [gap], loadGap }
  render(<Transcript botName="Tín" botMascot="tron" state={state as never} />)
  const sep = screen.getByRole('separator', { name: 'Còn tin ở giữa chưa tải' })
  const m500 = document.getElementById('msg-m500')!
  expect(sep.compareDocumentPosition(m500) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(sep.compareDocumentPosition(document.getElementById('msg-m11')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Tải thêm' }))
  expect(loadGap).toHaveBeenCalledWith(gap)
})
