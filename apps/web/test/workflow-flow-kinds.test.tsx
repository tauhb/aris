// NC25a Task 3: loại bước mới có nhãn, nhóm, cổng, tóm tắt. Task 13: bảng chọn cho thêm và có form thật (thay form tạm).
import { render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { STEP_KINDS, isFlowKind, type Graph, type Step } from '@aris/contracts/workflows'
import { CATALOG, GROUPS } from '../src/workflows/catalog.ts'
import { Palette } from '../src/workflows/Palette.tsx'
import { portsFor, summaryOf, validStepName } from '../src/workflows/graph-state.ts'
import { reduce, type EditorState } from '../src/workflows/graph-state.ts'
import { nameProblem, StepPanel } from '../src/workflows/StepPanel.tsx'
import { triggerLabel } from '../src/workflows/format.ts'
import { fakeRpc } from './fake-rpc.ts'
import { mountWith } from './render-rpc.tsx'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { history.replaceState(null, '', '/') })

const NEW = ['trigger.call', 'flow.call', 'flow.each', 'flow.parallel', 'flow.join', 'flow.return'] as const
const mk = (kind: Step['kind'], name: string, config: unknown): Step => ({ id: 's_flow0001', kind, name, config, pos: { x: 0, y: 0 } })

test('catalog: mọi loại bước có nhãn, biểu tượng; sáu loại mới ở nhóm Kích hoạt và Điều khiển', () => {
  for (const k of STEP_KINDS) { expect(CATALOG[k].name.length, k).toBeGreaterThan(0); expect(CATALOG[k].icon, k).toBeTruthy() }
  expect(GROUPS.find((g) => g.key === 'flow')?.label).toBe('Điều khiển')
  for (const k of STEP_KINDS.filter(isFlowKind)) expect(CATALOG[k].group, k).toBe('flow')
  expect(CATALOG['trigger.call'].group).toBe('trigger')
  expect(CATALOG['trigger.call'].name).toBe('Được gọi')
  for (const k of STEP_KINDS) expect(CATALOG[k].addable, k).toBeUndefined()
})

test('Task 13: bảng chọn liệt kê các bước mới (form thật đã có)', () => {
  render(<Palette onPick={() => {}} />)
  for (const k of NEW) expect(screen.getByRole('button', { name: CATALOG[k].name }), k).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Điều khiển' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Gửi tin' })).toBeTruthy()
})

test('cổng trên thẻ: Trả kết quả không có cổng, Song song theo nhánh kể cả khi dở dang', () => {
  expect(portsFor(mk('flow.return', 'T', { fields: [] }))).toEqual([])
  expect(portsFor(mk('flow.return', 'T', {}))).toEqual([])
  expect(portsFor(mk('flow.call', 'G', {})).map((p) => p.key)).toEqual(['done', 'error'])
  expect(portsFor(mk('flow.each', 'L', { list: 'x' })).map((p) => p.key)).toEqual(['done', 'has_errors', 'error'])
  expect(portsFor(mk('flow.parallel', 'P', { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }))).toEqual([{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }, { key: 'error', label: 'Lỗi' }])
  expect(portsFor(mk('flow.parallel', 'P', { branches: [{ key: 'a', name: 'A' }, { key: 'B!', name: 'B' }] })).map((p) => p.key)).toEqual(['a', 'error'])
  expect(portsFor(mk('flow.join', 'J', {})).map((p) => p.key)).toEqual(['next'])
  expect(portsFor(mk('trigger.call', 'Đ', { fields: [] })).map((p) => p.key)).toEqual(['next'])
})

test('tóm tắt trên thẻ: dở dang là Chưa cấu hình, đủ thì có chữ', () => {
  const ctx = { bots: new Map(), tables: new Map() } as never
  expect(summaryOf(mk('flow.call', 'G', {}), ctx)).toBe('Chưa cấu hình')
  expect(summaryOf(mk('flow.call', 'G', { workflowId: '', inputs: {} }), ctx)).toBe('Chưa chọn workflow')
  expect(summaryOf(mk('flow.call', 'G', { workflowId: 'w', inputs: { a: 'x' } }), ctx)).toMatch(/^Gọi/)
  expect(summaryOf(mk('flow.each', 'L', { list: '{{a.b}}', workflowId: 'w', inputs: {}, parallel: 3 }), ctx)).toBe('Lặp · workflow con')
  expect(summaryOf(mk('flow.parallel', 'P', { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }), ctx)).toBe('2 nhánh')
  expect(summaryOf(mk('flow.join', 'J', { parallelId: 's_aaaaaaaa' }), ctx)).toMatch(/nhánh/)
  expect(summaryOf(mk('flow.return', 'R', { fields: [] }), ctx)).toBe('Không trả trường nào')
  expect(summaryOf(mk('trigger.call', 'Đ', { fields: [] }), ctx)).toBe('Được gọi')
})

test('nhãn kích hoạt Được gọi; tên Phần tử và item bị chặn khi đặt tên', () => {
  expect(triggerLabel('trigger.call').label).toBe('Được gọi')
  const g: Graph = { steps: [mk('trigger.manual', 'A', {})], edges: [] }
  for (const n of ['Phần tử', 'item', ' ITEM ']) {
    expect(validStepName(n), n).toBe(false)
    expect(nameProblem(g, 's_other001', n), n).toMatch(/Phần tử.*item.*dành riêng|dành riêng.*Lặp/)
  }
  expect(nameProblem(g, 's_other001', 'Lần chạy')).toMatch(/'Lần chạy' và 'run'/)
})

for (const kind of NEW) {
  test(`mở bước ${kind} ở bảng bên: không vỡ, có form thật (không còn lời báo chưa chỉnh được)`, async () => {
    const step = mk(kind, 'Bước mới', CATALOG[kind].config())
    const graph: Graph = isFlowKind(kind) || kind === 'trigger.call' ? { steps: kind === 'trigger.call' ? [step] : [mk('trigger.manual', 'Chạy tay', {}), { ...step, pos: { x: 0, y: 140 } }], edges: [] } : { steps: [step], edges: [] }
    const f = fakeRpc({})
    mountWith(f, <StepPanel step={step} graph={graph} workflow={{ id: 'w1', spaceId: 's2', status: 'on', trigger: { webhookUrl: null, formUrl: null } }} summary="" onClose={() => {}} onRemove={() => {}}
      onConfig={() => {}} onRename={() => {}} onKey={() => {}} pins={{}} onPins={() => {}} beforeRun={async () => true} />)
    expect((await screen.findAllByText(CATALOG[kind].name)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/chưa chỉnh được/)).toBeNull()
  })
}

test('dán Song song cùng Gộp: parallelId của Gộp mới trỏ Song song mới; chỉ dán Gộp thì bỏ Gộp (Task 13)', () => {
  const P = 's_parold01', J = 's_joinold1'
  const par = mk('flow.parallel', 'Song song', { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }); par.id = P
  const join = mk('flow.join', 'Gộp', { parallelId: P }); join.id = J
  const trig = mk('trigger.manual', 'Chạy tay', { fields: [] }); trig.id = 's_trigger1'
  const s0: EditorState = { graph: { steps: [trig, par, join], edges: [] }, past: [], future: [], selected: [] }
  const s1 = reduce(s0, { t: 'paste', at: { x: 300, y: 300 }, steps: [par, join], edges: [] })
  const [np, nj] = s1.graph.steps.slice(3)
  expect(np!.kind).toBe('flow.parallel'); expect(nj!.kind).toBe('flow.join')
  expect((nj!.config as { parallelId: string }).parallelId).toBe(np!.id)
  expect((s1.graph.steps[2]!.config as { parallelId: string }).parallelId).toBe(P)
  const s2 = reduce(s0, { t: 'paste', at: { x: 300, y: 300 }, steps: [join], edges: [] })
  expect(s2.graph.steps).toHaveLength(3)
})
