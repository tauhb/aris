import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { ApplyDialog } from '../src/shell/ApplyDialog.tsx'

const preview = (o: Record<string, unknown> = {}) => ({ live: 14, changes: ['chỉ dẫn'], widens: [], permissions: [], skipped: [], sharedSkills: [], ...o })

function setup(opts: { widens?: string[]; applyError?: unknown } = {}) {
  const previewFn = vi.fn(async () => preview({ widens: opts.widens ?? [] }))
  const run = vi.fn(async () => ({ runId: null, caseCount: 0 }))
  const restore = vi.fn(async () => { if (opts.applyError) throw opts.applyError; return { version: 15, skipped: [] } })
  const apply = vi.fn(async () => ({ version: 15, skipped: [] }))
  const rpc = { bots: {
    versions: { preview: previewFn, restore, list: async () => ({ live: 14, items: [], hasMore: false }), compare: async () => { throw new Error('không dùng') } },
    draft: { apply, get: async () => null },
    tests: { run, status: async () => { throw new Error('không dùng') } },
  } } as unknown as Rpc
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (mode: React.ComponentProps<typeof ApplyDialog>['mode'], onApplied?: (v: number) => void) => <QueryClientProvider client={qc}><RpcContext.Provider value={rpc}><ApplyDialog botId="b1" botName="Tín" mode={mode} onClose={() => {}} onApplied={onApplied} /></RpcContext.Provider></QueryClientProvider>
  return { previewFn, run, restore, apply, ui }
}

test('bộ câu thử chỉ chạy một lần mỗi lần mở, kể cả khi vẽ lại', async () => {
  const s = setup()
  const { rerender } = render(s.ui({ kind: 'restore', version: 12 }))
  await screen.findByText('Sẽ thành bản 15. Bot đổi ngay ở lượt tới; lịch sử giữ nguyên, quay về được.')
  rerender(s.ui({ kind: 'restore', version: 12 }))
  await waitFor(() => expect(s.run).toHaveBeenCalledTimes(1))
  expect(s.run).toHaveBeenCalledWith({ botId: 'b1', candidate: { version: 12 } })
})

test('nới quyền: nút Quay về tắt tới khi tích ô, yêu cầu mang acceptWiden và expectLive = live của xem trước', async () => {
  const s = setup({ widens: ['Chế độ duyệt: Hỏi → Tự động'] })
  render(s.ui({ kind: 'restore', version: 12 }))
  const btn = await screen.findByRole('button', { name: 'Quay về' })
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(true))
  await userEvent.click(screen.getByLabelText('Tôi hiểu bot sẽ có quyền rộng hơn'))
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(btn)
  await waitFor(() => expect(s.restore).toHaveBeenCalledTimes(1))
  expect(s.restore).toHaveBeenCalledWith(expect.objectContaining({ botId: 'b1', version: 12, expectLive: 14, acceptWiden: true, restoreSkills: [] }))
})

test('áp nháp gọi draft.apply với expectLive của xem trước', async () => {
  const s = setup()
  render(s.ui({ kind: 'draft' }))
  const btn = await screen.findByRole('button', { name: 'Áp dụng' })
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
  await userEvent.click(btn)
  await waitFor(() => expect(s.apply).toHaveBeenCalledWith(expect.objectContaining({ botId: 'b1', expectLive: 14, acceptWiden: false })))
})

test('CONFLICT: báo "Bot vừa đổi, xem lại so sánh" và tải lại xem trước', async () => {
  const s = setup({ applyError: Object.assign(new Error('conflict'), { code: 'CONFLICT' }) })
  render(s.ui({ kind: 'restore', version: 12 }))
  const btn = await screen.findByRole('button', { name: 'Quay về' })
  await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false))
  expect(s.previewFn).toHaveBeenCalledTimes(1)
  await userEvent.click(btn)
  expect((await screen.findByRole('alert')).textContent).toBe('Bot vừa đổi, xem lại so sánh')
  await waitFor(() => expect(s.previewFn).toHaveBeenCalledTimes(2))
})

test('onApplied được gọi với số bản sau khi áp nháp thành công', async () => {
  const s = setup()
  const onApplied = vi.fn()
  render(s.ui({ kind: 'draft' }, onApplied))
  await userEvent.click(await screen.findByRole('button', { name: 'Áp dụng' }))
  await waitFor(() => expect(onApplied).toHaveBeenCalledWith(15))
})
