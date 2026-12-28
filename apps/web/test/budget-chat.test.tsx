import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyThread, threadReducer } from '../src/chat/reducer.ts'
import { RpcContext } from '../src/lib/rpc.ts'
import { BotActivity } from '../src/shell/BotActivity.tsx'
import { BotModels } from '../src/shell/BotModels.tsx'
import { BudgetStopCard, ModelOutageCard, canRaiseBudget } from '../src/shell/BudgetStopCard.tsx'
import { RunCostLine } from '../src/shell/RunCostLine.tsx'
import { Transcript } from '../src/shell/Transcript.tsx'
import { fakeRpc } from './fake-rpc.ts'

afterEach(cleanup)
const vnd = { currency: 'VND' as const, vndPerUsd: 25_500 }
const card = { kind: 'budget_stop' as const, scope: 'department', scopeId: 'd1', name: 'Phòng Kinh doanh', spentUsd: 196.549, limitUsd: 5_000_000 / 25_500, resetsAt: '2026-12-01' }

describe('thẻ Đã chạm trần', () => {
  it('admin: có Nâng trần và Xem Usage, số theo đơn vị công ty', () => {
    render(<BudgetStopCard card={card} canRaise money={vnd} />)
    expect(screen.getByText('Đã chạm trần chi tiêu của phòng Kinh doanh')).toBeTruthy()
    expect(screen.getByText(/5\.012\.000 đ trên trần 5\.000\.000 đ/)).toBeTruthy()
    expect(screen.getByText(/Mở lại ngày 1\/12/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Nâng trần' }).getAttribute('href')).toBe('/admin/budget?scope=department&id=d1')
  })
  it('không có quyền: không có Nâng trần, có câu nhờ admin', () => {
    render(<BudgetStopCard card={{ ...card, scope: 'user', name: 'Hoàng Bá Tầu' }} canRaise={false} money={vnd} />)
    expect(screen.getByText('Đã chạm trần chi tiêu của anh')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Nâng trần' })).toBeNull()
    expect(screen.getByText(/nhờ admin công ty nâng trần/)).toBeTruthy()
  })
  it('figures: false: không số, không tháng', () => {
    const { container } = render(<BudgetStopCard card={{ ...card, scope: 'org', name: '', spentUsd: 0, limitUsd: 0, resetsAt: '', figures: false }} canRaise money={vnd} />)
    expect(screen.getByText('Đã chạm trần chi tiêu của công ty')).toBeTruthy()
    expect(container.textContent).not.toMatch(/\d/)
  })
  it('thẻ trong Transcript, ẩn dòng lỗi chung của lượt đó', () => {
    const msg = { id: 'm1', seq: 1, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
    render(<Transcript botName="Aris" botMascot="aris" money={vnd} canRaiseBudget={() => true} state={{ ...emptyThread, loaded: true, messages: [msg], error: 'Bot gặp lỗi: Chạm trần', errorRunId: 'r1' }} />)
    expect(screen.getByText('Đã chạm trần chi tiêu của phòng Kinh doanh')).toBeTruthy()
    expect(screen.queryByText('Bot gặp lỗi: Chạm trần')).toBeNull()
    expect(screen.getByRole('link', { name: 'Nâng trần' })).toBeTruthy()
  })
  it('dòng chi phí hiện dưới tin bot cuối của lượt', () => {
    const b = (id: string, seq: number) => ({ id, seq, role: 'bot' as const, runId: 'r1', blocks: [{ type: 'text' as const, text: `tin ${id}` }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null })
    const costs = new Map([['r1', { usd: 0.1341, tokens: 18_400, estimated: false, unpriced: false, share: 0.82, show: true }]])
    render(<Transcript botName="Aris" botMascot="aris" money={vnd} runCosts={costs} state={{ ...emptyThread, loaded: true, messages: [b('a', 1), b('b', 2)] }} />)
    expect(screen.getAllByText('3.420 đ · 18.400 token · tháng này 82% trần')).toHaveLength(1)
  })
})

describe('ai được Nâng trần', () => {
  it.each([
    [{ role: 'owner' }, 'department', true], [{ role: 'admin' }, 'user', true],
    [{ role: 'member', meId: 'u1', botOwnerId: 'u1' }, 'bot', true],
    [{ role: 'member', meId: 'u1', botOwnerId: 'u1' }, 'department', false],
    [{ role: 'member', meId: 'u1', botOwnerId: 'u1' }, 'org', false],
    [{ role: 'member', meId: 'u1', botOwnerId: 'u2' }, 'bot', false],
    [{ role: 'member', meId: 'u1' }, 'bot', false],
    [{ role: 'member', meId: 'u1', botOwnerId: 'u1', botId: 'b9' }, 'bot', false],
  ])('%j trần %s -> %s', (v, scope, want) => { expect(canRaiseBudget({ botId: 'b1', ...v }, { scope, scopeId: 'b1' })).toBe(want) })
})

describe('Nâng trần theo người bấm', () => {
  const bot = { ...card, scope: 'bot', scopeId: 'b1', name: 'Bot Aris' }
  it('chủ bot (không admin): mở cài đặt bot, không đi Quản trị', async () => {
    const onRaise = vi.fn(); const before = location.pathname
    render(<BudgetStopCard card={bot} canRaise money={vnd} onRaise={onRaise} />)
    expect(screen.queryByRole('link', { name: 'Nâng trần' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Nâng trần' }))
    expect(onRaise).toHaveBeenCalledOnce()
    expect(location.pathname).toBe(before)
  })
  it('admin: vẫn là liên kết Quản trị, bấm thì điều hướng', async () => {
    render(<BudgetStopCard card={bot} canRaise money={vnd} />)
    const a = screen.getByRole('link', { name: 'Nâng trần' })
    expect(a.getAttribute('href')).toBe('/admin/budget?scope=bot&id=b1')
    await userEvent.click(a)
    expect(location.pathname).toBe('/admin/budget'); history.replaceState(null, '', '/')
  })
  it('Transcript: onRaiseBudget trả hàm thì nút gọi hàm đó', async () => {
    const open = vi.fn()
    const msg = { id: 'm1', seq: 1, role: 'system' as const, runId: 'r1', blocks: [{ type: 'card' as const, card: bot }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null }
    render(<Transcript botName="Aris" botMascot="aris" money={vnd} canRaiseBudget={() => true} onRaiseBudget={() => open} state={{ ...emptyThread, loaded: true, messages: [msg] }} />)
    await userEvent.click(screen.getByRole('button', { name: 'Nâng trần' }))
    expect(open).toHaveBeenCalledOnce()
  })
})

describe('dòng chi phí', () => {
  it('hiện khi show; ẩn khi không', () => {
    const { rerender, container } = render(<RunCostLine cost={{ usd: 0.1341, tokens: 18_400, estimated: false, unpriced: false, share: 0.82, show: true }} money={vnd} />)
    expect(screen.getByText('3.420 đ · 18.400 token · tháng này 82% trần')).toBeTruthy()
    rerender(<RunCostLine cost={{ usd: 0.1341, tokens: 18_400, estimated: false, unpriced: false, share: 0.5, show: false }} money={vnd} />)
    expect(container.textContent).toBe('')
  })
})

const wrap = (f: ReturnType<typeof fakeRpc>, ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RpcContext.Provider value={f.rpc}>{ui}</RpcContext.Provider></QueryClientProvider>)

describe('Hoạt động và cài đặt bot', () => {
  it('lượt dừng vì chạm trần có nhãn riêng', async () => {
    const row = { runId: 'r', status: 'failed', source: 'user', routineId: null, title: 'Báo cáo', toolCount: 0, hadToolError: false, skipped: false, error: 'Chạm trần chi tiêu', endReason: 'budget_exceeded', waiting: null, createdAt: new Date(), startedAt: null, endedAt: null, durationMs: null, messageId: 'm1', messageSeq: 1 }
    wrap(fakeRpc({ activity: [row] }), <BotActivity bot={{ id: 'b1', name: 'Aris', mascot: 'aris' }} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Xem tất cả' }))
    expect(await screen.findByText('Dừng vì chạm trần')).toBeTruthy()
  })
  it('Báo chi phí lượt gọi bots.update; ô trần của bot gọi bots.setBudget theo đơn vị công ty', async () => {
    const f = fakeRpc({ usageMonth: { month: '2026-11', spentUsd: 1, resetsAt: '2026-12-01', money: vnd, limits: [{ scope: 'bot', scopeId: 'b1', name: 'Bot Aris', spentUsd: 1, limitUsd: 5_000_000 / 25_500, share: 0.5 }] } })
    wrap(f, <BotModels bot={{ id: 'b1', spaceId: 's1', costReport: 'near_limit', ownerId: 'u1' }} readOnly={false} />)
    await userEvent.selectOptions(await screen.findByLabelText('Báo chi phí lượt'), 'always')
    expect(f.calls).toContainEqual(['bots.update', { id: 'b1', patch: { costReport: 'always' } }])
    const cap = await screen.findByLabelText('Trần của bot mỗi tháng')
    await waitFor(() => expect((cap as HTMLInputElement).value).toBe('5.000.000'))
    await userEvent.clear(cap); await userEvent.type(cap, '2.000.000'); await userEvent.tab()
    await waitFor(() => expect(f.calls).toContainEqual(['bots.setBudget', { id: 'b1', amount: 2_000_000 }]))
  })
  it('người không phải chủ bot (admin) không có ô trần của bot', async () => {
    wrap(fakeRpc(), <BotModels bot={{ id: 'b1', spaceId: 's1', costReport: 'near_limit', ownerId: 'u-khac' }} readOnly={false} />)
    await screen.findByLabelText('Báo chi phí lượt')
    expect(screen.queryByLabelText('Trần của bot mỗi tháng')).toBeNull()
  })
})

describe('thẻ chờ ngân sách', () => {
  const wait = { ...card, state: 'waiting' as const, needUsd: 2, expiresAt: '2026-12-31T03:00:00Z' }
  const view = (c: object, p: object = {}, data: object = {}) => {
    const f = fakeRpc(data)
    const r = render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><BudgetStopCard card={c as never} canRaise money={vnd} runId="r1" {...p} /></RpcContext.Provider></QueryClientProvider>)
    return { ...r, calls: () => f.calls.filter(([n]) => n === 'runs.cancelParked') }
  }
  it('đang chờ: trần, còn lại, cần khoảng, hạn huỷ; hai nút theo quyền', () => {
    const { container } = view({ ...wait, spentUsd: 9, limitUsd: 10 })
    expect(screen.getByText('Đang chờ ngân sách')).toBeTruthy()
    expect(container.textContent).toMatch(/của phòng Kinh doanh/)
    expect(container.textContent).toMatch(/còn 25\.500 đ/)
    expect(container.textContent).toMatch(/cần khoảng 51\.000 đ/)
    expect(container.textContent).toMatch(/tự huỷ ngày 31\/12/)
    expect(container.textContent).toMatch(/chạy tiếp trong khoảng một phút/)
    expect(screen.getByRole('link', { name: 'Nâng trần' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Huỷ việc' })).toBeTruthy()
  })
  it('không quyền nâng trần: chỉ còn Huỷ việc', () => {
    view(wait, { canRaise: false })
    expect(screen.queryByRole('link', { name: 'Nâng trần' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Huỷ việc' })).toBeTruthy()
  })
  it('Huỷ việc hỏi lại một bước rồi mới gọi', async () => {
    const u = userEvent.setup()
    const { calls } = view(wait)
    await u.click(screen.getByRole('button', { name: 'Huỷ việc' }))
    expect(calls()).toEqual([])
    expect(screen.getByText('Huỷ hẳn việc này? Không hoàn tác được.')).toBeTruthy()
    await u.click(screen.getByRole('button', { name: 'Huỷ hẳn' }))
    await waitFor(() => expect(calls()).toEqual([['runs.cancelParked', { runId: 'r1' }]]))
  })
  it('409: báo đã được xử lý', async () => {
    const u = userEvent.setup()
    view(wait, {}, { cancelParkedError: 'Việc này đã được xử lý' })
    await u.click(screen.getByRole('button', { name: 'Huỷ việc' }))
    await u.click(screen.getByRole('button', { name: 'Huỷ hẳn' }))
    expect(await screen.findByText('Việc này đã được xử lý')).toBeTruthy()
  })
  it.each([
    ['resumed', 'Đã có ngân sách, bot chạy tiếp'],
    ['cancelled', 'Đã huỷ việc đang chờ ngân sách (An)'],
    ['expired', 'Đã huỷ vì chờ ngân sách quá 7 ngày'],
  ])('%s: một dòng, không nút', (state, text) => {
    view({ ...wait, state, decidedBy: 'u2' }, { nameOf: () => 'An' })
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('dòng trạng thái AI gián đoạn', () => {
  const outage = { kind: 'model_outage' as const, state: 'waiting' as const, botId: 'b1', retryAt: new Date(2026, 11, 27, 14, 5).toISOString() }
  const view = (c: object) => {
    const f = fakeRpc()
    render(<QueryClientProvider client={new QueryClient()}><RpcContext.Provider value={f.rpc}><ModelOutageCard card={c as never} runId="r1" nameOf={() => 'An'} /></RpcContext.Provider></QueryClientProvider>)
    return f
  }
  it('đang chờ: giờ thử lại; Thử lại ngay gọi ngay, Dừng hỏi lại một bước', async () => {
    const u = userEvent.setup()
    const f = view(outage)
    expect(screen.getByText('AI đang gián đoạn, sẽ tự thử lại lúc 14:05')).toBeTruthy()
    expect(screen.queryByText(/đổi model chính/)).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Dừng' }))
    expect(f.calls.filter(([n]) => n === 'runs.cancelParked')).toEqual([])
    await u.click(screen.getByRole('button', { name: 'Dừng hẳn' }))
    await waitFor(() => expect(f.calls).toContainEqual(['runs.cancelParked', { runId: 'r1' }]))
  })
  it('bấm Thử lại ngay được rồi thì ẩn nút, báo đang thử', async () => {
    const u = userEvent.setup()
    const f = view(outage)
    await u.click(screen.getByRole('button', { name: 'Thử lại ngay' }))
    await waitFor(() => expect(f.calls).toContainEqual(['runs.retryParked', { runId: 'r1' }]))
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull())
    expect(screen.getByText('Đang thử lại…')).toBeTruthy()
  })
  it('lượt đã chạy công cụ: báo trước chuyện đổi model', () => {
    view({ ...outage, toolsRan: true })
    expect(screen.getByText('Nếu đổi model chính lúc này, bạn sẽ phải gửi lại yêu cầu.')).toBeTruthy()
  })
  it.each([
    ['retrying', 'Đang thử lại…'],
    ['failed', 'Thử lại sau khi AI gián đoạn không thành công'],
    ['moved', 'AI đã gián đoạn, việc này chuyển sang chờ việc khác'],
    ['resumed', 'Đã thử lại sau khi AI gián đoạn'],
    ['cancelled', 'Đã dừng việc đang chờ AI (An)'],
    ['expired', 'AI gián đoạn quá 24 giờ nên việc này đã dừng'],
  ])('%s: một dòng, không nút', (state, text) => {
    view({ ...outage, state, decidedBy: 'u2' })
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('đỗ thì thôi "đang làm"; chạy lại thì hiện lại', () => {
    const msg = { id: 'm1', seq: 1, role: 'system' as const, blocks: [{ type: 'card' as const, card: outage }], runId: 'r1', createdAt: new Date().toISOString(), replyToId: null, reactions: [], authorId: null, via: null }
    let s = threadReducer({ ...emptyThread, loaded: true }, { type: 'event', seq: 1, event: { type: 'run.started', runId: 'r1', botId: 'b1' } } as never)
    s = threadReducer(s, { type: 'event', seq: 2, event: { type: 'thread.message.created', message: msg } } as never)
    expect(s.activeRunId).toBeNull()
    s = threadReducer(s, { type: 'event', seq: 3, event: { type: 'run.started', runId: 'r1', botId: 'b1' } } as never)
    expect(s.activeRunId).toBe('r1')
  })
})
