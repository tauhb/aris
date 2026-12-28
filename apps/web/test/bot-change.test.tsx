import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { BotChangeCard, type BotChange } from '../src/shell/BotChangeCard.tsx'
import { ThreadAccess } from '../src/shell/ThreadAccess.tsx'
import { lineDiff, ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) => {
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
const settings = (changes: unknown[], over: Partial<ToolApproval> = {}): ToolApproval => ({
  kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'update_bot_settings', summary: JSON.stringify({ changes }), source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString(), ...over,
})
const answers = (f: ReturnType<typeof fakeRpc>) => f.calls.filter(([k]) => k === 'approvals.answer').map(([, v]) => v)

test('thẻ đổi cài đặt: so sánh từng trường, không có JSON thô, không có Luôn cho phép; gửi đúng nội dung đã sửa', async () => {
  const f = mount(fakeRpc(), <ToolApprovalCard botName="Aris" botMascot="aris" card={settings([
    { field: 'name', before: 'Aris', after: 'Lan' },
    { field: 'instructions', before: 'Dòng một', after: 'Dòng một\nDòng hai' },
  ])} />)
  expect(screen.getByRole('heading', { name: /Aris muốn đổi cài đặt/ })).toBeTruthy()
  expect(screen.getByText('Tên')).toBeTruthy()
  expect(screen.getByText('Lan')).toBeTruthy()
  expect(document.body.textContent).not.toContain('"changes"')
  expect(screen.getByText('+1 dòng')).toBeTruthy()
  const box = await screen.findByRole('textbox', { name: /Chỉ dẫn mới/ })
  await screen.findByRole('button', { name: 'Áp dụng' })
  expect(screen.queryByRole('button', { name: /Luôn cho phép/ })).toBeNull()
  expect(screen.queryByText(/Luôn cho phép/)).toBeNull()
  await userEvent.clear(box); await userEvent.type(box, 'Dòng đã sửa')
  await userEvent.click(screen.getByRole('button', { name: 'Áp dụng' }))
  await waitFor(() => expect(answers(f)).toEqual([{ botId: 'b1', cardId: 'k1', decision: 'once', edited: 'Dòng đã sửa' }]))
})

test('không sửa thì không gửi edited; Từ chối gửi deny; đổi tên không có ô sửa', async () => {
  const f = mount(fakeRpc(), <ToolApprovalCard botName="Aris" card={settings([{ field: 'instructions', before: '', after: 'Mới' }])} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Áp dụng' }))
  await waitFor(() => expect(answers(f)).toEqual([{ botId: 'b1', cardId: 'k1', decision: 'once' }]))
  expect(await screen.findByText(/Đổi cài đặt: chỉ dẫn cho agent/)).toBeTruthy()
})

test('Từ chối gửi deny; thẻ chỉ đổi tên không có ô sửa', async () => {
  const f = mount(fakeRpc(), <ToolApprovalCard botName="Aris" card={settings([{ field: 'name', before: 'Aris', after: 'Lan' }])} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Từ chối' }))
  expect(screen.queryByRole('textbox')).toBeNull()
  await waitFor(() => expect(answers(f)).toEqual([{ botId: 'b1', cardId: 'k1', decision: 'deny' }]))
})

test('thẻ đã xong không hiện JSON', () => {
  mount(fakeRpc(), <ToolApprovalCard botName="Aris" card={settings([{ field: 'name', before: 'Aris', after: 'Lan' }], { state: 'denied' })} />)
  expect(screen.getByText(/Đã từ chối/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('changes')
})

test('lineDiff đếm dòng thêm, bớt', () => {
  expect(lineDiff('a\nb', 'a\nc\nd')).toEqual({ added: 2, removed: 1 })
  expect(lineDiff('', 'a')).toEqual({ added: 1, removed: 0 })
  expect(lineDiff('a', 'a')).toEqual({ added: 0, removed: 0 })
})

const change: BotChange = { kind: 'bot-change', botId: 'b1', revisionIds: ['v1'], summary: 'Đã đổi model thành c1/pro', state: 'applied' }

test('Hoàn tác gọi đúng RPC; thành công thì thành dòng đã hoàn tác', async () => {
  const f = mount(fakeRpc(), <BotChangeCard card={change} messageId="m1" />)
  expect(screen.getByText(/có hiệu lực từ lượt sau/)).toBeTruthy()
  await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
  await waitFor(() => expect(f.calls).toContainEqual(['bots.undo', { botId: 'b1', messageId: 'm1' }]))
  expect(await screen.findByText(/Đã hoàn tác/)).toBeTruthy()
})

test('đã có thay đổi mới hơn: báo rõ và mở lịch sử, không có nút Hoàn tác nữa', async () => {
  const onHistory = vi.fn()
  mount(fakeRpc({ undoResult: { ok: false, reason: 'NEWER_CHANGE' } }), <BotChangeCard card={change} messageId="m1" onHistory={onHistory} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Hoàn tác' }))
  expect(await screen.findByText(/thay đổi mới hơn/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Xem lịch sử' }))
  expect(onHistory).toHaveBeenCalledTimes(1)
})

test('thẻ undone không có nút; không có quyền thì không có nút Hoàn tác', async () => {
  mount(fakeRpc(), <BotChangeCard card={{ ...change, state: 'undone' }} messageId="m1" />)
  expect(screen.getByText(/Đã hoàn tác/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test('thành viên không có quyền control không thấy nút Hoàn tác', async () => {
  const f = fakeRpc()
  f.data.approval = { ...f.data.approval, canEdit: false }
  mount(f, <BotChangeCard card={change} messageId="m1" />)
  await new Promise((r) => setTimeout(r, 20))
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
})

test('thẻ đổi chỉ dẫn với người không phải chủ bot: chỉ dẫn dùng chung, chờ chủ bot hoặc quản trị; quản trị đang xem thread người khác cũng không bấm được', async () => {
  const f = fakeRpc(); f.data.approval = { ...f.data.approval, canEdit: false }
  const card = settings([{ field: 'instructions', before: 'Dòng một', after: 'Dòng hai' }])
  const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ToolApprovalCard botName="Tín" card={card} /></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByText('Chỉ dẫn dùng chung cho mọi người. Chờ chủ bot hoặc quản trị space duyệt.')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  unmount()
  mount(fakeRpc(), <ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><ToolApprovalCard botName="Tín" card={card} /></ThreadAccess.Provider>)
  expect(await screen.findByText(/Chờ chủ bot hoặc quản trị space duyệt/)).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

test('chủ bot hay quản trị (canControl) xem thread của Lan: thẻ đổi chỉ dẫn duyệt được, thẻ Đã đổi hoàn tác được', async () => {
  const card = settings([{ field: 'instructions', before: 'Dòng một', after: 'Dòng hai' }])
  const f = fakeRpc()
  const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}><ToolApprovalCard botName="Tín" card={card} /></ThreadAccess.Provider></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByRole('button', { name: 'Áp dụng' })).toBeTruthy()
  unmount()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan', canControl: true }}><BotChangeCard card={change} messageId="m1" /></ThreadAccess.Provider></RpcContext.Provider></QueryClientProvider>)
  expect(await screen.findByRole('button', { name: 'Hoàn tác' })).toBeTruthy()
})

test('thẻ Đã đổi khi xem thread người khác mà không điều khiển được bot: không có Hoàn tác', async () => {
  const f = fakeRpc()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ThreadAccess.Provider value={{ readOnly: true, personName: 'Lan' }}><BotChangeCard card={change} messageId="m1" /></ThreadAccess.Provider></RpcContext.Provider></QueryClientProvider>)
  await waitFor(() => expect(document.querySelector('.chg')?.textContent).toContain('Đã đổi model thành c1/pro'))
  // Chờ approvals.get trả lời và react-query cập nhật (hàng đợi thông báo của nó chạy bằng timer 0) rồi mới kiểm vắng nút.
  await waitFor(() => expect(f.calls.some(([k]) => k === 'approvals.get')).toBe(true))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  expect(screen.queryByRole('button', { name: 'Hoàn tác' })).toBeNull()
})
