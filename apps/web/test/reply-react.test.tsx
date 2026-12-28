import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { threadReducer, emptyThread } from '../src/chat/reducer.ts'
import { Transcript } from '../src/shell/Transcript.tsx'

const msg = (id: string, seq: number, role: 'user' | 'bot', text: string, extra = {}) =>
  ({ id, seq, role, runId: 'r1', blocks: [{ type: 'text' as const, text }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null, ...extra })

test('reducer áp sự kiện message.reactions', () => {
  const s = threadReducer({ ...emptyThread, loaded: true, messages: [msg('m1', 1, 'bot', 'a')] },
    { type: 'event', seq: 5, event: { type: 'message.reactions', messageId: 'm1', reactions: [{ emoji: '👍', userIds: ['u1'] }] } })
  expect(s.messages[0].reactions).toEqual([{ emoji: '👍', userIds: ['u1'] }])
})

test('Trả lời gọi onReply; thả cảm xúc gọi onReact; chip của mình được đánh dấu', async () => {
  const replies: string[] = []; const reacts: Array<[string, string, boolean]> = []
  render(<Transcript botName="Lan" botMascot="tron" meId="u1"
    state={{ ...emptyThread, loaded: true, messages: [msg('m1', 1, 'bot', 'Dạ, đơn đã giao', { reactions: [{ emoji: '👍', userIds: ['u1', 'u2'] }] }), msg('m2', 2, 'user', 'Cảm ơn em', { replyToId: 'm1' })] }}
    onReply={(m) => replies.push(m.id)} onReact={(id, e, on) => reacts.push([id, e, on])} />)
  expect(screen.getByText(/↩ Lan: Dạ, đơn đã giao/)).toBeTruthy()
  const chip = screen.getByRole('button', { name: '👍 2' })
  expect(chip.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(chip)
  expect(reacts).toEqual([['m1', '👍', false]])
  await userEvent.click(screen.getAllByRole('button', { name: 'Trả lời' })[0])
  expect(replies).toEqual(['m1'])
  await userEvent.click(screen.getAllByRole('button', { name: 'Thả cảm xúc' })[0])
  await userEvent.click(screen.getByRole('menuitem', { name: '🎉' }))
  await waitFor(() => expect(reacts.at(-1)).toEqual(['m1', '🎉', true]))
})
