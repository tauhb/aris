import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { RunsTab } from '../src/workflows/RunsTab.tsx'
import { EDGE_IDLE, EDGE_WALKED, walkedEdges } from '../src/workflows/run-graph.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { vi.useRealTimers(); history.replaceState(null, '', '/') })

const T = 's_trigger1'
const B = 's_botaaaa1'
const A = 's_apprvaa1'
const L = 's_linkaaa1'
const S = 's_sendaaa1'
const graph = () => ({
  steps: [
    { id: T, kind: 'trigger.manual', name: 'Chạy tay', config: { fields: [] }, pos: { x: 0, y: 0 } },
    { id: B, kind: 'bot.task', name: 'Soạn thư', config: { botId: 'b2', instruction: 'Soạn', fields: [], timeoutMin: 60 }, pos: { x: 0, y: 140 } },
    { id: A, kind: 'wait.approval', name: 'Sếp duyệt', config: { approvers: ['u2'], proposal: 'ok', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, pos: { x: 0, y: 280 } },
    { id: L, kind: 'wait.link', name: 'Chờ khách bấm', config: { hours: 72 }, pos: { x: 0, y: 420 } },
    { id: S, kind: 'send.message', name: 'Gửi tin', config: { to: 'reply', text: 'Xong' }, pos: { x: 0, y: 560 } },
  ],
  edges: [{ from: T, port: 'next', to: B }, { from: B, port: 'done', to: A }, { from: A, port: 'approve', to: L }, { from: L, port: 'clicked', to: S }],
})
const wf = (over: Record<string, unknown> = {}) => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'on', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: graph(), draftRevision: 3, pins: {}, currentVersion: null, runAs: { id: 'u1', name: 'Minh Anh' }, createdBy: 'u1', canDelete: true,
  trigger: { webhookUrl: null, formUrl: null, routineId: null }, ...over,
})
const now = Date.now()
const iso = (ms: number) => new Date(now + ms).toISOString()
const stepRun = (stepId: string, seq: number, over: Record<string, unknown> = {}) => ({
  id: `sr-${stepId}-${seq}-${over.attempt ?? 1}`, stepId, seq, attempt: 1, status: 'succeeded', waitReason: null, dueAt: null, port: 'next', input: { ten: 'An' }, output: { ok: true },
  errorCode: null, error: null, botRunId: null, botThreadId: null, botId: null, startedAt: iso(-60_000), endedAt: iso(-58_000), ...over,
})
const summary = (id: string, over: Record<string, unknown> = {}) => ({
  id, mode: 'real', trigger: 'manual', status: 'succeeded', error: null, createdAt: iso(-120_000), endedAt: iso(-60_000), at: null, ...over,
})
const detail = (id: string, steps: unknown[], over: Record<string, unknown> = {}) => ({
  ...summary(id), graph: graph(), input: {}, steps, versionId: 'v1', linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: true, ...over,
})
const failedRun = () => detail('r1', [
  stepRun(T, 1),
  stepRun(B, 2, { status: 'failed', port: null, output: null, errorCode: 'BOT_TIMEOUT', error: 'Bot làm quá 60 phút', botThreadId: 't9', botId: 'b2', attempt: 2 }),
], { status: 'failed', error: 'Bot làm quá 60 phút', at: { stepId: B, name: 'Soạn thư', status: 'failed' } })

type Calls = Array<[string, any]>
function setup(opts: { runId?: string | null; runs?: Record<string, any>; workflow?: ReturnType<typeof wf>; list?: (i: any) => any; get?: (i: any) => any } = {}) {
  const f = fakeRpc({ spaceMembers: { s2: [{ userId: 'u2', name: 'Sếp Hùng', email: 'h@a.vn', role: 'member', bots: [] }] } as never })
  const calls: Calls = []
  const rec = <T,>(name: string, fn: (i: any) => T) => async (i: any) => { calls.push([name, i]); return fn(i) }
  f.rpc.workflows = {
    ...f.rpc.workflows,
    runs: {
      ...(f.rpc.workflows as any).runs,
      list: rec('runs.list', opts.list ?? (() => ({ items: [summary('r1')], nextBefore: null, nextBeforeId: null }))),
      get: rec('runs.get', opts.get ?? ((i) => detail(i.runId, [stepRun(T, 1), stepRun(B, 2)]))),
      retry: rec('runs.retry', () => ({ ok: true })),
      cancel: rec('runs.cancel', () => ({ ok: true })),
      skipWait: rec('runs.skipWait', () => ({ ok: true })),
      ...opts.runs,
    },
  } as never
  mountWith(f, <RunsTab workflow={(opts.workflow ?? wf()) as never} runId={opts.runId ?? null} />)
  return { f, calls }
}
const names = (calls: Calls, n: string) => calls.filter((c) => c[0] === n)

test('Danh sách: dòng có viên trạng thái, nguồn, thời lượng và bước đang chờ hoặc bước lỗi', async () => {
  setup({ list: () => ({ items: [
    summary('r1', { status: 'waiting', endedAt: null, at: { stepId: A, name: 'Sếp duyệt', status: 'waiting' } }),
    summary('r2', { status: 'failed', trigger: 'webhook', createdAt: iso(-3_600_000), endedAt: iso(-3_597_500), at: { stepId: B, name: 'Soạn thư', status: 'failed' } }),
    summary('r3', { mode: 'test', trigger: 'test_step' }),
  ], nextBefore: null, nextBeforeId: null }) })
  expect(await screen.findByText('Đang chờ: Sếp duyệt')).toBeTruthy()
  expect(screen.getByText('Lỗi ở: Soạn thư')).toBeTruthy()
  expect(screen.getByText('Webhook')).toBeTruthy()
  expect(screen.getByText('2,5 giây')).toBeTruthy()
  expect(screen.getByText('Chạy thử')).toBeTruthy()
  expect(screen.getAllByText(/\d{2}\/\d{2} \d{2}:\d{2} · /).length).toBe(3)
  const link = screen.getAllByRole('link', { name: /Đang chờ/ })[0] as HTMLAnchorElement
  expect(link.getAttribute('href')).toBe('/app/workflow/w1/runs/r1')
})

test('Danh sách: lọc gửi đúng status và mode; Xem thêm gửi cả before và beforeId', async () => {
  const { calls } = setup({ list: (i) => (i.before ? { items: [summary('r2')], nextBefore: null, nextBeforeId: null } : { items: [summary('r1')], nextBefore: '2026-12-01T00:00:00.000Z', nextBeforeId: 'r1' }) })
  await screen.findByRole('link', { name: /Xong/ })
  expect(names(calls, 'runs.list')[0]![1]).toEqual({ id: 'w1' })
  await userEvent.click(screen.getByRole('button', { name: 'Lỗi' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => JSON.stringify(c[1].status) === '["failed"]')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Đang chạy' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => JSON.stringify(c[1].status) === '["queued","running","waiting"]')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Xong' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => JSON.stringify(c[1].status) === '["succeeded"]')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Đã huỷ' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => JSON.stringify(c[1].status) === '["cancelled"]')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Thử' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => c[1].mode === 'test' && JSON.stringify(c[1].status) === '["cancelled"]')).toBe(true))
  await userEvent.click(screen.getByRole('button', { name: 'Tất cả trạng thái' }))
  await userEvent.click(screen.getByRole('button', { name: 'Tất cả loại' }))
  await waitFor(() => expect(names(calls, 'runs.list').at(-1)![1]).toEqual({ id: 'w1' }))
  await screen.findByRole('button', { name: 'Xem thêm' })
  await userEvent.click(screen.getByRole('button', { name: 'Xem thêm' }))
  await waitFor(() => expect(names(calls, 'runs.list').some((c) => c[1].before === '2026-12-01T00:00:00.000Z' && c[1].beforeId === 'r1')).toBe(true))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Xem thêm' })).toBeNull())
})

test('Chi tiết: hiện bước lỗi, lời lỗi, lần thử; mở bước thì thấy Đầu vào, Đầu ra, Lỗi', async () => {
  setup({ runId: 'r1', get: () => failedRun() })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(within(panel).getByText('Lần thử 2')).toBeTruthy()
  expect(screen.getAllByText('Bot làm quá 60 phút').length).toBeGreaterThan(0)
  const rows = within(panel).getAllByRole('button', { expanded: false })
  await userEvent.click(rows.find((b) => b.textContent?.includes('Soạn thư'))!)
  expect(within(panel).getByRole('heading', { name: 'Đầu vào' })).toBeTruthy()
  expect(within(panel).getByRole('heading', { name: 'Đầu ra' })).toBeTruthy()
  expect(within(panel).getByRole('heading', { name: 'Lỗi' })).toBeTruthy()
  expect(within(panel).getByText(/BOT_TIMEOUT/)).toBeTruthy()
})

test('Canvas: bước không đi bị làm mờ, bước lỗi có viền lỗi', async () => {
  setup({ runId: 'r1', get: () => failedRun() })
  await waitFor(() => expect(document.querySelector(`[data-step="${B}"]`)).toBeTruthy())
  const node = (id: string) => document.querySelector(`[data-step="${id}"]`)!.closest('.wf-node')!
  expect(node(B).classList.contains('err')).toBe(true)
  expect(node(A).classList.contains('dim')).toBe(true)
  expect(node(T).classList.contains('dim')).toBe(false)
})

test('Cạnh đã đi suy từ cổng đã ra của các bước, kiểu cạnh tô đậm và làm mờ', () => {
  const r = failedRun()
  const walked = walkedEdges(r.graph as never, r.steps as never)
  expect([...walked]).toEqual([`${T}:next`])
  expect(EDGE_WALKED).toEqual({ strokeWidth: 2.5, stroke: 'var(--accent)' })
  expect(EDGE_IDLE).toEqual({ opacity: 0.35 })
  // Bước nguồn ra cổng khác (hoặc đích chưa chạy) thì cạnh không đi.
  const ok = [stepRun(T, 1), stepRun(B, 2, { port: 'error' }), stepRun(A, 3)]
  expect([...walkedEdges(r.graph as never, ok as never)].sort()).toEqual([`${T}:next`])
  const both = [stepRun(T, 1), stepRun(B, 2, { port: 'done' }), stepRun(A, 3)]
  expect([...walkedEdges(r.graph as never, both as never)].sort()).toEqual([`${B}:done`, `${T}:next`])
})

test('Chạy lại từ bước lỗi: retryNeedsConfig hỏi rồi gửi useCurrentConfig', async () => {
  const { calls } = setup({ runId: 'r1', get: () => ({ ...failedRun(), retryNeedsConfig: true }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  const dlg = await screen.findByRole('dialog')
  expect(within(dlg).getByText('Bước này đã đổi trong bản đang chạy. Dùng cấu hình mới?')).toBeTruthy()
  expect(names(calls, 'runs.retry')).toHaveLength(0)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Dùng cấu hình mới' }))
  await waitFor(() => expect(names(calls, 'runs.retry')).toHaveLength(1))
  expect(names(calls, 'runs.retry')[0]![1]).toEqual({ runId: 'r1', useCurrentConfig: true })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Giữ cấu hình cũ' }))
  await waitFor(() => expect(names(calls, 'runs.retry')).toHaveLength(2))
  expect(names(calls, 'runs.retry')[1]![1]).toEqual({ runId: 'r1', useCurrentConfig: false })
})

test('NC25a: Dùng cấu hình mới có thao tác ghi chưa đồng ý (NEED_CONSENT) thì mở hộp đồng ý rồi chạy lại kèm chữ ký', async () => {
  const write = { stepId: B, stepName: 'Soạn thư', label: 'Gmail · a@x.vn', op: 'gui_thu', via: { kind: 'mine' }, key: 'k1', sig: 'sig-moi', args: 'to: moi@x.vn' }
  const need = Object.assign(new Error('Cấu hình mới có thao tác ghi chưa được đồng ý'), { code: 'BAD_REQUEST', data: { code: 'NEED_CONSENT', writes: [write] } })
  let n = 0
  const { calls } = setup({ runId: 'r1', get: () => ({ ...failedRun(), retryNeedsConfig: true }), runs: { retry: async (i: any) => { calls.push(['runs.retry', i]); if (n++ === 0) throw need; return { ok: true } } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Dùng cấu hình mới' }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  expect(within(dlg).getByText(/to: moi@x.vn/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(names(calls, 'runs.retry')).toHaveLength(2))
  expect(names(calls, 'runs.retry')[1]![1]).toEqual({ runId: 'r1', useCurrentConfig: true, consent: [{ key: 'k1', sig: 'sig-moi' }] })
})

test('Chạy lại không cần hỏi khi cấu hình không đổi; FORBIDDEN hiện lời rõ', async () => {
  const forbidden = Object.assign(new Error('Chỉ người chạy workflow mới dùng cấu hình mới'), { code: 'FORBIDDEN' })
  const { calls } = setup({ runId: 'r1', get: () => failedRun(), runs: { retry: async (i: any) => { calls.push(['runs.retry', i]); throw forbidden } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(names(calls, 'runs.retry')[0]![1]).toEqual({ runId: 'r1', useCurrentConfig: false }))
  expect((await screen.findByRole('alert')).textContent).toContain('Chỉ người chạy workflow mới dùng cấu hình mới')
})

test('Lỗi CONFLICT không kèm lời thì hiện câu mặc định', async () => {
  const { calls } = setup({ runId: 'r1', get: () => failedRun(), runs: { retry: async (i: any) => { calls.push(['runs.retry', i]); throw Object.assign(new Error(''), { code: 'CONFLICT' }) } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Lần chạy vừa đổi trạng thái')
})

test('Huỷ hỏi xác nhận rồi mới gọi cancel; chỉ hiện khi đang chạy hoặc chờ', async () => {
  const { calls } = setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1)], { status: 'running', endedAt: null }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Huỷ' }))
  const dlg = await screen.findByRole('dialog')
  expect(names(calls, 'runs.cancel')).toHaveLength(0)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Giữ lại' }))
  expect(names(calls, 'runs.cancel')).toHaveLength(0)
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Huỷ lần chạy' }))
  await waitFor(() => expect(names(calls, 'runs.cancel')[0]![1]).toEqual({ runId: 'r1' }))
})

test('Huỷ không hiện khi lần chạy đã xong', async () => {
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1)]) })
  await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(screen.queryByRole('button', { name: 'Huỷ' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Chạy lại từ bước lỗi' })).toBeNull()
})

const waitingRun = (mode: 'real' | 'test') => detail('r1', [stepRun(T, 1), stepRun(A, 2, { status: 'waiting', waitReason: 'approval', dueAt: iso(3_600_000), port: null, output: null, endedAt: null })], { status: 'waiting', mode, endedAt: null, at: { stepId: A, name: 'Sếp duyệt', status: 'waiting' } })

test('Bỏ qua chờ chỉ hiện ở lần chạy thử đang chờ và gọi skipWait', async () => {
  const { calls } = setup({ runId: 'r1', get: () => waitingRun('test') })
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ qua chờ' }))
  await waitFor(() => expect(names(calls, 'runs.skipWait')[0]![1]).toEqual({ runId: 'r1', stepRunId: `sr-${A}-2-1` }))
})

test('Bỏ qua chờ không hiện ở lần chạy thật', async () => {
  setup({ runId: 'r1', get: () => waitingRun('real') })
  await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(screen.queryByRole('button', { name: 'Bỏ qua chờ' })).toBeNull()
})

test('Bước chờ duyệt hiện người duyệt và hạn', async () => {
  setup({ runId: 'r1', get: () => waitingRun('real') })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(await within(panel).findByText(/Người duyệt: Sếp Hùng/)).toBeTruthy()
  expect(within(panel).getByText(/Hạn:/)).toBeTruthy()
})

test('Bước chờ link có Sao chép link, chép linkUrl', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1), stepRun(L, 2, { status: 'waiting', waitReason: 'link', port: null, output: null, endedAt: null })], { status: 'waiting', endedAt: null, linkUrl: 'https://aris.test/l/abc' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Sao chép link' }))
  expect(writeText).toHaveBeenCalledWith('https://aris.test/l/abc')
})

test('Bước bot có link Mở trong luồng sang /app/<botId> theo botId của API, dù người chạy là người khác', async () => {
  setup({ runId: 'r1', get: () => failedRun(), workflow: wf({ runAs: { id: 'u7', name: 'Lan' } }) })
  const link = (await screen.findByRole('link', { name: 'Mở trong luồng' })) as HTMLAnchorElement
  expect(link.getAttribute('href')).toBe('/app/b2')
})

test('Không có botThreadId (người xem không phải chủ luồng) thì không có link Mở trong luồng', async () => {
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1), stepRun(B, 2, { status: 'failed', botThreadId: null, botId: null })], { status: 'failed' }) })
  await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(screen.queryByRole('link', { name: 'Mở trong luồng' })).toBeNull()
})

test('canUseCurrentConfig false: không hỏi cấu hình mới, chạy lại giữ cấu hình cũ và báo vì sao', async () => {
  const { calls } = setup({ runId: 'r1', get: () => ({ ...failedRun(), retryNeedsConfig: true, canUseCurrentConfig: false }) })
  expect(await screen.findByText(/chỉ người chạy workflow mới dùng được cấu hình mới/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(names(calls, 'runs.retry')[0]![1]).toEqual({ runId: 'r1', useCurrentConfig: false }))
})

test('Bấm node trên canvas bằng chuột mở đúng bước (một lần) và node có nhãn trạng thái', async () => {
  setup({ runId: 'r1', get: () => failedRun() })
  const btn = await waitFor(() => { const b = document.querySelector(`[data-step="${B}"]`) as HTMLElement | null; expect(b).toBeTruthy(); return b! })
  expect(btn.getAttribute('aria-label')).toContain('Lỗi')
  expect(document.querySelector(`[data-step="${A}"]`)!.getAttribute('aria-label')).toContain('Không chạy')
  // xyflow đặt pointer-events:none cho node không bấm được: node phải nhận chuột. (d3-zoom không chạy được mousedown thật trong jsdom nên bấm bằng click.)
  expect((btn.closest('.react-flow__node') as HTMLElement).style.pointerEvents).not.toBe('none')
  fireEvent.click(btn)
  const panel = screen.getByRole('region', { name: 'Các bước của lần chạy' })
  expect(within(panel).getByRole('heading', { name: 'Đầu vào' })).toBeTruthy()
  expect(within(panel).getAllByRole('button', { expanded: true })).toHaveLength(1)
})

test('Các nút khoá tới khi dữ liệu mới về sau khi chạy lại', async () => {
  let hold = false
  let release: (v: unknown) => void = () => {}
  const { calls } = setup({ runId: 'r1', get: async (i: any) => { if (hold) await new Promise((res) => { release = res }); return { ...failedRun(), id: i.runId } } })
  const retryBtn = await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' })
  hold = true
  await userEvent.click(retryBtn)
  await waitFor(() => expect(names(calls, 'runs.retry')).toHaveLength(1))
  await waitFor(() => expect(names(calls, 'runs.get').length).toBeGreaterThan(1))
  expect((screen.getByRole('button', { name: 'Chạy lại từ bước lỗi' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { hold = false; release(null) })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Chạy lại từ bước lỗi' }) as HTMLButtonElement).disabled).toBe(false))
})

test('Lỗi mạng hay câu tiếng Anh mặc định của RPC không lọt ra: dùng câu tiếng Việt', async () => {
  let err: unknown = new TypeError('Failed to fetch')
  const { calls } = setup({ runId: 'r1', get: () => failedRun(), runs: { retry: async (i: any) => { calls.push(['runs.retry', i]); throw err } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Không chạy lại được.')
  err = Object.assign(new Error('Forbidden'), { code: 'FORBIDDEN' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy lại từ bước lỗi' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Bạn không có quyền'))
})

test('Chép link lỗi (không có clipboard) thì hiện ô chứa link', async () => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('no') } }, configurable: true })
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1), stepRun(L, 2, { status: 'waiting', waitReason: 'link', port: null, output: null, endedAt: null })], { status: 'waiting', endedAt: null, linkUrl: 'https://aris.test/l/abc' }) })
  await userEvent.click(await screen.findByRole('button', { name: 'Sao chép link' }))
  expect(((await screen.findByDisplayValue('https://aris.test/l/abc')) as HTMLInputElement).readOnly).toBe(true)
})

test('Lỗi tải danh sách có Thử lại; danh sách trống có lời riêng', async () => {
  let fail = true
  setup({ list: () => { if (fail) throw new TypeError('Failed to fetch'); return { items: [], nextBefore: null, nextBeforeId: null } } })
  expect((await screen.findByRole('alert')).textContent).toContain('Không tải được lịch sử chạy.')
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  expect(await screen.findByText('Workflow này chưa chạy lần nào.')).toBeTruthy()
})

test('Chi tiết: NOT_FOUND báo không tìm thấy; lỗi mạng báo không tải được và có Thử lại', async () => {
  setup({ runId: 'r1', get: () => { throw Object.assign(new Error('Không tìm thấy lần chạy'), { code: 'NOT_FOUND' }) } })
  expect((await screen.findByRole('alert')).textContent).toContain('Không tìm thấy lần chạy này.')
})

test('Chi tiết: lỗi mạng báo không tải được', async () => {
  setup({ runId: 'r1', get: () => { throw new TypeError('Failed to fetch') } })
  const a = await screen.findByRole('alert')
  expect(a.textContent).toContain('Không tải được lần chạy.')
  expect(within(a).getByRole('button', { name: 'Thử lại' })).toBeTruthy()
})

test('Chi tiết dùng đồ của lần chạy, không phải bản nháp hiện tại của workflow', async () => {
  const draft = graph(); draft.steps[1]!.name = 'Tên mới ở bản nháp'
  setup({ runId: 'r1', get: () => failedRun(), workflow: wf({ draft }) })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(within(panel).getByText('Soạn thư')).toBeTruthy()
  expect(screen.queryByText('Tên mới ở bản nháp')).toBeNull()
})

test('Danh sách còn lần chưa xong tự tải lại sau 5 giây; xong hết thì dừng', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let open = true
  const { calls } = setup({ list: () => ({ items: [summary('r1', { status: open ? 'running' : 'succeeded', endedAt: null })], nextBefore: null, nextBeforeId: null }) })
  await screen.findByRole('link', { name: /Đang chạy/ })
  const n1 = names(calls, 'runs.list').length
  await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
  const n2 = names(calls, 'runs.list').length
  expect(n2).toBeGreaterThan(n1)
  open = false
  await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
  const n3 = names(calls, 'runs.list').length
  await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
  expect(names(calls, 'runs.list').length).toBe(n3)
})

test('Huỷ hiện cả khi lần chạy đang xếp hàng', async () => {
  setup({ runId: 'r1', get: () => detail('r1', [], { status: 'queued', endedAt: null }) })
  expect(await screen.findByRole('button', { name: 'Huỷ' })).toBeTruthy()
})

test('Lần chạy chưa kết thúc tự tải lại sau 5 giây, lần chạy xong thì không', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { calls } = setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1)], { status: 'running', endedAt: null }) })
  await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  const before = names(calls, 'runs.get').length
  await act(async () => { await vi.advanceTimersByTimeAsync(5_200) })
  expect(names(calls, 'runs.get').length).toBeGreaterThan(before)
})

test('Lần chạy đã xong không tự tải lại', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const { calls } = setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1)]) })
  await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  const before = names(calls, 'runs.get').length
  await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
  expect(names(calls, 'runs.get').length).toBe(before)
})

test('Dữ liệu lớn của bước được rút gọn', async () => {
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(T, 1, { output: { text: 'x'.repeat(60_000) } })]) })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  await userEvent.click(within(panel).getAllByRole('button', { expanded: false })[0]!)
  expect(within(panel).getByText(/Đã rút gọn/)).toBeTruthy()
})

test('Lỗi một bước chỉ hiện một lần: lúc đóng ở dòng bước, lúc mở ở mục Lỗi (đứng đầu phần mở); lỗi cả lần chạy trùng thì không lặp', async () => {
  setup({ runId: 'r1', get: () => failedRun() })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  expect(screen.getAllByText(/Bot làm quá 60 phút/)).toHaveLength(1)
  await userEvent.click(within(panel).getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Soạn thư'))!)
  expect(screen.getAllByText(/Bot làm quá 60 phút/)).toHaveLength(1)
  const heads = [...panel.querySelectorAll('.wf-rs-body h3')].map((h) => h.textContent)
  expect(heads).toEqual(['Lỗi', 'Đầu vào', 'Đầu ra'])
})

test('Lỗi của cả lần chạy khác lỗi của bước thì vẫn hiện', async () => {
  setup({ runId: 'r1', get: () => ({ ...failedRun(), error: 'Lần chạy dừng vì bước lỗi' }) })
  expect(await screen.findByText('Lần chạy dừng vì bước lỗi')).toBeTruthy()
})

test('Bước ghi bảng: Đầu vào hiện tên bảng và tên cột thay mã; không đọc được bảng thì giữ mã', async () => {
  const W = 's_writeaa1'
  const g = { ...graph(), steps: [...graph().steps, { id: W, kind: 'table.write', name: 'Ghi vào bảng', config: { tableId: 't1', mode: 'add', values: { c1: 'x' } }, pos: { x: 0, y: 700 } }], edges: graph().edges }
  const run = (tid: string) => detail('r1', [stepRun(W, 1, { input: { tableId: tid, mode: 'add', values: { c1: 'Khách A', c9: 'z' }, match: { columnId: 'c1', value: 'A' } }, output: { rowId: 'row1' } })], { graph: g })
  const open = async () => {
    const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
    await userEvent.click(within(panel).getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Ghi vào bảng'))!)
    return panel
  }
  const f = fakeRpc({ dataTables: [{ id: 't1', spaceId: 's2', name: 'Đơn hàng', columns: [{ id: 'c1', name: 'Tên khách', type: 'text' }] }] as never })
  f.rpc.workflows = { ...f.rpc.workflows, runs: { ...(f.rpc.workflows as any).runs, get: async () => run('t1') } } as never
  mountWith(f, <RunsTab workflow={wf() as never} runId="r1" />)
  const panel = await open()
  const pre = await waitFor(() => { const p = panel.querySelector('.wf-rs-body pre')!; expect(p.textContent).toContain('Đơn hàng'); return p })
  expect(pre.textContent).toContain('Tên khách')
  expect(pre.textContent).not.toContain('"c1"')
  // cột không còn trong bảng: giữ mã
  expect(pre.textContent).toContain('c9')
})

test('Bước ghi bảng: bảng không đọc được thì Đầu vào giữ nguyên mã', async () => {
  const W = 's_writeaa1'
  const g = { ...graph(), steps: [...graph().steps, { id: W, kind: 'table.write', name: 'Ghi vào bảng', config: { tableId: 't9', mode: 'add', values: {} }, pos: { x: 0, y: 700 } }] }
  setup({ runId: 'r1', get: () => detail('r1', [stepRun(W, 1, { input: { tableId: 't9', mode: 'add', values: { c1: 'x' } } })], { graph: g }) })
  const panel = await screen.findByRole('region', { name: 'Các bước của lần chạy' })
  await userEvent.click(within(panel).getAllByRole('button', { expanded: false }).find((b) => b.textContent?.includes('Ghi vào bảng'))!)
  const pre = panel.querySelector('.wf-rs-body pre')!
  await new Promise((r) => setTimeout(r, 50))
  expect(pre.textContent).toContain('"tableId": "t9"')
  expect(pre.textContent).toContain('"c1"')
})

test('R59: lần chạy từ tin kênh bị giấu nội dung (restricted) thì báo "Chỉ người trực kênh xem được nội dung"', async () => {
  setup({ runId: 'r1', get: (i) => ({ ...detail(i.runId, []), restricted: true }) })
  expect(await screen.findByText(/Chỉ người trực kênh xem được nội dung/)).toBeTruthy()
  expect(screen.queryByText('Chưa có bước nào chạy.')).toBeNull()
})

test('m3: lần chạy restricted: mở bước không hiện lỗi, đầu vào, đầu ra mà chỉ có câu giấu nội dung', async () => {
  setup({ runId: 'r1', get: (i) => ({ ...detail(i.runId, [stepRun(T, 1), stepRun(B, 2, { status: 'failed', errorCode: null, error: null, input: null, output: null })]), restricted: true }) })
  await userEvent.click((await screen.findAllByRole('button', { name: /Soạn thư/ })).find((b) => b.classList.contains('wf-rs-head'))!)
  expect(await screen.findByText(/Nội dung bước này .* chỉ người trực kênh xem được/)).toBeTruthy()
  expect(screen.queryByText('Đầu ra')).toBeNull()
  expect(screen.queryByText('Không có lỗi.')).toBeNull()
})
