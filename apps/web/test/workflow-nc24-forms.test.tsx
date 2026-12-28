// NC24 Task 14: form Tìm dòng (table.read) và Tính toán (data.transform), gợi ý biến cột.
import { useQuery } from '@tanstack/react-query'
import { useReducer } from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { Graph, Step } from '@aris/contracts/workflows'
import { useRpc } from '../src/lib/rpc.ts'
import { reduce, type EditorState } from '../src/workflows/graph-state.ts'
import { StepPanel } from '../src/workflows/StepPanel.tsx'
import { fieldRefs } from '../src/workflows/forms/TransformForm.tsx'
import { columnRefs, varOptions } from '../src/workflows/vars.ts'
import { VarInput } from '../src/workflows/VarInput.tsx'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { try { sessionStorage.clear() } catch {} })

const actor = { kind: 'user' as const, id: 'u1', name: 'Lan' }
const table = (id: string, name: string, columns: unknown[]) => ({
  id, name, description: null, rowCount: 3, columnCount: columns.length, updatedAt: new Date(), createdBy: actor, archivedAt: null, canDelete: true, columns, schemaRev: 1, views: [],
})
const COLS = [
  { id: 'c_customer', name: 'Khách', type: 'text' },
  { id: 'c_total', name: 'Tổng', type: 'number', number: { decimals: 0 } },
  { id: 'c_tt', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_moi', label: 'Mới', color: 'blue' }, { id: 'o_xong', label: 'Xong', color: 'green' }] } },
  { id: 'c_cu', name: 'Cũ', type: 'text', archived: true },
]
const dataTables = [table('t1', 'Đơn hàng', COLS), table('t2', 'Khách hàng', [{ id: 'c_ten', name: 'Tên', type: 'text' }])] as never

const mk = (id: string, kind: Step['kind'], name: string, config: unknown, y = 0): Step => ({ id, kind, name, config, pos: { x: 0, y } })
const T = 's_trigger1', RD = 's_tabread1', TR = 's_transfm1'
const solo = (step: Step): Graph => ({ steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), { ...step, pos: { x: 0, y: 140 } }], edges: [{ from: T, port: 'next', to: step.id }] })
const readCfg = (over: Record<string, unknown> = {}) => ({ tableId: '', match: 'all', filters: [], sort: [], limit: 20, columns: [], ...over })
const WF = { id: 'w1', spaceId: 's2', name: 'Duyệt đơn', status: 'on', trigger: { webhookUrl: null, formUrl: null, routineId: null } }

interface Probe { graph: Graph }
function Harness({ graph, sel, probe, pins }: { graph: Graph; sel: string; probe: Probe; pins: Record<string, unknown> }) {
  const rpc = useRpc()
  const [state, dispatch] = useReducer(reduce, { graph, past: [], future: [], selected: [sel] } as EditorState)
  const wf = useQuery({ queryKey: ['workflow', 'w1'], queryFn: () => rpc.workflows.get({ id: 'w1' }) })
  probe.graph = state.graph
  const step = state.graph.steps.find((s) => s.id === sel)!
  if (!wf.data) return null
  return (
    <>
    <button type="button" onClick={() => dispatch({ t: 'undo' })}>hoàn tác</button>
    <StepPanel key={step.id} step={step} graph={state.graph} workflow={wf.data as never} summary="" onClose={() => {}} onRemove={() => {}}
      onConfig={(config) => dispatch({ t: 'config', id: step.id, config, at: Date.now() })} onSettle={() => dispatch({ t: 'cfgBreak' })} onRename={() => {}} onKey={() => {}} pins={pins} onPins={() => {}} beforeRun={async () => true} />
    </>
  )
}
function setup(graph: Graph, sel: string, pins: Record<string, unknown> = {}) {
  const f = fakeRpc({ dataTables })
  const probe: Probe = { graph }
  f.rpc.workflows = { ...f.rpc.workflows, get: async () => WF } as never
  mountWith(f, <Harness graph={graph} sel={sel} probe={probe} pins={pins} />)
  return { f, probe }
}
const cfgOf = (probe: Probe, id: string) => probe.graph.steps.find((s) => s.id === id)!.config as any

// ---------- gợi ý biến cột ----------

const readGraph = (): Graph => ({
  steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }), 140), mk(TR, 'data.transform', 'Tính', { fields: [] }, 280)],
  edges: [{ from: T, port: 'next', to: RD }, { from: RD, port: 'found', to: TR }],
})
const readCols = new Map([['t1', [{ id: 'c_customer', name: 'Khách' }, { id: 'c_total', name: 'Tổng' }]]])

test('varOptions: Tìm dòng hiện tên cột, chèn mã cột; count có nhãn "Số dòng trả về"', () => {
  const o = varOptions(readGraph(), TR, new Map(), new Map(), readCols)
  expect(o.find((x) => x.label === 'Tìm dòng.Số dòng trả về')?.insert).toBe('{{Tìm dòng.count}}')
  expect(o.find((x) => x.label === 'Tìm dòng.first.Khách')?.insert).toBe('{{Tìm dòng.first.values.c_customer}}')
  expect(o.find((x) => x.label === 'Tìm dòng.rows')?.insert).toBe('{{Tìm dòng.rows}}')
  expect(o.some((x) => x.label === 'Tìm dòng.count')).toBe(false)
})

test('columnRefs: tên cột còn, cột đã xoá khi bước đã biết cột; bước chưa biết cột thì bỏ qua', () => {
  const o = varOptions(readGraph(), TR, new Map(), new Map(), readCols)
  expect(columnRefs('Chào {{Tìm dòng.first.values.c_customer}} và {{Tìm dòng.first.values.c_xoa}}', o)).toEqual([
    { raw: '{{Tìm dòng.first.values.c_customer}}', name: 'Khách' }, { raw: '{{Tìm dòng.first.values.c_xoa}}', name: null },
  ])
  expect(columnRefs('{{Tìm dòng.first.values.c_customer}}', varOptions(readGraph(), TR))).toEqual([])
})

test('Tìm dòng chọn cột trả về: chỉ gợi ý cột được trả về; cột có trong bảng mà không trả về thì columnRefs báo rõ', () => {
  const g = readGraph()
  g.steps[1]!.config = readCfg({ tableId: 't1', columns: ['c_total'] })
  const o = varOptions(g, TR, new Map(), new Map(), readCols)
  const sug = o.filter((x) => !x.skip).map((x) => x.label)
  expect(sug).toContain('Tìm dòng.first.Tổng')
  expect(sug).not.toContain('Tìm dòng.first.Khách')
  expect(columnRefs('{{Tìm dòng.first.values.c_customer}}', o)).toEqual([{ raw: '{{Tìm dòng.first.values.c_customer}}', name: 'Khách', note: 'không được trả về' }])
})

test('VarInput: dưới ô hiện tên cột đã biết và "(cột đã xoá)"', () => {
  const o = varOptions(readGraph(), TR, new Map(), new Map(), readCols)
  mountWith(fakeRpc({}), <VarInput label="Ô" value="{{Tìm dòng.first.values.c_total}} {{Tìm dòng.first.values.c_xoa}}" options={o} onChange={() => {}} />)
  const refs = screen.getByRole('list', { name: 'Cột dùng trong Ô' })
  expect(within(refs).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Tổng', '(cột đã xoá)'])
})

// ---------- form Tìm dòng ----------

test('Tìm dòng: chọn bảng, khớp, số dòng; cột trả về và sắp xếp có Ngày tạo/Ngày sửa', async () => {
  const { probe } = setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg())), RD)
  await screen.findByRole('option', { name: 'Đơn hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't1')
  expect(cfgOf(probe, RD).tableId).toBe('t1')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Điều kiện khớp' }), 'any')
  expect(cfgOf(probe, RD).match).toBe('any')
  // cột trả về: bỏ cột đã lưu trữ
  const group = await screen.findByRole('group', { name: 'Cột trả về' })
  expect(within(group).getAllByRole('checkbox').map((c) => c.closest('label')!.textContent)).toEqual(['Khách', 'Tổng', 'Trạng thái'])
  expect(within(group).getByText(/64 KB/)).toBeTruthy()
  await userEvent.click(within(group).getByRole('checkbox', { name: 'Tổng' }))
  expect(cfgOf(probe, RD).columns).toEqual(['c_total'])
  await userEvent.click(within(group).getByRole('checkbox', { name: 'Tổng' }))
  expect(cfgOf(probe, RD).columns).toEqual([])
  // sắp xếp
  await userEvent.click(screen.getByRole('button', { name: 'Thêm sắp xếp' }))
  const col = screen.getByRole('combobox', { name: 'Cột sắp xếp 1' })
  expect(within(col).getAllByRole('option').map((o) => o.textContent)).toEqual(expect.arrayContaining(['Ngày tạo', 'Ngày sửa', 'Khách']))
  await userEvent.selectOptions(col, '_updated')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Chiều sắp xếp 1' }), 'desc')
  expect(cfgOf(probe, RD).sort).toEqual([{ column: '_updated', dir: 'desc' }])
  await userEvent.click(screen.getByRole('button', { name: 'Xoá sắp xếp 1' }))
  expect(cfgOf(probe, RD).sort).toEqual([])
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Số dòng tối đa' }), { target: { value: '500' } })
  expect(cfgOf(probe, RD).limit).toBe(100)
})

test('Tìm dòng: tối đa 3 sắp xếp', async () => {
  setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', sort: [{ column: '_created', dir: 'asc' }, { column: 'c_customer', dir: 'asc' }, { column: 'c_total', dir: 'desc' }] }))), RD)
  expect((await screen.findByRole('button', { name: 'Thêm sắp xếp' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Tìm dòng: bộ lọc lưu theo mã cột, ô giá trị là VarInput gợi ý biến; cột chọn lưu mã nhãn', async () => {
  const g: Graph = { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }), 140)], edges: [{ from: T, port: 'next', to: RD }] }
  const { probe } = setup(g, RD)
  await userEvent.click(await screen.findByRole('button', { name: '+ Thêm điều kiện' }))
  const val = await screen.findByRole('combobox', { name: 'Giá trị của điều kiện 1' })
  await userEvent.type(val, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(cfgOf(probe, RD).filters).toEqual([{ column: 'c_customer', op: 'contains', value: '{{Chạy tay.ten}}' }])
  // đổi sang cột chọn: chip lưu mã nhãn
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Cột' }), 'c_tt')
  await userEvent.click(await screen.findByRole('button', { name: 'Mới' }))
  expect(cfgOf(probe, RD).filters).toEqual([{ column: 'c_tt', op: 'is', value: 'o_moi' }])
})

test('Tìm dòng: chú thích nói rõ biến lọc rỗng làm bước lỗi, me/today chỉ hiểu khi gõ thẳng', async () => {
  setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }))), RD)
  await screen.findByRole('button', { name: '+ Thêm điều kiện' })
  expect(screen.getByText(/biến.*rỗng.*bước.*lỗi/i)).toBeTruthy()
  expect(screen.getByText(/today-\{\{n\}\}/)).toBeTruthy()
})

test('Tìm dòng: đổi bảng khi đã có lọc thì hỏi; giữ thì không đổi, đồng ý thì xoá lọc, sắp xếp, cột', async () => {
  const cfg = readCfg({ tableId: 't1', filters: [{ column: 'c_customer', op: 'eq', value: 'A' }], sort: [{ column: 'c_customer', dir: 'asc' }], columns: ['c_customer'] })
  const { probe } = setup(solo(mk(RD, 'table.read', 'Tìm dòng', cfg)), RD)
  await screen.findByRole('option', { name: 'Khách hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't2')
  expect(cfgOf(probe, RD).tableId).toBe('t1')
  expect(screen.getByRole('alert').textContent).toMatch(/xoá.*lọc/i)
  await userEvent.click(screen.getByRole('button', { name: 'Giữ bảng cũ' }))
  expect(cfgOf(probe, RD).tableId).toBe('t1')
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't2')
  await userEvent.click(screen.getByRole('button', { name: 'Đổi bảng và xoá lọc' }))
  expect(cfgOf(probe, RD)).toMatchObject({ tableId: 't2', filters: [], sort: [], columns: [] })
})

test('Tìm dòng: đổi bảng khi chưa có lọc thì đổi luôn, không hỏi', async () => {
  const { probe } = setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }))), RD)
  await screen.findByRole('option', { name: 'Khách hàng' })
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bảng' }), 't2')
  expect(cfgOf(probe, RD).tableId).toBe('t2')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('Tìm dòng: cột đã xoá trong cột trả về và sắp xếp hiện rõ, gỡ được', async () => {
  const { probe } = setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', columns: ['c_secret'], sort: [{ column: 'c_secret', dir: 'asc' }] }))), RD)
  await screen.findByRole('group', { name: 'Cột trả về' })
  expect(screen.getAllByText(/cột đã xoá/i).length).toBeGreaterThan(0)
  await userEvent.click(screen.getByRole('button', { name: 'Gỡ cột đã xoá khỏi cột trả về' }))
  expect(cfgOf(probe, RD).columns).toEqual([])
})

// ---------- form Tính toán ----------

const trCfg = (fields: Array<{ key: string; name: string; formula: string }>) => ({ fields })
const trGraph = (fields: Array<{ key: string; name: string; formula: string }>): Graph => ({
  steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'gia', name: 'Giá', type: 'number', description: '', required: true }] }), mk(TR, 'data.transform', 'Tính', trCfg(fields), 140)],
  edges: [{ from: T, port: 'next', to: TR }],
})

test('Tính toán: công thức đúng thấy kết quả', async () => {
  setup(trGraph([{ key: 'tong', name: 'Tổng', formula: '1 + 2 * 3' }]), TR)
  const out = await screen.findByRole('status', { name: 'Kết quả của Tổng' })
  expect(out.textContent).toContain('7')
})

test('Tính toán: công thức sai thấy lỗi kèm vị trí, đánh dấu đúng chỗ', async () => {
  setup(trGraph([{ key: 'tong', name: 'Tổng', formula: '1 + * 2' }]), TR)
  const out = await screen.findByRole('status', { name: 'Lỗi của Tổng' })
  expect(out.textContent).toMatch(/vị trí 5/)
  expect(out.querySelector('mark')?.textContent).toBe('*')
})

test('Tính toán: lỗi lúc tính (chia 0) cũng chỉ vị trí', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '10 / 0' }]), TR)
  const out = await screen.findByRole('status', { name: 'Lỗi của A' })
  expect(out.textContent).toMatch(/vị trí/)
})

test('Tính toán: dùng biến mà chưa có dữ liệu thử thì báo rõ, không báo lỗi công thức', async () => {
  setup(trGraph([{ key: 'tong', name: 'Tổng', formula: '{{Chạy tay.gia}} * 2' }]), TR)
  const note = await screen.findByRole('status', { name: 'Kết quả của Tổng' })
  expect(note.textContent).toMatch(/chưa có dữ liệu thử/i)
  expect(note.textContent).toContain('Chạy tay')
  expect(screen.queryByRole('status', { name: 'Lỗi của Tổng' })).toBeNull()
})

test('Tính toán: có ghim làm dữ liệu thử thì tính được, trường sau dùng [mã] của trường trước', async () => {
  setup(trGraph([{ key: 'tong', name: 'Tổng', formula: '{{Chạy tay.gia}} * 2' }, { key: 'thue', name: 'Thuế', formula: '[tong] * 0.1' }]), TR, { [T]: { gia: 50 } })
  expect((await screen.findByRole('status', { name: 'Kết quả của Tổng' })).textContent).toContain('100')
  expect(screen.getByRole('status', { name: 'Kết quả của Thuế' }).textContent).toContain('10')
})

test('Tính toán: sửa công thức ghi vào config; thêm, xoá, đổi chỗ trường', async () => {
  const { probe } = setup(trGraph([{ key: 'a', name: 'A', formula: '1' }, { key: 'b', name: 'B', formula: '2' }]), TR)
  const box = await screen.findByRole('combobox', { name: 'Công thức của A' })
  await userEvent.clear(box)
  await userEvent.type(box, '5')
  expect(cfgOf(probe, TR).fields[0]).toEqual({ key: 'a', name: 'A', formula: '5' })
  await userEvent.click(screen.getByRole('button', { name: 'Chuyển trường B lên' }))
  expect(cfgOf(probe, TR).fields.map((f: any) => f.key)).toEqual(['b', 'a'])
  await userEvent.click(screen.getByRole('button', { name: 'Chuyển trường B xuống' }))
  expect(cfgOf(probe, TR).fields.map((f: any) => f.key)).toEqual(['a', 'b'])
  await userEvent.click(screen.getByRole('button', { name: 'Thêm trường' }))
  expect(cfgOf(probe, TR).fields).toHaveLength(3)
  expect(cfgOf(probe, TR).fields[2]).toMatchObject({ key: 'field_3', formula: '' })
  await userEvent.click(screen.getByRole('button', { name: 'Xoá trường A' }))
  expect(cfgOf(probe, TR).fields.map((f: any) => f.key)).toEqual(['b', 'field_3'])
})

test('Tính toán: bàn phím chọn gợi ý hàm (↓ Enter), Esc đóng; gợi ý có mô tả', async () => {
  const { probe } = setup(trGraph([{ key: 'a', name: 'A', formula: '' }]), TR)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.click(box)
  await userEvent.type(box, 'tong')
  const list = await screen.findByRole('listbox')
  expect(within(list).getAllByRole('option').map((o) => o.textContent)[0]).toMatch(/^TỔNG/)
  expect(within(list).getAllByRole('option')[0]!.textContent).toMatch(/Cộng|tổng|Tổng/)
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('TỔNG(')
  expect(cfgOf(probe, TR).fields[0].formula).toBe('TỔNG(')
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.type(box, 'ngay')
  expect(await screen.findByRole('listbox')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('Tính toán: gõ {{ gợi ý biến, gõ [ gợi ý mã trường trước; mũi tên chọn mục thứ hai', async () => {
  const { probe } = setup(trGraph([{ key: 'tong', name: 'Tổng', formula: '1' }, { key: 'b', name: 'B', formula: '' }]), TR)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của B' })) as HTMLTextAreaElement
  await userEvent.type(box, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.gia' }))
  expect(box.value).toBe('{{Chạy tay.gia}}')
  await userEvent.type(box, ' + [[')
  const opts = within(await screen.findByRole('listbox')).getAllByRole('option')
  expect(opts.map((o) => o.textContent)).toEqual(['tong'])
  await userEvent.keyboard('{Enter}')
  expect(box.value).toBe('{{Chạy tay.gia}} + [tong]')
  expect(cfgOf(probe, TR).fields[1].formula).toBe('{{Chạy tay.gia}} + [tong]')
})

test('Tính toán: đổi tên tạo mã mới cho đến khi mã được bước khác dùng', async () => {
  const { probe } = setup(trGraph([{ key: 'truong_1', name: '', formula: '1' }]), TR)
  const name = await screen.findByRole('textbox', { name: 'Tên trường 1' })
  await userEvent.type(name, 'Tổng tiền')
  expect(cfgOf(probe, TR).fields[0]).toMatchObject({ key: 'tong_tien', name: 'Tổng tiền' })
})

test('Tính toán: hàm lạ trong công thức báo lỗi từ bộ phân tích', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: 'TONG_SAI(1)' }]), TR)
  expect((await screen.findByRole('status', { name: 'Lỗi của A' })).textContent).toMatch(/hàm/i)
})

test('Tính toán: tới 30 trường thì khoá nút thêm', async () => {
  const fields = Array.from({ length: 30 }, (_, i) => ({ key: `f${i}`, name: `F${i}`, formula: '1' }))
  setup(trGraph(fields), TR)
  expect((await screen.findByRole('button', { name: 'Thêm trường' }) as HTMLButtonElement).disabled).toBe(true)
  await waitFor(() => expect(screen.getAllByRole('status').length).toBeGreaterThan(0))
})

// ---------- vòng sửa 1 ----------

const trReadGraph = (formula: string, extra: Array<{ key: string; name: string; formula: string }> = []): Graph => ({
  steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1' }), 140), mk(TR, 'data.transform', 'Tính', trCfg([{ key: 'a', name: 'A', formula }, ...extra]), 280)],
  edges: [{ from: T, port: 'next', to: RD }, { from: RD, port: 'found', to: TR }],
})
const RUN_OUT = { count: 1, hasMore: false, first: { id: 'r1', values: { c_customer: 'An', c_total: 5 } }, rows: [{ id: 'r1', values: { c_customer: 'An', c_total: 5 } }, { id: 'r2', values: { c_customer: 'Bình', c_total: 7 } }] }

test('Tính toán: chọn gợi ý biến cột của Tìm dòng chèn chuỗi mã cột (không phải nhãn) và tính ra giá trị', async () => {
  const { probe } = setup(trReadGraph(''), TR, { [RD]: RUN_OUT })
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.type(box, '{{{{')
  await userEvent.click(await screen.findByRole('option', { name: 'Tìm dòng.first.Khách' }))
  expect(box.value).toBe('{{Tìm dòng.first.values.c_customer}}')
  expect(cfgOf(probe, TR).fields[0].formula).toBe('{{Tìm dòng.first.values.c_customer}}')
  expect((await screen.findByRole('status', { name: 'Kết quả của A' })).textContent).toContain('An')
})

test('Tính toán: gợi ý chỉ mở khi vừa gõ; Tab rời ô không đổi nội dung', async () => {
  const { probe } = setup(trGraph([{ key: 'a', name: 'A', formula: 'TON' }]), TR)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.click(box)
  box.setSelectionRange(3, 3)
  fireEvent.select(box)
  expect(screen.queryByRole('listbox')).toBeNull()
  await userEvent.keyboard('{Tab}')
  expect(box.value).toBe('TON')
  expect(cfgOf(probe, TR).fields[0].formula).toBe('TON')
})

test('Tính toán: Tab khi đang gợi ý cũng chỉ rời ô, không chọn', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '' }]), TR)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.type(box, 'ton')
  await screen.findByRole('listbox')
  await userEvent.keyboard('{Tab}')
  expect(box.value).toBe('ton')
})

test('Tính toán: không gợi ý hàm trong chuỗi nháy; gợi ý thay cả định danh, không nhân đôi "("', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: 'TON(1)' }, { key: 'b', name: 'B', formula: '' }]), TR)
  const b = (await screen.findByRole('combobox', { name: 'Công thức của B' })) as HTMLTextAreaElement
  await userEvent.type(b, 'GHÉP("ton')
  expect(screen.queryByRole('listbox')).toBeNull()
  const a = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.click(a)
  a.setSelectionRange(3, 3)
  fireEvent.select(a)
  await userEvent.keyboard('G')
  await userEvent.keyboard('{Enter}')
  expect(a.value).toBe('TỔNG(1)')
})

test('Tính toán: gợi ý làm vượt 2000 ký tự thì chặn và báo', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '1'.repeat(1997) }]), TR)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.type(box, 'ton')
  await userEvent.keyboard('{Enter}')
  expect(box.value.length).toBe(2000)
  expect(screen.getByText(/vượt 2000/)).toBeTruthy()
})

test('Tính toán: trong tham số cột của LẤY gợi ý tên cột, chèn mã; dưới ô hiện tên cột kể cả mã trong chuỗi', async () => {
  const { probe } = setup(trReadGraph(''), TR, { [RD]: RUN_OUT })
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.type(box, 'LẤY({{{{')
  await userEvent.click(await screen.findByRole('option', { name: 'Tìm dòng.rows' }))
  await userEvent.type(box, '; "')
  const opt = await screen.findByRole('option', { name: 'Khách' })
  await userEvent.click(opt)
  expect(box.value).toBe('LẤY({{Tìm dòng.rows}}; "c_customer"')
  await userEvent.type(box, ')')
  expect(cfgOf(probe, TR).fields[0].formula).toBe('LẤY({{Tìm dòng.rows}}; "c_customer")')
  const refs = screen.getByRole('list', { name: 'Cột dùng trong Công thức của A' })
  expect(within(refs).getAllByRole('listitem').map((x) => x.textContent)).toContain('Khách')
  expect((await screen.findByRole('status', { name: 'Kết quả của A' })).textContent).toContain('An')
})

test('Tính toán: trường khác dùng [mã] thì đổi tên không đổi mã, xoá phải xác nhận', async () => {
  const { probe } = setup(trGraph([{ key: 'a', name: 'A', formula: '1' }, { key: 'b', name: 'B', formula: '[a] * 2' }]), TR)
  const name = await screen.findByRole('textbox', { name: 'Tên trường 1' })
  await userEvent.type(name, 'Z')
  expect(cfgOf(probe, TR).fields[0]).toMatchObject({ key: 'a', name: 'AZ' })
  await userEvent.click(screen.getByRole('button', { name: 'Xoá trường AZ' }))
  expect(cfgOf(probe, TR).fields).toHaveLength(2)
  expect(screen.getByRole('alert').textContent).toMatch(/\[a\]/)
  await userEvent.click(screen.getByRole('button', { name: 'Vẫn xoá' }))
  expect(cfgOf(probe, TR).fields.map((f: any) => f.key)).toEqual(['b'])
})

test('Tính toán: [mã] chỉ nằm trong chuỗi nháy không tính là dùng mã', async () => {
  const { probe } = setup(trGraph([{ key: 'a', name: 'A', formula: '1' }, { key: 'b', name: 'B', formula: '"[a]"' }]), TR)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá trường A' }))
  expect(cfgOf(probe, TR).fields.map((f: any) => f.key)).toEqual(['b'])
})

test('Tính toán: biến Lần chạy có lời riêng khi xem trước', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '{{Lần chạy.id}}' }]), TR)
  expect((await screen.findByRole('status', { name: 'Kết quả của A' })).textContent).toMatch(/lần chạy.*chạy thật/i)
})

test('Tính toán: trường phụ thuộc trường lỗi (theo cây công thức) báo phụ thuộc, không báo lỗi lạ', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '1 +' }, { key: 'b', name: 'B', formula: '2 * [a]' }]), TR)
  expect((await screen.findByRole('status', { name: 'Kết quả của B' })).textContent).toMatch(/Chưa tính được/)
})

test('Tính toán: lời lỗi bỏ phần tên trường dù tên có dấu nháy', async () => {
  setup(trGraph([{ key: 'a', name: 'Giá "x": y', formula: '10 / 0' }]), TR)
  const out = await screen.findByRole('status', { name: 'Lỗi của Giá "x": y' })
  expect(out.textContent).not.toMatch(/Trường "/)
})

test('Tìm dòng: cột chọn có chế độ Dùng biến; giá trị chứa {{ hiện ra và gỡ được, bấm chip không làm mất', async () => {
  const g: Graph = { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', filters: [{ column: 'c_tt', op: 'is', value: '{{Chạy tay.ten}}' }] }), 140)], edges: [{ from: T, port: 'next', to: RD }] }
  const { probe } = setup(g, RD)
  const val = (await screen.findByRole('combobox', { name: 'Giá trị của điều kiện 1' })) as HTMLInputElement
  expect(val.value).toBe('{{Chạy tay.ten}}')
  await userEvent.click(screen.getByRole('button', { name: 'Chọn từ danh sách' }))
  expect(cfgOf(probe, RD).filters[0].value).toBeUndefined()
  await userEvent.click(await screen.findByRole('button', { name: 'Mới' }))
  expect(cfgOf(probe, RD).filters[0].value).toBe('o_moi')
  await userEvent.click(screen.getByRole('button', { name: 'Dùng biến' }))
  expect(await screen.findByRole('combobox', { name: 'Giá trị của điều kiện 1' })).toBeTruthy()
})

// ---------- vòng sửa 2 ----------

test('Tìm dòng: phép nhiều giá trị lưu mảng, chip cho nhãn và ô riêng cho biến, mỗi phần tử một chuỗi', async () => {
  const g: Graph = { steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', filters: [{ column: 'c_tt', op: 'any_of' }] }), 140)], edges: [{ from: T, port: 'next', to: RD }] }
  const { probe } = setup(g, RD)
  await userEvent.click(await screen.findByRole('button', { name: 'Dùng biến' }))
  const val = await screen.findByRole('combobox', { name: 'Giá trị của điều kiện 1' })
  await userEvent.type(val, '{{{{')
  await userEvent.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Chạy tay.ten' }))
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['{{Chạy tay.ten}}'])
  await userEvent.click(screen.getByRole('button', { name: 'Mới' }))
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['o_moi', '{{Chạy tay.ten}}'])
  await userEvent.click(screen.getByRole('button', { name: 'Mới' }))
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['{{Chạy tay.ten}}'])
})

test('Tính toán: xoá, hoàn tác rồi gõ tiếp vẫn giữ tiêu điểm (id dòng không sinh lại mỗi lần vẽ)', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '1' }, { key: 'b', name: 'B', formula: '2' }, { key: 'c', name: 'C', formula: '3' }]), TR)
  await userEvent.click(await screen.findByRole('button', { name: 'Xoá trường B' }))
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  // Đợi hoàn tác áp xong (B quay lại) rồi mới lấy ô, để không gõ vào ô của lần vẽ trước.
  await screen.findByRole('button', { name: 'Xoá trường B' })
  const box = (await screen.findByRole('combobox', { name: 'Công thức của C' })) as HTMLTextAreaElement
  await userEvent.click(box)
  await userEvent.keyboard('xyz')
  await waitFor(() => expect((screen.getByRole('combobox', { name: 'Công thức của C' }) as HTMLTextAreaElement).value).toBe('3xyz'))
  expect(screen.getByRole('combobox', { name: 'Công thức của C' })).toBe(box)
  expect(document.activeElement).toBe(box)
})

test('Tính toán: trường A lỗi lúc tính thì B dùng [a] báo chưa tính được vì A', async () => {
  setup(trGraph([{ key: 'a', name: 'A', formula: '10 / 0' }, { key: 'b', name: 'B', formula: '[a] + 1' }]), TR)
  expect((await screen.findByRole('status', { name: 'Kết quả của B' })).textContent).toMatch(/Chưa tính được vì trường "A"/)
})

test('Tính toán: chọn mã cột chỉ thay phần định danh sau con trỏ, thêm nháy đóng nếu thiếu, không nuốt phần sau', async () => {
  const { probe } = setup(trReadGraph('NỐI(LẤY({{Tìm dòng.rows}}; "); ", ")'), TR, { [RD]: RUN_OUT })
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.click(box)
  const at = 'NỐI(LẤY({{Tìm dòng.rows}}; "'.length
  box.setSelectionRange(at, at)
  fireEvent.select(box)
  await userEvent.keyboard('kh')
  await userEvent.click(await screen.findByRole('option', { name: 'Khách' }))
  expect(box.value).toBe('NỐI(LẤY({{Tìm dòng.rows}}; "c_customer"); ", ")')
  expect(cfgOf(probe, TR).fields[0].formula).toBe('NỐI(LẤY({{Tìm dòng.rows}}; "c_customer"); ", ")')
  expect(screen.queryByRole('listbox')).toBeNull()
})

test('Tính toán: gợi ý cột bỏ cột không trả về và vẫn gợi ý khi tham số đầu là hàm lồng', async () => {
  const g = trReadGraph('')
  g.steps[1]!.config = readCfg({ tableId: 't1', columns: ['c_total'] })
  setup(g, TR, { [RD]: RUN_OUT })
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await userEvent.type(box, 'LẤY(LỌC({{{{')
  await userEvent.click(await screen.findByRole('option', { name: 'Tìm dòng.rows' }))
  await userEvent.type(box, '; "c_total"; ">"; 1); "')
  const opts = (await screen.findAllByRole('option')).map((o) => o.textContent)
  expect(opts).toEqual(['Tổng'])
})

test('fieldRefs: công thức sai cú pháp vẫn quét [mã] ngoài chuỗi nháy', () => {
  expect([...fieldRefs('[a] +')]).toEqual(['a'])
  expect([...fieldRefs('"[a]" + [b')]).toEqual([])
  expect([...fieldRefs('1 + [a] * "x" + [b] +')].sort()).toEqual(['a', 'b'])
})

test('Tìm dòng: chế độ Dùng biến theo hàng, xoá hàng trên thì hàng dưới giữ chế độ', async () => {
  const filters = [{ column: 'c_tt', op: 'is', value: 'o_moi' }, { column: 'c_tt', op: 'is_not', value: 'o_xong' }]
  setup(solo(mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', filters }))), RD)
  const btns = await screen.findAllByRole('button', { name: 'Dùng biến' })
  await userEvent.click(btns[1]!)
  await userEvent.click(screen.getAllByRole('button', { name: 'Xoá điều kiện' })[0]!)
  expect(await screen.findByRole('combobox', { name: 'Giá trị của điều kiện 1' })).toBeTruthy()
})

// ---------- vòng sửa 3 ----------

const multiGraph = (filters: unknown[]): Graph => ({ steps: [mk(T, 'trigger.manual', 'Chạy tay', { fields: [{ key: 'ten', name: 'Tên', type: 'text', description: '', required: true }] }), mk(RD, 'table.read', 'Tìm dòng', readCfg({ tableId: 't1', filters }), 140)], edges: [{ from: T, port: 'next', to: RD }] })

test('Tìm dòng: nhiều giá trị hiện đủ mọi biến (mỗi biến một ô) và gỡ được từng biến', async () => {
  const { probe } = setup(multiGraph([{ column: 'c_tt', op: 'any_of', value: ['o_moi', '{{Chạy tay.ten}}', '{{Lần chạy.id}}'] }]), RD)
  const boxes = (await screen.findAllByRole('combobox', { name: /Giá trị của điều kiện 1/ })) as HTMLInputElement[]
  expect(boxes.map((b) => b.value)).toEqual(['{{Chạy tay.ten}}', '{{Lần chạy.id}}', ''])
  await userEvent.clear(boxes[0]!)
  await userEvent.tab()
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['o_moi', '{{Lần chạy.id}}'])
})

test('Tìm dòng: xoá điều kiện 1 có biến rồi bấm chip ở điều kiện còn lại không mang biến cũ; hoàn tác trả lại biến', async () => {
  const { probe } = setup(multiGraph([{ column: 'c_tt', op: 'any_of', value: ['{{Chạy tay.ten}}'] }, { column: 'c_tt', op: 'any_of', value: [] }]), RD)
  await screen.findAllByRole('button', { name: 'Mới' })
  await userEvent.click(screen.getAllByRole('button', { name: 'Xoá điều kiện' })[0]!)
  await userEvent.click(screen.getByRole('button', { name: 'Mới' }))
  expect(cfgOf(probe, RD).filters).toEqual([{ column: 'c_tt', op: 'any_of', value: ['o_moi'] }])
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  await userEvent.click(screen.getByRole('button', { name: 'hoàn tác' }))
  const box = (await screen.findAllByRole('combobox', { name: /Giá trị của điều kiện 1/ })) as HTMLInputElement[]
  expect(box[0]!.value).toBe('{{Chạy tay.ten}}')
})

test('Tính toán: sample ổn định, gõ công thức không tính lại dữ liệu thử', async () => {
  let reads = 0
  const pins = new Proxy({ [T]: { gia: 5 } } as Record<string, unknown>, { getOwnPropertyDescriptor(t, k) { reads++; return Reflect.getOwnPropertyDescriptor(t, k) } })
  setup(trGraph([{ key: 'a', name: 'A', formula: '{{Chạy tay.gia}}' }]), TR, pins)
  const box = (await screen.findByRole('combobox', { name: 'Công thức của A' })) as HTMLTextAreaElement
  await screen.findByText(/Kết quả: 5/)
  const before = reads
  await userEvent.click(box)
  await userEvent.keyboard('+1')
  await screen.findByText(/Kết quả: 6/)
  expect(reads).toBe(before)
})

// ---------- NC24 task 15: minor của task 14 ----------

test('Tìm dòng: xoá hết chữ trong ô biến chưa gỡ ô ngay, chỉ gỡ khi rời ô; tên các ô theo thứ tự', async () => {
  const { probe } = setup(multiGraph([{ column: 'c_tt', op: 'any_of', value: ['o_moi', '{{Chạy tay.ten}}', '{{Lần chạy.id}}'] }]), RD)
  const boxes = (await screen.findAllByRole('combobox', { name: /Giá trị của điều kiện 1/ })) as HTMLInputElement[]
  expect(boxes.map((b) => b.getAttribute('aria-label') ?? b.labels?.[0]?.textContent)).toEqual(['Giá trị của điều kiện 1, biến 1', 'Giá trị của điều kiện 1, biến 2', 'Giá trị của điều kiện 1, thêm biến'])
  await userEvent.clear(boxes[0]!)
  // Ô rỗng còn đó (người dùng đang gõ lại), ô thứ hai chưa dịch chỗ.
  expect((await screen.findAllByRole('combobox', { name: /Giá trị của điều kiện 1/ })).length).toBe(3)
  await userEvent.type(boxes[0]!, 'x')
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['o_moi', 'x', '{{Lần chạy.id}}'])
  await userEvent.clear(boxes[0]!)
  await userEvent.tab()
  expect(cfgOf(probe, RD).filters[0].value).toEqual(['o_moi', '{{Lần chạy.id}}'])
  expect((await screen.findAllByRole('combobox', { name: /Giá trị của điều kiện 1/ })).length).toBe(2)
})
