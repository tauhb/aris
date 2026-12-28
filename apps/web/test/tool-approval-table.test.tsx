import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { ToolApprovalCard, type ToolApproval } from '../src/shell/ToolApprovalCard.tsx'
import { fakeRpc } from './fake-rpc.ts'

const SUMMARY = [
  'Thêm 4 dòng vào bảng Đơn hàng',
  'Mã đơn: DH-1295 · Khách: Anh Hải Đăng · Tổng: 1900000 · Trạng thái: Mới',
  'Mã đơn: DH-1296 · Khách: Chị Lan · Tổng: 450000',
  'Mã đơn: DH-1297 · Khách: Cô Mai',
].join('\n')
const card: ToolApproval = {
  kind: 'tool-approval', id: 'k1', botId: 'b1', tool: 'add_rows', summary: SUMMARY, source: 'mode', reason: null, state: 'waiting', since: new Date().toISOString(),
  ruleKey: 'table:t1', ruleLabel: 'Bảng · Đơn hàng',
}
const mount = (c: ToolApproval) => {
  const f = fakeRpc()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ToolApprovalCard card={c} botName="Tín" /></RpcContext.Provider></QueryClientProvider>)
  return f
}

test('thẻ thêm dòng bảng: hiện đủ 3 dòng xem trước trên các dòng riêng', async () => {
  mount(card)
  expect(screen.getByRole('heading', { name: /Tín muốn thêm dòng vào bảng/ })).toBeTruthy()
  const pre = document.querySelector('.apv pre')!
  expect(pre.textContent).toBe(SUMMARY)
  expect(pre.textContent!.split('\n')).toHaveLength(4)
})

test('thẻ thêm dòng bảng: "Luôn cho phép" theo bảng, không có ô mẫu, gửi khoá bảng', async () => {
  const f = mount(card)
  expect(await screen.findByText('Bảng · Đơn hàng')).toBeTruthy()
  expect(screen.queryByLabelText(/với mẫu/)).toBeNull()
  await userEvent.click(await screen.findByRole('button', { name: 'Luôn cho phép' }))
  await waitFor(() => expect(f.calls).toContainEqual(['approvals.answer', { botId: 'b1', cardId: 'k1', decision: 'always', pattern: 'table:t1' }]))
})

test('thẻ xoá dòng (noAlways): không có "Luôn cho phép"', async () => {
  mount({ ...card, id: 'k2', tool: 'delete_rows', summary: 'Xoá 2 dòng khỏi bảng Đơn hàng\na\nb', noAlways: true, ruleKey: undefined, ruleLabel: undefined })
  expect(await screen.findByRole('button', { name: 'Cho phép một lần' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Luôn cho phép' })).toBeNull()
})
