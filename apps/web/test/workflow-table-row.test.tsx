// NC25b Task 3: form kích hoạt "Dòng trong bảng": Chạy khi (dòng mới, sửa, cả hai) và theo dõi cột (bản vẽ màn 8).
import { useQuery } from '@tanstack/react-query'
import { useReducer } from 'react'
import { cleanup, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Graph, Step } from '@aris/contracts/workflows'
import { useRpc } from '../src/lib/rpc.ts'
import { CATALOG } from '../src/workflows/catalog.ts'
import { reduce, summaryOf, type EditorState } from '../src/workflows/graph-state.ts'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1; constructor(public t?: string) {} })
})
afterEach(() => { cleanup(); history.replaceState(null, '', '/') })

const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({ id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [] })
const COLS = [
  { id: 'c_ten', name: 'Tên', type: 'text' }, { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [] } },
  { id: 'c_no', name: 'Còn nợ', type: 'number', number: { decimals: 0 } }, { id: 'c_cu', name: 'Cũ', type: 'text', archived: true },
]
const dataTables = [table('t1', 'Khách hàng', COLS), table('t2', 'Việc', [{ id: 'c_viec', name: 'Việc', type: 'text' }])] as never
const WF = { id: 'w1', spaceId: 's2', name: 'Theo dõi khách', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null }, alert: { mode: 'first', userIds: [] }, canDelete: true }
const T = 's_trigger1'
const mk = (config: unknown): Step => ({ id: T, kind: 'trigger.table_row', name: 'Dòng', config, pos: { x: 0, y: 0 } })

interface Probe { graph: Graph }
function Harness({ graph, probe }: { graph: Graph; probe: Probe }) {
  const rpc = useRpc()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [T] } as EditorState)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  probe.graph = state.graph
  const step = state.graph.steps.find((s) => s.id === T)!
  if (!wf.data) return null
  return <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
    onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onSettle={() => dispatch({ t: 'cfgBreak' })} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />
}
function setup(config: Record<string, unknown>) {
  const f = fakeRpc({ dataTables })
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  const probe: Probe = { graph: { steps: [mk(config)], edges: [] } }
  mountWith(f, <Harness graph={probe.graph} probe={probe} />)
  return probe
}
const cfg = (p: Probe) => p.graph.steps[0]!.config as any

test('bảng chọn gọi kích hoạt là "Dòng trong bảng"; đồ mới tạo mặc định chạy khi có dòng mới, không theo dõi cột', () => {
  expect(CATALOG['trigger.table_row'].name).toBe('Dòng trong bảng')
  expect(CATALOG['trigger.table_row'].config()).toMatchObject({ tableId: '', filters: [], on: 'created', watch: [] })
})

test('Chạy khi: Sửa dòng, Dòng mới (mặc định, theo bản vẽ), Cả hai; chỉ hiện "Theo dõi cột" khi có sửa; đổi sang Dòng mới thì xoá watch', async () => {
  const p = setup({ tableId: 't1', filters: [] })
  const when = await screen.findByRole('combobox', { name: 'Chạy khi' }) as HTMLSelectElement
  expect(when.value).toBe('created')
  expect([...when.options].map((o) => o.text)).toEqual(['Sửa dòng', 'Dòng mới', 'Cả hai'])
  expect(screen.queryByRole('group', { name: 'Theo dõi cột' })).toBeNull()
  await userEvent.selectOptions(when, 'updated')
  expect(cfg(p)).toMatchObject({ on: 'updated' })
  const grp = await screen.findByRole('group', { name: 'Theo dõi cột' })
  await within(grp).findByRole('checkbox', { name: 'Tên' })
  // chỉ cột đang dùng (không lưu trữ)
  expect(within(grp).getAllByRole('checkbox').map((c) => (c.parentElement as HTMLElement).textContent)).toEqual(['Tên', 'Trạng thái', 'Còn nợ'])
  expect(screen.getByText(/Không chọn cột nào là theo dõi mọi cột/)).toBeTruthy()
  await userEvent.click(within(grp).getByRole('checkbox', { name: 'Trạng thái' }))
  await userEvent.click(within(grp).getByRole('checkbox', { name: 'Còn nợ' }))
  expect(cfg(p).watch).toEqual(['c_tt', 'c_no'])
  await userEvent.click(within(grp).getByRole('checkbox', { name: 'Trạng thái' }))
  expect(cfg(p).watch).toEqual(['c_no'])
  await userEvent.selectOptions(when, 'both')
  expect(cfg(p)).toMatchObject({ on: 'both', watch: ['c_no'] })
  await userEvent.selectOptions(when, 'created')
  expect(cfg(p)).toMatchObject({ on: 'created', watch: [] })
  expect(screen.queryByRole('group', { name: 'Theo dõi cột' })).toBeNull()
})

test('cột theo dõi đã xoá: báo rõ; xoá hết thì nói sẽ không chạy; đổi bảng thì xoá watch', async () => {
  setup({ tableId: 't1', filters: [], on: 'updated', watch: ['c_da_xoa', 'c_no'] })
  const grp = await screen.findByRole('group', { name: 'Theo dõi cột' })
  expect(((await within(grp).findByRole('checkbox', { name: 'Còn nợ' })) as HTMLInputElement).checked).toBe(true)
  expect(screen.getByRole('status').textContent).toMatch(/1 cột theo dõi đã bị xoá/)
  cleanup()
  const q = setup({ tableId: 't1', filters: [], on: 'updated', watch: ['c_xoa_1', 'c_xoa_2'] })
  expect((await screen.findByRole('status')).textContent).toMatch(/Mọi cột theo dõi đã bị xoá nên quy trình sẽ không chạy/)
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't2')
  expect(cfg(q)).toMatchObject({ tableId: 't2', watch: [], on: 'updated' })
})

test('dòng tóm tắt theo Chạy khi', () => {
  const ctx = { bots: new Map(), tables: new Map([['t1', 'Khách hàng']]) } as never
  const sum = (c: Record<string, unknown>) => summaryOf(mk(c), ctx)
  expect(sum({ tableId: 't1', filters: [] })).toBe('Dòng mới · Khách hàng')
  expect(sum({ tableId: 't1', filters: [], on: 'updated' })).toBe('Sửa dòng · Khách hàng')
  expect(sum({ tableId: 't1', filters: [], on: 'updated', watch: ['a', 'b'] })).toBe('Sửa dòng (2 cột) · Khách hàng')
  expect(sum({ tableId: 't1', filters: [], on: 'both' })).toBe('Dòng mới hoặc sửa · Khách hàng')
})

test('gợi ý biến: dòng sửa có event, changed và before.cols.<tên cột> (chèn theo mã); dòng mới thì không', async () => {
  const { varOptions } = await import('../src/workflows/vars.ts')
  const after: Step = { id: 's_botstep1', kind: 'bot.task', name: 'Soạn', config: { botId: '', instruction: '', fields: [], timeoutMin: 60 }, pos: { x: 0, y: 140 } }
  const g = (c: Record<string, unknown>): Graph => ({ steps: [mk(c), after], edges: [{ from: T, port: 'next', to: after.id }] })
  const rowCols = new Map([['t1', [{ id: 'c_no', name: 'Còn nợ' }]]])
  const upd = varOptions(g({ tableId: 't1', filters: [], on: 'updated', watch: [] }), after.id, new Map(), new Map(), new Map(), rowCols)
  expect(upd.map((o) => o.label)).toEqual(expect.arrayContaining(['Dòng.event', 'Dòng.changed', 'Dòng.before.cols.Còn nợ']))
  expect(upd.find((o) => o.label === 'Dòng.before.cols.Còn nợ')!.insert).toBe('{{Dòng.before.cols.c_no}}')
  const created = varOptions(g({ tableId: 't1', filters: [] }), after.id, new Map(), new Map(), new Map(), rowCols).map((o) => o.label)
  expect(created.some((l) => /event|changed|before/.test(l))).toBe(false)
})

test('bấm chọn cột thì bỏ luôn mã cột theo dõi đã xoá khỏi config', async () => {
  const p = setup({ tableId: 't1', filters: [], on: 'updated', watch: ['c_da_xoa', 'c_no'] })
  const grp = await screen.findByRole('group', { name: 'Theo dõi cột' })
  await userEvent.click(await within(grp).findByRole('checkbox', { name: 'Tên' }))
  expect(cfg(p).watch).toEqual(['c_no', 'c_ten'])
})

test('ghi chú bộ lọc theo Chạy khi; Cả hai nói Theo dõi cột chỉ áp cho dòng sửa', async () => {
  setup({ tableId: 't1', filters: [], on: 'created' })
  expect((await screen.findByText(/Không lọc là mọi dòng mới đều chạy/))).toBeTruthy()
  cleanup()
  setup({ tableId: 't1', filters: [], on: 'updated' })
  expect((await screen.findByText(/Không lọc là mọi dòng sửa \(có cột theo dõi đổi\) đều chạy/))).toBeTruthy()
  cleanup()
  setup({ tableId: 't1', filters: [], on: 'both' })
  expect((await screen.findByText(/mọi dòng mới và dòng sửa đều chạy/))).toBeTruthy()
  expect(screen.getByText('Theo dõi cột chỉ áp cho dòng sửa; dòng mới luôn chạy.')).toBeTruthy()
})

test('columnRefs nhận {{Bước.before.cols.<mã>}}: báo tên cột, cột đã xoá thì null', async () => {
  const { columnRefs } = await import('../src/workflows/vars.ts')
  const opts = [{ label: 'Dòng.cols.Tổng', insert: '{{Dòng.cols.c_no}}', col: { step: 'Dòng', id: 'c_no', name: 'Còn nợ' } }]
  expect(columnRefs('Cũ {{Dòng.before.cols.c_no}} và {{Dòng.before.cols.c_secret}}', opts)).toEqual([
    { raw: '{{Dòng.before.cols.c_no}}', name: 'Còn nợ' }, { raw: '{{Dòng.before.cols.c_secret}}', name: null }])
})
