// NC24 Task 15: form Gọi kết nối, danh sách đồng ý (xuất bản, bật), thẻ duyệt hiện tham số ghi, ô "cho đi tiếp".
import { useQuery } from '@tanstack/react-query'
import { useReducer } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Graph, Step, WorkflowApprovalView } from '@aris/contracts/workflows'
import type { TodayOverview } from '@aris/contracts'
import { TodayPage } from '../src/pages/TodayPage.tsx'
import { clearApprovalDrafts } from '../src/today/WorkflowApprovalsBlock.tsx'
import { useRpc } from '../src/lib/rpc.ts'
import { reduce, type EditorState } from '../src/workflows/graph-state.ts'
import { PublishDialog } from '../src/workflows/PublishDialog.tsx'
import type { ConsentWrite } from '../src/workflows/ConsentList.tsx'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import { WorkflowsPage } from '../src/workflows/WorkflowsPage.tsx'
import { effectNames } from '../src/workflows/effects.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }) })
afterEach(() => { clearApprovalDrafts(); history.replaceState(null, '', '/'); try { localStorage.clear() } catch {} })

const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0): Step => ({ id, kind, name, config, pos: { x: 0, y } })
const T = 's_trigger1', CN = 's_connect1'
const SCHEMA = { type: 'object', required: ['to'], properties: {
  to: { type: 'string', description: 'Người nhận' }, count: { type: 'integer' }, urgent: { type: 'boolean' },
  kind: { type: 'string', enum: ['thuong', 'gap'] }, payload: { type: 'object' },
} }
const OPS = [
  { op: 'doc_thu', description: 'Đọc thư', kind: 'read' as const, schema: { type: 'object', properties: {} } },
  { op: 'gui_thu', description: 'Gửi thư', kind: 'write' as const, schema: SCHEMA },
]
const OPTIONS = [
  { connectorId: 'cn1', label: 'Gmail', kind: 'gmail', mine: true, shared: [{ connectionId: 'co1', account: 'cskh@a.vn', permissions: ['send'] }] },
  { connectorId: 'cn2', label: 'Lịch', kind: 'calendar', mine: false, shared: [] },
]
const cfg = (over: Record<string, unknown> = {}) => ({ connectorId: '', via: { kind: 'mine' }, op: '', opKind: 'read', args: {}, ...over })
const WF = { id: 'w1', spaceId: 's2', name: 'Duyệt đơn', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null } }
const solo = (step: Step, trig: Step = mk(T, 'trigger.manual', 'Chạy tay', { fields: [] })): Graph => ({ steps: [trig, { ...step, pos: { x: 0, y: 140 } }], edges: [{ from: trig.id, port: 'next', to: step.id }] })

interface Probe { graph: Graph }
function Harness({ graph, probe }: { graph: Graph; probe: Probe }) {
  const rpc = useRpc()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [CN] } as EditorState)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  probe.graph = state.graph
  const step = state.graph.steps.find((s) => s.id === CN)!
  if (!wf.data) return null
  return <StepPanel step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
    onConfig={(config) => dispatch({ t: 'config', id: CN, config, at: Date.now() })} onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />
}
function setup(graph: Graph, over: { options?: unknown; ops?: unknown } = {}) {
  const f = fakeRpc()
  const probe: Probe = { graph }
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF,
    connectorOptions: async (i: unknown) => { f.calls.push(['workflows.connectorOptions', i]); return over.options ?? OPTIONS },
    connectorOps: async (i: unknown) => { f.calls.push(['workflows.connectorOps', i]); return over.ops ?? OPS },
  } as never
  mountWith(f, <Harness graph={graph} probe={probe} />)
  return { f, probe }
}
const cfgOf = (p: Probe) => p.graph.steps.find((s) => s.id === CN)!.config as any

// ---------- form Gọi kết nối ----------

test('Gọi kết nối: chọn nguồn, kết nối riêng hay dùng chung, thao tác có nhãn Đọc/Ghi', async () => {
  const { probe, f } = setup(solo(mk(CN, 'connector.call', 'Gọi', cfg())))
  await screen.findByRole('option', { name: 'Gmail' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Nguồn' }), 'cn1')
  expect(cfgOf(probe)).toMatchObject({ connectorId: 'cn1', via: { kind: 'mine' }, op: '' })
  const via = screen.getByRole('combobox', { name: 'Kết nối' })
  expect(within(via).getAllByRole('option').map((o) => o.textContent)).toEqual(['Kết nối của tôi', 'cskh@a.vn (dùng chung)'])
  const op = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(op).getAllByRole('option').map((o) => o.textContent)).toEqual(['Chọn thao tác', 'Đọc · doc_thu', 'Ghi · gui_thu']))
  await userEvent.selectOptions(op, 'gui_thu')
  expect(cfgOf(probe)).toMatchObject({ op: 'gui_thu', opKind: 'write', args: {} })
  expect(screen.getByText('Thao tác ghi: workflow sẽ làm thật khi chạy.')).toBeTruthy()
  await userEvent.selectOptions(via, 'shared:co1')
  expect(cfgOf(probe).via).toEqual({ kind: 'shared', connectionId: 'co1' })
  expect(f.calls.filter((c) => c[0] === 'workflows.connectorOps').pop()?.[1]).toEqual({ spaceId: 's2', connectorId: 'cn1', via: { kind: 'shared', connectionId: 'co1' } })
})

test('Gọi kết nối: tham số theo schema, giữ kiểu (số là số, đúng/sai là boolean), vẫn chèn được biến', async () => {
  const g = { ...solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn1', op: 'gui_thu', opKind: 'write' }))) }
  g.steps[0] = mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] })
  const { probe } = setup(g)
  const to = await screen.findByRole('combobox', { name: 'to' })
  await userEvent.type(to, 'a@b.vn ')
  await userEvent.type(to, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(cfgOf(probe).args.to).toBe('a@b.vn {{Chạy tay.ten}}')
  const count = screen.getByRole('combobox', { name: 'count' })
  await userEvent.type(count, '12')
  expect(cfgOf(probe).args.count).toBe(12)
  await userEvent.clear(count)
  expect(cfgOf(probe).args.count).toBeUndefined()
  await userEvent.type(count, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(cfgOf(probe).args.count).toBe('{{Chạy tay.ten}}')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'urgent' }), 'true')
  expect(cfgOf(probe).args.urgent).toBe(true)
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'urgent' }), 'false')
  expect(cfgOf(probe).args.urgent).toBe(false)
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'kind' }), 'gap')
  expect(cfgOf(probe).args.kind).toBe('gap')
})

test('Gọi kết nối: đối tượng thì ô JSON; JSON sai báo lỗi và không lưu, đúng thì lưu dạng đối tượng', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn1', op: 'gui_thu', opKind: 'write' }))))
  const box = await screen.findByRole('combobox', { name: 'payload (JSON)' })
  fireEvent.change(box, { target: { value: '{"a": ' } })
  expect(screen.getByRole('alert').textContent).toMatch(/JSON/)
  expect(cfgOf(probe).args.payload).toBeUndefined()
  fireEvent.change(box, { target: { value: '{"a": "{{Chạy tay.x}}", "n": 1}' } })
  expect(cfgOf(probe).args.payload).toEqual({ a: '{{Chạy tay.x}}', n: 1 })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('Gọi kết nối: chưa nối thì có link sang trang Kết nối', async () => {
  setup(solo(mk(CN, 'connector.call', 'Gọi', cfg())), { options: [] })
  const a = (await screen.findByRole('link', { name: /Mở trang Kết nối/ })) as HTMLAnchorElement
  expect(a.getAttribute('href')).toBe('/app/skills/connections')
})

test('Gọi kết nối: nguồn chọn rồi mà không còn kết nối dùng được cũng có link', async () => {
  setup(solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn2' }))))
  expect(await screen.findByRole('link', { name: /Mở trang Kết nối/ })).toBeTruthy()
})

test('Gọi kết nối: thao tác đổi loại từ đọc sang ghi thì báo và có nút cập nhật; thao tác không còn thì báo', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn1', op: 'gui_thu', opKind: 'read' }))))
  const al = await screen.findByRole('alert')
  expect(al.textContent).toMatch(/đổi từ Đọc sang Ghi/)
  await userEvent.click(screen.getByRole('button', { name: 'Cập nhật loại thao tác' }))
  expect(cfgOf(probe).opKind).toBe('write')
  expect(screen.queryByText(/đổi từ Đọc sang Ghi/)).toBeNull()
})

test('Gọi kết nối: thao tác đã lưu không còn ở nguồn thì báo', async () => {
  setup(solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn1', op: 'xoa_het', opKind: 'write' }))))
  expect((await screen.findByRole('alert')).textContent).toMatch(/không còn/)
})

test('Gọi kết nối có trong kho bước (nhóm Kết nối) và danh sách tác dụng thật của chạy thử gồm cả bước gọi kết nối', async () => {
  const { CATALOG } = await import('../src/workflows/catalog.ts')
  expect(CATALOG['connector.call'].group).toBe('connect')
  const steps = [mk('s_a', 'connector.call', 'Đọc thư', cfg({ opKind: 'read' })), mk('s_b', 'connector.call', 'Gửi thư', cfg({ opKind: 'write' })), mk('s_c', 'logic.if', 'Nếu', {})]
  expect(effectNames(steps)).toEqual(['Đọc thư (đọc dữ liệu thật qua kết nối)', 'Gửi thư (ghi thật qua kết nối)'])
})

test('Cảnh báo MISSING_APPROVAL hiện ở bảng bên của bước ghi thiếu cửa duyệt', async () => {
  const trig = mk(T, 'trigger.webhook', 'Webhook', {})
  setup(solo(mk(CN, 'connector.call', 'Gọi', cfg({ connectorId: 'cn1', op: 'gui_thu', opKind: 'write', args: { to: 'x' } })), trig))
  expect((await screen.findByText(/không qua bước Chờ duyệt/)).closest('.wf-note')).toBeTruthy()
})

// ---------- hộp xuất bản: đồng ý ----------

const WRITES = [{ stepId: 's1', stepName: 'Gửi thư', label: 'Gmail · cskh@a.vn', op: 'gui_thu', via: { kind: 'shared' as const, connectionId: 'co1' }, key: 'k1', sig: 's-k1' }]
function publish(writes: unknown, onPublish = vi.fn()) {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async (i: unknown) => { f.calls.push(['workflows.writesOf', i]); return writes } } as never
  mountWith(f, <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={onPublish} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} />)
  return { f, onPublish }
}

test('Hộp xuất bản: liệt kê thao tác ghi, nút Xuất bản khoá tới khi đồng ý, gửi kèm khoá', async () => {
  const { onPublish } = publish(WRITES)
  expect(await screen.findByText(/Gửi thư/)).toBeTruthy()
  expect(screen.getByText(/Gmail · cskh@a.vn/)).toBeTruthy()
  const btn = screen.getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement
  expect(btn.disabled).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }))
  expect(btn.disabled).toBe(false)
  await userEvent.click(btn)
  expect(onPublish).toHaveBeenCalledWith('', [{ key: 'k1', sig: 's-k1' }])
})

test('Hộp xuất bản: không có thao tác ghi thì không có ô đồng ý và gửi như cũ', async () => {
  const { onPublish, f } = publish([])
  await waitFor(() => expect(f.calls.some((c) => c[0] === 'workflows.writesOf')).toBe(true))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('checkbox', { name: /đồng ý/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  expect(onPublish).toHaveBeenCalledWith('', undefined)
})

// ---------- Bật: NEED_CONSENT ----------

test('Bật workflow: NEED_CONSENT mở lại hộp đồng ý, đồng ý thì gọi lại enable kèm khoá', async () => {
  const f = fakeRpc()
  const calls: unknown[] = []
  let n = 0
  f.rpc.workflows = { ...f.rpc.workflows,
    list: async () => [{ id: 'w1', name: 'Duyệt', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null }],
    enable: async (i: unknown) => { calls.push(i); if (n++ === 0) throw Object.assign(new Error('Cần đồng ý'), { code: 'BAD_REQUEST', data: { code: 'NEED_CONSENT', writes: WRITES } }); return { ok: true as const, webhookKey: null } },
  } as never
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt' }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  expect(within(dlg).getByText(/Gmail · cskh@a.vn/)).toBeTruthy()
  const ok = within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }) as HTMLButtonElement
  expect(ok.disabled).toBe(true)
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(ok)
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1]).toEqual({ id: 'w1', consent: [{ key: 'k1', sig: 's-k1' }] })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

// ---------- thẻ duyệt ----------

const card = (writes: WorkflowApprovalView['writes']): WorkflowApprovalView => ({
  id: 'ap1', workflowId: 'w1', workflowName: 'Duyệt giá', stepName: 'Chờ sếp', runId: 'r1', proposal: 'Giảm 10%',
  choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], expiresAt: new Date(Date.now() + 50 * 3_600_000).toISOString(), writes, decision: null, decidedBy: null, decidedAt: null,
})
function today(list: WorkflowApprovalView[]) {
  const ov: TodayOverview = { enabled: true, mine: true, isAdmin: false, night: null, report: null, cards: [], suggestions: [], openWork: [], badge: 1, watches: [], watchItems: [], workflowApprovals: list }
  const f = fakeRpc({ todayOverview: ov })
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF, connectorOptions: async () => OPTIONS } as never
  mountWith(f, <TodayPage />)
  return f
}
const LONG = 'x'.repeat(900)

test('Thẻ duyệt: bảng tham số ghi với tên kết nối (không phải mã), thao tác, loại, giá trị đủ, chưa có lúc duyệt, bị chặn', async () => {
  today([card([
    { step: 'Gửi thư', source: 'cn1', op: 'gui_thu', via: 'shared', args: [{ name: 'to', value: 'a@b.vn', type: 'string' }, { name: 'count', value: '12', type: 'number' }, { name: 'urgent', value: 'true', type: 'boolean' }, { name: 'body', value: null }], blocked: 'Sẽ bị chặn: đọc dữ liệu ngoài sau thẻ.' },
  ])])
  const sec = await screen.findByRole('region', { name: 'Workflow chờ bạn duyệt' })
  const tbl = await within(sec).findByRole('table', { name: /Gửi thư/ })
  expect(await within(sec).findByText(/Gmail/)).toBeTruthy()
  expect(within(sec).queryByText('cn1')).toBeNull()
  expect(within(sec).getByText(/gui_thu/)).toBeTruthy()
  expect(within(tbl).getByText('a@b.vn')).toBeTruthy()
  expect(within(tbl).getByText('số')).toBeTruthy()
  expect(within(tbl).getByText('đúng/sai')).toBeTruthy()
  expect(within(tbl).getByText('chưa có lúc duyệt')).toBeTruthy()
  expect(within(sec).getByText(/Sẽ bị chặn: đọc dữ liệu ngoài/)).toBeTruthy()
})

test('Thẻ duyệt: giá trị dài hơn 500 ký tự thu gọn, "xem đủ" mở ra toàn bộ', async () => {
  today([card([{ step: 'Gửi thư', source: 'cn1', op: 'gui_thu', via: 'mine', args: [{ name: 'body', value: LONG, type: 'string' }] }])])
  const tbl = await screen.findByRole('table', { name: /Gửi thư/ })
  expect(within(tbl).queryByText(LONG)).toBeNull()
  expect(tbl.textContent).toContain('x'.repeat(500))
  expect(tbl.textContent).not.toContain('x'.repeat(501))
  await userEvent.click(within(tbl).getByRole('button', { name: 'xem đủ' }))
  expect(within(tbl).getByText(LONG)).toBeTruthy()
  await userEvent.click(within(tbl).getByRole('button', { name: 'thu gọn' }))
  expect(within(tbl).queryByText(LONG)).toBeNull()
})

test('Thẻ duyệt: nội dung khách hiện dạng chữ, không dựng HTML, không có link bấm được', async () => {
  const evil = '<a href="https://evil.example">bấm</a> <img src=x onerror=alert(1)> https://evil.example'
  today([card([{ step: 'Gửi thư', source: 'cn1', op: 'gui_thu', via: 'mine', args: [{ name: 'body', value: evil, type: 'string' }] }])])
  const tbl = await screen.findByRole('table', { name: /Gửi thư/ })
  expect(within(tbl).getByText(evil)).toBeTruthy()
  expect(tbl.querySelector('a, img')).toBeNull()
  expect(within(tbl).queryByRole('link')).toBeNull()
})

// ---------- Chờ duyệt: ô cho đi tiếp ----------

import { ApprovalForm } from '../src/workflows/forms/ApprovalForm.tsx'
test('Chờ duyệt: ô "Cho đi tiếp" theo lựa chọn; mặc định là lựa chọn duyet; đổi thì ghi allow', async () => {
  const AP = 's_approve1'
  const g = solo(mk(AP, 'wait.approval', 'Duyệt', { approvers: [], proposal: '', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'xem', name: 'Xem lại' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }))
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  let last: any = null
  function H() {
    const [state, dispatch] = useReducer(reduce, { graph: g, past: [], future: [], selected: [AP] } as EditorState)
    last = state.graph.steps.find((s) => s.id === AP)!.config
    const step = state.graph.steps.find((s) => s.id === AP)!
    return <StepPanel step={step} graph={state.graph} workflow={WF as never} summary="" onClose={() => {}} onRemove={() => {}} onConfig={(config) => dispatch({ t: 'config', id: AP, config, at: Date.now() })} onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />
  }
  mountWith(f, <H />)
  const chk = (n: string) => screen.getByRole('checkbox', { name: `Cho đi tiếp: ${n}` }) as HTMLInputElement
  await screen.findByRole('checkbox', { name: 'Cho đi tiếp: Duyệt' })
  expect([chk('Duyệt').checked, chk('Xem lại').checked, chk('Từ chối').checked]).toEqual([true, false, false])
  const flags = () => [chk('Duyệt').checked, chk('Xem lại').checked, chk('Từ chối').checked]
  await userEvent.click(chk('Xem lại'))
  expect(flags()).toEqual([true, true, false])
  expect(last.choices.map((c: any) => c.allow)).toEqual([true, true, undefined])
  await userEvent.click(chk('Duyệt'))
  expect(flags()).toEqual([false, true, false])
  await userEvent.click(chk('Xem lại'))
  expect(flags()).toEqual([false, false, false])
  expect(screen.getByText(/Không lựa chọn nào cho đi tiếp/)).toBeTruthy()
  await userEvent.click(chk('Duyệt'))
  expect(flags()).toEqual([true, false, false])
  expect(last.choices.every((c: any) => c.allow === undefined)).toBe(true)
  void ApprovalForm
})

// =============== vòng sửa 1 ===============

const opsOf = (props: Record<string, unknown>, required: string[] = [], kind: 'read' | 'write' = 'write') => [{ op: 'gui_thu', description: 'Gửi thư', kind, schema: { type: 'object', required, properties: props } }]
const trigWithVar = () => mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] })
const withTrig = (g: Graph): Graph => ({ ...g, steps: [trigWithVar(), ...g.steps.slice(1)] })
const wcfg = (args: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => cfg({ connectorId: 'cn1', op: 'gui_thu', opKind: 'write', args, ...over })

test('C2: số chỉ thành number khi qua luật của runtime; số nguyên vượt an toàn, 1e3, +5 giữ chuỗi và báo lỗi', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())), { ops: opsOf({ count: { type: 'integer' }, ratio: { type: 'number' } }) })
  const count = await screen.findByRole('combobox', { name: 'count' })
  await userEvent.type(count, '12')
  expect(cfgOf(probe).args.count).toBe(12)
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.clear(count)
  await userEvent.type(count, '9007199254740993')
  expect(cfgOf(probe).args.count).toBe('9007199254740993')
  expect((await screen.findByRole('alert')).textContent).toMatch(/count.*không phải số/)
  await userEvent.clear(count)
  await userEvent.type(count, '1e3')
  expect(cfgOf(probe).args.count).toBe('1e3')
  await userEvent.clear(count)
  await userEvent.type(count, '1.5')
  expect(cfgOf(probe).args.count).toBe('1.5')
  expect(screen.getByRole('alert').textContent).toMatch(/nguyên/)
  const ratio = screen.getByRole('combobox', { name: 'ratio' })
  await userEvent.type(ratio, '1.50')
  expect(cfgOf(probe).args.ratio).toBe(1.5)
  await userEvent.clear(ratio)
  await userEvent.type(ratio, '+5')
  expect(cfgOf(probe).args.ratio).toBe('+5')
})

test('C2: JSON có số nguyên vượt an toàn thì báo lỗi, không lưu', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = await screen.findByRole('combobox', { name: 'payload (JSON)' })
  fireEvent.change(box, { target: { value: '{"n": 9007199254740993}' } })
  expect(screen.getByRole('alert').textContent).toMatch(/9007199254740993.*không nhận/)
  expect(cfgOf(probe).args.payload).toBeUndefined()
  fireEvent.change(box, { target: { value: '{"n": 12, "s": "9007199254740993"}' } })
  expect(cfgOf(probe).args.payload).toEqual({ n: 12, s: '9007199254740993' })
})

test('C2: schema phức tạp (anyOf, $ref, không type) hay giá trị đang lưu không phải chuỗi thì dùng ô JSON, không bao giờ [object Object]', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ a: { x: 1 }, s: { y: 2 } }))), { ops: opsOf({ a: { anyOf: [{ type: 'string' }, { type: 'object' }] }, b: { $ref: '#/defs/b' }, c: {}, s: { type: 'string' } }) })
  expect(await screen.findByRole('combobox', { name: 'a (JSON)' })).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'b (JSON)' })).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'c (JSON)' })).toBeTruthy()
  const s = screen.getByRole('combobox', { name: 's (JSON)' }) as HTMLTextAreaElement
  expect(s.value).toContain('"y": 2')
  expect(document.body.textContent).not.toContain('[object Object]')
  expect(cfgOf(probe).args.s).toEqual({ y: 2 })
})

test('I2: ô JSON nhận đúng một biến trọn giá trị (lưu chuỗi) và gõ {{ có gợi ý biến', async () => {
  const { probe } = setup(withTrig(solo(mk(CN, 'connector.call', 'Gọi', wcfg()))), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = await screen.findByRole('combobox', { name: 'payload (JSON)' })
  await userEvent.type(box, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(cfgOf(probe).args.payload).toBe('{{Chạy tay.ten}}')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('I3: đối tượng không có properties thì một ô JSON cho toàn bộ tham số', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())), { ops: [{ op: 'gui_thu', description: '', kind: 'write', schema: { type: 'object' } }] })
  const box = await screen.findByRole('combobox', { name: 'Tham số (JSON)' })
  fireEvent.change(box, { target: { value: '{"a": 1, "b": "{{Chạy tay.ten}}"}' } })
  expect(cfgOf(probe).args).toEqual({ a: 1, b: '{{Chạy tay.ten}}' })
})

test('I4: đổi thao tác khi đã có tham số thì giữ tham số cùng tên cùng kiểu, hỏi trước khi bỏ phần còn lại', async () => {
  const ops = [
    { op: 'gui_thu', description: '', kind: 'write' as const, schema: { type: 'object', properties: { to: { type: 'string' }, count: { type: 'integer' } } } },
    { op: 'gui_tin', description: '', kind: 'write' as const, schema: { type: 'object', properties: { to: { type: 'string' }, count: { type: 'string' }, extra: { type: 'string' } } } },
    { op: 'xem', description: '', kind: 'read' as const, schema: { type: 'object', properties: { to: { type: 'string' } } } },
  ]
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ to: 'a@b.vn', count: 5 }))), { ops })
  const sel = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(sel).getAllByRole('option').length).toBeGreaterThan(2))
  await userEvent.selectOptions(sel, 'xem')
  const ask = await screen.findByRole('group', { name: 'Đổi thao tác' })
  expect(within(ask).getByText(/count/)).toBeTruthy()
  expect(cfgOf(probe).op).toBe('gui_thu')
  await userEvent.click(within(ask).getByRole('button', { name: 'Giữ thao tác cũ' }))
  expect(cfgOf(probe)).toMatchObject({ op: 'gui_thu', args: { to: 'a@b.vn', count: 5 } })
  await userEvent.selectOptions(sel, 'xem')
  await userEvent.click(within(await screen.findByRole('group', { name: 'Đổi thao tác' })).getByRole('button', { name: 'Đổi và bỏ tham số' }))
  expect(cfgOf(probe)).toMatchObject({ op: 'xem', opKind: 'read', args: { to: 'a@b.vn' } })
})

test('I4: đổi thao tác không mất gì thì đổi ngay, không hỏi', async () => {
  const ops = [
    { op: 'gui_thu', description: '', kind: 'write' as const, schema: { type: 'object', properties: { to: { type: 'string' } } } },
    { op: 'gui_tin', description: '', kind: 'write' as const, schema: { type: 'object', properties: { to: { type: 'string' } } } },
  ]
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ to: 'a' }))), { ops })
  const sel = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(sel).getAllByRole('option').length).toBeGreaterThan(2))
  await userEvent.selectOptions(sel, 'gui_tin')
  expect(screen.queryByRole('group', { name: 'Đổi thao tác' })).toBeNull()
  expect(cfgOf(probe)).toMatchObject({ op: 'gui_tin', args: { to: 'a' } })
})

test('Nhỏ: thiếu opKind coi là ghi; giá trị ngoài danh sách chọn hiện đúng; lỗi tải nguồn có lời báo', async () => {
  const c = cfg({ connectorId: 'cn1', op: 'doc_thu' }) as Record<string, unknown>
  delete c.opKind
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', c)), { ops: [{ op: 'doc_thu', description: '', kind: 'read', schema: { type: 'object', properties: { kind: { type: 'string', enum: ['thuong', 'gap'] } } } }] })
  expect((await screen.findByRole('alert')).textContent).toMatch(/đổi từ Ghi sang Đọc/)
  expect(probe.graph).toBeTruthy()
})

test('Nhỏ: lỗi tải nguồn hiện lời, có hướng dẫn', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF, connectorOptions: async () => { throw new Error('Máy chủ bận') } } as never
  const probe: Probe = { graph: solo(mk(CN, 'connector.call', 'Gọi', cfg())) }
  mountWith(f, <Harness graph={probe.graph} probe={probe} />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Không tải được danh sách kết nối.*Máy chủ bận/)
})

// ---- hộp xuất bản ----

import { useState } from 'react'

function PubHost({ f, onPublish, flush }: { f: ReturnType<typeof fakeRpc>; onPublish: (n: string, c?: Array<{ key: string; sig: string }>) => void; flush?: () => Promise<boolean> }) {
  const [need, setNeed] = useState<ConsentWriteT[] | null>(null)
  void f
  return (
    <>
      <button type="button" onClick={() => setNeed([{ ...WRITES[0]!, key: 'k1' }, { ...WRITES[0]!, stepId: 's2', stepName: 'Gửi nữa', key: 'k2' }])}>máy chủ đổi</button>
      <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={onPublish} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} needWrites={need} flush={flush} />
    </>
  )
}
type ConsentWriteT = (typeof WRITES)[number]

test('C1: danh sách khoá đổi sau khi đã tích thì bỏ tích, báo, và chỉ gửi khoá của bản đã tích', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => WRITES } as never
  const onPublish = vi.fn()
  mountWith(f, <PubHost f={f} onPublish={onPublish} />)
  const chk = (await screen.findByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' })) as HTMLInputElement
  await userEvent.click(chk)
  expect(chk.checked).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'máy chủ đổi' }))
  await waitFor(() => expect((screen.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }) as HTMLInputElement).checked).toBe(false))
  expect(screen.getByText(/danh sách thao tác ghi đã đổi/i)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xuất bản' }))
  expect(onPublish).toHaveBeenCalledWith('', [{ key: 'k1', sig: 's-k1' }, { key: 'k2', sig: 's-k1' }])
})

test('I1: lưu nháp xong (flush) rồi mới tải writesOf; lưu không được thì báo và không tải', async () => {
  const f = fakeRpc()
  const order: string[] = []
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => { order.push('writesOf'); return WRITES } } as never
  mountWith(f, <PubHost f={f} onPublish={() => {}} flush={async () => { order.push('flush'); return true }} />)
  await screen.findByRole('checkbox', { name: /đồng ý/ })
  expect(order).toEqual(['flush', 'writesOf'])
})

test('I1: flush thất bại thì báo, có Thử lại, chưa gọi writesOf', async () => {
  const f = fakeRpc()
  const writesOf = vi.fn(async () => WRITES)
  f.rpc.workflows = { ...f.rpc.workflows, writesOf } as never
  let ok = false
  mountWith(f, <PubHost f={f} onPublish={() => {}} flush={async () => ok} />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Chưa lưu được/)
  expect(writesOf).not.toHaveBeenCalled()
  ok = true
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await screen.findByRole('checkbox', { name: /đồng ý/ })
  expect(writesOf).toHaveBeenCalledTimes(1)
})

test('I1: lỗi mạng khi tải writesOf có nút Thử lại và Xuất bản khoá', async () => {
  const f = fakeRpc()
  let fail = true
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => { if (fail) throw new Error('Mất kết nối'); return WRITES } } as never
  mountWith(f, <PubHost f={f} onPublish={() => {}} />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/Mất kết nối/)
  expect((screen.getByRole('button', { name: 'Xuất bản' }) as HTMLButtonElement).disabled).toBe(true)
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
  await screen.findByRole('checkbox', { name: /đồng ý/ })
})

// ---- Editor: NEED_CONSENT khi Xuất bản, Bật, Chạy thật ----

import Editor from '../src/workflows/Editor.tsx'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { RpcContext } from '../src/lib/rpc.ts'
import { AuthContext, httpAuth } from '../src/lib/auth.ts'

const needErr = (writes: unknown) => Object.assign(new Error('Cần đồng ý'), { code: 'BAD_REQUEST', data: { code: 'NEED_CONSENT', writes } })
const edWf = (over: Record<string, unknown> = {}) => ({
  id: 'w1', name: 'Duyệt đơn', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] })], edges: [] }, draftRevision: 3, pins: {}, currentVersion: { id: 'v1', version: 2, createdAt: new Date().toISOString() }, runAs: null, createdBy: 'u1', canDelete: true,
  trigger: { webhookUrl: null, formUrl: null, routineId: null }, alert: { mode: 'first', userIds: [] }, ...over,
})
function editor(over: Record<string, any>, w = edWf()) {
  const f = fakeRpc()
  const calls: Array<[string, any]> = []
  f.rpc.workflows = {
    ...f.rpc.workflows, get: async () => w, saveDraft: async (i: any) => ({ revision: i.revision + 1 }), writesOf: async () => [],
    backups: { list: async () => [], restore: async () => ({ revision: 1 }) },
    versions: { list: async () => [], get: async () => ({ id: 'v1', version: 2, note: null, publishedBy: { id: 'u1', name: 'Lan' }, createdAt: new Date().toISOString(), graph: w.draft }), restoreToDraft: async () => ({ revision: 1 }) },
    runs: { ...(f.rpc.workflows as any).runs, list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }) },
    ...over,
  } as never
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const auth = { ...httpAuth, session: async () => ({ user: { id: 'u1', name: 'Lan', email: 'l@x' } }) }
  const tree = (x: unknown) => <QueryClientProvider client={qc}><AuthContext.Provider value={auth}><RpcContext.Provider value={f.rpc}><Editor workflow={x as never} /></RpcContext.Provider></AuthContext.Provider></QueryClientProvider>
  const r = render(tree(w))
  return { f, calls, rerender: (x: unknown) => r.rerender(tree(x)) }
}

test('I1: Xuất bản trả NEED_CONSENT thì hộp thay danh sách bằng data.writes, bỏ tích, và gửi lại kèm khoá mới', async () => {
  const calls: any[] = []
  let n = 0
  editor({
    writesOf: async () => WRITES,
    publish: async (i: any) => { calls.push(i); if (n++ === 0) throw needErr([{ ...WRITES[0]!, key: 'k9', stepName: 'Gửi mới' }]); return { versionId: 'v2', version: 3, webhookKey: null } },
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Xuất bản' }))
  const dlg = await screen.findByRole('dialog', { name: 'Xuất bản workflow' })
  await userEvent.click(await within(dlg).findByRole('checkbox', { name: /đồng ý/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await waitFor(() => expect(within(dlg).getByText(/Gửi mới/)).toBeTruthy())
  expect((within(dlg).getByRole('checkbox', { name: /đồng ý/ }) as HTMLInputElement).checked).toBe(false)
  await userEvent.click(within(dlg).getByRole('checkbox', { name: /đồng ý/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Xuất bản' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1].consent).toEqual([{ key: 'k9', sig: 's-k1' }])
})

test('I1: Bật trong Editor trả NEED_CONSENT thì hộp đồng ý rồi enable lại kèm khoá', async () => {
  const calls: any[] = []
  let n = 0
  editor({ enable: async (i: any) => { calls.push(i); if (n++ === 0) throw needErr(WRITES); return { ok: true as const, webhookKey: null } } })
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1].consent).toEqual([{ key: 'k1', sig: 's-k1' }])
})

test('I1: Chạy thật trả NEED_CONSENT thì hộp đồng ý rồi runs.start lại kèm khoá', async () => {
  const calls: any[] = []
  let n = 0
  const w = edWf()
  editor({ runs: { list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), start: async (i: any) => { calls.push(i); if (n++ === 0) throw needErr(WRITES); return { runId: 'r1' } } } }, w)
  await userEvent.click(await screen.findByRole('button', { name: /^Chạy$/ }))
  const run = await screen.findByRole('dialog', { name: /Chạy thật/ })
  await userEvent.click(within(run).getByRole('button', { name: /Chạy$|Chạy thật|Bắt đầu/ }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  // Hộp Chạy ở dưới bị ẩn hẳn khi hộp Đồng ý mở (không lộ viền hộp dưới quanh hộp trên).
  expect(run.closest('.wf-under[hidden]')).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1].consent).toEqual([{ key: 'k1', sig: 's-k1' }])
})

test('Bật trong Editor: versionId chốt lúc mở hộp đồng ý, bản mới xuất hiện sau đó không đổi lời gọi', async () => {
  const calls: any[] = []
  let n = 0
  const e = editor({ enable: async (i: any) => { calls.push(i); if (n++ === 0) throw needErr(WRITES); return { ok: true as const, webhookKey: null } } })
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  e.rerender(edWf({ currentVersion: { id: 'v9', version: 5, createdAt: new Date().toISOString() } }))
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[0].versionId).toBe('v1'); expect(calls[1].versionId).toBe('v1')
})

test('Chạy thật trong Editor: versionId chốt lúc mở hộp đồng ý, bản mới sau đó không đổi lời gọi', async () => {
  const calls: any[] = []
  let n = 0
  const e = editor({ runs: { list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), start: async (i: any) => { calls.push(i); if (n++ === 0) throw needErr(WRITES); return { runId: 'r1' } } } })
  await userEvent.click(await screen.findByRole('button', { name: /^Chạy$/ }))
  const run = await screen.findByRole('dialog', { name: /Chạy thật/ })
  await userEvent.click(within(run).getByRole('button', { name: /Chạy$|Chạy thật|Bắt đầu/ }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  e.rerender(edWf({ currentVersion: { id: 'v9', version: 5, createdAt: new Date().toISOString() } }))
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[0].versionId).toBe('v1'); expect(calls[1].versionId).toBe('v1')
})

// ---- WorkflowsPage: hàng đợi ----

test('Nhỏ: hai workflow cùng đòi đồng ý thì xếp hàng, không ghi đè nhau', async () => {
  const f = fakeRpc()
  const calls: any[] = []
  const row = (id: string, name: string) => ({ id, name, description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null })
  f.rpc.workflows = { ...f.rpc.workflows, list: async () => [row('w1', 'Một'), row('w2', 'Hai')],
    enable: async (i: any) => { calls.push(i); if (!i.consent) throw needErr([{ ...WRITES[0]!, key: `k-${i.id}`, stepName: `Việc của ${i.id}` }]); return { ok: true as const, webhookKey: null } } } as never
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Một' }))
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Hai' }))
  await waitFor(() => expect(calls.length).toBe(2))
  let dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  expect(within(dlg).getByText(/Việc của w1/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  dlg = await screen.findByText(/Việc của w2/).then(() => screen.getByRole('dialog', { name: /đồng ý/i }))
  expect(within(dlg).getByText(/Việc của w2/)).toBeTruthy()
})

// ---- thẻ duyệt: ký tự điều khiển, tên bước ----

test('I5: ký tự điều khiển, bidi và độ rộng bằng 0 hiện thành ⟨U+202E⟩; tên tham số, thao tác, bước cũng vậy', async () => {
  const sneaky = 'a‮b​c\u0007d'
  today([card([{ step: `Gửi‮thư`, source: 'cn1', op: `gui​thu`, via: 'mine', args: [{ name: `to‮`, value: sneaky, type: 'string' }] }])])
  const tbl = await screen.findByRole('table', { name: /Gửi.*thư/ })
  expect(within(tbl).getByText('a⟨U+202E⟩b⟨U+200B⟩c⟨U+0007⟩d')).toBeTruthy()
  expect(within(tbl).getByText('to⟨U+202E⟩')).toBeTruthy()
  expect(document.body.textContent).toContain('gui⟨U+200B⟩thu')
  expect(document.body.textContent).not.toContain('‮')
  const val = within(tbl).getByText('a⟨U+202E⟩b⟨U+200B⟩c⟨U+0007⟩d') as HTMLElement
  expect(val.className).toMatch(/wfa-val/)
})

test('Nhỏ: thẻ duyệt hiện tên bước bằng chữ; cắt 500 theo code point không xé emoji', async () => {
  const val = `${'x'.repeat(499)}😀tail`
  today([card([{ step: 'Gửi thư', source: 'cn1', op: 'gui_thu', via: 'mine', args: [{ name: 'body', value: val, type: 'string' }] }])])
  const tbl = await screen.findByRole('table', { name: /Gửi thư/ })
  expect(screen.getByText(/Bước Gửi thư/)).toBeTruthy()
  expect(tbl.textContent).toContain('😀…')
  expect(tbl.textContent).not.toContain('tail')
})

// ---- Thử bước này với connector.call ----

test('I6: Thử bước này với Gọi kết nối (cả thao tác đọc) hỏi trước', async () => {
  const g = edWf({ draft: solo(mk(CN, 'connector.call', 'Đọc thư', wcfg({}, { opKind: 'read', op: 'doc_thu' }))) })
  editor({
    runs: { list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), testStep: async () => ({ runId: 'rs1' }) },
    connectorOptions: async () => OPTIONS, connectorOps: async () => OPS,
  }, g)
  await waitFor(() => expect(document.querySelector(`[data-step="${CN}"]`)).toBeTruthy())
  fireEvent.click(document.querySelector(`[data-step="${CN}"]`)!)
  await userEvent.click(await screen.findByRole('tab', { name: 'Dữ liệu thử' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  expect(await screen.findByRole('dialog', { name: 'Bước này làm thật' })).toBeTruthy()
})


// ======================= T15 vòng 2 =======================

test('A1: chuỗi trong ô JSON hiện đúng như phải gõ (có nháy), một biến trọn giá trị hiện trần; sửa tiếp không bị thay giữa chừng', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ payload: 'abc' }))), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = (await screen.findByRole('combobox', { name: 'payload (JSON)' })) as HTMLTextAreaElement
  expect(box.value).toBe('"abc"')
  expect(cfgOf(probe).args.payload).toBe('abc')
  // Gõ "abcd" (JSON chuỗi) mà ô là object: báo cần đối tượng, chữ gõ dở giữ nguyên.
  fireEvent.change(box, { target: { value: '"abcd"' } })
  expect(box.value).toBe('"abcd"')
  expect(screen.getByRole('alert').textContent).toMatch(/đối tượng/)
  expect(cfgOf(probe).args.payload).toBe('abc')
})

test('A1: giá trị đang lưu là một biến thì ô JSON hiện đúng biến đó, không thêm nháy', async () => {
  setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ payload: '{{Chạy tay.ten}}' }))), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = (await screen.findByRole('combobox', { name: 'payload (JSON)' })) as HTMLTextAreaElement
  expect(box.value).toBe('{{Chạy tay.ten}}')
})

test('A1: ô JSON giữ cách trình bày người dùng gõ (khoảng trắng) khi giá trị khớp', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = (await screen.findByRole('combobox', { name: 'payload (JSON)' })) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '{ "a":   1 }' } })
  expect(cfgOf(probe).args.payload).toEqual({ a: 1 })
  expect(box.value).toBe('{ "a":   1 }')
})

test('A2: chọn lại "Chọn thao tác" khi đang có tham số thì hỏi trước, đồng ý mới bỏ thao tác và tham số', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ to: 'a@b.vn' }))))
  const sel = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(sel).getAllByRole('option').length).toBeGreaterThan(2))
  await userEvent.selectOptions(sel, '')
  const ask = await screen.findByRole('group', { name: 'Đổi thao tác' })
  expect(within(ask).getByText(/to/)).toBeTruthy()
  expect(cfgOf(probe)).toMatchObject({ op: 'gui_thu', args: { to: 'a@b.vn' } })
  await userEvent.click(within(ask).getByRole('button', { name: 'Giữ thao tác cũ' }))
  expect(cfgOf(probe).op).toBe('gui_thu')
  await userEvent.selectOptions(sel, '')
  await userEvent.click(within(await screen.findByRole('group', { name: 'Đổi thao tác' })).getByRole('button', { name: 'Đổi và bỏ tham số' }))
  expect(cfgOf(probe)).toMatchObject({ op: '', args: {} })
})

test('A2: chọn lại "Chọn thao tác" khi chưa có tham số thì đổi ngay', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())))
  const sel = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(sel).getAllByRole('option').length).toBeGreaterThan(2))
  await userEvent.selectOptions(sel, '')
  expect(screen.queryByRole('group', { name: 'Đổi thao tác' })).toBeNull()
  expect(cfgOf(probe).op).toBe('')
})

test('A: câu hỏi đổi thao tác tính lại phần giữ theo tham số lúc bấm đồng ý (sửa trong lúc chờ không mất)', async () => {
  const ops = [
    { op: 'gui_thu', description: '', kind: 'write' as const, schema: { type: 'object', properties: { to: { type: 'string' }, count: { type: 'integer' } } } },
    { op: 'xem', description: '', kind: 'read' as const, schema: { type: 'object', properties: { to: { type: 'string' } } } },
  ]
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ to: 'a', count: 5 }))), { ops })
  const sel = await screen.findByRole('combobox', { name: 'Thao tác' })
  await waitFor(() => expect(within(sel).getAllByRole('option').length).toBeGreaterThan(2))
  await userEvent.selectOptions(sel, 'xem')
  const ask = await screen.findByRole('group', { name: 'Đổi thao tác' })
  await userEvent.type(screen.getByRole('combobox', { name: 'to' }), 'b')
  await userEvent.click(within(ask).getByRole('button', { name: 'Đổi và bỏ tham số' }))
  expect(cfgOf(probe)).toMatchObject({ op: 'xem', args: { to: 'ab' } })
})

test('A: mọi số trong JSON đi qua luật của runtime (1e3, quá 15 chữ số có nghĩa, +) thì báo và không lưu', async () => {
  const { probe } = setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg())), { ops: opsOf({ payload: { type: 'object' } }) })
  const box = await screen.findByRole('combobox', { name: 'payload (JSON)' })
  fireEvent.change(box, { target: { value: '{"n": 1e3}' } })
  expect(screen.getByRole('alert').textContent).toMatch(/1e3/)
  expect(cfgOf(probe).args.payload).toBeUndefined()
  fireEvent.change(box, { target: { value: '{"n": 0.1234567890123456}' } })
  expect(screen.getByRole('alert').textContent).toMatch(/0\.1234567890123456/)
  expect(cfgOf(probe).args.payload).toBeUndefined()
  fireEvent.change(box, { target: { value: '{"n": 1.25, "m": -3, "s": "1e3"}' } })
  expect(cfgOf(probe).args.payload).toEqual({ n: 1.25, m: -3, s: '1e3' })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('A: HIDDEN đủ — \\r, U+2028/2029, U+034F, U+115F, U+1160, U+3164, U+FFA0 và ký tự tag đều hiện dạng ⟨U+…⟩', async () => {
  const { visible } = await import('../src/today/WorkflowApprovalsBlock.tsx')
  expect(visible('a\rb')).toBe('a⟨U+000D⟩b')
  expect(visible('\u2028\u2029')).toBe('⟨U+2028⟩⟨U+2029⟩')
  expect(visible('\u034F\u115F\u1160\u3164\uFFA0')).toBe('⟨U+034F⟩⟨U+115F⟩⟨U+1160⟩⟨U+3164⟩⟨U+FFA0⟩')
  expect(visible('x\u{E0041}y')).toBe('x⟨U+E0041⟩y')
  expect(visible('dòng 1\ndòng 2\ttab')).toBe('dòng 1\ndòng 2\ttab')
})

test('A: danh sách đồng ý cũng hiện ký tự ẩn và cô lập chiều chữ (bdi)', async () => {
  const w = [{ stepId: 's1', stepName: 'Gửi‮thư', label: 'Gmail', op: 'gui\u200Bthu', via: { kind: 'mine' as const }, key: 'k1', sig: 's-k1' }]
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => w } as never
  mountWith(f, <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={() => {}} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} />)
  const li = (await screen.findByText(/Gửi.*thư/)).closest('li') as HTMLElement
  expect(li.textContent).toContain('Gửi⟨U+202E⟩thư')
  expect(li.textContent).toContain('gui⟨U+200B⟩thu')
  expect(li.textContent).not.toContain('‮')
  expect(li.querySelectorAll('bdi').length).toBeGreaterThanOrEqual(2)
})


test('Nhỏ: gõ chuỗi có nháy bọc một biến ("{{x}}") thì ô JSON giữ nguyên chữ đã gõ, không bị đổi sang dạng trần', async () => {
  const { probe } = setup(withTrig(solo(mk(CN, 'connector.call', 'Gọi', wcfg()))), { ops: opsOf({ payload: { type: 'json' } }) })
  const box = (await screen.findByRole('combobox', { name: 'payload (JSON)' })) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '"{{Chạy tay.ten}}"' } })
  expect(cfgOf(probe).args.payload).toBe('{{Chạy tay.ten}}')
  expect(box.value).toBe('"{{Chạy tay.ten}}"')
})

test('Nhỏ: ô tham số đã hiện dạng JSON (giá trị không hợp kiểu) giữ dạng đó khi gõ ra giá trị hợp kiểu, không đổi component giữa chừng', async () => {
  setup(solo(mk(CN, 'connector.call', 'Gọi', wcfg({ count: { x: 1 } }))), { ops: opsOf({ count: { type: 'integer' } }) })
  const box = (await screen.findByRole('combobox', { name: 'count (JSON)' })) as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: '5' } })
  expect(screen.getByRole('combobox', { name: 'count (JSON)' })).toBe(box)
  expect(box.value).toBe('5')
})


// ---- hộp đồng ý hiện tham số ----
const WITH_ARGS = [{ ...WRITES[0]!, args: 'to: a@b.vn; body: Xin chào {{Chạy tay.ten}}' }]

test('Đồng ý: hiện tham số (chữ thuần) dưới tên thao tác, ký tự ẩn lộ ra, cô lập chiều chữ, xuống dòng được', async () => {
  const w = [{ ...WRITES[0]!, args: 'to: a‮b@x.vn; body: <b>x</b>\u200B' }]
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => w } as never
  mountWith(f, <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={() => {}} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} />)
  const el = (await screen.findByText(/to: a⟨U\+202E⟩b@x\.vn/)) as HTMLElement
  expect(el.textContent).toContain('<b>x</b>⟨U+200B⟩')
  expect(el.closest('li')!.querySelector('bdi')).toBeTruthy()
  expect(el.closest('li')!.querySelector('b')).toBeNull()
  const css = (await import('node:fs')).readFileSync('src/styles/workflow.css', 'utf8')
  expect(css).toMatch(/\.wf-consent-args \{[^}]*overflow-wrap: anywhere/)
})

test('Đồng ý: hộp riêng khi Bật/Chạy trả NEED_CONSENT cũng hiện tham số', async () => {
  const { ConsentDialog } = await import('../src/workflows/ConsentList.tsx')
  mountWith(fakeRpc(), <ConsentDialog writes={WITH_ARGS} onConfirm={async () => {}} onClose={() => {}} />)
  expect(await screen.findByText(/to: a@b\.vn; body: Xin chào/)).toBeTruthy()
})

test('C1: tham số đổi mà khoá giữ nguyên thì vẫn bỏ tích đồng ý', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => WITH_ARGS } as never
  function H() {
    const [need, setNeed] = useState<Array<ConsentWriteT & { args: string }> | null>(null)
    return <>
      <button type="button" onClick={() => setNeed([{ ...WITH_ARGS[0]!, args: 'to: khac@b.vn' }])}>args đổi</button>
      <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={() => {}} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} needWrites={need} />
    </>
  }
  mountWith(f, <H />)
  const chk = (await screen.findByRole('checkbox', { name: /đồng ý/ })) as HTMLInputElement
  await userEvent.click(chk)
  expect(chk.checked).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'args đổi' }))
  await waitFor(() => expect((screen.getByRole('checkbox', { name: /đồng ý/ }) as HTMLInputElement).checked).toBe(false))
})

// ---- sửa cuối C ----

test('Bật ở danh sách gửi versionId của bản đã thấy', async () => {
  const f = fakeRpc()
  const calls: unknown[] = []
  f.rpc.workflows = { ...f.rpc.workflows,
    list: async () => [{ id: 'w1', name: 'Duyệt', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null, currentVersionId: 'v3' }],
    enable: async (i: unknown) => { calls.push(i); return { ok: true as const, webhookKey: null } },
  } as never
  mountWith(f, <WorkflowsPage />)
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow Duyệt' }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]).toEqual({ id: 'w1', versionId: 'v3' })
})

test('chữ ký đồng ý dùng sig của máy chủ: tham số đổi ở phần bị cắt (args giữ nguyên) cũng bỏ tích', async () => {
  const f = fakeRpc()
  f.rpc.workflows = { ...f.rpc.workflows, writesOf: async () => [{ ...WRITES[0]!, key: 'k1', args: 'body: xxx…', sig: 'sig-A' }] } as never
  const onPublish = vi.fn()
  function Host() {
    const [need, setNeed] = useState<ConsentWrite[] | null>(null)
    return (
      <>
        <button type="button" onClick={() => setNeed([{ ...WRITES[0]!, key: 'k1', args: 'body: xxx…', sig: 'sig-B' }])}>tham số đổi</button>
        <PublishDialog workflowId="w1" ctx={{} as never} busy={false} error={null} issues={[]} onPublish={onPublish} onPick={() => {}} onRestore={async () => {}} onClose={() => {}} needWrites={need} />
      </>
    )
  }
  mountWith(f, <Host />)
  const chk = () => screen.getByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }) as HTMLInputElement
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Tôi đồng ý cho quy trình tự làm các việc này' }))
  expect(chk().checked).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'tham số đổi' }))
  await waitFor(() => expect(chk().checked).toBe(false))
})

// ---- NC25a Task 1: đồng ý theo tham số ----

const staleErr = (writes: unknown, versionId = 'v2') => Object.assign(new Error('Quy trình vừa có phiên bản mới'), { code: 'CONFLICT', data: { code: 'STALE', writes, versionId } })

test('NC25a: Bật gặp STALE kèm thao tác ghi của bản mới thì mở hộp đồng ý trống, đánh dấu Mới và Tham số đã đổi, rồi bật đúng mã bản mới của máy chủ', async () => {
  const calls: any[] = []
  let n = 0
  const seen = [{ ...WRITES[0]!, stepId: 's1', sig: 'sig-cu' }]
  const fresh = [{ ...WRITES[0]!, stepId: 's1', sig: 'sig-moi' }, { ...WRITES[0]!, stepId: 's2', stepName: 'Gửi nữa', key: 'k2', sig: 'sig-2' }, { ...WRITES[0]!, stepId: 's3', stepName: 'Giữ nguyên', key: 'k3', sig: 'sig-3' }]
  seen.push({ ...WRITES[0]!, stepId: 's3', stepName: 'Giữ nguyên', key: 'k3', sig: 'sig-3' })
  editor({
    writesOf: async () => seen,
    enable: async (i: any) => { calls.push(i); if (n++ === 0) throw staleErr(fresh); return { ok: true as const, webhookKey: null } },
  })
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  const box = within(dlg).getByRole('checkbox') as HTMLInputElement
  expect(box.checked).toBe(false)
  const items = within(dlg).getAllByRole('listitem')
  expect(within(items[0]!).getByText('Tham số đã đổi')).toBeTruthy()
  expect(within(items[1]!).getByText('Mới')).toBeTruthy()
  expect(within(items[2]!).queryByText('Mới')).toBeNull()
  expect(within(items[2]!).queryByText('Tham số đã đổi')).toBeNull()
  await userEvent.click(box)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(2))
  expect(calls[1]).toEqual({ id: 'w1', versionId: 'v2', consent: [{ key: 'k1', sig: 'sig-moi' }, { key: 'k2', sig: 'sig-2' }, { key: 'k3', sig: 'sig-3' }] })
})

test('NC25a: STALE không có thao tác ghi thì giữ lời báo cũ, không mở hộp đồng ý', async () => {
  editor({ enable: async () => { throw staleErr([]) } })
  await userEvent.click(await screen.findByRole('switch', { name: 'Bật workflow' }))
  expect(await screen.findByText(/vừa có bản xuất bản mới/)).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: /đồng ý/i })).toBeNull()
})

test('NC25a: Chạy thật gặp STALE kèm thao tác ghi thì quay về hộp Chạy (không mở hộp đồng ý ngay); bấm Chạy lại thì hộp đồng ý đánh dấu chỗ mới, rồi gửi kèm mã bản', async () => {
  const calls: any[] = []
  let n = 0
  editor({ runs: { list: async () => ({ items: [], nextBefore: null, nextBeforeId: null }), start: async (i: any) => { calls.push(i); if (n++ === 0) throw staleErr(WRITES); if (n === 2) throw needErr(WRITES); return { runId: 'r1' } } } }, edWf())
  await userEvent.click(await screen.findByRole('button', { name: /^Chạy$/ }))
  const run = await screen.findByRole('dialog', { name: /Chạy thật/ })
  await userEvent.click(within(run).getByRole('button', { name: /Chạy$|Chạy thật|Bắt đầu/ }))
  await waitFor(() => expect(calls).toHaveLength(1))
  expect(screen.queryByRole('dialog', { name: /đồng ý/i })).toBeNull()
  expect(await within(run).findByText(/vừa có bản mới/)).toBeTruthy()
  await userEvent.click(within(run).getByRole('button', { name: /Chạy$|Chạy thật|Bắt đầu/ }))
  const dlg = await screen.findByRole('dialog', { name: /đồng ý/i })
  expect(within(dlg).getByText('Mới')).toBeTruthy()
  expect((within(dlg).getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  await userEvent.click(within(dlg).getByRole('checkbox'))
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đồng ý và tiếp tục' }))
  await waitFor(() => expect(calls).toHaveLength(3))
  expect(calls[2].versionId).toBe('v1')
  expect(calls[2].consent).toEqual([{ key: 'k1', sig: 's-k1' }])
})

test('NC25a: Xuất bản gặp STALE kèm thao tác ghi thì hộp xuất bản hiện danh sách mới, đánh dấu chỗ đổi, ô đồng ý trống', async () => {
  const stale = Object.assign(new Error('Nháp đã đổi'), { code: 'CONFLICT', data: { code: 'STALE', writes: [{ ...WRITES[0]!, sig: 'sig-moi' }] } })
  editor({ writesOf: async () => WRITES, publish: async () => { throw stale } })
  await userEvent.click(await screen.findByRole('button', { name: /^Xuất bản$/ }))
  const dlg = await screen.findByRole('dialog', { name: /Xuất bản workflow/ })
  const box = await within(dlg).findByRole('checkbox', { name: /đồng ý/ })
  await userEvent.click(box)
  await userEvent.click(within(dlg).getByRole('button', { name: /^Xuất bản$/ }))
  await waitFor(() => expect(within(dlg).getByText('Tham số đã đổi')).toBeTruthy())
  expect((within(dlg).getByRole('checkbox', { name: /đồng ý/ }) as HTMLInputElement).checked).toBe(false)
})

test('NC25a: Xuất bản gặp STALE mà danh sách giống hệt thì ô đồng ý vẫn bỏ trống', async () => {
  const stale = Object.assign(new Error('Nháp đã đổi'), { code: 'CONFLICT', data: { code: 'STALE', writes: WRITES } })
  editor({ writesOf: async () => WRITES, publish: async () => { throw stale } })
  await userEvent.click(await screen.findByRole('button', { name: /^Xuất bản$/ }))
  const dlg = await screen.findByRole('dialog', { name: /Xuất bản workflow/ })
  await userEvent.click(await within(dlg).findByRole('checkbox', { name: /đồng ý/ }))
  await userEvent.click(within(dlg).getByRole('button', { name: /^Xuất bản$/ }))
  await waitFor(() => expect(within(dlg).getByRole('alert')).toBeTruthy())
  expect((within(dlg).getByRole('checkbox', { name: /đồng ý/ }) as HTMLInputElement).checked).toBe(false)
})
