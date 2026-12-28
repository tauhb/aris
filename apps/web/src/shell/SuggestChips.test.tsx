import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { Message } from '@aris/contracts'
import { emptyThread } from '../chat/reducer.ts'
import { SuggestChips } from './SuggestChips.tsx'
import { ThreadAccess } from './ThreadAccess.tsx'
import { Transcript } from './Transcript.tsx'

afterEach(cleanup)
const msg = (id: string, seq: number, role: 'user' | 'bot', blocks: unknown[]): Message => ({ id, seq, role, runId: 'r1', blocks, createdAt: new Date(2026, 11, 6, 10, 32), replyToId: null, reactions: [], via: null, rating: null, authorId: null } as unknown as Message)
const sug = (...items: string[]) => ({ type: 'card', card: { kind: 'suggest', items } })
const txt = (t: string) => ({ type: 'text', text: t })
const view = (messages: Message[], extra: Partial<typeof emptyThread> = {}, onChoose?: (t: string) => void, readOnly = false) =>
  render(<ThreadAccess.Provider value={{ readOnly, personName: null }}><Transcript botName="Tín" botMascot="tron" state={{ ...emptyThread, loaded: true, messages, ...extra } as never} onChoose={onChoose} /></ThreadAccess.Provider>)

test('tối đa 3 chip là button, bấm gọi onSend một lần', async () => {
  const onSend = vi.fn()
  render(<SuggestChips items={['A', 'B', 'C', 'D']} onSend={onSend} />)
  const b = screen.getAllByRole('button')
  expect(b.map((x) => x.textContent)).toEqual(['A', 'B', 'C'])
  await userEvent.click(b[1]!); await userEvent.click(b[0]!)
  expect(onSend).toHaveBeenCalledTimes(1)
  expect(onSend).toHaveBeenCalledWith('B')
})

test('Transcript: chip dưới tin bot cuối, bấm đi đường onChoose; hai thẻ suggest chỉ dùng thẻ đầu', async () => {
  const onChoose = vi.fn()
  view([msg('m1', 1, 'user', [txt('Hỏi')]), msg('m2', 2, 'bot', [txt('Trả lời'), sug('Một', 'Hai'), sug('Ba')])], {}, onChoose)
  expect(screen.getAllByRole('button', { name: /^(Một|Hai|Ba)$/ }).map((x) => x.textContent)).toEqual(['Một', 'Hai'])
  await userEvent.click(screen.getByRole('button', { name: 'Hai' }))
  expect(onChoose).toHaveBeenCalledWith('Hai')
})

test('Transcript: ẩn khi có tin mới hơn, đang chạy, readOnly hoặc không có đường gửi', () => {
  const bot = msg('m2', 2, 'bot', [txt('Trả lời'), sug('Một')])
  const chips = () => screen.queryByRole('group', { name: 'Gợi ý bước tiếp' })
  view([msg('m1', 1, 'user', [txt('Hỏi')]), bot, msg('m3', 3, 'user', [txt('Tiếp')])], {}, vi.fn())
  expect(chips()).toBeNull(); cleanup()
  view([bot], { activeRunId: 'r2' } as never, vi.fn())
  expect(chips()).toBeNull(); cleanup()
  view([bot], {}, vi.fn(), true)
  expect(chips()).toBeNull(); cleanup()
  view([bot])
  expect(chips()).toBeNull(); cleanup()
  view([bot], {}, vi.fn())
  expect(chips()).toBeTruthy()
})

test('gửi lỗi (reject) thì mở khoá lại hàng chip', async () => {
  const onSend = vi.fn(async () => { throw new Error('mất mạng') })
  render(<SuggestChips items={['A', 'B']} onSend={onSend} />)
  await userEvent.click(screen.getByRole('button', { name: 'A' }))
  await vi.waitFor(() => expect((screen.getByRole('button', { name: 'B' }) as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(screen.getByRole('button', { name: 'B' }))
  expect(onSend).toHaveBeenCalledTimes(2)
})
