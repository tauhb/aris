import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { stopSpeaking } from '../src/lib/speech/speak.ts'
import { emptyThread } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { ReadAloudButton } from '../src/shell/ReadAloudButton.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { installFakeSynth, uninstallSpeech } from './speech-fakes.ts'

afterEach(() => { stopSpeaking(); uninstallSpeech() })

test('không có speechSynthesis thì không hiện nút', () => {
  render(<ReadAloudButton id="m1" text="Xin chào" />)
  expect(screen.queryByRole('button', { name: 'Đọc to' })).toBeNull()
})
test('tin không có chữ đọc được thì không hiện nút', () => {
  installFakeSynth()
  render(<ReadAloudButton id="m1" text="   " />)
  expect(screen.queryByRole('button', { name: 'Đọc to' })).toBeNull()
})
test('bấm Đọc to → nút thành Dừng đọc; bấm lại thì dừng', async () => {
  const f = installFakeSynth()
  render(<ReadAloudButton id="m1" text="Xin chào anh." />)
  await userEvent.click(screen.getByRole('button', { name: 'Đọc to' }))
  const stop = screen.getByRole('button', { name: 'Dừng đọc' })
  expect(stop.getAttribute('aria-pressed')).toBe('true')
  expect(f.spoken.map((u) => u.text)).toEqual(['Xin chào anh.'])
  await userEvent.click(stop)
  expect(screen.getByRole('button', { name: 'Đọc to' }).getAttribute('aria-pressed')).toBe('false')
})
test('một tin một lúc: đọc tin hai thì tin một về Đọc to; đọc xong cũng về', async () => {
  const f = installFakeSynth()
  render(<><ReadAloudButton id="m1" text="Một." /><ReadAloudButton id="m2" text="Hai." /></>)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const [b1, b2] = screen.getAllByRole('button', { name: 'Đọc to' })
  await userEvent.click(b1)
  await userEvent.click(b2)
  expect(screen.getAllByRole('button', { name: 'Đọc to' })).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Dừng đọc' })).toBe(b2)
  act(() => { vi.advanceTimersByTime(60); f.finishAll() })
  expect(screen.getAllByRole('button', { name: 'Đọc to' })).toHaveLength(2)
  vi.useRealTimers()
})
test('tin đang đọc bị gỡ khỏi màn (chuyển thread) thì dừng đọc', async () => {
  const f = installFakeSynth()
  const { unmount } = render(<ReadAloudButton id="m1" text="Một." />)
  await userEvent.click(screen.getByRole('button', { name: 'Đọc to' }))
  unmount()
  expect(f.synth.cancel).toHaveBeenCalled()
})

test('Transcript: chỉ tin bot có nút Đọc to', () => {
  installFakeSynth()
  const base = { seq: 1, runId: 'r1', createdAt: new Date(2026, 10, 10, 9, 0), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  const messages = [
    { ...base, id: 'u1', role: 'user', blocks: [{ type: 'text', text: 'Chào' }] },
    { ...base, id: 'b1', seq: 2, role: 'bot', blocks: [{ type: 'text', text: 'Xin chào anh.' }] },
  ] as never
  render(<RpcContext.Provider value={fakeRpc().rpc}><Transcript botName="Tín" botMascot="tin" meId="u0" state={{ ...emptyThread, loaded: true, messages }} /></RpcContext.Provider>)
  const btns = screen.getAllByRole('button', { name: 'Đọc to' })
  expect(btns).toHaveLength(1)
  expect(btns[0].closest('.msg-row')?.classList.contains('bot')).toBe(true)
})
