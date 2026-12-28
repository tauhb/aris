import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { SideChat as SideChatT } from '@aris/contracts'
import { fakeRpc } from '../../test/fake-rpc.ts'
import { RpcContext } from '../lib/rpc.ts'
import { Composer } from './Composer.tsx'
import { GroupComposer } from './GroupComposer.tsx'
import { SideChat } from './SideChat.tsx'
import { TopBar } from './TopBar.tsx'
import { useSideChat } from '../chat/useSideChat.ts'

const entry = (o: Partial<SideChatT['entries'][number]> & { id: string }) => ({ seq: 1, question: 'Tới đâu rồi?', answer: null, status: 'done' as const, error: null, createdAt: '2026-12-06T01:00:00Z', finishedAt: null, ...o })
const chat = (id: string, title: string, entries: SideChatT['entries'], updatedAt = '2026-12-06T01:00:00Z', createdAt = updatedAt): SideChatT => ({ id, title, createdAt, updatedAt, entries })
const never = () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) })

function makeSide(chats: SideChatT[], over: Record<string, unknown> = {}) {
  return {
    list: vi.fn(async () => chats), ask: vi.fn(async () => ({ chatId: 'c1', entryId: 'e9' })), cancel: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => ({ ok: true })), subscribe: vi.fn(async () => never()), ...over,
  }
}
function Host({ onClose = () => {} }: { onClose?: () => void }) {
  const side = useSideChat('b1', true)
  return <SideChat botName="Tín" side={side} onClose={onClose} />
}
function setup(side: ReturnType<typeof makeSide>, ui: React.ReactNode = <Host />) {
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  ;(f.rpc as unknown as { side: unknown }).side = side
  return render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
}
const tabs = () => [...document.querySelectorAll('.side-tab-t')]
afterEach(() => { cleanup(); document.body.innerHTML = '' })

test('hiện tab theo cuộc, dải nhắc, câu trả lời và Huỷ gọi side.cancel', async () => {
  const side = makeSide([chat('c1', 'Đối soát tới đâu rồi?', [entry({ id: 'e1', answer: 'Đã khớp **212** hoá đơn', status: 'done' }), entry({ id: 'e2', question: 'Có trùng không?', status: 'answering' })])])
  setup(side)
  expect(await screen.findByText('Trả lời dựa trên tiến độ tới lúc hỏi. Không làm thao tác nào.')).toBeTruthy()
  expect(screen.getByText('212').tagName).toBe('STRONG')
  expect(screen.getByText('Đang trả lời…')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(side.cancel).toHaveBeenCalledWith({ entryId: 'e2' })
})

test('ô nhập khoá khi đang trả lời', async () => {
  setup(makeSide([chat('c1', 'T', [entry({ id: 'e2', status: 'answering' })])]))
  const box = await screen.findByPlaceholderText('Chờ câu trả lời…') as HTMLTextAreaElement
  expect(box.disabled).toBe(true)
})

test('failed hiện nhãn đỏ và lý do; cancelled hiện Đã huỷ', async () => {
  setup(makeSide([chat('c1', 'T', [entry({ id: 'e1', status: 'failed', error: 'Bot cố gọi tool trong câu hỏi ngang.' }), entry({ id: 'e2', status: 'cancelled' })])]))
  expect(await screen.findByText('Không trả lời được')).toBeTruthy()
  expect(screen.getByText('Bot cố gọi tool trong câu hỏi ngang.')).toBeTruthy()
  expect(screen.getByText('Đã huỷ')).toBeTruthy()
})

test('hỏi trong khung gọi side.ask với cuộc đang xem', async () => {
  const side = makeSide([chat('c1', 'T', [entry({ id: 'e1', answer: 'ok' })])])
  setup(side)
  const box = await screen.findByPlaceholderText('Hỏi thêm…')
  await userEvent.type(box, 'Câu mới{Enter}')
  expect(side.ask).toHaveBeenCalledWith({ botId: 'b1', chatId: 'c1', question: 'Câu mới' })
})

test('lỗi hiện ngay trong khung', async () => {
  const side = makeSide([], { ask: vi.fn(async () => { throw new Error('Chờ câu trả lời trước, hoặc huỷ nó.') }) })
  setup(side)
  await userEvent.type(await screen.findByPlaceholderText('Hỏi ngang…'), 'abc{Enter}')
  expect((await screen.findByRole('alert')).textContent).toContain('Chờ câu trả lời trước, hoặc huỷ nó.')
})

test('× trên tab hỏi lại rồi mới side.close', async () => {
  const side = makeSide([chat('c1', 'Một', [entry({ id: 'e1' })], '2026-12-06T02:00:00Z'), chat('c2', 'Hai', [entry({ id: 'e3' })], '2026-12-06T01:00:00Z')])
  setup(side)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá cuộc Hai' }))
  expect(screen.getByText('Xoá cuộc hỏi ngang này?')).toBeTruthy()
  expect(side.close).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Xoá' }))
  expect(side.close).toHaveBeenCalledWith({ chatId: 'c2' })
  await waitFor(() => expect(tabs().map((t) => t.textContent)).toEqual(['Một']))
})

test('tab theo thứ tự tạo, mở cuộc mới cập nhật nhất, đổi tab đổi đăng ký', async () => {
  const side = makeSide([chat('c1', 'Cũ', [entry({ id: 'e1' })], '2026-12-06T01:00:00Z'), chat('c2', 'Mới', [entry({ id: 'e3' })], '2026-12-06T02:00:00Z')])
  setup(side)
  await screen.findByText('Mới')
  const found = tabs()
  expect(found.map((t) => t.textContent)).toEqual(['Cũ', 'Mới'])
  expect(found[1]!.getAttribute('aria-current')).toBe('true')
  await waitFor(() => expect(side.subscribe).toHaveBeenCalledWith({ chatId: 'c2' }, expect.anything()))
  await userEvent.click(found[0]!)
  await waitFor(() => expect(side.subscribe).toHaveBeenCalledWith({ chatId: 'c1' }, expect.anything()))
  const first = (side.subscribe.mock.calls[0] as unknown as [unknown, { signal: AbortSignal }])[1]
  expect(first.signal.aborted).toBe(true)
})

test('đóng khung gọi onClose', async () => {
  const onClose = vi.fn()
  setup(makeSide([]), <Host onClose={onClose} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Đóng Hỏi ngang' }))
  expect(onClose).toHaveBeenCalled()
})

function composer(over: Partial<React.ComponentProps<typeof Composer>> = {}) {
  const onSend = vi.fn(async () => {}); const onSide = vi.fn(async () => {})
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><Composer botId="b1" botName="Tín" running={false} onSend={onSend} onStop={() => {}} onSide={onSide} storageKey="t.side" {...over} /></RpcContext.Provider></QueryClientProvider>)
  return { onSend, onSide }
}

test('/hoi abc gọi onSide và không gửi vào chat chính', async () => {
  localStorage.clear()
  const { onSend, onSide } = composer()
  await userEvent.type(screen.getByPlaceholderText('Nhắn Tín'), '/hoi abc{Enter}')
  expect(onSide).toHaveBeenCalledWith('abc')
  expect(onSend).not.toHaveBeenCalled()
})

test('/hoi trống gợi ý viết câu hỏi và không gửi gì', async () => {
  localStorage.clear()
  const { onSend, onSide } = composer()
  await userEvent.type(screen.getByPlaceholderText('Nhắn Tín'), '/hoi{Enter}')
  expect(screen.getByText('Viết câu hỏi sau /hoi')).toBeTruthy()
  expect(onSide).not.toHaveBeenCalled(); expect(onSend).not.toHaveBeenCalled()
})

test('nút Hỏi ngang cạnh nút gửi mở khung; tin thường vẫn gửi chat chính', async () => {
  localStorage.clear()
  const onOpen = vi.fn()
  const { onSend } = composer({ onSideOpen: onOpen })
  await userEvent.click(screen.getByRole('button', { name: 'Hỏi ngang' }))
  expect(onOpen).toHaveBeenCalled()
  await userEvent.type(screen.getByPlaceholderText('Nhắn Tín'), 'xin chào{Enter}')
  expect(onSend).toHaveBeenCalledWith('xin chào', [])
})

test('không có onSide thì không có nút và /hoi gửi như tin thường', async () => {
  localStorage.clear()
  const { onSend } = composer({ onSide: undefined })
  expect(screen.queryByRole('button', { name: 'Hỏi ngang' })).toBeNull()
  await userEvent.type(screen.getByPlaceholderText('Nhắn Tín'), '/hoi abc{Enter}')
  expect(onSend).toHaveBeenCalledWith('/hoi abc', [])
})

test('TopBar: nút Hỏi ngang có aria-pressed; nhóm không có nút', async () => {
  const onSide = vi.fn()
  const { rerender } = render(<TopBar bot={{ name: 'Tín', mascot: 'm1' }} spaceName="S" onBack={() => {}} onSide={onSide} sideOpen />)
  const b = screen.getByRole('button', { name: 'Hỏi ngang' })
  expect(b.getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(b); expect(onSide).toHaveBeenCalled()
  rerender(<TopBar bot={{ name: 'Tín', mascot: 'm1' }} spaceName="S" onBack={() => {}} />)
  expect(screen.queryByRole('button', { name: 'Hỏi ngang' })).toBeNull()
  rerender(<TopBar bot={undefined} spaceName="S" onBack={() => {}} group={{ name: 'G', members: [] }} onSide={onSide} />)
  expect(screen.queryByRole('button', { name: 'Hỏi ngang' })).toBeNull()
})

test('/hoi trong nhóm báo SIDE_ERRORS.group và không gửi vào nhóm', async () => {
  localStorage.clear()
  const onSend = vi.fn(async () => {})
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>
    <GroupComposer groupId="g1" members={[{ botId: 'b1', name: 'Tín', mascot: 'm1', usable: true }]} running={{}} onSend={onSend} onStopBot={() => {}} onStopAll={() => {}} />
  </RpcContext.Provider></QueryClientProvider>)
  await userEvent.type(screen.getByRole('combobox'), '/hoi abc{Enter}')
  expect(screen.getByText('Hỏi ngang chỉ có trong chat riêng với bot.')).toBeTruthy()
  expect(onSend).not.toHaveBeenCalled()
})

test('mở khung thì focus vào ô nhập; Esc đóng khung', async () => {
  const onClose = vi.fn()
  setup(makeSide([]), <Host onClose={onClose} />)
  const box = await screen.findByPlaceholderText('Hỏi ngang…')
  await waitFor(() => expect(document.activeElement).toBe(box))
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalled()
})

test('hộp xoá: focus vào Giữ lại; Esc chỉ huỷ hộp, không đóng khung', async () => {
  const onClose = vi.fn()
  const side = makeSide([chat('c1', 'Một', [entry({ id: 'e1' })])])
  setup(side, <Host onClose={onClose} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá cuộc Một' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Giữ lại' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByText('Xoá cuộc hỏi ngang này?')).toBeNull()
  expect(onClose).not.toHaveBeenCalled(); expect(side.close).not.toHaveBeenCalled()
})

test('đóng khung trả focus về nút đã mở', async () => {
  function Wrap() {
    const [open, setOpen] = useState(false)
    return <><button type="button" onClick={() => setOpen((o) => !o)}>Mở</button>{open && <Host onClose={() => setOpen(false)} />}</>
  }
  setup(makeSide([]), <Wrap />)
  const opener = screen.getByRole('button', { name: 'Mở' })
  await userEvent.click(opener)
  await userEvent.click(await screen.findByRole('button', { name: 'Đóng Hỏi ngang' }))
  expect(document.activeElement).toBe(opener)
})

test('lỗi "nhóm" và "chưa chạy" xám; lỗi khác đỏ', async () => {
  const side = makeSide([], { ask: vi.fn(async () => { throw new Error('Hỏi ngang chỉ có trong chat riêng với bot.') }) })
  setup(side)
  await userEvent.type(await screen.findByPlaceholderText('Hỏi ngang…'), 'a{Enter}')
  expect((await screen.findByRole('alert')).className).toContain('soft')
  cleanup()
  setup(makeSide([], { ask: vi.fn(async () => { throw new Error('Đã chạm trần chi tiêu tháng này.') }) }))
  await userEvent.type(await screen.findByPlaceholderText('Hỏi ngang…'), 'a{Enter}')
  expect((await screen.findByRole('alert')).className).not.toContain('soft')
})

test('phần trả lời dở hiện bằng Markdown ở cả đang trả lời, lỗi (cut) và huỷ', async () => {
  setup(makeSide([chat('c1', 'T', [
    entry({ id: 'e1', seq: 1, status: 'answering', answer: 'Đang **dở**' }),
    entry({ id: 'e2', seq: 2, status: 'failed', answer: 'Đã có **nhiều**', error: 'Câu trả lời bị cắt vì quá dài.' }),
    entry({ id: 'e3', seq: 3, status: 'cancelled', answer: 'Nửa **chừng**' }),
  ])]))
  expect((await screen.findByText('dở')).tagName).toBe('STRONG')
  expect(screen.getByText('Đang trả lời…')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Huỷ' })).toBeTruthy()
  expect(screen.getByText('nhiều').tagName).toBe('STRONG')
  expect(screen.getByText('Câu trả lời bị cắt vì quá dài.')).toBeTruthy()
  expect(screen.getByText('chừng').tagName).toBe('STRONG')
  expect(screen.getByText('Đã huỷ')).toBeTruthy()
})

test('lỗi bot CLI xám như nhóm', async () => {
  setup(makeSide([], { ask: vi.fn(async () => { throw new Error('Bot chạy bằng CLI chưa hỗ trợ hỏi ngang.') }) }))
  await userEvent.type(await screen.findByPlaceholderText('Hỏi ngang…'), 'a{Enter}')
  expect((await screen.findByRole('alert')).className).toContain('soft')
})

test('chữ đang tới: khung bám đáy khi đang ở đáy, để yên khi người dùng đã cuộn lên', () => {
  const api = (answer: string) => ({ chats: [], activeId: 'c1', current: chat('c1', 'T', [entry({ id: 'e1', status: 'answering', answer })]), loaded: true, error: null, asking: false, answering: true,
    ask: vi.fn(), cancel: vi.fn(), close: vi.fn(), select: vi.fn(), newChat: vi.fn() }) as unknown as Parameters<typeof SideChat>[0]['side']
  let height = 500
  const hd = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
  const cd = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => height })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 200 })
  try {
    const { rerender } = render(<SideChat botName="Tín" side={api('Một')} onClose={() => {}} />)
    const body = document.querySelector('.side-body') as HTMLElement
    height = 600; rerender(<SideChat botName="Tín" side={api('Một hai')} onClose={() => {}} />)
    expect(body.scrollTop).toBe(600)
    // Người dùng cuộn lên đọc: chữ tới thêm không kéo xuống.
    body.scrollTop = 100; body.dispatchEvent(new Event('scroll'))
    height = 700; rerender(<SideChat botName="Tín" side={api('Một hai ba')} onClose={() => {}} />)
    expect(body.scrollTop).toBe(100)
  } finally {
    if (hd) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', hd)
    if (cd) Object.defineProperty(HTMLElement.prototype, 'clientHeight', cd)
  }
})
