import { render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { type Rpc, RpcContext } from '../src/lib/rpc.ts'
import { BotDraftBar, flushDraft, type Draft } from '../src/shell/BotDraftBar.tsx'

const spec = {
  specVersion: 1, name: 'Tín', mascot: 'tin', description: '', instructions: 'Gốc', models: [], thinking: null, costReport: 'near_limit', kbDocsOnly: false,
  skillsOnlyAssigned: false, skills: [], connectorsOnlyAssigned: false, connections: [], approvalMode: 'ask', disabledTools: [], fleetEnabled: false, memoryReview: false,
  computerKind: 'team', computerId: null, offlineMode: 'wait', engine: 'dsh', agent: null, agentComputerId: null, agentModel: null, voiceCredentialId: null, voiceId: null,
} as unknown as Draft['spec']
const draft: Draft = { spec, skillOverrides: {}, baseVersion: 3, liveVersion: 3, stale: false, source: 'manual', note: '', testThreadId: 't1', updatedAt: new Date() }

function setup() {
  const calls: string[] = []
  const update = vi.fn(async (a: { patch: Record<string, unknown> }) => { calls.push('update'); return { ...draft, spec: { ...spec, ...a.patch } } })
  const preview = vi.fn(async () => { calls.push('preview'); return { live: 3, changes: [], widens: [], permissions: [], skipped: [], sharedSkills: [] } })
  const rpc = { models: { list: async () => [] }, bots: {
    draft: { update, discard: vi.fn() },
    versions: { preview, list: async () => ({ live: 3, items: [], hasMore: false }), compare: vi.fn() },
    tests: { run: async () => ({ runId: null, caseCount: 0 }), status: vi.fn() },
  } } as unknown as Rpc
  const ui = <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={rpc}><BotDraftBar botId="b1" botName="Tín" draft={draft} /></RpcContext.Provider></QueryClientProvider>
  return { update, calls, ui }
}

test('gõ rồi gỡ khung trong 800 ms vẫn lưu đúng chữ mới nhất', async () => {
  const s = setup()
  const { unmount } = render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), ' thêm')
  expect(s.update).not.toHaveBeenCalled()
  unmount()
  await waitFor(() => expect(s.update).toHaveBeenCalledWith({ botId: 'b1', patch: { instructions: 'Gốc thêm' }, skillOverrides: undefined }))
})

test('bấm Áp dụng… ngay sau khi gõ: lưu trước, rồi hộp mới xem trước', async () => {
  const s = setup()
  render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), '!')
  await userEvent.click(screen.getByRole('button', { name: 'Áp dụng…' }))
  await waitFor(() => expect(s.calls.filter((c) => c === 'preview').length).toBeGreaterThan(0))
  expect(s.calls.indexOf('update')).toBeGreaterThanOrEqual(0)
  const firstUpdate = s.calls.indexOf('update')
  expect(firstUpdate).toBeLessThan(s.calls.lastIndexOf('preview'))
  expect(s.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { instructions: 'Gốc!' } }))
  await screen.findByRole('dialog')
})

test('gỡ bản cũ sau khi bản mới của cùng bot đã đăng ký thì flushDraft vẫn gọi bản mới', async () => {
  const s = setup()
  const first = render(s.ui)
  const second = render(s.ui)
  const box = within(second.container).getByLabelText('Chỉ dẫn cho Agent')
  await userEvent.type(box, '?')
  first.unmount()
  await flushDraft('b1')
  expect(s.update).toHaveBeenCalledWith(expect.objectContaining({ patch: { instructions: 'Gốc?' } }))
  second.unmount()
})

test('lưu lỗi thì giữ bản vá, hiện lỗi, không mở hộp Áp dụng; lần sau gửi lại cả chữ cũ', async () => {
  const s = setup()
  s.update.mockRejectedValueOnce(new Error('Mạng đứt'))
  render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), '!')
  await userEvent.click(screen.getByRole('button', { name: 'Áp dụng…' }))
  expect(await screen.findByText('Mạng đứt')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(s.update).toHaveBeenCalledTimes(1)
  await userEvent.type(screen.getByLabelText('Mô tả'), 'x')
  await userEvent.click(screen.getByRole('button', { name: 'Áp dụng…' }))
  await screen.findByRole('dialog')
  expect(s.update).toHaveBeenCalledTimes(2)
  expect(s.update).toHaveBeenLastCalledWith(expect.objectContaining({ patch: { instructions: 'Gốc!', description: 'x' } }))
})

test('flushDraft báo false khi lưu lỗi, true khi xong', async () => {
  const s = setup()
  s.update.mockRejectedValueOnce(new Error('Hỏng'))
  const { unmount } = render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), '!')
  expect(await flushDraft('b1')).toBe(false)
  expect(await flushDraft('b1')).toBe(true)
  expect(s.update).toHaveBeenLastCalledWith(expect.objectContaining({ patch: { instructions: 'Gốc!' } }))
  unmount()
})

test('lưu lỗi khi còn lần lưu mới hơn đang bay: không bao giờ gửi chữ cũ sau chữ mới', async () => {
  const s = setup()
  let fail1!: (e: Error) => void
  s.update.mockImplementationOnce(() => new Promise((_, rej) => { fail1 = rej }))
  const { unmount } = render(s.ui)
  const box = screen.getByLabelText('Chỉ dẫn cho Agent')
  await userEvent.type(box, 'a')
  const p1 = flushDraft('b1')
  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1))
  await userEvent.type(box, 'b')
  const p2 = flushDraft('b1')
  fail1(new Error('Mạng đứt'))
  await p1; await p2
  expect(s.update.mock.calls.map((c) => (c[0].patch as { instructions?: string }).instructions)).toEqual(['Gốca', 'Gốcab'])
  expect(await flushDraft('b1')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Áp dụng…' }))
  await screen.findByRole('dialog')
  expect(s.update).toHaveBeenCalledTimes(2)
  unmount()
})

test('lưu lỗi từ ô chọn không làm flush báo thất bại mãi', async () => {
  const s = setup()
  s.update.mockRejectedValueOnce(new Error('Hỏng'))
  const { unmount } = render(s.ui)
  expect(within(screen.getByLabelText('Chế độ duyệt')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Hỏi', 'Chỉ việc rủi ro', 'Tự động', 'Không hỏi'])
  await userEvent.selectOptions(screen.getByLabelText('Chế độ duyệt'), 'auto')
  expect(await screen.findByText('Hỏng')).toBeTruthy()
  expect(await flushDraft('b1')).toBe(true)
  unmount()
})

test('lưu lúc tháo khung lỗi: flushDraft sau đó gửi lại và báo false nếu vẫn lỗi, true khi xong', async () => {
  const s = setup()
  s.update.mockRejectedValueOnce(new Error('Hỏng')).mockRejectedValueOnce(new Error('Vẫn hỏng'))
  const { unmount } = render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), '!')
  unmount()
  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1))
  await new Promise((r) => setTimeout(r, 20))
  expect(await flushDraft('b1')).toBe(false)
  expect(await flushDraft('b1')).toBe(true)
  expect(s.update).toHaveBeenLastCalledWith(expect.objectContaining({ patch: { instructions: 'Gốc!' } }))
  expect(await flushDraft('b1')).toBe(true)
  expect(s.update).toHaveBeenCalledTimes(3)
})

test('mount lại trong lúc flush lúc tháo còn bay: bản vá cũ giao cho khung mới, không bao giờ gửi chữ cũ sau chữ mới', async () => {
  const s = setup()
  let failOld!: (e: Error) => void
  s.update.mockImplementationOnce(() => new Promise((_, rej) => { failOld = rej }))
  const a = render(s.ui)
  await userEvent.type(within(a.container).getByLabelText('Chỉ dẫn cho Agent'), '!')
  a.unmount()
  await waitFor(() => expect(s.update).toHaveBeenCalledTimes(1))
  const b = render(s.ui)
  const box = within(b.container).getByLabelText('Chỉ dẫn cho Agent')
  await userEvent.clear(box); await userEvent.type(box, 'Y')
  expect(await flushDraft('b1')).toBe(true)
  failOld(new Error('Mạng đứt'))
  await new Promise((r) => setTimeout(r, 30))
  b.unmount()
  await new Promise((r) => setTimeout(r, 30))
  const c = render(s.ui)
  expect(await flushDraft('b1')).toBe(true)
  const sent = s.update.mock.calls.map((x) => (x[0].patch as { instructions?: string }).instructions)
  expect(sent.lastIndexOf('Gốc!')).toBeLessThan(sent.indexOf('Y'))
  expect(sent.at(-1)).toBe('Y')
  c.unmount()
})

test('bản vá mồ côi chưa lưu được thì flushDraft báo false', async () => {
  const s = setup()
  s.update.mockRejectedValue(new Error('Hỏng'))
  const { unmount } = render(s.ui)
  await userEvent.type(screen.getByLabelText('Chỉ dẫn cho Agent'), '!')
  unmount()
  await new Promise((r) => setTimeout(r, 30))
  expect(await flushDraft('b1')).toBe(false)
  s.update.mockReset(); s.update.mockResolvedValue({ ...draft, spec })
  expect(await flushDraft('b1')).toBe(true)
})
