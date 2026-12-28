import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Message } from '@aris/contracts'
import { fakeRpc } from '../../test/fake-rpc.ts'
import { RoutineEditor } from '../routines/RoutineEditor.tsx'
import { RpcContext, type Rpc } from '../lib/rpc.ts'
import { useIntent } from '../lib/intent.ts'
import { MessageMenu, routineName } from './MessageMenu.tsx'
import { SessionDivider } from './SessionDivider.tsx'
import { ThreadAccess } from './ThreadAccess.tsx'
import { Transcript } from './Transcript.tsx'
import { emptyThread } from '../chat/reducer.ts'

const msg = (id: string, seq: number, role: 'user' | 'bot', text: string, runId: string | null = 'r1'): Message => ({ id, seq, role, runId, blocks: [{ type: 'text', text }], createdAt: new Date(2026, 11, 6, 10, 32), replyToId: null, reactions: [], via: null, rating: null, authorId: null } as unknown as Message)

type Over = { fork?: ReturnType<typeof vi.fn>; draft?: ReturnType<typeof vi.fn> }
function setup(ui: (rpc: Rpc) => React.ReactNode, over: Over = {}) {
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  const rpc = f.rpc as unknown as { threads: Record<string, unknown>; skills: Record<string, unknown> }
  rpc.threads.fork = over.fork ?? vi.fn(async () => ({ ok: true }))
  rpc.skills.draftFromMessage = over.draft ?? vi.fn(async () => ({ draft: { name: 'tong-hop', description: 'Khi cần tổng hợp', body: '1. Làm' }, source: 'helper' }))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}>{ui(f.rpc)}</RpcContext.Provider></QueryClientProvider>)
  return { f, rpc }
}
const menuProps = { botId: 'b1', botName: 'Tín', canFork: true, canRoutine: true, readOnly: false, userTextOfRun: () => 'Tổng hợp công nợ' }
const names = () => screen.getAllByRole('menuitem').map((e) => e.textContent)

beforeEach(() => { Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } }); history.replaceState(null, '', '/') })
afterEach(() => { cleanup(); document.body.innerHTML = '' })

test('tin bot có 4 mục theo thứ tự', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
  const b = screen.getByRole('button', { name: 'Thêm' })
  expect(b.getAttribute('aria-haspopup')).toBe('menu')
  await userEvent.click(b)
  expect(names()).toEqual(['Rẽ nhánh từ đây', 'Tạo lịch việc từ tin này', 'Lưu thành skill', 'Chép link tới tin'])
})

test('tin người có 3 mục, không có rẽ nhánh', async () => {
  setup(() => <MessageMenu message={msg('m1', 1, 'user', 'Làm đi')} {...menuProps} />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(names()).toEqual(['Tạo lịch việc từ tin này', 'Lưu thành skill', 'Chép link tới tin'])
})

test('không rẽ nhánh được (bot CLI) hay không có quyền điều khiển: bớt mục', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} canFork={false} canRoutine={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(names()).toEqual(['Lưu thành skill', 'Chép link tới tin'])
})

test('chỉ đọc: chỉ còn Chép link tới tin', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} readOnly />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(names()).toEqual(['Chép link tới tin'])
})

test('mũi tên chọn mục, Esc đóng và trả focus về nút', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
  const b = screen.getByRole('button', { name: 'Thêm' })
  await userEvent.click(b)
  const items = screen.getAllByRole('menuitem')
  expect(document.activeElement).toBe(items[0])
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(items[1])
  await userEvent.keyboard('{ArrowUp}{ArrowUp}')
  expect(document.activeElement).toBe(items.at(-1))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(b)
})

test('Chép link tới tin: link /app/<bot>#msg-<id> và toast', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Chép link tới tin' }))
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`${location.origin}/app/b1#msg-m2`)
  expect(await screen.findByText('Đã chép link')).toBeTruthy()
})

test('Rẽ nhánh: hộp xác nhận, gọi threads.fork, đóng hộp và focus ô nhập', async () => {
  const fork = vi.fn(async () => ({ ok: true }))
  setup(() => <><textarea id="msg-b1" /><MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} /></>, { fork })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rẽ nhánh từ đây' }))
  const dlg = screen.getByRole('dialog')
  expect(dlg.textContent).toContain('Rẽ nhánh từ câu trả lời lúc 10:32?')
  expect(dlg.textContent).toContain('Mở phiên mới, Tín nhớ tới câu trả lời lúc 10:32. Các tin sau đó vẫn ở trong lịch sử, nhưng Tín sẽ không nhớ trong phiên mới.')
  await userEvent.click(screen.getByRole('button', { name: 'Rẽ nhánh' }))
  expect(fork).toHaveBeenCalledWith({ botId: 'b1', messageId: 'm2' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement?.id).toBe('msg-b1'))
})

test('Rẽ nhánh CONFLICT: câu lỗi của API hiện trong hộp, hộp giữ nguyên', async () => {
  const fork = vi.fn(async () => { throw Object.assign(new Error('Bot đang làm. Dừng hoặc chờ xong rồi rẽ nhánh'), { code: 'CONFLICT' }) })
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />, { fork })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rẽ nhánh từ đây' }))
  await userEvent.click(screen.getByRole('button', { name: 'Rẽ nhánh' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bot đang làm. Dừng hoặc chờ xong rồi rẽ nhánh')
  expect(screen.getByRole('dialog')).toBeTruthy()
})

test('Tạo lịch việc từ tin bot: chữ của tin người mở lượt, tên cắt ở ranh giới từ, đi /app/routines', async () => {
  const long = 'Tổng hợp công nợ quá hạn của khách miền Bắc tuần này rồi gửi anh Hùng qua email nhé'
  const got: unknown[] = []
  function Probe() { useIntent('new-routine', (i) => got.push(i), true); return null }
  setup(() => <><Probe /><MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} userTextOfRun={() => long} /></>)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Tạo lịch việc từ tin này' }))
  expect(location.pathname).toBe('/app/routines')
  expect(got).toEqual([{ kind: 'new-routine', draft: { botId: 'b1', name: 'Tổng hợp công nợ quá hạn của khách miền Bắc tuần này rồi gửi', instruction: long } }])
})

test('Huỷ hộp rẽ nhánh trả focus về nút Thêm; Esc cũng vậy', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
  const b = screen.getByRole('button', { name: 'Thêm' })
  await userEvent.click(b)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rẽ nhánh từ đây' }))
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(b)
  await userEvent.click(b)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Rẽ nhánh từ đây' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(b)
})

test('Tab trong menu đóng menu và giữ focus ở nút Thêm', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
  const b = screen.getByRole('button', { name: 'Thêm' })
  await userEvent.click(b)
  fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(b)
})

test('nháp skill về sau khi menu đã đóng: bỏ kết quả, không điều hướng', async () => {
  let release!: () => void
  const draft = vi.fn(() => new Promise((res) => { release = () => res({ draft: { name: 'a', description: 'b', body: 'c' }, source: 'helper' }) }))
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />, { draft })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu thành skill' }))
  await userEvent.keyboard('{Escape}')
  release()
  await new Promise((r) => setTimeout(r, 20))
  expect(location.pathname).toBe('/')
})

test('nháp skill về sau khi component gỡ: không điều hướng', async () => {
  let release!: () => void
  const draft = vi.fn(() => new Promise((res) => { release = () => res({ draft: { name: 'a', description: 'b', body: 'c' }, source: 'helper' }) }))
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />, { draft })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu thành skill' }))
  cleanup()
  release()
  await new Promise((r) => setTimeout(r, 20))
  expect(location.pathname).toBe('/')
})

test('tin bot không có tin người trước: lịch việc lấy chữ của chính tin bot', async () => {
  const got: unknown[] = []
  function Probe() { useIntent('new-routine', (i) => got.push(i), true); return null }
  setup(() => <><Probe /><MessageMenu message={msg('m2', 2, 'bot', 'Nội dung bot')} {...menuProps} userTextOfRun={() => ''} /></>)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Tạo lịch việc từ tin này' }))
  expect(got).toEqual([{ kind: 'new-routine', draft: { botId: 'b1', name: 'Nội dung bot', instruction: 'Nội dung bot' } }])
})

test('routineName: ngắn giữ nguyên, dài cắt ở từ và không quá 60 ký tự', () => {
  expect(routineName('Gửi báo cáo')).toBe('Gửi báo cáo')
  const n = routineName('a'.repeat(30) + ' ' + 'b'.repeat(40))
  expect(n).toBe('a'.repeat(30))
  expect(routineName('x'.repeat(80))).toHaveLength(60)
  expect(Array.from(routineName('😀'.repeat(80)))).toHaveLength(60)
})

test('Lưu thành skill: đổi nhãn "Đang soạn nháp skill…" (khoá), rồi mở /app/skills/mine với nháp', async () => {
  let release!: () => void
  const draft = vi.fn(() => new Promise((res) => { release = () => res({ draft: { name: 'tong-hop', description: 'Khi cần', body: '1. Làm' }, source: 'helper' }) }))
  const got: unknown[] = []
  function Probe() { useIntent('new-skill', (i) => got.push(i), true); return null }
  setup(() => <><Probe /><MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} /></>, { draft })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu thành skill' }))
  const busy = await screen.findByRole('menuitem', { name: 'Đang soạn nháp skill…' })
  expect((busy as HTMLButtonElement).disabled).toBe(true)
  expect(draft).toHaveBeenCalledWith({ botId: 'b1', messageId: 'm2' })
  release()
  await waitFor(() => expect(location.pathname).toBe('/app/skills/mine'))
  expect(got).toEqual([{ kind: 'new-skill', draft: { name: 'tong-hop', description: 'Khi cần', body: '1. Làm', botId: 'b1' } }])
})

test('Lưu thành skill lỗi: toast "Không soạn được nháp skill"', async () => {
  setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />, { draft: vi.fn(async () => { throw new Error('x') }) })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu thành skill' }))
  expect(await screen.findByText('Không soạn được nháp skill')).toBeTruthy()
  expect(location.pathname).toBe('/')
})

test('bề rộng dưới 600 px: bảng trượt có thêm "Sao chép"', async () => {
  const mq = (q: string) => ({ matches: q.includes('599'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })
  vi.stubGlobal('matchMedia', mq); (window as unknown as { matchMedia: unknown }).matchMedia = mq
  try {
    setup(() => <MessageMenu message={msg('m2', 2, 'bot', 'Xong')} {...menuProps} />)
    await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
    expect(document.querySelector('.mm-sheet')).toBeTruthy()
    expect(names()).toEqual(['Rẽ nhánh từ đây', 'Tạo lịch việc từ tin này', 'Lưu thành skill', 'Chép link tới tin', 'Sao chép'])
  } finally { vi.unstubAllGlobals(); delete (window as unknown as { matchMedia?: unknown }).matchMedia }
})

test('Transcript: nút Thêm ở cuối thanh thao tác; userTextOfRun lấy tin người cùng lượt', async () => {
  const got: unknown[] = []
  function Probe() { useIntent('new-routine', (i) => got.push(i), true); return null }
  const state = { ...emptyThread, loaded: true, messages: [msg('u1', 1, 'user', 'Câu cũ', 'r0'), msg('u2', 3, 'user', 'Việc lượt hai', 'r2'), msg('b2', 4, 'bot', 'Trả lời', 'r2')] }
  setup(() => <><Probe /><Transcript botName="Tín" botMascot="tron" state={state as never} menu={{ botId: 'b1', canFork: true, canRoutine: true }} /></>)
  const bars = document.querySelectorAll('.msg-actions')
  expect(bars[2]!.lastElementChild!.querySelector('[aria-label="Thêm"]')).toBeTruthy()
  await userEvent.click(bars[2]!.querySelector('[aria-label="Thêm"]')!)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Tạo lịch việc từ tin này' }))
  expect((got[0] as { draft: { instruction: string } }).draft.instruction).toBe('Việc lượt hai')
})

test('Transcript chỉ đọc: menu chỉ còn Chép link', async () => {
  const state = { ...emptyThread, loaded: true, messages: [msg('b2', 2, 'bot', 'Trả lời')] }
  setup(() => <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><Transcript botName="Tín" botMascot="tron" state={state as never} menu={{ botId: 'b1', canFork: true, canRoutine: true }} /></ThreadAccess.Provider>)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm' }))
  expect(names()).toEqual(['Chép link tới tin'])
})

test('vạch chia rẽ nhánh: đúng chữ spec, "Xem tin" đặt hash msg-<id>', () => {
  render(<SessionDivider botName="Tín" at={new Date()} card={{ kind: 'session_divider', reason: 'fork', segment: 2, startedAt: new Date(2026, 11, 6, 11, 0).toISOString(), forkFrom: { messageId: 'm9', at: new Date(2026, 11, 6, 9, 12).toISOString() } } as never} />)
  expect(screen.getByRole('separator', { name: 'Phiên mới' }).textContent).toBe('Phiên mới · rẽ nhánh từ câu trả lời lúc 09:12 · Xem tin')
  fireEvent.click(screen.getByRole('button', { name: 'Xem tin' }))
  expect(location.hash).toBe('#msg-m9')
})

test('RoutineEditor có draft: điền tên và chỉ dẫn, Lưu khoá tới khi chọn kiểu chạy', async () => {
  setup(() => <RoutineEditor routineId={null} bot={{ id: 'b1', name: 'Tín', mascot: 'tron' }} draft={{ name: 'Tổng hợp công nợ', instruction: 'Tổng hợp công nợ quá hạn' }} onClose={() => {}} />)
  expect((screen.getByLabelText('Tên') as HTMLInputElement).value).toBe('Tổng hợp công nợ')
  expect((screen.getByLabelText('Tín sẽ làm gì') as HTMLTextAreaElement).value).toBe('Tổng hợp công nợ quá hạn')
  const save = screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'Theo lịch' }))
  expect(save.disabled).toBe(false)
})

test('RoutineEditor không draft: Lưu mở sẵn như cũ', () => {
  setup(() => <RoutineEditor routineId={null} bot={{ id: 'b1', name: 'Tín', mascot: 'tron' }} onClose={() => {}} />)
  expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false)
})
