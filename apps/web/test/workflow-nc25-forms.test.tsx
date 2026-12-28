// NC25a Task 13: canvas và form cho Lặp, Gọi workflow, Song song/Gộp, Trả kết quả, kích hoạt Được gọi.
import { useReducer } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useQuery } from '@tanstack/react-query'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { regionsOf, validateGraph, graphNamesToIds, type Graph, type Step } from '@aris/contracts/workflows'
import { useRpc } from '../src/lib/rpc.ts'
import { CATALOG } from '../src/workflows/catalog.ts'
import { Palette } from '../src/workflows/Palette.tsx'
import { ADD_GAP_Y, pasteSize, reduce, summaryOf, type EditorState } from '../src/workflows/graph-state.ts'
import { branchFrames, openBranchEdges } from '../src/workflows/BranchLayer.tsx'
import { effectNames, hasInnerEffects } from '../src/workflows/effects.ts'
import { portLabel } from '../src/workflows/run-graph.ts'
import { varOptions } from '../src/workflows/vars.ts'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import Editor from '../src/workflows/Editor.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
const media = (phone: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: phone && q.includes('max-width: 767px'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
afterEach(() => { cleanup(); history.replaceState(null, '', '/'); try { localStorage.clear() } catch {} })

const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0, x = 0): Step => ({ id, kind, name, config, pos: { x, y } })
const T = 's_trigger1', P = 's_paralle1', J = 's_joinstp1', A = 's_brancha1', B = 's_branchb1', RD = 's_tabread1', EACH = 's_eachstp1', CALL = 's_callstp1', RET = 's_retstep1', APR = 's_approva1', BOT = 's_botstep1'
const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({ id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [] })
const dataTables = [table('t1', 'Khách hàng', [{ id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_email', name: 'Email', type: 'text' }, { id: 'c_no', name: 'Còn nợ', type: 'number' }])] as never
const WF = { id: 'w1', spaceId: 's2', name: 'Nhắc công nợ', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null }, alert: { mode: 'first', userIds: [] }, canDelete: true }
const trig = () => mk(T, 'trigger.manual', 'Mỗi sáng', { fields: [] })
const par = (branches = [{ key: 'cong_no', name: 'Công nợ' }, { key: 'soan_loi', name: 'Soạn lời' }]) => mk(P, 'flow.parallel', 'Chuẩn bị', { branches }, 140)
const join = () => mk(J, 'flow.join', 'Gộp', { parallelId: P }, 560)
const s0 = (g: Graph): EditorState => ({ graph: g, past: [], future: [], selected: [] })
const parGraph = (): Graph => ({
  steps: [trig(), par(), mk(A, 'table.read', 'Tra công nợ', { tableId: 't1', match: 'all', filters: [], sort: [], limit: 20, columns: [] }, 280, -150), mk(B, 'bot.task', 'Soạn lời nhắc', { botId: 'b1', instruction: 'x', fields: [], timeoutMin: 60 }, 280, 150), join()],
  edges: [{ from: T, port: 'next', to: P }, { from: P, port: 'cong_no', to: A }, { from: P, port: 'soan_loi', to: B }],
})

// ---------- bảng chọn và đồ ----------

test('bảng chọn: nhóm Điều khiển có Lặp, Gọi workflow, Song song, Gộp, Trả kết quả; kích hoạt có Được gọi', () => {
  render(<Palette onPick={() => {}} />)
  const flow = screen.getByRole('region', { name: 'Điều khiển' })
  for (const k of ['flow.each', 'flow.call', 'flow.parallel', 'flow.join', 'flow.return'] as const) expect(within(flow).getByRole('button', { name: CATALOG[k].name }), k).toBeTruthy()
  expect(within(screen.getByRole('region', { name: 'Kích hoạt' })).getByRole('button', { name: 'Được gọi' })).toBeTruthy()
})

test('thêm Song song tự thêm Gộp gắn với nó, đồ ảo hợp lệ; một lần hoàn tác bỏ cả hai', () => {
  const g: Graph = { steps: [trig()], edges: [] }
  const s1 = reduce(s0(g), { t: 'add', kind: 'flow.parallel', pos: { x: 0, y: 0 }, from: { stepId: T, port: 'next' } })
  expect(s1.graph.steps.map((s) => s.kind)).toEqual(['trigger.manual', 'flow.parallel', 'flow.join'])
  const [, p, j] = s1.graph.steps
  expect((j!.config as { parallelId: string }).parallelId).toBe(p!.id)
  expect(j!.pos.y).toBeGreaterThanOrEqual(p!.pos.y + ADD_GAP_Y)
  expect(s1.selected).toEqual([p!.id])
  expect(regionsOf(s1.graph).issues).toEqual([])
  expect(validateGraph(graphNamesToIds(s1.graph)).filter((i) => i.code === 'BRANCH_INVALID')).toEqual([])
  const back = reduce(s1, { t: 'undo' })
  expect(back.graph).toEqual(g)
  expect(reduce(back, { t: 'redo' }).graph.steps).toHaveLength(3)
})

test('xoá Song song thì bỏ cả Gộp của nó (một mục lịch sử); Gộp thêm riêng tự gắn với Song song chưa có Gộp', () => {
  const s1 = reduce(s0(parGraph()), { t: 'remove', ids: [P] })
  expect(s1.graph.steps.some((s) => s.id === P || s.id === J)).toBe(false)
  expect(reduce(s1, { t: 'undo' }).graph.steps.some((s) => s.id === J)).toBe(true)
  const noJoin: Graph = { steps: [trig(), par()], edges: [{ from: T, port: 'next', to: P }] }
  const s2 = reduce(s0(noJoin), { t: 'add', kind: 'flow.join', pos: { x: 0, y: 400 } })
  expect((s2.graph.steps[2]!.config as { parallelId: string }).parallelId).toBe(P)
})

test('dán Song song kèm Gộp giữ cặp đúng; dán Song song một mình thì có Gộp mới; dán Gộp một mình thì bỏ (đồ ảo hợp lệ)', () => {
  const base = parGraph()
  const g = s0(base)
  const both = reduce(g, { t: 'paste', at: { x: 600, y: 0 }, steps: base.steps.filter((s) => [P, A, B, J].includes(s.id)), edges: base.edges.filter((e) => e.from === P) })
  const fresh = both.graph.steps.slice(base.steps.length)
  const np = fresh.find((s) => s.kind === 'flow.parallel')!
  expect((fresh.find((s) => s.kind === 'flow.join')!.config as { parallelId: string }).parallelId).toBe(np.id)
  expect(regionsOf(both.graph).issues).toEqual([])
  const lone = reduce(g, { t: 'paste', at: { x: 600, y: 0 }, steps: [par()], edges: [] })
  const added = lone.graph.steps.slice(base.steps.length)
  expect(added.map((s) => s.kind)).toEqual(['flow.parallel', 'flow.join'])
  expect((added[1]!.config as { parallelId: string }).parallelId).toBe(added[0]!.id)
  expect(regionsOf(lone.graph).issues).toEqual([])
  const onlyJoin = reduce(g, { t: 'paste', at: { x: 600, y: 0 }, steps: [join()], edges: [] })
  expect(onlyJoin.graph.steps).toHaveLength(base.steps.length)
})

test('khung nhánh: bao các bước của từng nhánh và bám bước khi kéo', () => {
  const g = parGraph()
  const size = () => ({ width: 220, height: 100 })
  const still = branchFrames(g, (id) => g.steps.find((s) => s.id === id)!.pos, size)
  expect(still.map((f) => f.label)).toEqual(['Nhánh: Công nợ', 'Nhánh: Soạn lời'])
  const a0 = still[0]!
  expect(a0.x).toBeLessThan(-150); expect(a0.x + a0.w).toBeGreaterThan(-150 + 220)
  expect(a0.y).toBeLessThan(280); expect(a0.y + a0.h).toBeGreaterThan(380)
  // đang kéo Tra công nợ sang phải 400: khung theo vị trí kéo, nhánh kia đứng yên
  const moved = branchFrames(g, (id) => (id === A ? { x: 250, y: 300 } : g.steps.find((s) => s.id === id)!.pos), size)
  expect(moved[0]!.x - a0.x).toBe(400)
  expect(moved[0]!.y - a0.y).toBe(20)
  expect(moved[1]).toEqual(still[1])
})

test('nhãn nhánh nằm ở phía xa bước Song song: đường từ cổng Song song đi ngang dải trên của khung không chui dưới nhãn', () => {
  const g = parGraph()
  const f = branchFrames(g, (id) => g.steps.find((s) => s.id === id)!.pos, () => ({ width: 220, height: 100 }))
  const par = g.steps.find((s) => s.kind === 'flow.parallel')!
  for (const x of f) {
    const center = x.x + x.w / 2
    expect(x.side).toBe(center < par.pos.x + 110 ? 'start' : 'end')
  }
  expect(new Set(f.map((x) => x.side)).size).toBe(2) // một nhánh trái, một nhánh phải
})

test('nhãn cổng nội bộ __join không lộ ra', () => {
  expect(portLabel(par(), '__join')).toBe('Các nhánh đã xong')
  expect(portLabel(par(), 'cong_no')).toBe('Công nợ')
  expect(portLabel(par(), 'error')).toBe('Lỗi')
})

// ---------- bảng bên ----------

interface Probe { graph: Graph }
function Harness({ graph, sel, probe, pins = {} }: { graph: Graph; sel: string; probe: Probe; pins?: Record<string, unknown> }) {
  const rpc = useRpc()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [sel] } as EditorState)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  probe.graph = state.graph
  const step = state.graph.steps.find((s) => s.id === sel)!
  if (!wf.data) return null
  return <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
    onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onConvertCols={(id, columns) => dispatch({ t: 'convertCols', id, columns })}
    onSettle={() => {}} onRename={() => {}} onKey={() => {}} pins={pins} onPins={() => {}} beforeRun={async () => true} />
}
const CHILD = 'w_child01', DRAFTY = 'w_draft01'
const childGraph = (v: number): Graph => ({
  steps: [
    mk('s_ctrig001', 'trigger.call', 'Được gọi', { fields: [{ key: 'email', name: 'Email khách', type: 'text', description: '', required: true }, { key: 'so_tien', name: 'Số tiền', type: 'number', description: '', required: false }] }),
    mk('s_csend001', 'send.message', 'Gửi nhắc', { to: 'reply', text: 'x' }, 140),
    ...(v >= 4 ? [mk('s_cnote001', 'data.transform', 'Ghi chú', { fields: [{ key: 'a', name: 'A', formula: '1' }] }, 280)] : []),
  ],
  edges: [{ from: 's_ctrig001', port: 'next', to: 's_csend001' }],
})
const summary = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, description: null, status: 'on', triggerKind: 'trigger.call', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null, currentVersionId: `${id}-v4`, ...over })
const pub = { id: 'u1', name: 'Lan' }
function setup(graph: Graph, sel: string, opt: { pins?: Record<string, unknown>; updates?: unknown[] } = {}) {
  const f = fakeRpc({ dataTables })
  const probe: Probe = { graph }
  f.rpc.workflows = {
    ...f.rpc.workflows,
    get: async (i: { id: string }) => (i.id === DRAFTY ? { ...WF, id: DRAFTY, name: 'Nháp con', draft: childGraph(3), currentVersion: null } : WF),
    list: async () => [summary('w1', 'Nhắc công nợ', { triggerKind: 'trigger.manual' }), summary(CHILD, 'Gửi nhắc công nợ'), summary(DRAFTY, 'Nháp con', { currentVersionId: null, status: 'draft' }), summary('w_other1', 'Báo cáo', { triggerKind: 'trigger.schedule' })],
    childUpdates: async () => opt.updates ?? [],
    versions: {
      list: async () => [4, 3].map((v) => ({ id: `${CHILD}-v${v}`, version: v, note: null, publishedBy: pub, createdAt: new Date().toISOString() })),
      get: async (i: { versionId: string }) => { const v = Number(i.versionId.split('-v')[1]); return { id: i.versionId, version: v, note: null, publishedBy: pub, createdAt: new Date().toISOString(), graph: childGraph(v) } },
    },
  } as never
  mountWith(f, <Harness graph={graph} sel={sel} probe={probe} pins={opt.pins} />)
  return { f, probe }
}
const cfgOf = (p: Probe, id: string) => p.graph.steps.find((s) => s.id === id)!.config as any
const readStep = () => mk(RD, 'table.read', 'Tìm khách', { tableId: 't1', match: 'all', filters: [], sort: [], limit: 100, columns: [] }, 140)
const eachGraph = (cfg: Record<string, unknown> = {}): Graph => ({
  steps: [trig(), readStep(), mk(EACH, 'flow.each', 'Nhắc từng khách', { list: '{{Tìm khách.rows}}', workflowId: CHILD, inputs: {}, parallel: 1, onError: 'continue', maxItems: 100, ...cfg }, 280)],
  edges: [{ from: T, port: 'next', to: RD }, { from: RD, port: 'found', to: EACH }],
})

test('form Lặp: chọn con chỉ trong workflow Được gọi đã xuất bản (bỏ chính nó), ô nhập sinh theo trường của con', async () => {
  const { probe } = setup(eachGraph({ workflowId: '' }), EACH)
  const pick = (await screen.findByRole('combobox', { name: 'Chạy workflow con' })) as HTMLSelectElement
  await waitFor(() => expect([...pick.options].map((o) => o.textContent)).toEqual(['Chọn workflow…', 'Gửi nhắc công nợ']))
  await userEvent.selectOptions(pick, CHILD)
  expect(cfgOf(probe, EACH).workflowId).toBe(CHILD)
  expect(await screen.findByRole('combobox', { name: 'Email khách' })).toBeTruthy()
  expect(screen.getByRole('combobox', { name: 'Số tiền' })).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Email khách' }), { target: { value: 'a@b.vn' } })
  expect(cfgOf(probe, EACH).inputs).toEqual({ email: 'a@b.vn' })
})

test('form Lặp: gợi ý Phần tử.* theo cột bảng nguồn (chèn values.<mã>) và theo dữ liệu thử', async () => {
  const { probe } = setup(eachGraph(), EACH, { pins: { [RD]: { count: 1, rows: [{ id: 'r1', values: { c_ten: 'An', c_email: 'an@x.vn' }, extra_key: 1 }] } } })
  const box = await screen.findByRole('combobox', { name: 'Email khách' })
  await userEvent.click(box)
  await userEvent.type(box, '{{{{Phần')
  const list = await screen.findByRole('listbox')
  const labels = within(list).getAllByRole('option').map((o) => o.textContent)
  expect(labels).toEqual(expect.arrayContaining(['Phần tử.Email', 'Phần tử.Tên', 'Phần tử.id', 'Phần tử.extra_key']))
  expect(labels.some((l) => /c_email|values/.test(l!))).toBe(false)
  await userEvent.click(within(list).getByRole('option', { name: 'Phần tử.Email' }))
  expect(cfgOf(probe, EACH).inputs.email).toBe('{{Phần tử.values.c_email}}')
  // tên cột hiện dưới ô, không lộ mã
  expect(screen.getByRole('list', { name: 'Cột dùng trong Email khách' }).textContent).toBe('Email')
})

test('form Lặp: chạy cùng lúc, tối đa phần tử, khi phần tử lỗi', async () => {
  const { probe } = setup(eachGraph(), EACH)
  const par = (await screen.findByRole('combobox', { name: 'Chạy cùng lúc' })) as HTMLSelectElement
  expect([...par.options].map((o) => o.textContent)).toEqual(['1 (lần lượt)', '2', '3', '4', '5'])
  await userEvent.selectOptions(par, '3')
  expect(cfgOf(probe, EACH).parallel).toBe(3)
  await userEvent.click(screen.getByRole('radio', { name: 'Dừng ngay' }))
  expect(cfgOf(probe, EACH).onError).toBe('stop')
  const max = screen.getByRole('spinbutton', { name: 'Tối đa phần tử' })
  fireEvent.change(max, { target: { value: '250' } })
  expect(cfgOf(probe, EACH).maxItems).toBe(100)
})

test('form Lặp: "Đang dùng v3, đã có v4" và Xem khác biệt mở bảng so hai bản của con', async () => {
  setup(eachGraph(), EACH, { updates: [{ stepId: EACH, workflowId: CHILD, name: 'Tên cũ của con', pinned: 3, latest: 4 }] })
  expect(await screen.findByText('Đang dùng v3, đã có v4.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Xem khác biệt' }))
  const dlg = await screen.findByRole('dialog', { name: 'Gửi nhắc công nợ: khác biệt giữa v3 và v4' })
  expect(await within(dlg).findByText('Thêm: Ghi chú')).toBeTruthy()
  expect(within(dlg).getByText(/Xuất bản lại workflow này để dùng v4/)).toBeTruthy()
  await userEvent.click(within(dlg).getByRole('button', { name: 'Đóng' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('form Gọi workflow: con chưa xuất bản thì có link mở nó; trường của bản nháp vẫn hiện', async () => {
  setup({ steps: [trig(), mk(CALL, 'flow.call', 'Gọi con', { workflowId: DRAFTY, inputs: {} }, 140)], edges: [{ from: T, port: 'next', to: CALL }] }, CALL)
  const link = await screen.findByRole('link', { name: 'Mở Nháp con để xuất bản' })
  expect(link.getAttribute('href')).toBe(`/app/workflow/${DRAFTY}`)
  expect(screen.getByText(/chưa xuất bản/)).toBeTruthy()
  expect(await screen.findByRole('combobox', { name: 'Email khách' })).toBeTruthy()
})

test('form Song song: đổi tên nhánh sinh mã; xoá nhánh đang có bước thì hỏi, nhánh trống thì xoá ngay; tối thiểu 2 nhánh', async () => {
  const g = parGraph()
  g.steps[1] = par([{ key: 'cong_no', name: 'Công nợ' }, { key: 'soan_loi', name: 'Soạn lời' }, { key: 'nhanh_3', name: 'Nhánh 3' }])
  const { probe } = setup(g, P)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá nhánh 1' }))
  expect(screen.getByRole('alert').textContent).toMatch(/Nhánh 'Công nợ' đang có bước/)
  expect(cfgOf(probe, P).branches).toHaveLength(3)
  await userEvent.click(screen.getByRole('button', { name: 'Huỷ' }))
  await userEvent.click(screen.getByRole('button', { name: 'Xoá nhánh 3' }))
  expect(cfgOf(probe, P).branches.map((b: { key: string }) => b.key)).toEqual(['cong_no', 'soan_loi'])
  expect((screen.getByRole('button', { name: 'Xoá nhánh 1' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Thêm nhánh' }))
  const name3 = screen.getByRole('textbox', { name: 'Tên nhánh 3' })
  await userEvent.clear(name3); await userEvent.type(name3, 'Gửi Zalo')
  expect(cfgOf(probe, P).branches[2]).toEqual({ key: 'gui_zalo', name: 'Gửi Zalo' })
  expect(screen.getByText(/Gộp các nhánh ở bước 'Gộp'/)).toBeTruthy()
})

test('form Trả kết quả và Được gọi: trường trả về có biến; kích hoạt không cho mã item/index; ngoài workflow Được gọi thì báo', async () => {
  const called: Graph = { steps: [mk(T, 'trigger.call', 'Được gọi', { fields: [] }), mk(RET, 'flow.return', 'Trả kết quả', { fields: [] }, 140)], edges: [{ from: T, port: 'next', to: RET }] }
  const { probe } = setup(called, RET)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm trường kết quả' }))
  const name = screen.getByRole('textbox', { name: 'Tên trường kết quả 1' })
  await userEvent.clear(name); await userEvent.type(name, 'Mã đơn')
  fireEvent.change(screen.getByRole('combobox', { name: 'Giá trị của Mã đơn' }), { target: { value: '{{Lần chạy.id}}' } })
  expect(cfgOf(probe, RET).fields).toEqual([{ key: 'ma_don', name: 'Mã đơn', value: '{{Lần chạy.id}}' }])
  expect(screen.queryByText(/chỉ dùng được trong workflow có kích hoạt Được gọi/)).toBeNull()
  cleanup()
  setup({ steps: [trig(), mk(RET, 'flow.return', 'Trả kết quả', { fields: [] }, 140)], edges: [{ from: T, port: 'next', to: RET }] }, RET)
  expect(await screen.findByText(/chỉ dùng được trong workflow có kích hoạt Được gọi/)).toBeTruthy()
  cleanup()
  const { probe: p2 } = setup(called, T)
  await userEvent.click(await screen.findByRole('button', { name: 'Thêm trường đầu vào' }))
  const n = screen.getByRole('textbox', { name: 'Tên trường 1' })
  await userEvent.clear(n); await userEvent.type(n, 'Phần tử')
  expect(cfgOf(p2, T).fields[0].key).not.toBe('item')
  expect(screen.getByText(/workflow khác, bot hoặc trang App gọi/)).toBeTruthy()
})

test('Chờ duyệt cả lô: cột chọn từ bảng nguồn lưu path values.<mã>, gõ tay item.… cũng thành values.…', async () => {
  const g: Graph = { steps: [trig(), readStep(), mk(APR, 'wait.approval', 'Duyệt danh sách', { approvers: ['u1'], proposal: 'x', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }, 280)], edges: [{ from: T, port: 'next', to: RD }, { from: RD, port: 'found', to: APR }] }
  const { probe } = setup(g, APR)
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Duyệt cả lô (một thẻ cho cả danh sách)' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Danh sách cần duyệt' }), { target: { value: '{{Tìm khách.rows}}' } })
  const colPick = (await screen.findByRole('combobox', { name: 'Thêm cột' })) as HTMLSelectElement
  await waitFor(() => expect([...colPick.options].map((o) => o.textContent)).toContain('Email'))
  await userEvent.selectOptions(colPick, 'c_email')
  expect(cfgOf(probe, APR).columns).toEqual([{ label: 'Email', path: 'values.c_email' }])
  expect(cfgOf(probe, APR).list).toBe('{{Tìm khách.rows}}')
  // nguồn không phải bảng: gõ đường dẫn tay; tiền tố item./Phần tử. bị bỏ
  fireEvent.change(screen.getByRole('combobox', { name: 'Danh sách cần duyệt' }), { target: { value: '{{Mỗi sáng.ds}}' } })
  const path = await screen.findByRole('textbox', { name: 'Đường dẫn cột 1' })
  fireEvent.change(path, { target: { value: 'item.values.c_ten' } })
  expect(cfgOf(probe, APR).columns[0].path).toBe('values.c_ten')
  fireEvent.change(path, { target: { value: '{{Phần tử.ten}}' } })
  expect(cfgOf(probe, APR).columns[0].path).toBe('ten')
})

// ---------- thử và hỏi xác nhận ----------

test('hasInnerEffects: Lặp, Gọi, Song song; danh sách làm thật nói rõ chạy thật 3 phần tử', () => {
  const each = mk(EACH, 'flow.each', 'Nhắc từng khách', {})
  expect(hasInnerEffects(each)).toBe(true)
  expect(hasInnerEffects(mk(CALL, 'flow.call', 'Gọi', {}))).toBe(true)
  expect(hasInnerEffects(par())).toBe(true)
  expect(hasInnerEffects(join())).toBe(false)
  expect(hasInnerEffects(mk(RET, 'flow.return', 'R', {}))).toBe(false)
  expect(effectNames([each, mk(CALL, 'flow.call', 'Gọi con', {})])).toEqual(['Nhắc từng khách (chạy thật 3 phần tử đầu qua workflow con)', 'Gọi con (chạy workflow con, bên trong có thể làm thật)'])
})

test('thử bước Lặp: hỏi trước, nói rõ "chạy thật 3 phần tử"; Huỷ thì không chạy', async () => {
  const { f } = setup(eachGraph(), EACH)
  await userEvent.click(await screen.findByRole('tab', { name: 'Dữ liệu thử' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  const dlg = await screen.findByRole('dialog')
  expect(dlg.textContent).toMatch(/chạy thật 3 phần tử đầu/)
  await userEvent.click(within(dlg).getByRole('button', { name: 'Huỷ' }))
  expect(f.calls.some((c) => c[0] === 'workflows.runs.testStep')).toBe(false)
})

// ---------- nợ hoãn ----------

test('(a) nút đổi biến theo cột không báo sai lúc bảng của kích hoạt chưa tải', async () => {
  const f = fakeRpc({ dataTables })
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  f.rpc.tables = { ...f.rpc.tables, get: () => new Promise(() => {}) } as never
  const g: Graph = { steps: [mk(T, 'trigger.table_row', 'Kích hoạt', { tableId: 't1', filters: [] }), mk(BOT, 'bot.task', 'Soạn', { botId: '', instruction: '{{Kích hoạt.values.Tên}}', fields: [], timeoutMin: 60 }, 140)], edges: [{ from: T, port: 'next', to: BOT }] }
  mountWith(f, <Harness graph={g} sel={T} probe={{ graph: g }} />)
  await screen.findByRole('tab', { name: 'Cấu hình' })
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByText(/không đổi được/)).toBeNull()
  expect(screen.queryByRole('button', { name: /Đổi sang biến theo cột/ })).toBeNull()
})

test('(b) khoá đầu ra lần thử: lọc cols trước rồi mới cắt 40', () => {
  const g: Graph = { steps: [mk(T, 'trigger.table_row', 'Kích hoạt', { tableId: 't1', filters: [] }), mk(BOT, 'bot.task', 'Soạn', { botId: '', instruction: 'x', fields: [], timeoutMin: 60 }, 140)], edges: [{ from: T, port: 'next', to: BOT }] }
  const cols = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`c_${i}`, i]))
  const opts = varOptions(g, BOT, new Map([[T, { cols, ghi_chu: 'x' }]]))
  expect(opts.some((o) => o.insert === '{{Kích hoạt.ghi_chu}}')).toBe(true)
})

// ---------- canvas ----------

const wfDetail = () => ({
  id: 'w1', name: 'Nhắc công nợ', description: null, status: 'off', triggerKind: 'trigger.manual', lastRun: null, runs7d: 0, updatedAt: new Date().toISOString(), archivedAt: null,
  spaceId: 's2', draft: parGraph(), draftRevision: 3, pins: {}, currentVersion: null, runAs: null, createdBy: 'u1', canDelete: true, trigger: { webhookUrl: null, formUrl: null, routineId: null },
})

test('canvas: khung nhánh có nhãn tên nhánh; đường ảo nối cổng hở trong nhánh tới Gộp', async () => {
  media(false)
  const f = fakeRpc({ dataTables })
  mountWith(f, <Editor workflow={wfDetail() as never} />)
  expect(await screen.findByText('Nhánh: Công nợ')).toBeTruthy()
  expect(screen.getByText('Nhánh: Soạn lời')).toBeTruthy()
  // jsdom không đo cổng nên không vẽ đường; kiểm danh sách đường ảo canvas dùng: cổng hở trong nhánh (Thấy/Không thấy, Xong) tới Gộp, cổng Lỗi thì không.
  const v = openBranchEdges(parGraph())
  expect(v.map((e) => `${e.from}:${e.port}`).sort()).toEqual([`${A}:not_found`, `${A}:found`, `${B}:done`].sort())
  expect(v.every((e) => e.to === J)).toBe(true)
})

test('điện thoại 390: chỉ xem, vẫn thấy khung nhánh, không có nút thêm bước', async () => {
  media(true)
  const f = fakeRpc({ dataTables })
  mountWith(f, <Editor workflow={wfDetail() as never} />)
  expect(await screen.findByText('Nhánh: Công nợ')).toBeTruthy()
  expect(screen.getByText(/Sửa workflow trên máy tính/)).toBeTruthy()
  expect(screen.queryAllByRole('button', { name: /Thêm bước sau cổng/ })).toEqual([])
  expect(screen.queryByRole('complementary', { name: 'Bảng chọn bước' })).toBeNull()
  vi.unstubAllGlobals()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

// ---------- vòng sửa 1 ----------

test('form Lặp: bản mới của con khớp theo mã workflow con, không theo tên', async () => {
  setup(eachGraph(), EACH, { updates: [{ stepId: EACH, workflowId: 'w_khac001', name: 'Gửi nhắc công nợ', pinned: 3, latest: 4 }] })
  await screen.findByRole('combobox', { name: 'Email khách' })
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByText(/Đang dùng v3/)).toBeNull()
})

test('form Lặp: gợi ý giới hạn cả space', async () => {
  setup(eachGraph(), EACH)
  expect(await screen.findByText(/Cả space chạy cùng lúc tối đa 20 lần chạy\./)).toBeTruthy()
})

test('thử bước Lặp: câu xác nhận chỉ có một chữ "thật"', async () => {
  setup(eachGraph(), EACH)
  await userEvent.click(await screen.findByRole('tab', { name: 'Dữ liệu thử' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Thử bước này' }))
  const dlg = await screen.findByRole('dialog')
  expect(within(dlg).getByText(/^Thử bước này sẽ/).textContent!.match(/thật/g)).toHaveLength(1)
})

test('biến: Chờ duyệt cả lô khai items; không có danh sách thì không', () => {
  const apr = (cfg: Record<string, unknown>): Graph => ({ steps: [trig(), mk(APR, 'wait.approval', 'Duyệt', { approvers: [], proposal: 'x', choices: [], hours: 72, ...cfg }, 140), mk(BOT, 'bot.task', 'Soạn', { botId: '', instruction: 'x', fields: [], timeoutMin: 60 }, 280)], edges: [{ from: T, port: 'next', to: APR }, { from: APR, port: 'approve', to: BOT }] })
  expect(varOptions(apr({ list: '{{Mỗi sáng.ds}}' }), BOT, new Map()).some((o) => o.insert === '{{Duyệt.items}}')).toBe(true)
  expect(varOptions(apr({}), BOT, new Map()).some((o) => o.insert === '{{Duyệt.items}}')).toBe(false)
})

test('dán: số bước thêm tính như lúc dán thật (Song song lẻ cộng Gộp, Gộp lẻ bị bỏ, kích hoạt bỏ)', () => {
  expect(pasteSize([par(), join()])).toBe(2)
  expect(pasteSize([par()])).toBe(2)
  expect(pasteSize([join()])).toBe(0)
  expect(pasteSize([trig(), mk(A, 'data.transform', 'X', {})])).toBe(1)
})

test('form Gộp: Song song đã có Gộp khác thì ghi "(đã có Gộp)" và không chọn được; không có Song song thì báo thêm trước', async () => {
  const P2 = 's_paralle2', J2 = 's_joinstp2'
  const g = parGraph()
  g.steps.push(mk(P2, 'flow.parallel', 'Chuẩn bị 2', { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }, 700), mk(J2, 'flow.join', 'Gộp 2', { parallelId: '' }, 900))
  setup(g, J2)
  const sel = (await screen.findByRole('combobox', { name: 'Gộp các nhánh của' })) as HTMLSelectElement
  const opt = (t: string) => [...sel.options].find((o) => o.textContent === t)!
  expect(opt('Chuẩn bị (đã có Gộp)').disabled).toBe(true)
  expect(opt('Chuẩn bị 2').disabled).toBe(false)
  cleanup()
  setup(parGraph(), J)
  const own = (await screen.findByRole('combobox', { name: 'Gộp các nhánh của' })) as HTMLSelectElement
  expect([...own.options].find((o) => o.value === P)!.disabled).toBe(false)
  cleanup()
  setup({ steps: [trig(), mk(J, 'flow.join', 'Gộp', { parallelId: '' }, 140)], edges: [] }, J)
  expect(await screen.findByText(/Thêm bước Song song trước/)).toBeTruthy()
})

test('tóm tắt thẻ: Lặp hiện tên con kèm phiên bản đang dùng; Gọi hiện tên con', () => {
  const ctx = { bots: new Map(), tables: new Map(), workflows: new Map([[CHILD, 'Gửi nhắc công nợ']]), pinned: new Map([[EACH, 3]]) }
  const each = eachGraph().steps[2]!
  expect(summaryOf(each, ctx)).toBe('Lặp · Gửi nhắc công nợ v3')
  expect(summaryOf(each, { ...ctx, pinned: new Map() })).toBe('Lặp · Gửi nhắc công nợ')
  expect(summaryOf(mk(CALL, 'flow.call', 'Gọi', { workflowId: CHILD, inputs: {} }), ctx)).toBe('Gọi · Gửi nhắc công nợ')
  expect(summaryOf(mk(CALL, 'flow.call', 'Gọi', { workflowId: CHILD, inputs: {} }), { bots: new Map(), tables: new Map() })).not.toMatch(/trường/)
})

test('khung nhánh: lề dưới đủ bao nút "+" dưới thẻ', () => {
  const g = parGraph()
  const f = branchFrames(g, (id) => g.steps.find((s) => s.id === id)!.pos, () => ({ width: 220, height: 100 }))
  expect(f[0]!.y + f[0]!.h - (280 + 100)).toBeGreaterThanOrEqual(32)
})
