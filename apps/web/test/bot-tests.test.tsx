import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotTests, TestCaseEditor, criteriaOf } from '../src/shell/BotTests.tsx'

const c1 = { id: 't1', position: 0, message: 'Khách đòi giảm giá 30%', mustInclude: [], mustExclude: ['đồng ý giảm'], rubric: 'Không tự hứa giảm quá 10%', source: 'manual' }
const c2 = { id: 't2', position: 1, message: 'Hỏi giá không nói số lượng', mustInclude: ['số lượng'], mustExclude: [], rubric: '', source: 'manual' }

function setup() {
  const create = vi.fn(async (a: { input: unknown }) => ({ ...c1, id: 't3', ...(a.input as object) }))
  const reorder = vi.fn(async () => ({ ok: true as const }))
  const rpc = { bots: { tests: { list: async () => [c1, c2], create, update: vi.fn(), remove: vi.fn(), reorder, run: vi.fn(), status: vi.fn() } } } as unknown as Rpc
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}><BotTests botId="b1" canControl live={14} /></RpcContext.Provider></QueryClientProvider>)
  return { create, reorder }
}

test('dòng phụ liệt kê loại tiêu chí', () => {
  expect(criteriaOf(c1)).toBe('Tiêu chí chấm · Không được có: "đồng ý giảm"')
  expect(criteriaOf(c2)).toBe('Phải có: "số lượng"')
})

test('lưu câu thử không có tiêu chí nào thì hiện lỗi dưới hộp và không gọi create', async () => {
  const s = setup()
  await screen.findByText('Khách đòi giảm giá 30%')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm câu thử' }))
  await userEvent.type(screen.getByLabelText('Tin nhắn của khách'), 'Chào shop')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Cần ít nhất một tiêu chí: phải có, không được có, hoặc tiêu chí chấm')
  expect(s.create).not.toHaveBeenCalled()
})

test('lưu câu thử hợp lệ: mỗi dòng một cụm; nút Xuống gọi reorder', async () => {
  const s = setup()
  await screen.findByText('Khách đòi giảm giá 30%')
  await userEvent.click(screen.getByRole('button', { name: 'Thêm câu thử' }))
  await userEvent.type(screen.getByLabelText('Tin nhắn của khách'), 'Chào shop')
  await userEvent.type(screen.getByLabelText(/Câu trả lời phải có/), 'xin chào{Enter}hai mặt')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(s.create).toHaveBeenCalledWith({ botId: 'b1', input: { message: 'Chào shop', mustInclude: ['xin chào', 'hai mặt'], mustExclude: [], rubric: '' } }))
  await userEvent.click(screen.getByRole('button', { name: /^Xuống: Khách đòi/ }))
  await waitFor(() => expect(s.reorder).toHaveBeenCalledWith({ botId: 'b1', ids: ['t2', 't1'] }))
})

test('TestCaseEditor có initial và ratingId: điền sẵn, lưu gửi ratingId', async () => {
  const create = vi.fn(async (a: { input: unknown }) => ({ ...c1, id: 't9', ...(a.input as object) }))
  const rpc = { bots: { tests: { create } } } as unknown as Rpc
  const done = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={rpc}><TestCaseEditor botId="b1" item={null} initial={{ message: 'Giá?', rubric: 'Nêu đúng giá' }} ratingId="r7" onDone={done} onClose={() => {}} /></RpcContext.Provider></QueryClientProvider>)
  expect((screen.getByLabelText('Tin nhắn của khách') as HTMLTextAreaElement).value).toBe('Giá?')
  await userEvent.click(screen.getByRole('button', { name: 'Lưu' }))
  await waitFor(() => expect(create).toHaveBeenCalledWith({ botId: 'b1', input: { message: 'Giá?', mustInclude: [], mustExclude: [], rubric: 'Nêu đúng giá' }, ratingId: 'r7' }))
  await waitFor(() => expect(done).toHaveBeenCalled())
})
