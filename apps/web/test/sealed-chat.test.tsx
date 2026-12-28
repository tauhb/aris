import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, test } from 'vitest'
import type { Message } from '@aris/contracts'
import { navigate } from '../src/lib/route.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { Shell } from '../src/shell/Shell.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { installFakeRecognition, installFakeSynth, uninstallSpeech } from './speech-fakes.ts'

const at = new Date()
const msg = (seq: number, role: 'user' | 'bot', blocks: unknown[]) => ({ id: `m${seq}`, seq, role, runId: 'r1', createdAt: at, replyToId: null, reactions: [], via: null, rating: null, authorId: null, blocks }) as Message
const chat = [
  msg(1, 'user', [{ type: 'text', text: 'Chuyện riêng' }]),
  msg(2, 'bot', [{ type: 'text', text: 'Em nghe đây.' }, { type: 'card', card: { kind: 'suggest', items: ['Kể tiếp'] } }]),
]
const NOTICE = 'Chỉ mình bạn đọc được cuộc trò chuyện này. Nhà cung cấp model vẫn nhận nội dung và người quản trị máy chủ vẫn đọc được. Tự xoá sau 60 ngày không có tin mới; bản sao lưu cũ có thể còn giữ bản mã hoá.'

function mount(f: ReturnType<typeof fakeRpc>, botId = 'b1') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (id: string) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Shell botId={id} /></RpcContext.Provider></QueryClientProvider>
  const r = render(ui(botId))
  return { ...r, show: (id: string) => r.rerender(ui(id)) }
}
const sent = (f: ReturnType<typeof fakeRpc>, name: string) => f.calls.filter(([k]) => k === name).map(([, v]) => v as Record<string, unknown>)
const box = () => screen.getByLabelText('Tin nhắn', { exact: true })
const sealedButton = () => screen.queryByRole('button', { name: 'Trò chuyện mật' })
/** Những nút chỉ có ở chat thường. */
const HIDDEN = ['Chia sẻ', 'Hỏi ngang', 'Phiên mới', 'Đính kèm tệp', 'Thả cảm xúc', 'Câu trả lời tốt', 'Thêm', 'Kể tiếp', 'Đọc to', 'Giữ để nói']

afterEach(() => { history.replaceState(null, '', '/'); localStorage.clear(); uninstallSpeech() })

test('bấm nút ở thanh trên thì mở cuộc mật, sang ?sealed= và hiện dải ghi chú', async () => {
  history.replaceState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: chat } })
  mount(f)
  await userEvent.click(await screen.findByRole('button', { name: 'Trò chuyện mật' }))
  expect(await screen.findByText(NOTICE)).toBeTruthy()
  expect(location.pathname + location.search).toBe('/app/b1?sealed=s-b1')
  expect(sent(f, 'threads.sealed.open')).toEqual([{ botId: 'b1' }])
  expect(screen.queryByText('Chuyện riêng')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Về chat thường' }))
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull())
  expect(location.search).toBe('')
  expect(await screen.findByText('Chuyện riêng')).toBeTruthy()
})

test('không có nút với bot chạy bằng CLI, thread khoá API và thread người khác', async () => {
  history.replaceState(null, '', '/app/b1')
  const cli = fakeRpc({ history: { b1: chat } })
  cli.data.bots[0] = { ...cli.data.bots[0]!, engine: 'agent' }
  const a = mount(cli)
  await screen.findByText('Chuyện riêng')
  expect(sealedButton()).toBeNull()
  a.unmount()
  history.replaceState(null, '', '/app/b1?api=t1')
  const b = mount(fakeRpc({ history: { 'api:t1': chat } }))
  await screen.findByText(/Hội thoại này do khoá API tạo/)
  expect(sealedButton()).toBeNull()
  b.unmount()
  history.replaceState(null, '', '/app/b1?xem=u2')
  mount(fakeRpc({ history: { 'b1:u2': chat } }))
  await screen.findByText('Chuyện riêng')
  expect(sealedButton()).toBeNull()
})

test('trong cuộc mật: không có chia sẻ, hỏi ngang, phiên mới, cảm xúc, chấm, menu, gợi ý, đính kèm, mic', async () => {
  installFakeRecognition(); installFakeSynth()
  history.replaceState(null, '', '/app/b1')
  const f = fakeRpc({ history: { b1: chat, 'sealed:s1': chat } })
  mount(f)
  await screen.findByText('Chuyện riêng')
  // Đối chứng: chat thường có đủ.
  for (const name of HIDDEN) expect(screen.queryAllByRole('button', { name }).length, name).toBeGreaterThan(0)
  act(() => navigate('/app/b1?sealed=s1'))
  await screen.findByText(NOTICE)
  await screen.findByText('Chuyện riêng')
  for (const name of HIDDEN) expect(screen.queryAllByRole('button', { name }), name).toEqual([])
})

test('gửi và dừng đi đúng cuộc mật; không đánh dấu đã đọc, không hỏi ngữ cảnh của chat thường', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { 'sealed:s1': chat } })
  mount(f)
  await screen.findByText('Chuyện riêng')
  await userEvent.type(box(), 'Câu kín{Enter}')
  await waitFor(() => expect(sent(f, 'threads.send')).toHaveLength(1))
  expect(sent(f, 'threads.send')[0]).toMatchObject({ botId: 'b1', sealedThreadId: 's1', text: 'Câu kín' })
  act(() => f.push('b1', { seq: 1, event: { type: 'run.started', runId: 'r9' } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Dừng' }))
  expect(sent(f, 'threads.stop')).toEqual([{ botId: 'b1', sealedThreadId: 's1' }])
  expect(sent(f, 'threads.history').every((i) => i.sealedThreadId === 's1')).toBe(true)
  expect(sent(f, 'threads.markRead')).toEqual([])
  expect(sent(f, 'threads.context')).toEqual([])
})

test('nháp chữ của cuộc mật không sang chat thường', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { b1: [], 'sealed:s1': [] } })
  mount(f)
  await screen.findByText(NOTICE)
  await userEvent.type(box(), 'đang gõ chuyện kín')
  await userEvent.click(screen.getByRole('button', { name: 'Về chat thường' }))
  await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe(''))
  expect(localStorage.getItem('aris.draft.b1')).toBeNull()
})

test('Xoá ngay hỏi lại, nói không khôi phục được; xoá xong về chat thường và bỏ nháp', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { b1: [], 'sealed:s1': chat } })
  mount(f)
  await screen.findByText('Chuyện riêng')
  await userEvent.type(box(), 'nháp')
  await userEvent.click(screen.getByRole('button', { name: 'Xoá ngay' }))
  const dialog = screen.getByRole('dialog', { name: 'Xoá cuộc trò chuyện mật?' })
  expect(dialog.textContent).toContain('không khôi phục được')
  expect(sent(f, 'threads.sealed.remove')).toEqual([])
  await userEvent.click(within(dialog).getByRole('button', { name: 'Xoá hẳn' }))
  await waitFor(() => expect(location.search).toBe(''))
  expect(sent(f, 'threads.sealed.remove')).toEqual([{ botId: 'b1', threadId: 's1' }])
  expect(screen.queryByRole('dialog', { name: 'Xoá cuộc trò chuyện mật?' })).toBeNull()
  expect(Object.keys(localStorage).filter((k) => k.includes('s1'))).toEqual([])
})

test('xoá chưa được thì hộp còn mở và báo lỗi', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { 'sealed:s1': chat } })
  f.rpc.threads.sealed.remove = async () => { throw new Error('Chưa xoá được, thử lại sau ít giây.') }
  mount(f)
  await screen.findByText('Chuyện riêng')
  await userEvent.click(screen.getByRole('button', { name: 'Xoá ngay' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá hẳn' }))
  expect(await screen.findByText('Chưa xoá được, thử lại sau ít giây.')).toBeTruthy()
  expect(location.search).toBe('?sealed=s1')
})

test('cuộc đã xoá: không có ô nhắn, có đường về chat thường', async () => {
  history.replaceState(null, '', '/app/b1?sealed=gone')
  mount(fakeRpc({ history: { b1: [] } }))
  expect(await screen.findByText(/Không mở được cuộc trò chuyện mật này/)).toBeTruthy()
  expect(screen.queryByLabelText('Tin nhắn', { exact: true })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Xoá ngay' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Về chat thường' })).toBeTruthy()
})

test('sang bot khác thì bỏ tham số sealed', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { 'sealed:s1': chat, b2: [] } })
  const r = mount(f)
  await screen.findByText(NOTICE)
  r.show('b2')
  await waitFor(() => expect(location.search).toBe(''))
  expect(screen.queryByText(NOTICE)).toBeNull()
})

test('đổi sang bot khác khi đang xoá: xoá xong không kéo người dùng về bot cũ', async () => {
  history.replaceState(null, '', '/app/b1?sealed=s1')
  const f = fakeRpc({ history: { b1: chat, 'sealed:s1': chat } })
  let finish!: () => void
  f.rpc.threads.sealed.remove = () => new Promise((r) => { finish = () => r({ ok: true as const }) }) as never
  const m = mount(f)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá ngay' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá hẳn' }))
  history.replaceState(null, '', '/app/b2')
  m.show('b2')
  await act(async () => { finish() })
  expect(location.pathname).toBe('/app/b2')
})
