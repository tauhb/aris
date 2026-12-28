import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { CONFIRM_FROM, GroupComposer, slashBot, wakeCount } from '../src/shell/GroupComposer.tsx'
import { installFakeRecognition, uninstallSpeech } from './speech-fakes.ts'

const mem = (n: number, unusable: string[] = []) => Array.from({ length: n }, (_, i) => ({ botId: `b${i}`, name: ['Lan', 'Binh', 'Hà', 'Tín', 'Mai'][i]!, mascot: 'tron', usable: !unusable.includes(`b${i}`) }))

test('wakeCount theo luật @ của người', () => {
  const m = mem(5, ['b4'])
  expect(wakeCount('chào', m)).toBe(0)
  expect(wakeCount('@Lan @Binh xem', m)).toBe(2)
  expect(wakeCount('@everyone họp', m)).toBe(4)
  expect(wakeCount('`@everyone` là cú pháp', m)).toBe(0)
  expect(CONFIRM_FROM).toBe(4)
})

test('@everyone với 4 bot nhận việc: thẻ xác nhận, Gửi mới gửi', async () => {
  const sent: string[] = []
  render(<GroupComposer groupId="g1" members={mem(4)} running={{}} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
  await userEvent.type(screen.getByRole('combobox'), '@everyone họp lúc 3 giờ{Enter}')
  expect(sent).toEqual([])
  expect(screen.getByText('Tin này sẽ đánh thức 4 bot.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Gửi' }))
  expect(sent).toEqual(['@everyone họp lúc 3 giờ'])
})

test('Sửa lại đóng thẻ, giữ chữ', async () => {
  render(<GroupComposer groupId="g1" members={mem(4)} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  await userEvent.type(screen.getByRole('combobox'), '@everyone a{Enter}')
  await userEvent.click(screen.getByRole('button', { name: 'Sửa lại' }))
  expect(screen.queryByText(/sẽ đánh thức/)).toBeNull()
  expect((screen.getByRole('combobox') as HTMLTextAreaElement).value).toBe('@everyone a')
})

test('gợi ý @: lọc, chọn bằng Enter, bot không nhận việc không chọn được', async () => {
  render(<GroupComposer groupId="g1" members={mem(3, ['b2'])} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, 'nhờ @bi')
  const list = screen.getByRole('listbox')
  expect([...list.querySelectorAll('[role=option]')].map((o) => o.textContent)).toEqual(['Binh'])
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('nhờ @Binh ')
  await userEvent.type(box, '@')
  expect(screen.getByRole('option', { name: /Hà/ }).getAttribute('aria-disabled')).toBe('true')
})

test('dải Đang làm: Dừng từng bot và Dừng cả nhóm', async () => {
  const stops: string[] = []
  render(<GroupComposer groupId="g1" members={mem(2)} running={{ r1: 'b0', r2: 'b1' }} onSend={async () => {}} onStopBot={(b) => stops.push(b)} onStopAll={() => stops.push('all')} />)
  await userEvent.click(screen.getByRole('button', { name: 'Dừng Binh' }))
  await userEvent.click(screen.getByRole('button', { name: 'Dừng cả nhóm' }))
  expect(stops).toEqual(['b1', 'all'])
})

test('không có nút đính kèm', () => {
  render(<GroupComposer groupId="g1" members={mem(2)} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  expect(screen.queryByRole('button', { name: /Đính kèm/ })).toBeNull()
})

test('gợi ý @: @everyone đứng đầu, bot chính có chữ "Bot chính", Esc đóng, Tab chọn', async () => {
  render(<GroupComposer groupId="g2" mainBotId="b0" members={mem(2)} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, '@')
  const opts = screen.getAllByRole('option')
  expect(opts.map((o) => o.textContent)).toEqual(['@everyoneMọi bot trong nhóm', 'LanBot chính', 'Binh'])
  expect(box.getAttribute('aria-activedescendant')).toBe(opts[0]!.id)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.type(box, ' @la')
  await userEvent.keyboard('{Tab}')
  expect(box.value).toBe('@ @Lan ')
})

test('dưới ngưỡng gửi luôn, không hiện thẻ', async () => {
  const sent: string[] = []
  render(<GroupComposer groupId="g3" members={mem(4)} running={{}} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
  await userEvent.type(screen.getByRole('combobox'), '@Lan @Binh @Hà xem{Enter}')
  expect(sent).toEqual(['@Lan @Binh @Hà xem'])
  expect(screen.queryByText(/sẽ đánh thức/)).toBeNull()
})

test('wakeCount đếm cả bot được trả lời, như máy chủ', () => {
  const m = mem(5, ['b4'])
  expect(wakeCount('chào', m, 'b1')).toBe(1)
  expect(wakeCount('@Lan @Hà xem', m, 'b1')).toBe(3)
  expect(wakeCount('@Lan @Binh xem', m, 'b1')).toBe(2)
  expect(wakeCount('@Lan @Hà @Tín xem', m, 'b1')).toBe(4)
  expect(wakeCount('chào', m, 'b4')).toBe(0)
})

test('trả lời một bot: thẻ xác nhận tính cả bot đó', async () => {
  const sent: string[] = []
  render(<GroupComposer groupId="g5" members={mem(5)} running={{}} replyTo={{ id: 'm1', who: 'Binh', text: 'x', botId: 'b1' }} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
  await userEvent.type(screen.getByRole('combobox'), '@Lan @Hà @Tín xem{Enter}')
  expect(sent).toEqual([])
  expect(screen.getByText('Tin này sẽ đánh thức 4 bot.')).toBeTruthy()
})

test('danh sách @ mở nhưng mọi mục mờ: Enter và Tab không gửi', async () => {
  const sent: string[] = []
  render(<GroupComposer groupId="g6" members={[{ botId: 'b0', name: 'Hà', mascot: 'tron', usable: false }]} running={{}} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, 'nhờ @h')
  expect(screen.getByRole('listbox')).toBeTruthy()
  await userEvent.keyboard('{Enter}')
  fireEvent.keyDown(box, { key: 'Tab' })
  expect(sent).toEqual([])
  expect(box.value).toBe('nhờ @h')
})

test('đang gõ bộ gõ (keyCode 229) thì Enter không gửi; ô là combobox có aria-expanded', async () => {
  const sent: string[] = []
  render(<GroupComposer groupId="g7" members={mem(2)} running={{}} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox', { name: 'Tin nhắn' }) as HTMLTextAreaElement
  expect(box.getAttribute('aria-expanded')).toBe('false')
  await userEvent.type(box, 'xin chào')
  fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
  expect(sent).toEqual([])
  await userEvent.type(box, ' @')
  expect(box.getAttribute('aria-expanded')).toBe('true')
})

test('giữ mic trong khung soạn nhóm: chữ vào ô, không gửi', () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const r = installFakeRecognition()
  try {
    const sent: string[] = []
    render(<GroupComposer groupId="g-dict" members={mem(2)} running={{}} onSend={async (t) => { sent.push(t) }} onStopBot={() => {}} onStopAll={() => {}} />)
    const mic = screen.getByRole('button', { name: 'Giữ để nói' })
    fireEvent.pointerDown(mic, { button: 0, pointerId: 1 })
    vi.advanceTimersByTime(800)
    act(() => { r.last().say([['họp lúc ba giờ', true]]); fireEvent.pointerUp(mic, { pointerId: 1 }) })
    expect((screen.getByRole('combobox') as HTMLTextAreaElement).value).toBe('họp lúc ba giờ')
    expect(sent).toEqual([])
  } finally { vi.useRealTimers(); uninstallSpeech() }
})

test('gợi ý @ có người trong space, trừ mình; chọn người thì không bot nào thức', async () => {
  render(<GroupComposer groupId="g8" members={mem(2)} people={[{ userId: 'u1', name: 'Minh Anh' }, { userId: 'u2', name: 'Bảo' }]} meId="u1" running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, '@')
  expect(screen.queryByRole('option', { name: /Minh Anh/ })).toBeNull()
  expect(screen.getByRole('group', { name: 'Người trong space, không gửi thông báo' })).toBeTruthy()
  await userEvent.click(screen.getByRole('option', { name: 'Bảo' }))
  expect(box.value).toBe('@Bảo ')
  expect(wakeCount(box.value, mem(2))).toBe(0)
})

test('tên người dài hơn tên bot thì không tính là gọi bot; trùng hẳn thì bot thắng', () => {
  const people = [{ userId: 'u2', name: 'Lan Anh' }, { userId: 'u3', name: 'binh' }]
  expect(wakeCount('@Lan Anh xem giúp', mem(2), null, people)).toBe(0)
  expect(wakeCount('@Lan nhờ @Lan Anh', mem(2), null, people)).toBe(1)
  expect(wakeCount('@Binh xem', mem(2), null, people)).toBe(1)
  expect(slashBot('@Lan nhờ @Lan Anh /', mem(2), 'b1', people)?.botId).toBe('b0')
  expect(slashBot('@Lan Anh /', mem(2), 'b1', people)?.botId).toBe('b1')
  expect(slashBot('@Binh /', mem(2), null, people)?.botId).toBe('b1')
})

test('gợi ý @: người là nhóm riêng dưới các bot, mũi tên đi qua cả hai nhóm', async () => {
  render(<GroupComposer groupId="g9" members={mem(2)} people={[{ userId: 'u2', name: 'Bảo' }, { userId: 'u3', name: 'Chi' }]} meId="u1" running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
  const box = screen.getByRole('combobox') as HTMLTextAreaElement
  await userEvent.type(box, '@')
  const group = within(screen.getByRole('listbox')).getByRole('group', { name: /^Người trong space/ })
  expect(within(group).getAllByRole('option').map((o) => o.querySelector('.g-opt-name')!.textContent)).toEqual(['Bảo', 'Chi'])
  expect(screen.getAllByRole('option')).toHaveLength(5)
  await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}')
  expect(box.getAttribute('aria-activedescendant')).toBe(within(group).getAllByRole('option')[0]!.id)
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('@Bảo ')
  // Lọc không còn người nào thì không có tiêu đề nhóm.
  await userEvent.type(box, '@lan')
  expect(screen.queryByRole('group', { name: /^Người trong space/ })).toBeNull()
})

test('gợi ý @: mục đang chọn bằng phím mũi tên được cuộn vào tầm nhìn', async () => {
  const seen: string[] = []
  const old = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (o) { seen.push(`${this.textContent}:${(o as ScrollIntoViewOptions).block}`) }
  try {
    render(<GroupComposer groupId="g1" members={mem(3)} running={{}} onSend={async () => {}} onStopBot={() => {}} onStopAll={() => {}} />)
    await userEvent.type(screen.getByRole('combobox'), '@{ArrowDown}{ArrowDown}')
    expect(seen.at(-1)).toBe('Binh:nearest')
  } finally { Element.prototype.scrollIntoView = old }
})
