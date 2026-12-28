import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import Editor from '../src/workflows/Editor.tsx'
import { RpcContext } from '../src/lib/rpc.ts'
import { fakeRpc } from './fake-rpc.ts'
import { AuthContext, httpAuth } from '../src/lib/auth.ts'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { history.replaceState(null, '', '/'); try { sessionStorage.clear() } catch {} })

const T = 's_trigger1'
const B = 's_botaaaa1'
const S = 's_sendaaa1'
const D = 's_delayaa1'
const trig = (config: unknown = { fields: [] }, kind = 'trigger.manual') => ({ id: T, kind, name: 'Chạy tay', config, pos: { x: 0, y: 0 } })
const bot = (instruction = 'Soạn thư') => ({ id: B, kind: 'bot.task', name: 'Bot Lan', config: { botId: 'b2', instruction, fields: [], timeoutMin: 60 }, pos: { x: 0, y: 140 } })
const send = { id: S, kind: 'send.message', name: 'Gửi tin', config: { to: 'reply', text: 'Xong rồi' }, pos: { x: 0, y: 280 } }
const delay = { id: D, kind: 'wait.delay', name: 'Đợi', config: { mode: 'for', minutes: 5 }, pos: { x: 0, y: 140 } }
const withSend = () => ({ steps: [trig(), send], edges: [{ from: T, port: 'next', to: S }] })
const base = () => ({ steps: [trig(), bot()], edges: [{ from: T, port: 'next', to: B }] })
const wf = (over: Record<string, unknown> = {}) => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: base(), draftRevision: 3, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true,
  trigger: { webhookUrl: null, formUrl: null, routineId: null }, ...over,
})
const now = new Date().toISOString()
const stepRun = (stepId: string, over: Record<string, unknown> = {}) => ({
  id: `sr-${stepId}`, stepId, seq: 1, attempt: 1, status: 'succeeded', waitReason: null, dueAt: null, port: 'done', input: { ten: 'An' }, output: { ok: true, id: 'm1' },
  errorCode: null, error: null, botRunId: null, botThreadId: null, startedAt: now, endedAt: now, ...over,
})
const detail = (id: string, steps: unknown[], over: Record<string, unknown> = {}) => ({
  id, mode: 'test', trigger: 'test_step', status: 'succeeded', error: null, createdAt: now, endedAt: now, at: null,
  graph: { steps: [], edges: [] }, input: {}, steps, versionId: null, linkUrl: null, retryNeedsConfig: false, ...over,
})
const summary = (id: string) => ({ id, mode: 'test', trigger: 'test_step', status: 'succeeded', error: null, createdAt: now, endedAt: now, at: null })

type Calls = Array<[string, any]>
function setup(over: Record<string, any> = {}, w = wf(), runsOver: Record<string, any> = {}) {
  const f = fakeRpc()
  const calls: Calls = []
  const rec = <T,>(name: string, fn: (i: any) => T) => async (i: any) => { calls.push([name, i]); return fn(i) }
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: rec('get', () => w),
    saveDraft: rec('saveDraft', (i) => ({ revision: i.revision + 1 })),
    savePins: rec('savePins', () => ({ ok: true })),
    publish: rec('publish', () => ({ versionId: 'v1', version: 4, webhookKey: null })),
    versions: {
      list: rec('versions.list', () => [{ id: 'v1', version: 2, note: 'bản đầu', publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }]),
      get: rec('versions.get', () => ({ id: 'v1', version: 2, note: 'bản đầu', publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: { steps: [trig(), { ...send, name: 'Gửi tin cũ' }], edges: [{ from: T, port: 'next', to: S }] } })),
      restoreToDraft: rec('versions.restoreToDraft', (i) => ({ revision: i.revision + 1 })),
    },
    runs: {
      ...(f.rpc.workflows as any).runs,
      test: rec('runs.test', () => ({ runId: 'r9' })),
      testStep: rec('runs.testStep', () => ({ runId: 'rs1' })),
      list: rec('runs.list', () => ({ items: [summary('r1')], nextBefore: null, nextBeforeId: null })),
      get: rec('runs.get', (i) => detail(i.runId, [stepRun(S), stepRun(B, { output: { text: 'thư' } })])),
      skipWait: rec('runs.skipWait', () => ({ ok: true })),
      ...runsOver,
    },
    ...over,
  } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const auth = { ...httpAuth, session: async () => ({ user: { id: 'u1', name: 'Lan', email: 'l@x' } }) }
  const tree = (wk: unknown) => <QueryClientProvider client={qc}><AuthContext.Provider value={auth}><RpcContext.Provider value={f.rpc}><Editor workflow={wk as never} /></RpcContext.Provider></AuthContext.Provider></QueryClientProvider>
  const r = render(tree(w))
  return { f, calls, qc, again: (wk: unknown) => r.rerender(tree(wk)) }
}
const names = (calls: Calls, n: string) => calls.filter((c) => c[0] === n)
const openStep = async (id: string) => {
  await waitFor(() => expect(document.querySelector(`[data-step="${id}"]`)).toBeTruthy())
  fireEvent.click(document.querySelector(`[data-step="${id}"]`)!)
}
const openTab = async () => { await userEvent.click(await screen.findByRole('tab', { name: 'Dữ liệu thử' })) }

test('Dữ liệu thử: hiện đầu vào và đầu ra lần thử gần nhất; Ghim gọi savePins (gộp với ghim mới nhất của người khác) và Bỏ ghim bỏ đúng khoá của bước', async () => {
  let server: Record<string, unknown> = { s_otherxx1: { x: 1 } }
  const { calls } = setup({ get: async () => { calls.push(['get', {}]); return wf({ draft: withSend(), pins: server }) }, savePins: async (i: { pins: Record<string, unknown> }) => { calls.push(['savePins', i]); server = i.pins; return { ok: true } } }, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  expect(await screen.findByText(/"id": "m1"/)).toBeTruthy()
  expect(screen.getByText(/"ten": "An"/)).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  await waitFor(() => expect(names(calls, 'savePins')).toHaveLength(1))
  expect(names(calls, 'savePins')[0]![1]).toEqual({ id: 'w1', pins: { s_otherxx1: { x: 1 }, [S]: { ok: true, id: 'm1' } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ ghim' }))
  await waitFor(() => expect(names(calls, 'savePins')).toHaveLength(2))
  expect(names(calls, 'savePins')[1]![1]).toEqual({ id: 'w1', pins: { s_otherxx1: { x: 1 } } })
})

test('Dữ liệu thử: chuyển chế độ Trường; ô sửa JSON ghim báo JSON sai và quá 64 KB, JSON đúng thì ghim', async () => {
  const { calls } = setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  await screen.findByText(/"id": "m1"/)
  await userEvent.click(screen.getByRole('button', { name: 'Trường' }))
  expect(screen.getByText('ok')).toBeTruthy()
  expect(screen.getByText('m1')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'JSON' }))
  const box = screen.getByRole('textbox', { name: 'JSON ghim' })
  fireEvent.change(box, { target: { value: '{ sai' } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/JSON không hợp lệ/)
  fireEvent.change(box, { target: { value: JSON.stringify({ a: 'x'.repeat(65 * 1024) }) } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/64 KB/)
  expect(names(calls, 'savePins')).toHaveLength(0)
  fireEvent.change(box, { target: { value: '{"a":1}' } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  await waitFor(() => expect(names(calls, 'savePins')[0]?.[1]).toEqual({ id: 'w1', pins: { [S]: { a: 1 } } }))
})

test('Dữ liệu thử: đầu ra lớn chỉ hiện một phần, kèm lời báo', async () => {
  setup({}, wf({ draft: withSend() }), { get: async (i: { runId: string }) => detail(i.runId, [stepRun(S, { output: { text: 'y'.repeat(200_000) } })]) })
  await openStep(S)
  await openTab()
  expect(await screen.findByText(/Đã rút gọn/)).toBeTruthy()
  expect(document.body.textContent!.length).toBeLessThan(100_000)
})

test('Thử bước này ở bước send.message: hiện hộp "Bước này làm thật"; Huỷ thì không gọi RPC', async () => {
  const { calls } = setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  const dlg = await screen.findByRole('dialog', { name: 'Bước này làm thật' })
  expect(within(dlg).getByText(/sẽ gửi tin thật\. Tiếp tục\?/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  expect(screen.queryByRole('dialog', { name: 'Bước này làm thật' })).toBeNull()
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  expect(names(calls, 'runs.testStep')).toHaveLength(0)
  expect(names(calls, 'saveDraft')).toHaveLength(0)
})

test('Thử bước này: xác nhận thì gọi testStep, thăm dò runs.get tới khi xong rồi hiện kết quả ngay trong tab', async () => {
  let n = 0
  const { calls } = setup({}, wf({ draft: withSend() }), {
    get: async (i: { runId: string }) => {
      calls.push(['runs.get', i])
      if (i.runId !== 'rs1') return detail(i.runId, [stepRun(S, { output: { cu: 1 } })])
      n++
      return n < 2 ? detail('rs1', [stepRun(S, { status: 'running', output: null })], { status: 'running', endedAt: null }) : detail('rs1', [stepRun(S, { output: { moi: 'có' } })])
    },
  })
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Bước này làm thật' })).getByRole('button', { name: 'Tiếp tục' }))
  await waitFor(() => expect(names(calls, 'runs.testStep')[0]?.[1]).toMatchObject({ id: 'w1', stepId: S }))
  expect(await screen.findByText(/"moi": "có"/, undefined, { timeout: 4000 })).toBeTruthy()
  expect(names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length).toBeGreaterThanOrEqual(2)
  const after = names(calls, 'runs.get').length
  await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
  expect(names(calls, 'runs.get').length).toBe(after)
})

test('Thử bước này không làm thật chạy luôn; thiếu dữ liệu thử thì hiện lời lỗi từ API', async () => {
  const miss = Object.assign(new Error("Thiếu dữ liệu thử cho bước 'Chạy tay'. Hãy ghim dữ liệu hoặc chạy thử cả workflow."), { code: 'BAD_REQUEST' })
  const { calls } = setup({}, wf({ draft: { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] } }), { testStep: async (i: unknown) => { calls.push(['runs.testStep', i]); throw miss } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  expect(screen.queryByRole('dialog', { name: 'Bước này làm thật' })).toBeNull()
  expect((await screen.findByRole('alert')).textContent).toMatch(/Thiếu dữ liệu thử cho bước/)
})

test('Thử bước này lưu bản nháp trước khi chạy', async () => {
  const order: string[] = []
  setup({ saveDraft: async (i: { revision: number }) => { order.push('save'); return { revision: i.revision + 1 } } }, wf({ draft: { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] } }), { testStep: async () => { order.push('testStep'); return { runId: 'rs1' } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Sắp gọn' }))
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(order).toContain('testStep'))
  expect(order).toEqual(['save', 'testStep'])
})

test('Xuất bản: lỗi VAR_MISPLACED hiện thành danh sách, nút Xuất bản bị khoá, bấm lỗi thì đóng hộp và chọn đúng bước', async () => {
  const g = { steps: [trig(), bot('Dùng {{Gửi tin.x}}'), send], edges: [{ from: T, port: 'next', to: B }, { from: B, port: 'done', to: S }] }
  const { calls } = setup({}, wf({ draft: g }))
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  expect((within(dlg).getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(true)
  const item = within(dlg).getByRole('button', { name: /chưa chắc chạy trước/ })
  await userEvent.click(item)
  expect(screen.queryByRole('dialog', { name: 'Xuất bản workflow' })).toBeNull()
  expect(document.querySelector(`[data-step="${B}"]`)?.getAttribute('aria-pressed')).toBe('true')
  expect(names(calls, 'publish')).toHaveLength(0)
})

test('Xuất bản: đồ đúng thì gọi publish với ghi chú, báo "Đã xuất bản phiên bản N" và hiện khoá webhook một lần', async () => {
  const { calls } = setup({ publish: async (i: unknown) => { calls.push(['publish', i]); return { versionId: 'v9', version: 4, webhookKey: 'whk_abc' } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.type(within(dlg).getByRole('textbox', { name: /Ghi chú/ }), 'sửa thư')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await waitFor(() => expect(names(calls, 'publish')[0]?.[1]).toMatchObject({ id: 'w1', note: 'sửa thư' }))
  expect(await screen.findByText(/Đã xuất bản phiên bản 4/)).toBeTruthy()
  expect(within(await screen.findByRole('dialog', { name: 'Khoá webhook' })).getByText('whk_abc')).toBeTruthy()
})

test('Phiên bản: danh sách, Xem mở canvas chỉ đọc (không sửa nháp), Chép sang nháp hỏi xác nhận rồi gọi restoreToDraft và nạp đồ mới', async () => {
  let restored = false
  const old = { steps: [trig(), { ...send, name: 'Gửi tin cũ' }], edges: [{ from: T, port: 'next', to: S }] }
  const { calls } = setup({
    get: async () => wf(restored ? { draft: old, draftRevision: 4 } : {}),
    versions: {
      list: async () => [{ id: 'v1', version: 2, note: 'bản đầu', publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
      get: async () => ({ id: 'v1', version: 2, note: 'bản đầu', publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: old }),
      restoreToDraft: async (i: { revision: number }) => { calls.push(['versions.restoreToDraft', i]); restored = true; return { revision: i.revision + 1 } },
    },
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  expect(await within(dlg).findByText('Phiên bản 2')).toBeTruthy()
  expect(within(dlg).getByText(/bản đầu/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xem phiên bản 2' }))
  expect(await within(dlg).findByText('Gửi tin cũ', { selector: '.wf-node-name' })).toBeTruthy()
  expect(dlg.querySelector('.wf-node-main[data-step]')?.closest('.react-flow')).toBeTruthy()
  expect(within(dlg).queryByRole('button', { name: /Thêm bước sau cổng/ })).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chép sang nháp' }))
  expect(names(calls, 'versions.restoreToDraft')).toHaveLength(0)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  await waitFor(() => expect(names(calls, 'versions.restoreToDraft')[0]?.[1]).toEqual({ id: 'w1', versionId: 'v1', revision: 3 }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xuất bản workflow' })).toBeNull())
  expect(await screen.findByText('Gửi tin cũ', { selector: '.wf-node-name' })).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Hoàn tác' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
  expect(names(calls, 'saveDraft')).toHaveLength(0)
})

test('Chép sang nháp gặp STALE thì báo, không nạp đồ', async () => {
  const stale = Object.assign(new Error('Bản nháp đã đổi'), { code: 'CONFLICT', data: { code: 'STALE' } })
  const { calls } = setup({ versions: {
    list: async () => [{ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
    get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: withSend() }),
    restoreToDraft: async (i: unknown) => { calls.push(['versions.restoreToDraft', i]); throw stale },
  } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Có người vừa sửa workflow này/)
  expect(screen.getByRole('dialog', { name: 'Xuất bản workflow' })).toBeTruthy()
})

test('Chạy thử: kích hoạt thủ công có trường thì hỏi đầu vào theo trường, gọi runs.test rồi mở lần chạy', async () => {
  const fields = [{ key: 'ten', name: 'Tên khách', type: 'text', description: '', required: true }, { key: 'sl', name: 'Số lượng', type: 'number', description: '', required: false }]
  const { calls } = setup({}, wf({ draft: { steps: [trig({ fields }), delay], edges: [{ from: T, port: 'next', to: D }] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await userEvent.type(within(dlg).getByLabelText(/Tên khách/), 'An')
  await userEvent.type(within(dlg).getByLabelText(/Số lượng/), '3')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')[0]?.[1]).toMatchObject({ id: 'w1', input: { ten: 'An', sl: 3 } }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r9'))
})

test('Chạy thử: kích hoạt khác hiện ô JSON mặc định lấy từ ghim; JSON sai thì báo và không gọi RPC', async () => {
  const g = { steps: [trig({}, 'trigger.webhook'), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g, pins: { [T]: { body: { so: 7 } } } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  const box = within(dlg).getByRole('textbox', { name: /Đầu vào/ }) as HTMLTextAreaElement
  expect(JSON.parse(box.value)).toEqual({ body: { so: 7 } })
  fireEvent.change(box, { target: { value: '[1' } })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/JSON không hợp lệ/)
  expect(names(calls, 'runs.test')).toHaveLength(0)
  fireEvent.change(box, { target: { value: '{"body":{"so":8}}' } })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')[0]?.[1]).toMatchObject({ id: 'w1', input: { body: { so: 8 } } }))
})

test('Chạy thử: lỗi mạng không kết luận lần chạy thất bại, hộp giữ lại để thử lại', async () => {
  let n = 0
  const g = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g }), { test: async (i: unknown) => { calls.push(['runs.test', i]); if (++n === 1) throw new TypeError('Failed to fetch'); return { runId: 'r9' } } })
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Lịch sử chạy/)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')).toHaveLength(2))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r9'))
})

test('Thử bước: đổi sang bước khác thì dừng thăm dò; bước đang chờ thì dừng thăm dò và có "Bỏ qua chờ"', async () => {
  const g = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g }), {
    get: async (i: { runId: string }) => {
      calls.push(['runs.get', i])
      return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'timer', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, [])
    },
  })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ qua chờ' }))
  await waitFor(() => expect(names(calls, 'runs.skipWait')[0]?.[1]).toEqual({ runId: 'rs1', stepRunId: `sr-${D}` }))
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
  const n1 = names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length
  await act(async () => { await new Promise((r) => setTimeout(r, 1200)) })
  expect(names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length).toBe(n1)
  fireEvent.click(document.querySelector(`[data-step="${T}"]`)!)
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  const n2 = names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length
  await act(async () => { await new Promise((r) => setTimeout(r, 1300)) })
  expect(names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length).toBe(n2)
})

test('Thử bước đang chạy: đổi sang bước khác thì thôi thăm dò', async () => {
  const g = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g }), {
    get: async (i: { runId: string }) => {
      calls.push(['runs.get', i])
      return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'running', output: null })], { status: 'running', endedAt: null }) : detail(i.runId, [])
    },
  })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(names(calls, 'runs.get').some((c) => c[1].runId === 'rs1')).toBe(true))
  fireEvent.click(document.querySelector(`[data-step="${T}"]`)!)
  await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
  const n = names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length
  await act(async () => { await new Promise((r) => setTimeout(r, 2300)) })
  expect(names(calls, 'runs.get').filter((c) => c[1].runId === 'rs1').length).toBe(n)
})

// ---------------- Vòng sửa 1 ----------------
const waitMs = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const dm = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
const getsOf = (calls: Calls, runId: string) => names(calls, 'runs.get').filter((c) => c[1].runId === runId).length

test('I1: bước bị bỏ qua (skipped) ở lần chạy mới hơn không che kết quả thật của lần trước', async () => {
  setup({}, wf({ draft: withSend() }), {
    list: async () => ({ items: [summary('r1'), summary('r2')], nextBefore: null, nextBeforeId: null }),
    get: async (i: { runId: string }) => detail(i.runId, [i.runId === 'r1' ? stepRun(S, { status: 'skipped', output: null }) : stepRun(S, { output: { that: 1 } })]),
  })
  await openStep(S)
  await openTab()
  expect(await screen.findByText(/"that": 1/)).toBeTruthy()
})

test('I2: sau khi Chạy thử xong thì tải lại lần thử gần nhất; tab canvas hiện lại cũng tải lại', async () => {
  const { calls } = setup({}, wf({ draft: dm }))
  await openStep(D)
  await openTab()
  await waitFor(() => expect(names(calls, 'runs.list').length).toBeGreaterThanOrEqual(1))
  await waitMs(50)
  const before = names(calls, 'runs.list').length
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')).toHaveLength(1))
  await waitFor(() => expect(names(calls, 'runs.list').length).toBeGreaterThan(before))
})

test('I2: quay lại tab canvas (active false rồi true) thì tải lại dữ liệu thử', async () => {
  const f = fakeRpc()
  const calls: Calls = []
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => wf({ draft: dm }), runs: { ...(f.rpc.workflows as any).runs,
    list: async (i: unknown) => { calls.push(['runs.list', i]); return { items: [summary('r1')], nextBefore: null, nextBeforeId: null } },
    get: async (i: { runId: string }) => detail(i.runId, [stepRun(D)]) } } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (active: boolean) => <QueryClientProvider client={qc}><RpcContext.Provider value={f.rpc}><Editor workflow={wf({ draft: dm }) as never} active={active} /></RpcContext.Provider></QueryClientProvider>
  const r = render(ui(true))
  await openStep(D)
  await openTab()
  await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(1))
  await waitMs(50)
  const before = calls.length
  r.rerender(ui(false))
  r.rerender(ui(true))
  await waitFor(() => expect(calls.length).toBeGreaterThan(before))
})

test('I3: trường tuỳ chọn để trống gửi chuỗi rỗng; số sai, email sai bị chặn; trường dài là ô nhiều dòng; lựa chọn đã ghim không còn thì vẫn hiện và báo', async () => {
  const fields = [
    { key: 'ten', label: 'Tên', type: 'text', required: false }, { key: 'ghi', label: 'Ghi chú', type: 'long', required: false },
    { key: 'mail', label: 'Thư', type: 'email', required: false }, { key: 'sl', label: 'SL', type: 'number', required: false },
    { key: 'loai', label: 'Loại', type: 'choice', choices: ['a', 'b'], required: false },
  ]
  const g = { steps: [trig({ title: 'F', intro: '', fields, thanks: 'ok' }, 'trigger.form'), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g, pins: { [T]: { loai: 'cũ' } } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  expect(within(dlg).getByLabelText(/Ghi chú/).tagName).toBe('TEXTAREA')
  expect(within(dlg).getByRole('option', { name: /cũ.*không còn/ })).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Loại/)
  await userEvent.selectOptions(within(dlg).getByLabelText(/Loại/), 'b')
  await userEvent.type(within(dlg).getByLabelText(/Thư/), 'khong-phai-mail')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Thư/)
  await userEvent.clear(within(dlg).getByLabelText(/Thư/))
  await userEvent.type(within(dlg).getByLabelText(/SL/), '1e3')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/SL/)
  await userEvent.clear(within(dlg).getByLabelText(/SL/))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')[0]?.[1]).toMatchObject({ id: 'w1', input: { ten: '', ghi: '', mail: '', sl: '', loai: 'b' } }))
})

test('I4: Ghim lưu nháp trước rồi đọc lại ghim mới nhất', async () => {
  const order: string[] = []
  setup({ saveDraft: async (i: { revision: number }) => { order.push('save'); return { revision: i.revision + 1 } }, get: async () => { order.push('get'); return wf({ draft: withSend() }) }, savePins: async () => { order.push('pins'); return { ok: true } } }, wf({ draft: withSend() }))
  await userEvent.click(await screen.findByRole('button', { name: 'Sắp gọn' }))
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  await waitFor(() => expect(order).toContain('pins'))
  expect(order.indexOf('save')).toBeGreaterThanOrEqual(0)
  expect(order.indexOf('save')).toBeLessThan(order.lastIndexOf('get'))
  expect(order.lastIndexOf('get')).toBeLessThan(order.indexOf('pins'))
})

test('I5: Chép sang nháp gặp STALE thì hiện băng "Tải bản mới" của canvas', async () => {
  const stale = Object.assign(new Error('x'), { code: 'CONFLICT', data: { code: 'STALE' } })
  setup({ versions: {
    list: async () => [{ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
    get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: withSend() }),
    restoreToDraft: async () => { throw stale },
  } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  expect(await screen.findByRole('button', { name: 'Tải bản mới' })).toBeTruthy()
})

const runningGet = (calls: Calls, over: Record<string, unknown> = {}) => async (i: { runId: string }) => {
  calls.push(['runs.get', i])
  return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'running', output: null })], { status: 'running', endedAt: null, ...over }) : detail(i.runId, [])
}

test('I6: lỗi ghim không làm mất hay ngừng thăm dò đang chạy', async () => {
  const { calls } = setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => runningGet(calls)(i) })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await screen.findByText(/Bước đang chạy/)
  fireEvent.change(screen.getByRole('textbox', { name: 'JSON ghim' }), { target: { value: '{ sai' } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  await screen.findByRole('alert')
  expect(screen.getByText(/Bước đang chạy/)).toBeTruthy()
  const n = getsOf(calls, 'rs1')
  await waitMs(2300)
  expect(getsOf(calls, 'rs1')).toBeGreaterThan(n)
})

test('I7: hộp "Bước này làm thật" focus nút Huỷ; Enter trong ô nhập của hộp Chạy thử không chạy khi cần xác nhận', async () => {
  const { calls } = setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toBe('Huỷ'))
  await userEvent.keyboard('{Escape}')
  const fields = [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: false }]
  const { calls: c2 } = setup({}, wf({ draft: { steps: [trig({ fields }), send], edges: [{ from: T, port: 'next', to: S }] } }))
  void calls
  const run = screen.getAllByRole('button', { name: 'Chạy thử' }).at(-1)!
  await userEvent.click(run)
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await userEvent.type(within(dlg).getByLabelText(/Tên/), 'An{Enter}')
  await waitMs(50)
  expect(names(c2, 'runs.test')).toHaveLength(0)
})

test('I8: bước chờ bot vẫn thăm dò mỗi 3 giây; lý do chờ khác thì dừng và có "Xem lại"', async () => {
  const { calls } = setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => {
    calls.push(['runs.get', i])
    return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'bot', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, [])
  } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(getsOf(calls, 'rs1')).toBe(1))
  await waitMs(1500)
  expect(getsOf(calls, 'rs1')).toBe(1)
  await waitMs(2000)
  expect(getsOf(calls, 'rs1')).toBeGreaterThanOrEqual(2)
})

test('I8: chờ theo giờ (không phải bot) thì dừng thăm dò, "Xem lại" đọc lại một lần', async () => {
  const { calls } = setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => {
    calls.push(['runs.get', i])
    return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'timer', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, [])
  } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(getsOf(calls, 'rs1')).toBe(1))
  await waitMs(3300)
  expect(getsOf(calls, 'rs1')).toBe(1)
  await userEvent.click(screen.getByRole('button', { name: 'Xem lại' }))
  await waitFor(() => expect(getsOf(calls, 'rs1')).toBe(2))
}, 10000)

test('I9: testStep đứt mạng thì báo chưa rõ và nhắc xem Lịch sử chạy, không nói là hỏng', async () => {
  setup({}, wf({ draft: dm }), { testStep: async () => { throw new TypeError('Failed to fetch') } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  const t = (await screen.findByRole('alert')).textContent!
  expect(t).toMatch(/chưa rõ/i)
  expect(t).toMatch(/Lịch sử chạy/)
})

test('I10: đóng nhầm hộp Chạy thử và hộp Xuất bản thì dữ liệu đã gõ vẫn còn khi mở lại', async () => {
  const fields = [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }]
  setup({}, wf({ draft: { steps: [trig({ fields }), delay], edges: [{ from: T, port: 'next', to: D }] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await userEvent.type(within(await screen.findByRole('dialog', { name: 'Chạy thử workflow' })).getByLabelText(/Tên/), 'Bình')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  expect((within(await screen.findByRole('dialog', { name: 'Chạy thử workflow' })).getByLabelText(/Tên/) as HTMLInputElement).value).toBe('Bình')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  await userEvent.type(within(await screen.findByRole('dialog', { name: 'Xuất bản workflow' })).getByRole('textbox', { name: /Ghi chú/ }), 'nháp ghi chú')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  expect((within(await screen.findByRole('dialog', { name: 'Xuất bản workflow' })).getByRole('textbox', { name: /Ghi chú/ }) as HTMLInputElement).value).toBe('nháp ghi chú')
})

test('M1: quay lại bước đang chạy thì nối lại thăm dò', async () => {
  const { calls } = setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => runningGet(calls)(i) })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(getsOf(calls, 'rs1')).toBeGreaterThanOrEqual(1))
  fireEvent.click(document.querySelector(`[data-step="${T}"]`)!)
  await waitMs(50)
  const n = getsOf(calls, 'rs1')
  fireEvent.click(document.querySelector(`[data-step="${D}"]`)!)
  await openTab()
  await waitFor(() => expect(getsOf(calls, 'rs1')).toBeGreaterThan(n))
  expect(await screen.findByText(/Bước đang chạy/)).toBeTruthy()
})

test('M2: hiện lỗi của cả lần chạy và trạng thái xếp hàng', async () => {
  const { calls } = setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => {
    calls.push(['runs.get', i])
    return i.runId === 'rs1' ? detail('rs1', [], { status: calls.filter((c) => c[1].runId === 'rs1').length < 2 ? 'queued' : 'failed', error: 'Hết ngân sách', endedAt: null }) : detail(i.runId, [])
  } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  expect(await screen.findByText(/xếp hàng/)).toBeTruthy()
  expect(await screen.findByText(/Hết ngân sách/, undefined, { timeout: 3000 })).toBeTruthy()
})

test('M4: đang chép sang nháp thì khoá chuyển tab và nút Xem', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  setup({ versions: {
    list: async () => [{ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
    get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: withSend() }),
    restoreToDraft: async (i: { revision: number }) => { await gate; return { revision: i.revision + 1 } },
  } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  await waitFor(() => expect((within(dlg).getByRole('tab', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(true))
  release()
})

test('M5: xuất bản đứt mạng mà chưa có phiên bản mới thì báo chưa rõ, hộp giữ lại', async () => {
  setup({ publish: async () => { throw new TypeError('Failed to fetch') } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/chưa rõ/i)
})

test('M6: ghim mảng ở kích hoạt khác thì Chạy thử mặc định {}', async () => {
  setup({}, wf({ draft: { steps: [trig({}, 'trigger.webhook'), delay], edges: [{ from: T, port: 'next', to: D }] }, pins: { [T]: [1, 2] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  expect(JSON.parse((await screen.findByRole('textbox', { name: /Đầu vào/ }) as HTMLTextAreaElement).value)).toEqual({})
})

test('M8: dưới 768px không có nút Chép sang nháp', async () => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
  try {
    setup()
    await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
    await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
    const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
    await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
    await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
    await within(dlg).findByText('Gửi tin cũ', { selector: '.wf-node-name' })
    expect(within(dlg).queryByRole('button', { name: 'Chép sang nháp' })).toBeNull()
  } finally { vi.unstubAllGlobals(); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 }) }
})

test('M9: Backspace trên ô dữ liệu (pre) không xoá bước đang chọn', async () => {
  setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  const pre = await waitFor(() => { const p = document.querySelector('pre.wf-json'); if (!p) throw new Error('chưa có'); return p })
  fireEvent.keyDown(pre, { key: 'Backspace' })
  expect(document.querySelector(`[data-step="${S}"]`)).toBeTruthy()
})

test('M10: tab dữ liệu thử dùng chung cache với gợi ý biến: runs.list chỉ gọi một lần', async () => {
  const { calls } = setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  await screen.findByText(/"id": "m1"/)
  expect(names(calls, 'runs.list')).toHaveLength(1)
})

// ---------------- Vòng sửa 2 ----------------
const detailOf = (runId: string, output: unknown, status = 'succeeded') => detail(runId, [stepRun(S, { output, status })], { status: status === 'running' ? 'running' : 'succeeded', endedAt: status === 'running' ? null : now })

test('I2 (vòng 2): sau Chạy thử, đầu ra MỚI hiện trong tab (list cũ trong cache không được dùng lại)', async () => {
  let fresh = false
  const g = { steps: [trig(), send], edges: [{ from: T, port: 'next', to: S }] }
  const { calls, qc } = setup({}, wf({ draft: g }), {
    list: async (i: unknown) => { calls.push(['runs.list', i]); return { items: fresh ? [summary('r2'), summary('r1')] : [summary('r1')], nextBefore: null, nextBeforeId: null } },
    get: async (i: { runId: string }) => detailOf(i.runId, i.runId === 'r2' ? { moi: 2 } : { cu: 1 }),
  })
  await openStep(S)
  await openTab()
  expect(await screen.findByText(/"cu": 1/)).toBeTruthy()
  fresh = true
  void qc
  await userEvent.click(screen.getAllByRole('button', { name: 'Chạy thử' })[0]!)
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy thử' }))
  expect(await screen.findByText(/"moi": 2/)).toBeTruthy()
})

test('I2 (vòng 2): lần chạy chưa kết thúc không dùng cache cũ: xong rồi thì hiện đầu ra mới', async () => {
  let done = false
  const g = { steps: [trig(), send], edges: [{ from: T, port: 'next', to: S }] }
  const { calls } = setup({}, wf({ draft: g }), {
    list: async (i: unknown) => { calls.push(['runs.list', i]); return { items: [summary('r1')], nextBefore: null, nextBeforeId: null } },
    get: async (i: { runId: string }) => (done ? detailOf(i.runId, { xong: 1 }) : detailOf(i.runId, null, 'running')),
  })
  await openStep(S)
  await openTab()
  await waitFor(() => expect(names(calls, 'runs.list')).toHaveLength(1))
  await waitMs(50)
  done = true
  await userEvent.click(screen.getAllByRole('button', { name: 'Chạy thử' })[0]!)
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Chạy thử workflow' })).getByRole('button', { name: 'Chạy thử' }))
  expect(await screen.findByText(/"xong": 1/)).toBeTruthy()
})

test('I10 (vòng 2): JSON ghim đang sửa dở giữ theo bước khi đổi bước; Ghim đầu ra không ghi đè im lặng', async () => {
  const { calls } = setup({}, wf({ draft: withSend() }))
  await openStep(S)
  await openTab()
  await screen.findByText(/"id": "m1"/)
  fireEvent.change(screen.getByRole('textbox', { name: 'JSON ghim' }), { target: { value: '{"dang":"sua"}' } })
  fireEvent.click(document.querySelector(`[data-step="${T}"]`)!)
  await waitMs(30)
  fireEvent.click(document.querySelector(`[data-step="${S}"]`)!)
  await openTab()
  expect((screen.getByRole('textbox', { name: 'JSON ghim' }) as HTMLTextAreaElement).value).toBe('{"dang":"sua"}')
  await userEvent.click(await screen.findByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  const ask = await screen.findByRole('group', { name: 'Xác nhận thay JSON ghim' })
  expect(names(calls, 'savePins')).toHaveLength(0)
  await userEvent.click(within(ask).getByRole('button', { name: 'Giữ bản sửa' }))
  expect(screen.queryByRole('group', { name: 'Xác nhận thay JSON ghim' })).toBeNull()
  expect((screen.getByRole('textbox', { name: 'JSON ghim' }) as HTMLTextAreaElement).value).toBe('{"dang":"sua"}')
  await userEvent.click(screen.getByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  await userEvent.click(within(await screen.findByRole('group', { name: 'Xác nhận thay JSON ghim' })).getByRole('button', { name: 'Thay bằng đầu ra' }))
  await waitFor(() => expect(names(calls, 'savePins')[0]?.[1]).toEqual({ id: 'w1', pins: { [S]: { ok: true, id: 'm1' } } }))
})

test('N1: mở hộp Chạy thử rồi đóng khi chưa sửa gì thì ghim mới vẫn hiện khi mở lại', async () => {
  const g = { steps: [trig({}, 'trigger.webhook'), delay], edges: [{ from: T, port: 'next', to: D }] }
  setup({}, wf({ draft: g, pins: { [T]: { a: 1 } } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await userEvent.keyboard('{Escape}')
  await openStep(T)
  await openTab()
  fireEvent.change(await screen.findByRole('textbox', { name: 'JSON ghim' }), { target: { value: '{"b":2}' } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  await screen.findByRole('button', { name: 'Bỏ ghim' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  expect(JSON.parse((await screen.findByRole('textbox', { name: /Đầu vào/ }) as HTMLTextAreaElement).value)).toEqual({ b: 2 })
})

test('N2: lỗi "Bỏ qua chờ" không làm mất khối chờ; dừng thăm dò thì có "Xem lại" xoá lỗi', async () => {
  const { calls } = setup({}, wf({ draft: dm }), {
    get: async (i: { runId: string }) => { calls.push(['runs.get', i]); return i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'timer', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, []) },
    skipWait: async () => { throw Object.assign(new Error('Không bỏ qua được'), { code: 'CONFLICT' }) },
  })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Bỏ qua chờ' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/Không bỏ qua được/)
  expect(screen.getByRole('button', { name: 'Bỏ qua chờ' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Xem lại' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem lại' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

test('N3: bước đang chờ thì khoá "Thử bước này" và có lời giải thích', async () => {
  setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => (i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'timer', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, [])) })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await screen.findByRole('button', { name: 'Bỏ qua chờ' })
  expect((screen.getByRole('button', { name: 'Thử bước này' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/đang chờ nên chưa thử lại/)).toBeTruthy()
})

test('M6 (vòng 2): không ghim null; ghim null có sẵn thì báo bị bỏ qua; ghim mảng không nói "Mặc định lấy từ ghim"', async () => {
  const { calls } = setup({}, wf({ draft: withSend(), pins: { [S]: null } }))
  await openStep(S)
  await openTab()
  expect(await screen.findByText(/là null nên workflow bỏ qua/)).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'JSON ghim' }), { target: { value: 'null' } })
  await userEvent.click(screen.getByRole('button', { name: 'Lưu ghim' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/null/)
  expect(names(calls, 'savePins')).toHaveLength(0)
})

test('M6 (vòng 2): ô Chạy thử với ghim mảng không ghi câu "Mặc định lấy từ dữ liệu ghim"', async () => {
  setup({}, wf({ draft: { steps: [trig({}, 'trigger.webhook'), delay], edges: [{ from: T, port: 'next', to: D }] }, pins: { [T]: [1, 2] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await screen.findByRole('textbox', { name: /Đầu vào/ })
  expect(screen.queryByText(/Mặc định lấy từ dữ liệu ghim/)).toBeNull()
  expect(screen.getByText(/không phải đối tượng/)).toBeTruthy()
})

test('M3 (vòng 2): focus ở ô JSON, ở trường lựa chọn đầu, và ở nút Đóng khi hộp chỉ báo lỗi', async () => {
  const g = { steps: [trig({}, 'trigger.webhook'), delay], edges: [{ from: T, port: 'next', to: D }] }
  setup({}, wf({ draft: g }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect((document.activeElement as HTMLElement).id).toBe('wf-run-json'))
})

test('M3 (vòng 2): trường đầu là lựa chọn thì focus vào nó', async () => {
  const fields = [{ key: 'loai', name: 'Loại', type: 'choice', choices: ['a'], description: '', required: true }]
  setup({}, wf({ draft: { steps: [trig({ fields }), delay], edges: [{ from: T, port: 'next', to: D }] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect((document.activeElement as HTMLElement).tagName).toBe('SELECT'))
})

test('M3 (vòng 2): hộp chỉ báo lỗi (không có ô nhập, không cần xác nhận) focus nút Đóng', async () => {
  const bad = Object.assign(new Error('Workflow chưa xuất bản'), { code: 'BAD_REQUEST' })
  setup({}, wf({ draft: dm }), { test: async () => { throw bad } })
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toBe('Đóng'))
})

test('M3 (vòng 2): từ chế độ xem quay lại danh sách thì focus nút Xem; Huỷ xác nhận thì focus Chép sang nháp', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  await waitFor(() => expect((document.activeElement as HTMLElement).textContent).toBe('Chép sang nháp'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Quay lại danh sách' }))
  await waitFor(() => expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe('Xem phiên bản 2'))
})

test('M9 (vòng 2): thẻ bước ở canvas phiên bản không nhận focus bằng Tab', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await within(dlg).findByText('Gửi tin cũ', { selector: '.wf-node-name' })
  expect(dlg.querySelector('.wf-node-main')?.getAttribute('tabindex')).toBe('-1')
})

test('M11: chưa lưu được nháp thì ghim không gọi savePins và báo lỗi', async () => {
  const { calls } = setup({ saveDraft: async () => { throw new TypeError('Failed to fetch') } }, wf({ draft: withSend() }))
  await userEvent.click(await screen.findByRole('button', { name: 'Sắp gọn' }))
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/chưa lưu được bản nháp/i)
  expect(names(calls, 'savePins')).toHaveLength(0)
})

test('M7: ghim xong thì ghim mới không bị lần tải cũ đang bay ghi đè lên cache workflow', async () => {
  let server: Record<string, unknown> = {}
  let calls0 = 0
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const { qc } = setup({ savePins: async (i: { pins: Record<string, unknown> }) => { server = i.pins; return { ok: true } }, get: async () => wf({ draft: withSend(), pins: server }) }, wf({ draft: withSend() }))
  qc.setQueryData(['workflow', 'w1'], wf({ draft: withSend(), pins: {} }))
  const slowOld = qc.fetchQuery({ queryKey: ['workflow', 'w1'], queryFn: async () => { calls0++; if (calls0 === 1) { await gate; return wf({ draft: withSend(), pins: {} }) } return wf({ draft: withSend(), pins: server }) } })
  void slowOld.catch(() => {})
  await openStep(S)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Ghim làm dữ liệu thử' }))
  await screen.findByRole('button', { name: 'Bỏ ghim' })
  release()
  await waitMs(100)
  await waitFor(() => expect(Object.keys((qc.getQueryData(['workflow', 'w1']) as { pins: object }).pins)).toContain(S))
})

const mineNow = { id: 'v7', version: 7, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }
const net = async () => { throw new TypeError('Failed to fetch') }
const publishVia = async (note = '') => {
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  if (note) await userEvent.type(within(dlg).getByRole('textbox', { name: /Ghi chú/ }), note)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  return dlg
}

test('M5/N5: xuất bản đứt mạng, bản mới đúng của mình (người xuất bản và ghi chú khớp) thì báo thành công', async () => {
  setup({ publish: net, get: async () => wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }), versions: { list: async () => [mineNow], get: async () => ({}), restoreToDraft: async () => ({ revision: 1 }) } })
  await publishVia()
  expect(await screen.findByText(/Đã xuất bản phiên bản 7/)).toBeTruthy()
})

test('N5: bản mới do người khác xuất bản hay ghi chú khác thì nói chưa rõ và giữ ghi chú', async () => {
  setup({ publish: net, get: async () => wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }), versions: { list: async () => [{ ...mineNow, publishedBy: { id: 'u2', name: 'Minh' } }], get: async () => ({}), restoreToDraft: async () => ({ revision: 1 }) } })
  const dlg = await publishVia('ghi chú của tôi')
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/chưa rõ/i)
  expect((within(dlg).getByRole('textbox', { name: /Ghi chú/ }) as HTMLInputElement).value).toBe('ghi chú của tôi')
})

test('N5: xuất bản đứt mạng nhưng đã thành công với kích hoạt webhook thì nhắc xoay khoá', async () => {
  const g = { steps: [trig({}, 'trigger.webhook'), bot()], edges: [{ from: T, port: 'next', to: B }] }
  setup({ publish: net, get: async () => wf({ draft: g, currentVersion: { id: 'v7', version: 7, createdAt: now } }), versions: { list: async () => [mineNow], get: async () => ({}), restoreToDraft: async () => ({ revision: 1 }) } }, wf({ draft: g }))
  await publishVia()
  expect(await screen.findByText(/xoay khoá/)).toBeTruthy()
})

test('N4: chép phiên bản gặp STALE khi nháp đã lưu thì không tạo bản giữ thừa', async () => {
  const stale = Object.assign(new Error('x'), { code: 'CONFLICT', data: { code: 'STALE' } })
  setup({ versions: {
    list: async () => [{ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
    get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: withSend() }),
    restoreToDraft: async () => { throw stale },
  } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  await screen.findByRole('button', { name: 'Tải bản mới' })
  expect(sessionStorage.getItem('wf-draft-anon-w1') ?? '[]').toBe('[]')
})

// ---- Nút Chạy thật (spec 5: trigger.manual, 9: workflows.run) ----
const fieldsRun = [{ key: 'ten', name: 'Tên khách', type: 'text', description: '', required: true }, { key: 'ghichu', name: 'Ghi chú', type: 'text', description: '', required: false }]
function pubSetup(publishedTrigger: unknown, runsOver: Record<string, any> = {}, wOver: Record<string, unknown> = {}) {
  const pubGraph = { steps: [publishedTrigger, send], edges: [{ from: T, port: 'next', to: S }] }
  return setup({
    versions: {
      list: async () => [], restoreToDraft: async () => ({ revision: 9 }),
      get: async () => ({ id: 'v7', version: 7, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: pubGraph }),
    },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now }, draft: { steps: [trig({ fields: [{ key: 'chi_nhap', name: 'Chỉ có ở nháp', type: 'text', description: '', required: true }] }), delay], edges: [{ from: T, port: 'next', to: D }] }, ...wOver }), runsOver)
}

test('Nút Chạy: chỉ khi đã xuất bản và kích hoạt của phiên bản đã xuất bản là thủ công', async () => {
  setup({}, wf({ draft: withSend() }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
  expect(screen.queryByRole('button', { name: 'Chạy' })).toBeNull()
})

test('Nút Chạy: phiên bản đã xuất bản dùng kích hoạt khác (dù nháp là thủ công) thì không hiện', async () => {
  pubSetup(trig({}, 'trigger.webhook'))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Chạy thử' })).toBeTruthy())
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByRole('button', { name: 'Chạy' })).toBeNull()
})

test('Nút Chạy: hộp theo trường của PHIÊN BẢN đã xuất bản, ghi rõ bản N; gọi runs.start rồi mở lần chạy; trường trống gửi chuỗi rỗng', async () => {
  pubSetup(trig({ fields: fieldsRun }), { start: async (i: unknown) => { runCalls.push(i); return { runId: 'r7' } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  expect(within(dlg).queryByLabelText(/Chỉ có ở nháp/)).toBeNull()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Tên khách/)
  expect(runCalls).toHaveLength(0)
  await userEvent.type(within(dlg).getByLabelText(/Tên khách/), 'An')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  await waitFor(() => expect(runCalls[0]).toMatchObject({ id: 'w1', versionId: 'v7', input: { ten: 'An', ghichu: '' } }))
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r7'))
})
const runCalls: unknown[] = []
beforeEach(() => { runCalls.length = 0 })

test('Nút Chạy: bấm đúp chỉ gọi một lần', async () => {
  let release: (v: { runId: string }) => void = () => {}
  pubSetup(trig({ fields: [] }), { start: (i: unknown) => { runCalls.push(i); return new Promise((r) => { release = r }) } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  const go = within(dlg).getByRole('button', { name: 'Chạy' })
  fireEvent.click(go); fireEvent.click(go)
  await waitFor(() => expect(within(dlg).getByRole('button', { name: 'Đang chạy…' })).toBeTruthy())
  expect(runCalls).toHaveLength(1)
  release({ runId: 'r8' })
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r8'))
})

test('Nút Chạy: lỗi mạng báo chưa rõ và chỉ về Lịch sử chạy; hộp giữ lại; lỗi máy chủ hiện lời của máy chủ', async () => {
  let n = 0
  pubSetup(trig({ fields: [] }), { start: async (i: unknown) => { runCalls.push(i); if (++n === 1) throw new TypeError('Failed to fetch'); if (n === 2) throw Object.assign(new Error('Quy trình đã lưu trữ, không chạy được'), { code: 'CONFLICT' }); return { runId: 'r9' } } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/chưa rõ.*Lịch sử chạy/)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  await waitFor(() => expect(within(dlg).getByRole('alert').textContent).toMatch(/đã lưu trữ/))
  expect(location.pathname).not.toMatch(/\/runs/)
})

// ---- Sửa nhỏ theo review Task 25 ----
test('Đóng hộp Xuất bản và hộp Chạy thử bằng Esc trả focus về nút đã mở hộp', async () => {
  const fields = [{ key: 'ten', name: 'Tên khách', type: 'text', description: '', required: true }]
  setup({}, wf({ draft: { steps: [trig({ fields }), delay], edges: [{ from: T, port: 'next', to: D }] } }))
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  const pub = screen.getByRole('button', { name: 'Xuất bản' })
  await userEvent.click(pub)
  const d1 = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await waitFor(() => expect(document.activeElement).toBe(within(d1).getByRole('textbox')))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(pub)
  const test_ = screen.getByRole('button', { name: 'Chạy thử' })
  await userEvent.click(test_)
  const d2 = await screen.findByRole('dialog', { name: 'Chạy thử workflow' })
  await waitFor(() => expect(document.activeElement).toBe(within(d2).getByLabelText(/Tên khách/)))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(test_)
})

test('Bỏ ghim khi ô JSON ghim đang sửa dở thì hỏi trước; Giữ bản sửa không gọi savePins, Bỏ ghim luôn thì bỏ', async () => {
  const { calls } = setup({}, wf({ draft: withSend(), pins: { [S]: { a: 1 } } }))
  await openStep(S)
  await openTab()
  const box = await screen.findByRole('textbox', { name: 'JSON ghim' })
  fireEvent.change(box, { target: { value: '{"a":2}' } })
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }))
  const ask = await screen.findByRole('group', { name: 'Xác nhận bỏ ghim' })
  expect(names(calls, 'savePins')).toHaveLength(0)
  await userEvent.click(within(ask).getByRole('button', { name: 'Giữ bản sửa' }))
  expect(screen.queryByRole('group', { name: 'Xác nhận bỏ ghim' })).toBeNull()
  expect((screen.getByRole('textbox', { name: 'JSON ghim' }) as HTMLTextAreaElement).value).toBe('{"a":2}')
  await userEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }))
  await userEvent.click(within(await screen.findByRole('group', { name: 'Xác nhận bỏ ghim' })).getByRole('button', { name: 'Bỏ ghim luôn' }))
  await waitFor(() => expect(names(calls, 'savePins')[0]?.[1]).toEqual({ id: 'w1', pins: {} }))
})

test('Lần thử bị xoá khi đang thăm dò (NOT_FOUND): quên lần thử đó, không treo "đang chờ" và không đòi Xem lại', async () => {
  let n = 0
  setup({}, wf({ draft: dm }), { get: async (i: { runId: string }) => {
    if (i.runId !== 'rs1') return detail(i.runId, [])
    if (++n === 1) return detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'bot', output: null })], { status: 'waiting', endedAt: null })
    throw Object.assign(new Error('Không tìm thấy'), { code: 'NOT_FOUND' })
  } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await screen.findByText(/Bước đang chờ/)
  await waitMs(3300)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Không tìm thấy lần thử này/)
  expect(screen.queryByText(/Bước đang chờ/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Xem lại' })).toBeNull()
  expect((screen.getByRole('button', { name: 'Thử bước này' }) as HTMLButtonElement).disabled).toBe(false)
})

test('Lần chạy thử còn dở: tab Dữ liệu thử tự cập nhật khi bước xong, không cần bấm gì', async () => {
  let done = false
  setup({}, wf({ draft: withSend() }), {
    list: async () => ({ items: [summary('r1')], nextBefore: null, nextBeforeId: null }),
    get: async (i: { runId: string }) => (done ? detail(i.runId, [stepRun(S, { output: { ok: 'done' } })]) : detail(i.runId, [stepRun(S, { status: 'running', output: null, endedAt: null })], { status: 'running', endedAt: null })),
  })
  await openStep(S)
  await openTab()
  expect(await screen.findByText("Lần thử gần nhất: Đang chạy")).toBeTruthy()
  done = true
  await waitMs(3300)
  expect(await screen.findByText('Lần thử gần nhất: Xong')).toBeTruthy()
  expect(screen.getByText(/"ok": "done"/)).toBeTruthy()
})

test('T25-6: STALE báo từ lần Chép sang nháp, rồi lần tự lưu cũng STALE: vẫn chỉ một bản giữ (dùng lại mã đang giữ)', async () => {
  const stale = Object.assign(new Error('Bản nháp đã đổi'), { code: 'CONFLICT', data: { code: 'STALE' } })
  setup({
    saveDraft: async () => { throw stale },
    versions: {
      list: async () => [{ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now }],
      get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: withSend() }),
      restoreToDraft: async () => { throw stale },
    },
  })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('tab', { name: 'Phiên bản' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Xem phiên bản 2' }))
  await userEvent.click(await within(dlg).findByRole('button', { name: 'Chép sang nháp' }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Ghi đè bản nháp' }))
  await within(dlg).findByRole('alert')
  await userEvent.keyboard('{Escape}')
  await screen.findByRole('button', { name: 'Tải bản mới' })
  // sửa tiếp: bản giữ được ghi, rồi lần tự lưu báo STALE lần nữa
  await userEvent.click(screen.getAllByRole('button', { name: /Thêm bước sau cổng/ })[0]!)
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  await screen.findByText('Gửi tin', { selector: '.wf-node-name' })
  await waitMs(1500)
  expect(JSON.parse(sessionStorage.getItem('wf-draft-anon-w1') ?? '[]')).toHaveLength(1)
})

test('N1: Chạy gửi versionId đang xem; bản đã đổi (STALE) thì tải lại workflow, giữ hộp và chữ đã gõ, báo xem lại', async () => {
  const stale = Object.assign(new Error('Workflow vừa có bản mới, xem lại rồi chạy'), { code: 'CONFLICT', data: { code: 'STALE' } })
  const { qc } = pubSetup(trig({ fields: fieldsRun }), { start: async (i: unknown) => { runCalls.push(i); throw stale } })
  const inval = vi.spyOn(qc, 'invalidateQueries')
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.type(within(dlg).getByLabelText(/Tên khách/), 'An')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/bản mới/)
  expect(runCalls[0]).toMatchObject({ id: 'w1', versionId: 'v7', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
  expect(inval).toHaveBeenCalledWith({ queryKey: ['workflow', 'w1'] })
  expect((within(dlg).getByLabelText(/Tên khách/) as HTMLInputElement).value).toBe('An')
})

test('N2: cùng một lần mở hộp gửi cùng requestId (bấm lại sau lỗi mạng không tạo lần hai), mở hộp lại thì mã mới; làm tươi lịch sử khi thành công và khi lỗi mạng', async () => {
  let n = 0
  const { qc } = pubSetup(trig({ fields: [] }), { start: async (i: unknown) => { runCalls.push(i); if (++n === 1) throw new TypeError('Failed to fetch'); return { runId: 'r9' } } })
  const spy = vi.spyOn(qc, 'invalidateQueries')
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  await within(dlg).findByRole('alert')
  expect(spy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['workflow-runs', 'w1'] }))
  spy.mockClear()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  await waitFor(() => expect(runCalls).toHaveLength(2))
  expect((runCalls[1] as { requestId: string }).requestId).toBe((runCalls[0] as { requestId: string }).requestId)
  await waitFor(() => expect(location.pathname).toBe('/app/workflow/w1/runs/r9'))
  expect(spy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['workflow-runs', 'w1'] }))
})

test('N2: đóng rồi mở lại hộp Chạy thì requestId mới', async () => {
  pubSetup(trig({ fields: [] }), { start: async (i: unknown) => { runCalls.push(i); throw new TypeError('Failed to fetch') } })
  const open = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
    const d = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
    await userEvent.click(within(d).getByRole('button', { name: 'Chạy' }))
    await within(d).findByRole('alert')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  await open(); await open()
  expect(new Set(runCalls.map((c) => (c as { requestId: string }).requestId)).size).toBe(2)
})

test('m4: không tải được bản đã xuất bản thì nút Chạy bị khoá và có nút Thử lại tải lại bản đó', async () => {
  let n = 0
  setup({
    versions: { list: async () => [], get: async () => { n++; throw new Error('mạng') } },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Tải lại bản đã xuất bản' }))
  await waitFor(() => expect(n).toBeGreaterThan(1))
  expect((screen.getByRole('button', { name: 'Chạy' }) as HTMLButtonElement).disabled).toBe(true)
})

const staleErr = () => Object.assign(new Error('Workflow vừa có bản mới'), { code: 'CONFLICT', data: { code: 'STALE' } })

test('W1: Xuất bản gửi revision đã lưu; máy chủ báo STALE thì hiện băng "Tải bản mới" và giữ hộp', async () => {
  const { calls } = setup({ publish: async (i: unknown) => { calls.push(['publish', i]); throw staleErr() } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await waitFor(() => expect(names(calls, 'publish')[0]?.[1]).toMatchObject({ id: 'w1', revision: 3 }))
  expect((await within(dlg).findByRole('alert')).textContent).toMatch(/Có người vừa sửa/)
  expect(screen.getByRole('button', { name: 'Tải bản mới' })).toBeTruthy()
})

test('W1: Chạy thử gửi revision; STALE → băng "Tải bản mới"', async () => {
  const { calls } = setup({}, wf({ draft: { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] } }), { test: async (i: unknown) => { calls.push(['runs.test', i]); throw staleErr() } })
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(names(calls, 'runs.test')[0]?.[1]).toMatchObject({ revision: 3 }))
  expect(await screen.findByRole('button', { name: 'Tải bản mới' })).toBeTruthy()
})

test('W1: bật workflow gửi versionId đang hiện; STALE → báo, tải lại, không đổi công tắc', async () => {
  const enables: unknown[] = []
  const { qc } = setup({
    versions: { list: async () => [], get: async () => ({ id: 'v7', version: 7, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: { steps: [trig(), send], edges: [{ from: T, port: 'next', to: S }] } }) },
    enable: async (i: unknown) => { enables.push(i); throw staleErr() },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }))
  const inval = vi.spyOn(qc, 'invalidateQueries')
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  await waitFor(() => expect(enables[0]).toEqual({ id: 'w1', versionId: 'v7' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/bản xuất bản mới/)
  expect(inval).toHaveBeenCalledWith({ queryKey: ['workflow', 'w1'] })
  expect((screen.getByRole('switch', { name: 'Bật workflow' }) as HTMLInputElement).checked).toBe(false)
})

test('W1: Thử bước gửi revision; STALE → băng "Tải bản mới"', async () => {
  const g = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g }), { testStep: async (i: unknown) => { calls.push(['runs.testStep', i]); throw staleErr() } })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  await waitFor(() => expect(names(calls, 'runs.testStep')[0]?.[1]).toMatchObject({ stepId: D, revision: 3 }))
  expect(await screen.findByRole('button', { name: 'Tải bản mới' })).toBeTruthy()
})

test('W4: bấm "Bỏ qua chờ" hai lần nhanh chỉ gửi một lần (khoá bận)', async () => {
  let release: () => void = () => {}
  const g = { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] }
  const { calls } = setup({}, wf({ draft: g }), {
    get: async (i: { runId: string }) => (i.runId === 'rs1' ? detail('rs1', [stepRun(D, { status: 'waiting', waitReason: 'timer', output: null })], { status: 'waiting', endedAt: null }) : detail(i.runId, [])),
    skipWait: (i: unknown) => { calls.push(['runs.skipWait', i]); return new Promise((r) => { release = () => r({ ok: true }) }) },
  })
  await openStep(D)
  await openTab()
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  const btn = await screen.findByRole('button', { name: 'Bỏ qua chờ' })
  fireEvent.click(btn); fireEvent.click(btn)
  expect(names(calls, 'runs.skipWait')).toHaveLength(1)
  release()
})

test('M1 và M2: xuất bản làm tươi danh sách phiên bản; Chạy thử làm tươi lịch sử chạy', async () => {
  const { qc } = setup({ publish: async () => ({ versionId: 'v9', version: 4, webhookKey: null }) }, wf({ draft: { steps: [trig(), delay], edges: [{ from: T, port: 'next', to: D }] } }), { test: async () => ({ runId: 'rt1' }) })
  const inval = vi.spyOn(qc, 'invalidateQueries')
  await screen.findByText('Đợi', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Chạy thử' }))
  await waitFor(() => expect(inval).toHaveBeenCalledWith({ queryKey: ['workflow-runs', 'w1'] }))
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await waitFor(() => expect(inval).toHaveBeenCalledWith({ queryKey: ['workflow-versions', 'w1'] }))
})

test('M6: đủ 60 bước thì thêm bước báo bằng chữ', async () => {
  const many = Array.from({ length: 59 }, (_, i) => ({ id: `s_fill${String(i).padStart(4, '0')}`, kind: 'wait.delay', name: `Đợi ${i + 1}`, config: { mode: 'for', minutes: 5 }, pos: { x: i * 10, y: 400 } }))
  const g = { steps: [trig(), ...many], edges: [] }
  setup({}, wf({ draft: g }))
  await screen.findByText('Đợi 1', { selector: '.wf-node-name' })
  await userEvent.click(screen.getAllByRole('button', { name: /Thêm bước sau cổng/ })[0]!)
  await userEvent.click(within(screen.getByRole('dialog', { name: /Thêm bước/ })).getByRole('button', { name: /Gửi tin/ }))
  expect((await screen.findByText(/đã đủ 60 bước/))).toBeTruthy()
})

test('W2: menu ⋯ trên thanh canvas: Xoá hẳn chỉ mở khoá khi gõ đúng tên, rồi gọi delete với confirmName', async () => {
  const deletes: unknown[] = []
  setup({ delete: async (i: unknown) => { deletes.push(i); return { ok: true } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Thêm thao tác cho workflow Duyệt đơn' }))
  await userEvent.click(screen.getByRole('menuitem', { name: /Xoá hẳn/ }))
  const dlg = await screen.findByRole('dialog', { name: 'Xoá hẳn workflow' })
  const go = within(dlg).getByRole('button', { name: 'Xoá hẳn' }) as HTMLButtonElement
  expect(go.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText(/Gõ lại tên/), 'Duyệt đơ')
  expect(go.disabled).toBe(true)
  await userEvent.type(within(dlg).getByLabelText(/Gõ lại tên/), 'n')
  await userEvent.click(go)
  await waitFor(() => expect(deletes[0]).toEqual({ id: 'w1', confirmName: 'Duyệt đơn' }))
})

test('28b M1: STALE khi Chạy mà bản mới không còn chạy tay được thì đóng hộp Chạy và báo', async () => {
  const stale = staleErr()
  let cur = { id: 'v7', version: 7, createdAt: now }
  const manual = { steps: [trig({ fields: fieldsRun }), send], edges: [{ from: T, port: 'next', to: S }] }
  const webhook = { steps: [{ id: T, kind: 'trigger.webhook', name: 'Webhook', config: {}, pos: { x: 0, y: 0 } }, send], edges: [{ from: T, port: 'next', to: S }] }
  const { again } = setup({
    versions: { list: async () => [], get: async (i: { versionId: string }) => ({ id: i.versionId, version: i.versionId === 'v7' ? 7 : 8, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: i.versionId === 'v7' ? manual : webhook }) },
  }, wf({ currentVersion: cur }), { start: async () => { throw stale } })
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.type(within(dlg).getByLabelText(/Tên khách/), 'An')
  await userEvent.click(within(dlg).getByRole('button', { name: 'Chạy' }))
  cur = { id: 'v8', version: 8, createdAt: now }
  again(wf({ currentVersion: cur }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Chạy thật/ })).toBeNull())
})

test('28b M1: bản mới đổi các trường thì giữ chữ đã gõ theo khoá trường, trường mới để trống', async () => {
  const f1 = [{ key: 'ten', name: 'Tên khách', type: 'text', description: '', required: true }]
  const f2 = [{ key: 'ten', name: 'Tên khách', type: 'text', description: '', required: true }, { key: 'sdt', name: 'Số điện thoại', type: 'text', description: '', required: false }]
  const graphOf = (fields: unknown[]) => ({ steps: [trig({ fields }), send], edges: [{ from: T, port: 'next', to: S }] })
  const { again } = setup({
    versions: { list: async () => [], get: async (i: { versionId: string }) => ({ id: i.versionId, version: i.versionId === 'v7' ? 7 : 8, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: graphOf(i.versionId === 'v7' ? f1 : f2) }) },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.type(within(dlg).getByLabelText(/Tên khách/), 'An')
  again(wf({ currentVersion: { id: 'v8', version: 8, createdAt: now } }))
  const d2 = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 8' })
  expect((await within(d2).findByLabelText(/Số điện thoại/) as HTMLInputElement).value).toBe('')
  expect((within(d2).getByLabelText(/Tên khách/) as HTMLInputElement).value).toBe('An')
})

test('m2: bản mới đổi kiểu trường (chữ → bật/tắt) thì không mang chữ cũ sang; trường bật/tắt không nhận chuỗi', async () => {
  const f1 = [{ key: 'x', name: 'Ghi chú', type: 'text', description: '', required: false }]
  const f2 = [{ key: 'x', name: 'Ghi chú', type: 'bool', description: '', required: false }]
  const graphOf = (fields: unknown[]) => ({ steps: [trig({ fields }), send], edges: [{ from: T, port: 'next', to: S }] })
  const { again } = setup({
    versions: { list: async () => [], get: async (i: { versionId: string }) => ({ id: i.versionId, version: i.versionId === 'v7' ? 7 : 8, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: graphOf(i.versionId === 'v7' ? f1 : f2) }) },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  const dlg = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  await userEvent.type(within(dlg).getByLabelText(/Ghi chú/), 'abc')
  again(wf({ currentVersion: { id: 'v8', version: 8, createdAt: now } }))
  const d2 = await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 8' })
  const box = await within(d2).findByRole('checkbox')
  expect((box as HTMLInputElement).checked).toBe(false)
})

test('m4: sau khi xuất bản, bật gửi versionId vừa xuất bản (không phải bản cũ trong props)', async () => {
  const enables: unknown[] = []
  setup({ publish: async () => ({ versionId: 'v9', version: 4, webhookKey: null }), enable: async (i: unknown) => { enables.push(i); return { ok: true, webhookKey: null } } })
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await screen.findByText(/Đã xuất bản phiên bản 4/)
  await userEvent.click(screen.getByRole('switch', { name: 'Bật workflow' }))
  await waitFor(() => expect(enables[0]).toEqual({ id: 'w1', versionId: 'v9' }))
})

test('m6: menu ⋯: mở thì tiêu điểm vào mục đầu, mũi tên đi giữa các mục, Esc đóng và về nút ⋯; đóng hộp Lưu trữ trả tiêu điểm về nút ⋯', async () => {
  setup()
  await screen.findByText('Bot Lan', { selector: '.wf-node-name' })
  const btn = screen.getByRole('button', { name: 'Thêm thao tác cho workflow Duyệt đơn' })
  await userEvent.click(btn)
  const items = screen.getAllByRole('menuitem')
  expect(document.activeElement).toBe(items[0])
  await userEvent.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(items[1])
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
  await userEvent.click(btn)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Lưu trữ' }))
  const dlg = await screen.findByRole('dialog', { name: 'Lưu trữ workflow' })
  expect(dlg.textContent).toMatch(/chưa có nút khôi phục/)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  await waitFor(() => expect(document.activeElement).toBe(btn))
})

test('m7: bản đã xuất bản mới tải lỗi trong lúc hộp Chạy mở thì đóng hộp và báo', async () => {
  let fail = false
  const manual = { steps: [trig({ fields: fieldsRun }), send], edges: [{ from: T, port: 'next', to: S }] }
  const { again } = setup({
    versions: { list: async () => [], get: async () => { if (fail) throw new Error('mạng'); return { id: 'v7', version: 7, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: now, graph: manual } } },
  }, wf({ currentVersion: { id: 'v7', version: 7, createdAt: now } }))
  await userEvent.click(await screen.findByRole('button', { name: 'Chạy' }))
  await screen.findByRole('dialog', { name: 'Chạy thật bản đã xuất bản 7' })
  fail = true
  again(wf({ currentVersion: { id: 'v8', version: 8, createdAt: now } }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Chạy thật/ })).toBeNull())
  expect(screen.getByText(/Chưa tải được bản đã xuất bản mới/)).toBeTruthy()
})
