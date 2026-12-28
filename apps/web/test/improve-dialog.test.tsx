import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { ImproveDialog } from '../src/shell/ImproveDialog.tsx'

const view = (o: Record<string, unknown> = {}) => ({
  id: 'i1', botId: 'b1', status: 'ready', attempt: 1, baseVersion: 4, appliedVersion: null, createdAt: new Date(), createdBy: 'Minh', error: null, note: '',
  inputs: { down: 3, withComment: 2, failed: 1, gaps: 1, up: 0 },
  diagnosis: [
    { id: 'd1', title: 'Chưa nêu giá', explain: 'Bot không báo giá.', cause: 'instructions', evidence: ['r1'] },
    { id: 'd2', title: 'Thiếu bảng giá', explain: 'Không có tài liệu.', cause: 'missing_docs', evidence: ['g1'] },
  ],
  changes: [
    { id: 'c1', target: { kind: 'instructions' }, targetName: 'Chỉ dẫn', before: 'Xin chào\nTrả lời ngắn', after: 'Xin chào\nLuôn nêu giá', reason: 'Khách hỏi giá', fixes: ['d1'] },
    { id: 'c2', target: { kind: 'skill', skillId: 's1' }, targetName: 'Skill Báo giá', before: 'a', after: 'b', reason: 'Sửa skill', fixes: [] },
  ],
  selection: null, evidence: { r1: { kind: 'rating', value: -1, label: 'Giá bao nhiêu?' }, r2: { kind: 'rating', value: 1, label: '👍 Lan' }, g1: { kind: 'gap', label: 'Bảng giá' } },
  testRunId: null, verdict: null, costMicros: 12_000, caseCount: 5, helperReady: true, ...o,
})
const run = (o: Record<string, unknown> = {}) => ({
  id: 'run1', status: 'done', stopReason: null, candidateKind: 'draft', candidateVersion: null, baselineVersion: 4, total: 4, done: 4,
  results: [
    { caseId: 't1', message: 'Giá áo?', baseline: { passed: false, reasons: [] }, candidate: { passed: true, reasons: [] }, regressed: false },
    { caseId: 't2', message: 'Ship không?', baseline: { passed: true, reasons: [] }, candidate: { passed: true, reasons: [] }, regressed: false },
    { caseId: 't3', message: 'Đổi trả?', baseline: { passed: true, reasons: [] }, candidate: { passed: true, reasons: [] }, regressed: false },
    { caseId: 't4', message: 'Địa chỉ?', baseline: { passed: false, reasons: [] }, candidate: { passed: false, reasons: [] }, regressed: false },
  ],
  summary: { candidatePass: 3, baselinePass: 2, regressed: 0 }, ...o,
})
const tcase = (id: string, source = 'manual') => ({ id, botId: 'b1', position: 0, message: id, mustInclude: [], mustExclude: [], rubric: 'x', source })

function setup(over: { get?: () => unknown; improve?: Record<string, unknown>; bots?: Record<string, unknown>; admin?: boolean } = {}) {
  const get = vi.fn(async () => (over.get ? over.get() : view()))
  const improve = { get, start: vi.fn(async () => ({ id: 'i1' })), test: vi.fn(async () => ({ testRunId: 'run1' })), retry: vi.fn(async () => ({ ok: true as const })), discard: vi.fn(async () => ({ ok: true as const })), history: async () => [], ...over.improve }
  const bots = {
    improve, draft: { discard: vi.fn(async () => ({ ok: true as const })), get: async () => null },
    tests: { status: vi.fn(async () => run()), stop: vi.fn(async () => ({ ok: true as const })), list: async () => [tcase('t1', 'feedback'), tcase('t2')], create: vi.fn(async (a: { input: object }) => ({ ...tcase('tn'), ...a.input })) },
    ratings: { prefill: vi.fn(async () => ({ message: 'Giá bao nhiêu?', rubric: 'Nêu đúng giá', testCaseId: null })) },
    versions: { preview: vi.fn(async () => ({ live: 4, changes: [], widens: [], permissions: [], skipped: [], sharedSkills: [] })) },
    ...over.bots,
  }
  const rpc = { bots } as unknown as Rpc
  const onOpenDraft = vi.fn(); const onClose = vi.fn()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><RpcContext.Provider value={{ ...rpc }}><ImproveDialog bot={{ id: 'b1', name: 'Tín' }} isAdmin={over.admin} onClose={onClose} onOpenDraft={onOpenDraft} /></RpcContext.Provider></QueryClientProvider>)
  return { bots, improve, onOpenDraft, onClose }
}

test('ready: chọn thay đổi, sửa câu chữ, Tạo nháp và chạy thử gửi selection đã sửa', async () => {
  const s = setup()
  await screen.findByRole('region', { name: 'Chẩn đoán' })
  expect(screen.getByText('Chỉ dẫn', { selector: '.im-cause' })).toBeTruthy()
  expect(screen.getByText('Giá bao nhiêu?', { selector: '.ap-chip' })).toBeTruthy()
  expect(screen.getByTestId('im-inputs').textContent).toContain('3 câu bị chê')
  await userEvent.click(screen.getByRole('button', { name: 'Mở ở Kho' }))
  expect(location.pathname).toBe('/app/knowledge')
  expect(s.onClose).toHaveBeenCalled()
  // Bỏ chọn thay đổi thứ hai, sửa chữ thay đổi thứ nhất.
  await userEvent.click(screen.getByRole('checkbox', { name: /Skill Báo giá/ }))
  await userEvent.click(screen.getAllByRole('button', { name: 'Sửa câu chữ' })[0]!)
  const box = screen.getByRole('textbox', { name: 'Nội dung mới của Chỉ dẫn' })
  await userEvent.clear(box); await userEvent.type(box, 'Luôn nêu giá và phí ship')
  expect(screen.getByText('Đã sửa tay')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Tạo nháp và chạy thử' }))
  await waitFor(() => expect(s.improve.test).toHaveBeenCalledWith({ botId: 'b1', id: 'i1', selection: [{ changeId: 'c1', after: 'Luôn nêu giá và phí ship' }] }))
})

test('DRAFT_EXISTS hiện thẻ nháp tay với Mở nháp, Bỏ nháp', async () => {
  const test = vi.fn()
    .mockRejectedValueOnce(Object.assign(new Error('Bot đang có nháp'), { code: 'CONFLICT', data: { code: 'DRAFT_EXISTS' } }))
    .mockResolvedValue({ testRunId: 'run1' })
  const s = setup({ improve: { test } })
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo nháp và chạy thử' }))
  const card = await screen.findByRole('alert', { name: 'Nháp tay' })
  expect(within(card).getByText('Bot đang có nháp tay')).toBeTruthy()
  expect(within(card).getByText('Bot đang có nháp tay. Mở nháp để áp hoặc bỏ trước khi chạy thử đề xuất.')).toBeTruthy()
  expect(screen.queryByText(/ghi đè lên nháp/)).toBeNull()
  // Bỏ nháp tay phải qua bước xác nhận: bấm lần đầu chưa gọi discard; Giữ nháp quay lại.
  await userEvent.click(within(card).getByRole('button', { name: 'Bỏ nháp' }))
  expect(within(card).getByText('Nháp tay sẽ bị bỏ và không lấy lại được.')).toBeTruthy()
  expect(s.bots.draft.discard).not.toHaveBeenCalled()
  await userEvent.click(within(card).getByRole('button', { name: 'Giữ nháp' }))
  expect(within(card).getByRole('button', { name: 'Bỏ nháp' })).toBeTruthy()
  expect(s.bots.draft.discard).not.toHaveBeenCalled()
  await userEvent.click(within(card).getByRole('button', { name: 'Bỏ nháp' }))
  await userEvent.click(within(card).getByRole('button', { name: 'Xác nhận bỏ nháp' }))
  await waitFor(() => expect(s.bots.draft.discard).toHaveBeenCalledWith({ botId: 'b1' }))
  await waitFor(() => expect(test).toHaveBeenCalledTimes(2))
})

test('DRAFT_EXISTS: Mở nháp gọi onOpenDraft', async () => {
  const test = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'CONFLICT', data: { code: 'DRAFT_EXISTS' } }))
  const s = setup({ improve: { test } })
  await userEvent.click(await screen.findByRole('button', { name: 'Tạo nháp và chạy thử' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Mở nháp' }))
  expect(s.onOpenDraft).toHaveBeenCalled()
})

test('tested: kết luận Tốt hơn, Thử lại kèm ghi chú gọi retry', async () => {
  const s = setup({ get: () => view({ status: 'tested', testRunId: 'run1', verdict: 'better' }) })
  const verdict = await screen.findByRole('region', { name: 'Kết luận' })
  expect(within(verdict).getByText('Tốt hơn')).toBeTruthy()
  expect(await screen.findByText('Đạt 3/4')).toBeTruthy()
  expect(screen.getByText('Đạt 2/4')).toBeTruthy()
  expect(await screen.findByText('từ câu bị chê')).toBeTruthy()
  await userEvent.type(screen.getByLabelText(/Ghi chú cho lần thử lại/), 'Giữ giọng thân thiện')
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại kèm ghi chú' }))
  await waitFor(() => expect(s.improve.retry).toHaveBeenCalledWith({ botId: 'b1', id: 'i1', note: 'Giữ giọng thân thiện' }))
  expect(screen.getByRole('button', { name: 'Áp dụng…' })).toBeTruthy()
})

test('tested ở lần thứ 3 ẩn Thử lại', async () => {
  setup({ get: () => view({ status: 'tested', attempt: 3, testRunId: 'run1', verdict: 'same' }) })
  await screen.findByRole('region', { name: 'Kết luận' })
  expect(screen.queryByRole('button', { name: 'Thử lại kèm ghi chú' })).toBeNull()
})

test('NO_HELPER hiện thẻ chưa đặt Model phụ; không phải quản trị thì nhờ quản trị', async () => {
  const start = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'BAD_REQUEST', data: { code: 'NO_HELPER' } }))
  const s = setup({ get: () => null, improve: { start }, admin: true }); void s
  await userEvent.click(await screen.findByRole('button', { name: 'Bắt đầu phân tích' }))
  expect(await screen.findByText('Chưa đặt Model phụ')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Đặt ở Tổng quan/ }))
  expect(location.pathname).toBe('/admin')
})

test('NO_HELPER với người không phải quản trị', async () => {
  const start = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'BAD_REQUEST', data: { code: 'NO_HELPER' } }))
  setup({ get: () => null, improve: { start } })
  await userEvent.click(await screen.findByRole('button', { name: 'Bắt đầu phân tích' }))
  expect(await screen.findByText('Nhờ quản trị đặt Model phụ.')).toBeTruthy()
})

test('ít câu thử hiện cảnh báo và nút thêm câu bị chê mở TestCaseEditor', async () => {
  const s = setup({ get: () => view({ caseCount: 1 }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm câu bị chê vào bộ câu thử' }))
  await waitFor(() => expect(s.bots.ratings.prefill).toHaveBeenCalledWith({ botId: 'b1', ratingId: 'r1' }))
  expect(await screen.findByRole('dialog', { name: 'Thêm câu thử' })).toBeTruthy()
  expect((screen.getByLabelText('Tin nhắn của khách') as HTMLTextAreaElement).value).toBe('Giá bao nhiêu?')
})

test('đủ câu thử thì không có cảnh báo; không có thay đổi thì chỉ chẩn đoán', async () => {
  setup({ get: () => view({ changes: [], inputs: { down: 0, withComment: 0, failed: 0, gaps: 0, up: 0 }, diagnosis: [] }) })
  expect(await screen.findByText('Chưa có gì để cải thiện')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Tạo nháp và chạy thử' })).toBeNull()
})

test('testing: tiến độ x/y và nút Dừng', async () => {
  const s = setup({ get: () => view({ status: 'testing', testRunId: 'run1' }), bots: { tests: { status: vi.fn(async () => run({ status: 'running', done: 1, total: 4 })), stop: vi.fn(async () => ({ ok: true })), list: async () => [] } } })
  expect(await screen.findByText('Chạy bộ câu thử: 1/4 câu')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Dừng' }))
  await waitFor(() => expect(s.bots.tests.stop).toHaveBeenCalledWith({ botId: 'b1', runId: 'run1' }))
})

test('discarded và applied như chưa có phiên: có nút Bắt đầu phân tích; applied kèm dòng Đã áp', async () => {
  setup({ get: () => view({ status: 'discarded' }) })
  expect(await screen.findByRole('button', { name: 'Bắt đầu phân tích' })).toBeTruthy()
})
test('applied hiện Đã áp phiên bản V và vẫn cho bắt đầu lại', async () => {
  // Số phiên bản lấy từ appliedVersion (không phải baseVersion + 1: bot có thể đã đổi giữa chừng).
  setup({ get: () => view({ status: 'applied', baseVersion: 4, appliedVersion: 9 }) })
  expect(await screen.findByText('Đã áp phiên bản 9')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Bắt đầu phân tích' })).toBeTruthy()
})
test('applied mà chưa có appliedVersion: chữ Đã áp, không đoán số', async () => {
  setup({ get: () => view({ status: 'applied', baseVersion: 4, appliedVersion: null }) })
  expect(await screen.findByText('Đã áp')).toBeTruthy()
  expect(screen.queryByText(/Đã áp phiên bản/)).toBeNull()
})
test('chỉ 👎 vào chuỗi thêm câu thử (không gọi prefill cho 👍)', async () => {
  const s = setup({ get: () => view({ caseCount: 1, evidence: { r1: { kind: 'rating', value: -1, label: 'a' }, r2: { kind: 'rating', value: 1, label: 'b' } } }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm câu bị chê vào bộ câu thử' }))
  await screen.findByRole('dialog', { name: 'Thêm câu thử' })
  expect(s.bots.ratings.prefill).toHaveBeenCalledTimes(1)
})
test('Esc khi hộp Thêm câu thử mở chỉ đóng hộp con', async () => {
  const s = setup({ get: () => view({ caseCount: 1 }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm câu bị chê vào bộ câu thử' }))
  await screen.findByRole('dialog', { name: 'Thêm câu thử' })
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm câu thử' })).toBeNull())
  expect(s.onClose).not.toHaveBeenCalled()
})
test('Esc khi ApplyDialog mở chỉ đóng ApplyDialog; ApplyDialog xem lại lần chạy, không chạy lại', async () => {
  const s = setup({ get: () => view({ status: 'tested', testRunId: 'run1', verdict: 'better' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Áp dụng…' }))
  await screen.findByRole('dialog', { name: /Áp dụng nháp/ })
  expect((s.bots.tests as Record<string, unknown>).run).toBeUndefined()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Áp dụng nháp/ })).toBeNull())
  expect(s.onClose).not.toHaveBeenCalled()
})
test('stale: NO_HELPER khi Phân tích lại hiện thẻ; không cho để trống nội dung sửa', async () => {
  const start = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'BAD_REQUEST', data: { code: 'NO_HELPER' } }))
  setup({ get: () => view({ status: 'stale' }), improve: { start } })
  await userEvent.click(await screen.findByRole('button', { name: 'Phân tích lại' }))
  expect(await screen.findByText('Chưa đặt Model phụ')).toBeTruthy()
})
test('chạy thử bị dừng hiện thông báo thay vì thẻ đạt', async () => {
  setup({ get: () => view({ status: 'tested', testRunId: 'run1' }), bots: { tests: { status: vi.fn(async () => run({ status: 'stopped', stopReason: 'user' })), list: async () => [] } } })
  expect(await screen.findByText(/Lượt chạy thử bị dừng/)).toBeTruthy()
  expect(screen.queryByText(/^Đạt /)).toBeNull()
})
test('sửa câu chữ để trống khoá nút chạy thử', async () => {
  setup()
  await userEvent.click((await screen.findAllByRole('button', { name: 'Sửa câu chữ' }))[0]!)
  await userEvent.clear(screen.getByRole('textbox', { name: 'Nội dung mới của Chỉ dẫn' }))
  expect((screen.getByRole('button', { name: 'Tạo nháp và chạy thử' }) as HTMLButtonElement).disabled).toBe(true)
})
