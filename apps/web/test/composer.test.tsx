import { act, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Composer } from '../src/shell/Composer.tsx'
import { installFakeRecognition, uninstallSpeech } from './speech-fakes.ts'

test('Enter gửi và xoá ô; Shift+Enter xuống dòng', async () => {
  const onSend = vi.fn(async () => {})
  render(<Composer botId="b1" botName="Lan" running={false} onSend={onSend} onStop={() => {}} />)
  const box = screen.getByLabelText('Tin nhắn')
  await userEvent.type(box, 'dòng 1{Shift>}{Enter}{/Shift}dòng 2')
  expect(onSend).not.toHaveBeenCalled()
  await userEvent.type(box, '{Enter}')
  expect(onSend).toHaveBeenCalledWith('dòng 1\ndòng 2', [])
  expect((box as HTMLTextAreaElement).value).toBe('')
})

test('đang chạy và ô trống: nút Dừng; Esc cũng dừng', async () => {
  const onStop = vi.fn()
  render(<Composer botId="b1" botName="Lan" running onSend={async () => {}} onStop={onStop} />)
  await userEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  await userEvent.type(screen.getByLabelText('Tin nhắn'), '{Escape}')
  expect(onStop).toHaveBeenCalledTimes(2)
  expect(screen.getByLabelText('Tin nhắn').getAttribute('placeholder')).toBe('Nhắn thêm để lái Lan')
})

test('không có lượt nhưng còn việc dừng được (subagent): vẫn có nút Dừng và Esc, chữ gợi ý như lúc rảnh', async () => {
  const onStop = vi.fn()
  render(<Composer botId="b1" botName="Lan" running={false} stoppable onSend={async () => {}} onStop={onStop} />)
  await userEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  await userEvent.type(screen.getByLabelText('Tin nhắn'), '{Escape}')
  expect(onStop).toHaveBeenCalledTimes(2)
  expect(screen.getByLabelText('Tin nhắn').getAttribute('placeholder')).toBe('Nhắn Lan')
})

test('không có lượt, không có việc dừng được: không có nút Dừng', () => {
  render(<Composer botId="b1" botName="Lan" running={false} onSend={async () => {}} onStop={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Dừng' })).toBeNull()
})

test('nháp được giữ theo bot sau khi render lại', async () => {
  const { unmount } = render(<Composer botId="b9" botName="Lan" running={false} onSend={async () => {}} onStop={() => {}} />)
  await userEvent.type(screen.getByLabelText('Tin nhắn'), 'chưa gửi')
  unmount()
  render(<Composer botId="b9" botName="Lan" running={false} onSend={async () => {}} onStop={() => {}} />)
  expect((screen.getByLabelText('Tin nhắn') as HTMLTextAreaElement).value).toBe('chưa gửi')
})

test('đính kèm: chọn tệp → chip; gửi kèm fileIds; xoá chip được', async () => {
  const sent: Array<[string, string[]]> = []
  const upload = vi.fn(async (f: File) => ({ id: `id-${f.name}`, name: f.name, mime: f.type, size: f.size }))
  render(<Composer botId="b1" botName="Lan" running={false} upload={upload} onSend={async (t, ids) => { sent.push([t, ids]) }} onStop={() => {}} />)
  const input = screen.getByLabelText('Chọn tệp đính kèm') as HTMLInputElement
  await userEvent.upload(input, [new File(['a'], 'a.txt', { type: 'text/plain' }), new File(['b'], 'b.png', { type: 'image/png' })])
  expect(await screen.findByText('a.txt')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ tệp b.png' }))
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  expect(sent).toEqual([['', ['id-a.txt']]])
})

test('giữ mic nói: chữ vào ô ở chỗ con trỏ, hiện "Đang nghe…", không tự gửi', () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const r = installFakeRecognition()
  try {
    const onSend = vi.fn(async () => {})
    render(<Composer botId="b-dict" botName="Lan" running={false} onSend={onSend} onStop={() => {}} />)
    const box = screen.getByLabelText('Tin nhắn') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Gửi anh' } })
    box.setSelectionRange(3, 3); fireEvent.select(box)
    const mic = screen.getByRole('button', { name: 'Giữ để nói' })
    fireEvent.pointerDown(mic, { button: 0, pointerId: 1 })
    act(() => r.last().say([['báo cáo', false]]))
    expect(box.value).toBe('Gửi báo cáo anh')
    expect(screen.getByText('Đang nghe…')).toBeTruthy()
    expect(box.readOnly).toBe(true)
    vi.advanceTimersByTime(800)
    act(() => { r.last().say([['báo cáo', true]]); fireEvent.pointerUp(mic, { pointerId: 1 }) })
    expect(box.value).toBe('Gửi báo cáo anh')
    expect(screen.queryByText('Đang nghe…')).toBeNull()
    expect(onSend).not.toHaveBeenCalled()
  } finally { vi.useRealTimers(); uninstallSpeech() }
})

test('đính kèm: phần trăm chạy theo lượng đã gửi; lỗi hiện thành chữ', async () => {
  let progress!: (pct: number) => void, fail!: (e: Error) => void
  const upload = vi.fn((_f: File, o?: { onProgress?: (p: number) => void }) => new Promise<never>((_r, rej) => { progress = o!.onProgress!; fail = rej }))
  render(<Composer botId="b1" botName="Lan" running={false} upload={upload} onSend={async () => {}} onStop={() => {}} />)
  await userEvent.upload(screen.getByLabelText('Chọn tệp đính kèm') as HTMLInputElement, new File(['abc'], 'to.zip'))
  act(() => progress(42))
  expect(screen.getByText('3 B · 42%')).toBeTruthy()
  expect(document.querySelector<HTMLElement>('.att-chip .progress')!.style.width).toBe('42%')
  await act(async () => fail(new Error('Tệp vượt 50 MB')))
  expect(screen.getByText('Tệp vượt 50 MB')).toBeTruthy()
  expect(document.querySelector('.att-chip .progress')).toBeNull()
})

test('đính kèm: bỏ chip đang tải thì huỷ việc tải', async () => {
  let signal!: AbortSignal
  const upload = vi.fn((_f: File, o?: { signal?: AbortSignal }) => new Promise<never>(() => { signal = o!.signal! }))
  render(<Composer botId="b1" botName="Lan" running={false} upload={upload} onSend={async () => {}} onStop={() => {}} />)
  await userEvent.upload(screen.getByLabelText('Chọn tệp đính kèm') as HTMLInputElement, new File(['abc'], 'to.zip'))
  expect(signal.aborted).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ tệp to.zip' }))
  expect(signal.aborted).toBe(true)
})

test('bỏ chip đã tải xong thì xoá hẳn tệp chưa gửi; chip đã gửi hay tải lỗi thì không gọi gì', async () => {
  const hit = vi.fn(async (_url: string, _o: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', hit)
  try {
    const upload = async (f: File) => { if (f.name === 'hong.txt') throw new Error('Không tải lên được'); return { id: `id-${f.name}`, name: f.name, mime: f.type, size: f.size } }
    render(<Composer botId="b1" botName="Lan" running={false} upload={upload} onSend={async () => {}} onStop={() => {}} />)
    const input = screen.getByLabelText('Chọn tệp đính kèm')
    await userEvent.upload(input, [new File(['a'], 'a.txt'), new File(['b'], 'hong.txt')])
    await userEvent.click(await screen.findByRole('button', { name: 'Bỏ tệp a.txt' }))
    await userEvent.click(screen.getByRole('button', { name: 'Bỏ tệp hong.txt' }))
    await userEvent.upload(input, new File(['c'], 'c.txt'))
    await userEvent.type(screen.getByLabelText('Tin nhắn'), 'gửi{Enter}')
    expect(hit.mock.calls.map(([u, o]) => `${o.method} ${u}`)).toEqual(['DELETE /api/files/id-a.txt/unsent'])
  } finally { vi.unstubAllGlobals() }
})
