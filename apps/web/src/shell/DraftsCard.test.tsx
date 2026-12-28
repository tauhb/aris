import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DraftsCard as DraftsCardData } from '@aris/contracts'
import { fakeRpc } from '../../test/fake-rpc.ts'
import { Transcript } from './Transcript.tsx'
import { emptyThread } from '../chat/reducer.ts'
import { RpcContext } from '../lib/rpc.ts'
import { DraftsCard } from './DraftsCard.tsx'
import { ThreadAccess } from './ThreadAccess.tsx'

const email: DraftsCardData = { kind: 'drafts', id: 'd1', type: 'email', title: 'Email nhắc công nợ', to: 'ketoan@minhphat.vn', chosen: null, edited: {},
  variants: [{ label: 'Trang trọng', subject: 'V/v: Thanh toán', body: 'Kính gửi Quý công ty' }, { label: 'Thân mật', subject: 'Nhắc nhẹ', body: 'Chào chị Ngọc' }, { label: 'Ngắn gọn', subject: 'Công nợ', body: 'Nhờ chị thanh toán' }] }
const post: DraftsCardData = { kind: 'drafts', id: 'd2', type: 'post', platform: 'facebook', chosen: null, edited: {}, variants: [{ label: 'Vui', body: 'Đà Nẵng ơi 🎉' }, { label: 'Ngắn', body: 'Mở cửa' }] }

function setup(ui: React.ReactNode, editDraft = vi.fn(async (a: { index: number }) => ({ card: { ...email, chosen: a.index } }))) {
  const f = fakeRpc({ spaces: [{ id: 's1', name: 'Cá nhân', isPersonal: true }] })
  ;(f.rpc as unknown as { threads: Record<string, unknown> }).threads.editDraft = editDraft
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return editDraft
}
beforeEach(() => { Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } }) })
afterEach(() => { cleanup(); document.body.innerHTML = '' })

test('tab: mũi tên trái phải đổi bản và vòng lại', async () => {
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />)
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map((t) => t.textContent)).toEqual(['1 · Trang trọng', '2 · Thân mật', '3 · Ngắn gọn'])
  tabs[0]!.focus()
  await userEvent.keyboard('{ArrowRight}')
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(tabs[1])
  expect(screen.getByText('Chào chị Ngọc')).toBeTruthy()
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}')
  expect(tabs[2]!.getAttribute('aria-selected')).toBe('true')
})

test('Chép chép đúng nội dung bản đang xem', async () => {
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'Chép' }))
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('V/v: Thanh toán\n\nKính gửi Quý công ty')
  expect(await screen.findByText('Đã chép')).toBeTruthy()
})

test('Sửa rồi Lưu gọi editDraft với body và subject; tab có nhãn đã sửa', async () => {
  const edit = vi.fn(async () => ({ card: { ...email, edited: { '0': { subject: 'Mới', body: 'Nội dung mới' } } } }))
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />, edit as never)
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  const subj = screen.getByLabelText('Tiêu đề thư'); const body = screen.getByLabelText('Nội dung bản 1')
  await userEvent.clear(subj); await userEvent.type(subj, 'Mới')
  await userEvent.clear(body); await userEvent.type(body, 'Nội dung mới')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(edit).toHaveBeenCalledWith({ botId: 'b1', messageId: 'm1', index: 0, body: 'Nội dung mới', subject: 'Mới' })
  expect(await screen.findByText('Nội dung mới')).toBeTruthy()
  expect(screen.getAllByRole('tab')[0]!.textContent).toContain('đã sửa')
})

test('Huỷ sửa không gọi RPC; lỗi Lưu hiện thông báo và giữ ô sửa', async () => {
  const edit = vi.fn(async () => { throw new Error('Bot đang làm') })
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />, edit as never)
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(edit).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  await userEvent.type(screen.getByLabelText('Nội dung bản 1'), '!')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(await screen.findByText('Bot đang làm')).toBeTruthy()
  expect(screen.getByLabelText('Nội dung bản 1')).toBeTruthy()
})

test('Dùng bản này: ghi choose rồi gửi đúng chữ; có dải Đã chọn', async () => {
  const onUse = vi.fn()
  const edit = setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={onUse} />)
  await userEvent.click(screen.getAllByRole('tab')[1]!)
  await userEvent.click(screen.getByRole('button', { name: 'Dùng bản này' }))
  expect(edit).toHaveBeenCalledWith({ botId: 'b1', messageId: 'm1', index: 1, choose: true })
  await waitFor(() => expect(onUse).toHaveBeenCalledWith('Dùng bản 2 (Thân mật):\n\nTiêu đề: Nhắc nhẹ\n\nChào chị Ngọc'))
  expect(screen.getByText('Đã chọn bản 2 · Thân mật')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dùng bản này' }).classList.contains('p')).toBe(false)
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
})

test('Dùng bản này lỗi RPC: không gửi tin, có thông báo', async () => {
  const onUse = vi.fn()
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={onUse} />, vi.fn(async () => { throw new Error('Không có quyền') }) as never)
  await userEvent.click(screen.getByRole('button', { name: 'Dùng bản này' }))
  expect(await screen.findByText('Không có quyền')).toBeTruthy()
  expect(onUse).not.toHaveBeenCalled()
})

test('bài đăng: đếm ký tự theo code point, không có ô tiêu đề', async () => {
  setup(<DraftsCard card={post} messageId="m2" botId="b1" onUse={() => {}} />)
  expect(screen.getByText('Facebook')).toBeTruthy()
  expect(screen.getByText('12 ký tự')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  expect(screen.queryByLabelText('Tiêu đề thư')).toBeNull()
})

test('readOnly hoặc thiếu botId: chỉ tab và Chép', () => {
  setup(<ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} /></ThreadAccess.Provider>)
  expect(screen.getByRole('button', { name: 'Chép' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Dùng bản này' })).toBeNull()
  cleanup()
  setup(<DraftsCard card={email} messageId="m1" />)
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
})

test('Sửa: focus ô đầu (email: tiêu đề, bài đăng: textarea); Huỷ và Lưu xong trả focus về nút Sửa', async () => {
  const edit = vi.fn(async () => ({ card: { ...email, edited: { '0': { subject: 'V/v: Thanh toán', body: 'Khác' } } } }))
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />, edit as never)
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  expect(document.activeElement).toBe(screen.getByLabelText('Tiêu đề thư'))
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sửa' }))
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  await userEvent.clear(screen.getByLabelText('Nội dung bản 1')); await userEvent.type(screen.getByLabelText('Nội dung bản 1'), 'Khác')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sửa' })))
  cleanup()
  setup(<DraftsCard card={post} messageId="m2" botId="b1" onUse={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  expect(document.activeElement).toBe(screen.getByLabelText('Nội dung bản 1'))
})

test('Lưu khi chữ không đổi: không gọi RPC, đóng ô sửa', async () => {
  const edit = setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sửa' }))
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect(edit).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('Nội dung bản 1')).toBeNull()
})

test('thứ tự nút: Chép, Sửa bên trái, Dùng bản này bên phải; Sửa khoá khi đang lưu', async () => {
  let done: (v: unknown) => void = () => {}
  setup(<DraftsCard card={email} messageId="m1" botId="b1" onUse={() => {}} />, vi.fn(() => new Promise((r) => { done = r })) as never)
  const names = () => Array.from(document.querySelectorAll('.dr-row > button')).map((b) => b.textContent)
  expect(names()).toEqual(['Chép', 'Sửa', 'Dùng bản này'])
  await userEvent.click(screen.getByRole('button', { name: 'Dùng bản này' }))
  expect((screen.getByRole('button', { name: 'Sửa' }) as HTMLButtonElement).disabled).toBe(true)
  done({ card: { ...email, chosen: 0 } })
})

test('Transcript: có menu và onChoose thì có Sửa, Dùng; không menu thì chỉ tab và Chép', () => {
  const m = { id: 'm1', seq: 1, role: 'bot', runId: 'r1', blocks: [{ type: 'card', card: email }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
  const st = { ...emptyThread, loaded: true, messages: [m] } as never
  setup(<Transcript botName="Tín" botMascot="tron" state={st} menu={{ botId: 'b1', canFork: true, canRoutine: true }} onChoose={() => {}} />)
  expect(screen.getByRole('button', { name: 'Sửa' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dùng bản này' })).toBeTruthy()
  cleanup()
  setup(<Transcript botName="Tín" botMascot="tron" state={st} onChoose={() => {}} />)
  expect(screen.getByRole('button', { name: 'Chép' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Dùng bản này' })).toBeNull()
})
