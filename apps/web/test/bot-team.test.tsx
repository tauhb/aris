import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import { RpcContext } from '../src/lib/rpc.ts'
import { BotTeamCard } from '../src/shell/BotTeamCard.tsx'
import { Sidebar } from '../src/shell/Sidebar.tsx'
import { fakeRpc } from './fake-rpc.ts'

const mount = (f: ReturnType<typeof fakeRpc>, ui: ReactNode) => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)
  return f
}
let nextId = 0
const item = (name: string, state: string, o = {}) => ({ id: `m${++nextId}`, botId: name, name, mascot: 'lam', state, summary: 'x', startedAt: new Date(), finishedAt: null, waitingKind: null, ...o }) as never
const card = { kind: 'bot-team' as const, fromRunId: 'r1', chainId: 'c1' }

test('đang làm: đếm số xong, cần duyệt có nút Mở, bấm hàng sang chat của bot', async () => {
  const go = vi.fn()
  mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() }), item('Mai', 'working'), item('Tín', 'needs_you')] } }), <BotTeamCard card={card} onOpenBot={go} />)
  expect(await screen.findByText('1/3 xong')).toBeTruthy()
  expect(screen.getByText(/Cần anh duyệt/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: /Mở chat của Tín/ }))
  expect(go).toHaveBeenCalledWith('Tín')
})

test('bot vừa bắt đầu chạy không bị ghi là vừa xong', async () => {
  mount(fakeRpc({ team: { chainId: 'c1', items: [item('Mai', 'working')] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
  expect(await screen.findByText('dưới 1 phút')).toBeTruthy()
  expect(screen.queryByText('vừa xong')).toBeNull()
})

test('lỗi 6: bot có thẻ chờ ở lượt kết quả: khối ghi Cần anh duyệt, không ghi nội dung việc đang làm', async () => {
  mount(fakeRpc({ team: { chainId: 'c1', items: [item('Tín', 'needs_you', { waitingKind: 'tool-approval', summary: 'Việc đang làm dở' })] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
  expect(await screen.findByText('Cần anh duyệt')).toBeTruthy()
  expect(screen.queryByText('Việc đang làm dở')).toBeNull()
})

test('xong hết thì thu lại một dòng và bấm mở luồng ngang', async () => {
  mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() }), item('Mai', 'done', { finishedAt: new Date() })] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
  const line = await screen.findByRole('button', { name: /Bin và Mai đã trả lời/ })
  expect(line.querySelector('b')?.textContent).toBe('Bin')
  // Câu chỉ có một lần trong chữ của dòng: chép trang hay đọc văn bản không thấy lặp.
  expect(line.textContent?.match(/đã trả lời/g)).toHaveLength(1)
  expect(screen.queryByText(/Đang phối hợp/)).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: /Xem luồng giao việc/ }))
  expect(await screen.findByRole('dialog', { name: /Luồng giao việc/ })).toBeTruthy()
})

test('xong hết nhưng có bot báo lỗi: dòng thu gọn nói báo lỗi', async () => {
  mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() }), item('Mai', 'failed', { finishedAt: new Date() })] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
  expect(await screen.findByRole('button', { name: /Bin đã trả lời, Mai báo lỗi/ })).toBeTruthy()
})

test('còn một việc chưa xong thì khối vẫn mở và tiếp tục hỏi lại', async () => {
  const f = mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() }), item('Mai', 'working')] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
  expect(await screen.findByText('1/2 xong')).toBeTruthy()
  expect(screen.getByText('Đang phối hợp')).toBeTruthy()
  expect(f.calls.filter((c) => c[0] === 'botMessages.team')[0]![1]).toEqual({ fromRunId: 'r1' })
})

const bot = (id: string, name: string, extra = {}) => ({ id, spaceId: 's1', name, mascot: 'tron' as const, modelUsable: true, description: '', instructions: '', modelProvider: 'c', modelId: 'm', thinking: null, engine: 'dsh' as const, agent: null, agentComputerId: null, agentModel: null, needsReview: null, pinned: false, unread: 0, notify: 'all' as const, waiting: null, assignedBy: null, lastRun: null, last: null, fleetEnabled: false, sectionId: null, parent: null, linked: false, costReport: 'near_limit' as const, approvalMode: 'ask' as const, canManage: true, ...extra })
const renderSidebar = (bots: ReturnType<typeof bot>[]) => render(<Sidebar spaces={[{ id: 's1', name: 'Cá nhân' }]} activeId={null} runningBotId={null} me={{ name: 'A' }} onCreate={() => {}} query="" onQuery={() => {}} bots={bots} />)

test('sidebar: bot đang làm việc được giao ghi rõ ai giao', () => {
  renderSidebar([bot('b2', 'Mai', { assignedBy: 'Aris', lastRun: { id: 'r', status: 'running' } })])
  expect(screen.getByText('Đang làm việc Aris giao')).toBeTruthy()
})

test('sidebar: thẻ chờ duyệt được ưu tiên hơn dòng đang làm việc được giao', () => {
  renderSidebar([bot('b2', 'Tín', { assignedBy: 'Aris', lastRun: { id: 'r', status: 'running' }, waiting: { runId: 'r', messageId: 'm', kind: 'tool-approval', tool: 'write_file' } })])
  expect(screen.queryByText('Đang làm việc Aris giao')).toBeNull()
})

test('sidebar: bot có thẻ chờ thì linh vật không ở trạng thái làm việc', () => {
  renderSidebar([bot('b2', 'Tín', { assignedBy: 'Aris', waiting: { runId: 'r', messageId: 'm', kind: 'tool-approval' } }), bot('b3', 'Mai', { assignedBy: 'Aris' })])
  const marks = document.querySelectorAll('.bot-row .mascot')
  expect(marks[0]!.classList.contains('is-working')).toBe(false)
  expect(marks[1]!.classList.contains('is-working')).toBe(true)
})

test('khối đã xong không gọi lại RPC khi gắn lại trong cùng cache', async () => {
  const f = fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() })] } })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><BotTeamCard card={card} onOpenBot={() => {}} /></RpcContext.Provider></QueryClientProvider>
  const r = render(ui)
  await screen.findByRole('button', { name: /Bin đã trả lời/ })
  r.unmount()
  render(ui)
  await screen.findByRole('button', { name: /Bin đã trả lời/ })
  expect(f.calls.filter((c) => c[0] === 'botMessages.team')).toHaveLength(1)
})

test('hai việc giao cùng một bot: không trùng key, đang làm và đã xong đều hiện đủ', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'working'), item('Bin', 'done', { finishedAt: new Date() })] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
    expect(await screen.findByText('1/2 xong')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /Mở chat của Bin/ })).toHaveLength(2)
    expect(err.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([])
  } finally { err.mockRestore() }
})

test('hai việc cùng bot đều xong, kể cả cùng báo lỗi: không trùng key', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    mount(fakeRpc({ team: { chainId: 'c1', items: [item('Bin', 'done', { finishedAt: new Date() }), item('Bin', 'done', { finishedAt: new Date() }), item('Mai', 'failed'), item('Mai', 'failed')] } }), <BotTeamCard card={card} onOpenBot={() => {}} />)
    expect(await screen.findByRole('button', { name: 'Xem luồng giao việc: Bin đã trả lời, Mai báo lỗi' })).toBeTruthy()
    expect(err.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([])
  } finally { err.mockRestore() }
})

test('hỏi lỗi thì thôi hỏi lại mỗi 5 giây; còn việc dở và hỏi được thì vẫn hỏi', async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const f = fakeRpc({ team: { chainId: 'c1', items: [item('Mai', 'working')] } })
  const failing = fakeRpc()
  ;(failing.rpc as any).botMessages.team = () => Promise.reject(new Error('mạng lỗi'))
  const ui = (rpc: typeof f.rpc) => <QueryClientProvider client={qc}><RpcContext.Provider value={rpc}><BotTeamCard card={card} onOpenBot={() => {}} /></RpcContext.Provider></QueryClientProvider>
  const { unmount } = render(ui(f.rpc))
  await screen.findByText('0/1 xong')
  const interval = () => { const q = qc.getQueryCache().find({ queryKey: ['bot-team', 'r1'] })!; return (q.options as unknown as { refetchInterval: (q: unknown) => unknown }).refetchInterval(q) }
  expect(interval()).toBe(5000)
  unmount(); qc.clear()
  render(ui(failing.rpc))
  await waitFor(() => expect(qc.getQueryCache().find({ queryKey: ['bot-team', 'r1'] })!.state.status).toBe('error'))
  expect(interval()).toBe(false)
})
