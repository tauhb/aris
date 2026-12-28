import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { BotFlowDialog, BotMessageLine, type BotMessageCard } from '../src/shell/BotMessageLine.tsx'
import { BotPanel } from '../src/shell/BotPanel.tsx'
import { fakeRpc } from './fake-rpc.ts'
/** Giờ trong hôm nay: định dạng giờ của marker phụ thuộc vào ngày hiện tại. */
const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d }

const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const peer = (name: string, mascot = 'lam') => ({ botId: name, name, mascot })
const aris = { id: 'b1', name: 'Aris', mascot: 'aris' }
const bin = { id: 'b2', name: 'Bin', mascot: 'lam' }
const mai = { id: 'b3', name: 'Mai', mascot: 'mai' }

test('marker: trả lời, bấm mở overlay đủ chuỗi, Esc đóng', async () => {
  const f = fakeRpc({ chain: [
    { id: 'm1', hop: 1, kind: 'ask', from: aris, to: bin, text: 'Tóm tắt báo cáo', result: 'Có 3 ý', createdAt: at(10, 20), finishedAt: at(10, 22) },
    { id: 'm2', hop: 2, kind: 'reply', from: bin, to: aris, text: 'Có 3 ý', result: null, createdAt: at(10, 22), finishedAt: null },
    { id: 'm3', hop: 1, kind: 'ask', from: aris, to: mai, text: 'Đối soát hoá đơn', result: null, createdAt: at(10, 22), finishedAt: null },
  ] })
  mount(f, <BotMessageLine at={at(10, 25)} card={{ kind: 'bot-message', chainId: 'c1', direction: 'reply', peers: [peer('Bin')], summary: 'Tóm tắt báo cáo' }} />)
  const btn = screen.getByRole('button', { name: /xem luồng giao việc/i })
  expect(btn.textContent).toContain('Bin đã trả lời')
  expect(btn.querySelector('time')?.textContent).toBe('10:25')
  expect(btn.querySelector('b')?.textContent).toBe('Bin')
  expect(btn.getAttribute('aria-label')).toBe('Bin đã trả lời, xem luồng giao việc')
  await userEvent.click(btn)
  const box = await screen.findByRole('dialog', { name: /Luồng giao việc/ })
  expect(document.activeElement).toBe(within(box).getByRole('button', { name: 'Đóng' }))
  expect(within(box).getAllByText('10:22').length).toBeGreaterThan(0)
  expect(within(box).getByText('10:20')).toBeTruthy()
  expect(await within(box).findByText('Tóm tắt báo cáo')).toBeTruthy()
  expect(within(box).getAllByText('Có 3 ý')).toHaveLength(1)
  expect(within(box).getByText(/Chưa trả lời/)).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(btn)
})

test('overlay: dòng dừng hiện chữ và giờ', async () => {
  const f = fakeRpc({ chain: [{ id: 's1', hop: 3, kind: 'stopped', from: aris, to: bin, text: 'Dừng: quá số lần chuyển', result: null, createdAt: at(10, 31), finishedAt: null }] })
  mount(f, <BotMessageLine at={new Date()} card={{ kind: 'bot-message', chainId: 'c1', direction: 'stopped', reason: 'hop', peers: [peer('Bin')], summary: '' }} />)
  await userEvent.click(screen.getByRole('button', { name: /xem luồng giao việc/i }))
  const box = await screen.findByRole('dialog', { name: /Luồng giao việc/ })
  expect(await within(box).findByText('Dừng: quá số lần chuyển')).toBeTruthy()
  expect(within(box).getByText('10:31')).toBeTruthy()
})

test.each([
  ['in', {}, /Bin giao việc/],
  ['reply', {}, /Bin đã trả lời/],
  ['stopped', { reason: 'hop' }, /Dừng giao việc cho Bin: quá số lần chuyển liên tiếp/],
  ['stopped', { reason: 'runs' }, /Dừng giao việc cho Bin: chuỗi đã dùng hết lượt/],
  ['stopped', { reason: 'repeat' }, /Dừng giao việc cho Bin: tin giao lặp lại gần như nguyên văn/],
])('marker %s', (direction, extra, text) => {
  mount(fakeRpc(), <BotMessageLine at={new Date()} card={{ kind: 'bot-message', chainId: 'c1', direction: direction as never, peers: [peer('Bin')], summary: '', ...(extra as object) }} />)
  expect(screen.getByRole('button', { name: /xem luồng giao việc/i }).textContent).toMatch(text)
})

test('nhiều bot trả lời: "Bin và Mai đã trả lời"', () => {
  mount(fakeRpc(), <BotMessageLine at={new Date()} card={{ kind: 'bot-message', chainId: 'c1', direction: 'reply', peers: [peer('Bin'), peer('Mai', 'mai')], summary: '' }} />)
  expect(screen.getByRole('button', { name: /xem luồng giao việc/i }).textContent).toMatch(/Bin và Mai đã trả lời/)
})

test('hai việc giao cùng một bot về cùng lượt: không trùng key', () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    mount(fakeRpc({}), <BotMessageLine card={{ kind: 'bot-message', chainId: 'c', direction: 'reply', peers: [peer('Bin'), peer('Bin')], summary: '' }} at={new Date()} />)
    expect(screen.getByRole('button', { name: /^Bin đã trả lời/ })).toBeTruthy()
    expect(err.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([])
  } finally { err.mockRestore() }
})

test('kết quả về một phần ghi rõ còn chờ ai', () => {
  mount(fakeRpc(), <BotMessageLine at={new Date()} card={{ kind: 'bot-message', chainId: 'c1', direction: 'reply', peers: [peer('Bin')], summary: 'x', waitingFor: ['Mai'] }} />)
  expect(screen.getByRole('button', { name: /xem luồng giao việc/i }).textContent).toMatch(/Còn chờ Mai/)
})

test('ô mô tả bot: lưu khi rời ô gọi onPatch', async () => {
  const f = fakeRpc(); const patch = vi.fn(async () => {})
  mount(f, <BotPanel bot={f.data.bots[0]!} spaceName="S" onPatch={patch} />)
  const box = await screen.findByRole('textbox', { name: 'Mô tả' })
  await userEvent.clear(box); await userEvent.type(box, 'Đọc báo cáo'); await userEvent.tab()
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ description: 'Đọc báo cáo' }))
})

test('ô mô tả bot: không phải chủ bot hay quản trị thì chỉ đọc', async () => {
  const f = fakeRpc()
  mount(f, <BotPanel bot={{ ...f.data.bots[0]!, canManage: false }} spaceName="S" onPatch={async () => {}} />)
  const box = await screen.findByRole('textbox', { name: 'Mô tả' })
  await waitFor(() => expect((box as HTMLTextAreaElement).readOnly).toBe(true))
})

test('ô mô tả bot: chỉ khác khoảng trắng thì không lưu, có lưu thì cắt khoảng trắng', async () => {
  const f = fakeRpc(); const patch = vi.fn(async () => {})
  const bot = { ...f.data.bots[0]!, description: 'Đọc' }
  mount(f, <BotPanel bot={bot} spaceName="S" onPatch={patch} />)
  const box = await screen.findByRole('textbox', { name: 'Mô tả' })
  await userEvent.type(box, '  '); await userEvent.tab()
  expect(patch).not.toHaveBeenCalled()
  await userEvent.click(box); await userEvent.type(box, ' thêm  '); await userEvent.tab()
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ description: 'Đọc thêm' }))
})

test('ô mô tả bot: đang gõ thì không bị ghi đè khi bot cập nhật', async () => {
  const f = fakeRpc(); const bot = f.data.bots[0]!
  const ui = (b: typeof bot) => <QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><BotPanel bot={b} spaceName="S" onPatch={async () => {}} /></RpcContext.Provider></QueryClientProvider>
  const { rerender } = render(ui(bot))
  const box = await screen.findByRole('textbox', { name: 'Mô tả' })
  await userEvent.type(box, 'đang gõ')
  rerender(ui({ ...bot, description: 'Từ nơi khác' }))
  expect((box as HTMLTextAreaElement).value).toBe('đang gõ')
})

const stopCard = (reason: BotMessageCard['reason'], chainId = 'c1') => ({ kind: 'bot-message', chainId, direction: 'stopped', peers: [{ botId: 'b2', name: 'Bin', mascot: 'aris' }], summary: '', reason } as BotMessageCard)
const mountLine = (card: BotMessageCard) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={fakeRpc().rpc}><BotMessageLine card={card} at={new Date()} /></RpcContext.Provider></QueryClientProvider>)

test('chạm trần: nói rõ vì sao và cách chạy tiếp; bot khác chủ không lộ số lượt', () => {
  const { unmount } = mountLine(stopCard('wakes'))
  expect(screen.getByText(/20 lượt trong 60 phút/)).toBeTruthy()
  expect(screen.getByText(/Nhắn một câu/)).toBeTruthy()
  unmount()
  mountLine(stopCard('wakes_other'))
  expect(screen.getByText(/tạm dừng nhận việc/)).toBeTruthy()
  expect(screen.queryByText(/20 lượt/)).toBeNull()
})

test('dòng từ lịch không có chuỗi: không bấm mở luồng ngang', () => {
  mountLine(stopCard('wakes', ''))
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByText(/20 lượt trong 60 phút/)).toBeTruthy()
})

test('dòng chạm trần: tên truy cập có cách chạy tiếp, không dính ".,"', () => {
  mountLine(stopCard('wakes'))
  const label = screen.getByRole('button').getAttribute('aria-label')!
  expect(label).toContain('Nhắn một câu để chạy tiếp')
  expect(label).not.toContain('.,')
})

test('luồng ngang: bản dài hiện rút gọn kèm độ dài thật', async () => {
  const f = fakeRpc({ chain: [{ id: 'a1', hop: 1, kind: 'ask', from: aris, to: bin, text: 'đầu', textLength: 60_000, result: 'kết', resultLength: 70_000, createdAt: at(10, 30), finishedAt: at(10, 31) }] })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}><BotFlowDialog chainId="c1" onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText(/cả bản dài 60\.000 ký tự/)).toBeTruthy()
  expect(screen.getByText(/cả bản dài 70\.000 ký tự/)).toBeTruthy()
})
