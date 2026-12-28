// NC25a Task 3: loại bước mới (trigger.call, flow.call/each/parallel/join/return), cổng, biến Phần tử, tệp, diff.
import { describe, expect, it } from 'vitest'
import {
  FIXED_PORTS, FLOW_ERROR_TEXT, ITEM_ALIAS, RESERVED_STEP_NAMES, RunTriggerZ, STEP_CONFIG, STEP_KINDS, StepZ, WaitReasonZ, canRetry, configIssue, graphIdsToNames,
  graphNamesToIds, hasErrorPort, idsToNames, isFlowKind, isTriggerKind, mapTemplates, namesToIds, portsKnown, portsOf, sideEffectOf, templatesOf, validateGraph, varsOfStep,
  type Graph, type Step,
} from '../src/workflows.ts'
import { diffGraphs } from '../src/workflow-diff.ts'
import { autoLayout } from '../src/workflow-layout.ts'
import { applyPicks, columnNamesFor, fromFile, refIds, toFile, type FileNames } from '../src/workflow-file.ts'
import { WORKFLOW_TEMPLATES } from '../src/workflow-templates/index.ts'

const S = (id: string, kind: string, name: string, config: unknown): Step => ({ id, kind: kind as Step['kind'], name, config, pos: { x: 0, y: 0 } })
const E = (from: string, port: string, to: string) => ({ from, port, to })
const keys = (s: Pick<Step, 'kind' | 'config'>) => portsOf(s).map((p) => p.key)
const codes = (g: Graph) => validateGraph(g).map((i) => i.code)

const call = { workflowId: 'w1', inputs: { email: '{{s_read0001.first.values.Email}}' } }
const each = { list: '{{s_read0001.rows}}', workflowId: 'w1', inputs: { email: '{{item.Email}}' } }
const par = { branches: [{ key: 'a', name: 'Nhánh A' }, { key: 'b', name: 'Nhánh B' }] }

describe('loại bước mới: hằng số và schema', () => {
  it('STEP_KINDS có đủ sáu loại mới, STEP_CONFIG khớp', () => {
    for (const k of ['trigger.call', 'flow.call', 'flow.each', 'flow.parallel', 'flow.join', 'flow.return']) expect(STEP_KINDS).toContain(k)
    expect(Object.keys(STEP_CONFIG).sort()).toEqual([...STEP_KINDS].sort())
    expect(isTriggerKind('trigger.call')).toBe(true)
    expect(isFlowKind('flow.each')).toBe(true)
    expect(isFlowKind('trigger.call')).toBe(false)
    expect(ITEM_ALIAS).toBe('Phần tử')
    expect(FIXED_PORTS.has_errors).toBe('Có lỗi')
    expect(WaitReasonZ.safeParse('children').success).toBe(true)
    expect(RunTriggerZ.safeParse('call').success).toBe(true)
  })
  it('mặc định và trần', () => {
    expect(STEP_CONFIG['trigger.call'].parse({}).fields).toEqual([])
    expect(STEP_CONFIG['trigger.call'].safeParse({ fields: Array.from({ length: 21 }, (_, i) => ({ key: `k${i}`, name: 'K', type: 'text' })) }).success).toBe(false)
    expect(STEP_CONFIG['flow.each'].parse(each)).toMatchObject({ parallel: 1, onError: 'continue', maxItems: 100 })
    for (const bad of [{ parallel: 0 }, { parallel: 6 }, { maxItems: 0 }, { maxItems: 101 }, { onError: 'x' }, { list: '' }]) expect(STEP_CONFIG['flow.each'].safeParse({ ...each, ...bad }).success).toBe(false)
    expect(STEP_CONFIG['flow.each'].safeParse({ ...each, list: 'x'.repeat(501) }).success).toBe(false)
    expect(STEP_CONFIG['flow.call'].safeParse({ ...call, inputs: { A: 'x' } }).success).toBe(false)
    expect(STEP_CONFIG['flow.call'].safeParse({ ...call, inputs: { a: 'x'.repeat(10_001) } }).success).toBe(false)
    expect(STEP_CONFIG['flow.parallel'].safeParse({ branches: [{ key: 'a', name: 'A' }] }).success).toBe(false)
    expect(STEP_CONFIG['flow.parallel'].safeParse({ branches: Array.from({ length: 6 }, (_, i) => ({ key: `n${i}`, name: 'N' })) }).success).toBe(false)
    expect(STEP_CONFIG['flow.join'].safeParse({ parallelId: 's_aaaaaaaa' }).success).toBe(true)
    expect(STEP_CONFIG['flow.join'].safeParse({ parallelId: 'x' }).success).toBe(false)
    expect(STEP_CONFIG['flow.return'].parse({}).fields).toEqual([])
    expect(STEP_CONFIG['flow.return'].safeParse({ fields: [{ key: 'a', name: 'A', value: 'x'.repeat(10_001) }] }).success).toBe(false)
    expect(STEP_CONFIG['wait.approval'].parse({ approvers: ['u'], proposal: 'p', list: '{{s_a.rows}}', columns: [{ label: 'Tên', path: 'values.ten' }] })).toMatchObject({ list: '{{s_a.rows}}' })
    expect(STEP_CONFIG['wait.approval'].safeParse({ approvers: ['u'], proposal: 'p', columns: Array.from({ length: 7 }, () => ({ label: 'x', path: 'y' })) }).success).toBe(false)
    expect(STEP_CONFIG['wait.approval'].parse({ approvers: ['u'], proposal: 'p' }).list).toBeUndefined()
  })
  it('flow.* không thử lại, không có tác dụng ngoài (R5), có cổng lỗi theo cổng error', () => {
    for (const k of STEP_KINDS.filter(isFlowKind)) {
      expect(canRetry(k)).toBe(false)
      expect(sideEffectOf({ kind: k, config: {} })).toBe(false)
    }
    expect(sideEffectOf({ kind: 'trigger.call', config: {} })).toBe(false)
    for (const k of ['flow.call', 'flow.each', 'flow.parallel'] as const) expect(hasErrorPort(k)).toBe(true)
    for (const k of ['flow.join', 'flow.return', 'trigger.call'] as const) expect(hasErrorPort(k)).toBe(false)
  })
  it('mã lỗi bước mới có lời tiếng Việt', () => {
    expect(Object.keys(FLOW_ERROR_TEXT).sort()).toEqual(['BRANCH_FAILED', 'CHILD_DISABLED', 'CHILD_FAILED', 'LOOP_BLOCKED', 'NOT_A_LIST', 'TOO_MANY_ITEMS'])
    for (const t of Object.values(FLOW_ERROR_TEXT)) expect(t).toMatch(/[àáạảãâăđêôơư]/)
  })
  it('tên dành riêng thêm Phần tử và item', () => {
    expect(RESERVED_STEP_NAMES).toEqual(['Lần chạy', 'run', 'Phần tử', 'item'])
  })
})

describe('cổng ra của loại bước mới', () => {
  it('từng loại', () => {
    expect(keys({ kind: 'trigger.call', config: {} })).toEqual(['next'])
    expect(keys({ kind: 'flow.call', config: call })).toEqual(['done', 'error'])
    expect(keys({ kind: 'flow.each', config: each })).toEqual(['done', 'has_errors', 'error'])
    expect(portsOf({ kind: 'flow.each', config: each })[1]).toEqual({ key: 'has_errors', label: 'Có lỗi' })
    expect(portsOf({ kind: 'flow.parallel', config: par })).toEqual([{ key: 'a', label: 'Nhánh A' }, { key: 'b', label: 'Nhánh B' }, { key: 'error', label: 'Lỗi' }])
    expect(keys({ kind: 'flow.join', config: { parallelId: 's_aaaaaaaa' } })).toEqual(['next'])
    expect(keys({ kind: 'flow.return', config: {} })).toEqual([])
  })
  it('portsKnown phân biệt không cổng và config sai', () => {
    expect(portsKnown({ kind: 'flow.return', config: {} })).toBe(true)
    expect(portsKnown({ kind: 'flow.return', config: { fields: 'x' } })).toBe(false)
    expect(portsKnown({ kind: 'flow.each', config: {} })).toBe(false)
    expect(portsKnown({ kind: 'bot.task', config: { botId: 'b', instruction: 'x' } })).toBe(true)
    expect(portsKnown({ kind: 'logic.if', config: { conditions: [] } })).toBe(false)
    expect(portsKnown({ kind: 'nope' as never, config: {} })).toBe(false)
  })
  it('validateGraph: cạnh ra từ Trả kết quả là UNKNOWN_PORT', () => {
    const g: Graph = {
      steps: [S('s_trig0001', 'trigger.call', 'Được gọi', {}), S('s_ret00001', 'flow.return', 'Trả', {}), S('s_send0001', 'send.message', 'Gửi', { to: 'reply', text: 'x' })],
      edges: [E('s_trig0001', 'next', 's_ret00001'), E('s_ret00001', 'next', 's_send0001')],
    }
    expect(codes(g)).toContain('UNKNOWN_PORT')
  })
  it('validateGraph: cổng lạ của flow.each và flow.parallel; cổng đúng thì không', () => {
    const g = (cfg: unknown, kind: string, port: string): Graph => ({
      steps: [S('s_trig0001', 'trigger.manual', 'T', {}), S('s_flow0001', kind, 'F', cfg), S('s_send0001', 'send.message', 'Gửi', { to: 'reply', text: 'x' })],
      edges: [E('s_trig0001', 'next', 's_flow0001'), E('s_flow0001', port, 's_send0001')],
    })
    expect(codes(g(each, 'flow.each', 'next'))).toContain('UNKNOWN_PORT')
    expect(codes(g(each, 'flow.each', 'has_errors'))).not.toContain('UNKNOWN_PORT')
    expect(codes(g(par, 'flow.parallel', 'c'))).toContain('UNKNOWN_PORT')
    expect(codes(g(par, 'flow.parallel', 'b'))).not.toContain('UNKNOWN_PORT')
  })
})

describe('configIssue của loại bước mới', () => {
  const issue = (kind: string, config: unknown) => configIssue(S('s_ab12cd34', kind, 'B', config))
  it('workflowId trống là thiếu (như kết nối chưa chọn), điền thì đủ', () => {
    expect(issue('flow.call', { workflowId: '', inputs: {} })).toMatch(/thiếu workflow/)
    expect(issue('flow.call', {})).toMatch(/chưa chọn workflow/)
    expect(issue('flow.call', { workflowId: 'w1', inputs: {} })).toBeNull()
    expect(issue('flow.each', { ...each, workflowId: '' })).toMatch(/thiếu workflow/)
    expect(issue('flow.each', { ...each, list: '' })).toMatch(/thiếu danh sách/)
    expect(issue('flow.each', { ...each, list: '   ' })).toMatch(/thiếu danh sách/)
    expect(issue('flow.each', each)).toBeNull()
    expect(issue('flow.join', { parallelId: '' })).toMatch(/chưa chọn bước Song song/)
    expect(issue('flow.join', { parallelId: 's_aaaaaaaa' })).toBeNull()
    expect(issue('flow.return', {})).toBeNull()
  })
  it('mã nhánh trùng và nhánh tên loi', () => {
    expect(issue('flow.parallel', par)).toBeNull()
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: 'A' }, { key: 'a', name: 'B' }] })).toMatch(/trùng/)
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: 'A' }, { key: 'error', name: 'B' }] })).toMatch(/'error'.*trùng/)
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: ' ' }, { key: 'b', name: 'B' }] })).toMatch(/thiếu tên nhánh/)
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: 'A' }] })).toMatch(/ít nhất hai nhánh/)
  })
  it('trường Được gọi: mã item, index bị cấm; trùng mã; tên trống', () => {
    const f = (key: string, name = 'T') => ({ fields: [{ key, name, type: 'text' }] })
    expect(issue('trigger.call', f('item'))).toMatch(/item/)
    expect(issue('trigger.call', f('index'))).toMatch(/index/)
    expect(issue('trigger.call', f('email'))).toBeNull()
    expect(issue('trigger.call', { fields: [{ key: 'a', name: 'A', type: 'text' }, { key: 'a', name: 'B', type: 'text' }] })).toMatch(/trùng mã/)
    expect(issue('trigger.call', f('email', ' '))).toMatch(/thiếu tên trường/)
    expect(issue('trigger.manual', f('item'))).toBeNull()
  })
  it('flow.return: trùng mã trường', () => {
    expect(issue('flow.return', { fields: [{ key: 'a', name: 'A', value: '1' }, { key: 'a', name: 'B', value: '2' }] })).toMatch(/trùng mã/)
  })
})

describe('mẫu chữ: inputs, list, fields[].value', () => {
  const stepOf = (kind: string, name: string, config: unknown) => S('s_zz99yy88', kind, name, config)
  it('templatesOf đi các ô mới', () => {
    expect(templatesOf(stepOf('flow.call', 'G', { workflowId: 'w', inputs: { a: '{{Bot.x}}', b: 'tĩnh' } })).sort()).toEqual(['tĩnh', '{{Bot.x}}'].sort())
    expect(templatesOf(stepOf('flow.each', 'L', { ...each, list: '{{Bot.rows}}', inputs: { a: '{{Phần tử.Email}}' } })).sort()).toEqual(['{{Bot.rows}}', '{{Phần tử.Email}}'].sort())
    expect(templatesOf(stepOf('flow.return', 'R', { fields: [{ key: 'a', name: 'A', value: '{{Bot.x}}' }] }))).toEqual(['{{Bot.x}}'])
    expect(templatesOf(stepOf('wait.approval', 'D', { approvers: ['u'], proposal: 'P {{Bot.y}}', list: '{{Bot.rows}}' })).sort()).toEqual(['P {{Bot.y}}', '{{Bot.rows}}'].sort())
    expect(templatesOf(stepOf('flow.parallel', 'P', par))).toEqual([])
    expect(varsOfStep(stepOf('flow.each', 'L', each)).map((v) => v.stepId).sort()).toEqual(['item', 's_read0001'])
  })
  it('đổi tên bước cập nhật các ô đó', () => {
    const bot = S('s_ab12cd34', 'bot.task', 'Bot Lan', { botId: 'b', instruction: 'x' })
    const g: Graph = {
      steps: [bot, S('s_cal00001', 'flow.call', 'Gọi', { workflowId: 'w', inputs: { a: '{{Bot Lan.x}}' } }), S('s_each0001', 'flow.each', 'Lặp', { ...each, list: '{{Bot Lan.rows}}', inputs: { a: '{{Bot Lan.y}}' } }),
        S('s_ret00001', 'flow.return', 'Trả', { fields: [{ key: 'k', name: 'K', value: '{{Bot Lan.z}}' }] })],
      edges: [],
    }
    const ids = graphNamesToIds(g)
    expect((ids.steps[1]!.config as { inputs: unknown }).inputs).toEqual({ a: '{{s_ab12cd34.x}}' })
    expect(ids.steps[2]!.config).toMatchObject({ list: '{{s_ab12cd34.rows}}', inputs: { a: '{{s_ab12cd34.y}}' } })
    expect((ids.steps[3]!.config as { fields: Array<{ value: string }> }).fields[0]!.value).toBe('{{s_ab12cd34.z}}')
    expect(graphIdsToNames(ids)).toEqual(g)
  })
  it('{{Phần tử.…}} thành {{item.…}} và ngược lại, chỉ trong flow.each', () => {
    const g: Graph = {
      steps: [S('s_each0001', 'flow.each', 'Lặp', { ...each, inputs: { email: '{{Phần tử.Email}}' } }), S('s_cal00001', 'flow.call', 'Gọi', { workflowId: 'w', inputs: { email: '{{Phần tử.Email}}' } })],
      edges: [],
    }
    const ids = graphNamesToIds(g)
    expect((ids.steps[0]!.config as { inputs: unknown }).inputs).toEqual({ email: '{{item.Email}}' })
    expect((ids.steps[1]!.config as { inputs: unknown }).inputs).toEqual({ email: '{{Phần tử.Email}}' })
    const back = graphIdsToNames(ids)
    expect((back.steps[0]!.config as { inputs: unknown }).inputs).toEqual({ email: '{{Phần tử.Email}}' })
    expect(namesToIds(g, '{{Phần tử.a}}')).toBe('{{Phần tử.a}}')
    expect(namesToIds(g, '{{Phần tử.a}}', true)).toBe('{{item.a}}')
    expect(idsToNames(g, '{{item.a}}')).toBe('{{item.a}}')
    expect(idsToNames(g, '{{item.a}}', true)).toBe('{{Phần tử.a}}')
  })
  it('đồ có bước thật tên Phần tử: bước thật thắng', () => {
    const g: Graph = {
      steps: [S('s_real0001', 'bot.task', 'Phần tử', { botId: 'b', instruction: 'x' }), S('s_each0001', 'flow.each', 'Lặp', { ...each, inputs: { a: '{{Phần tử.x}}' } })],
      edges: [],
    }
    expect(namesToIds(g, '{{Phần tử.x}}', true)).toBe('{{s_real0001.x}}')
    expect((graphNamesToIds(g).steps[1]!.config as { inputs: unknown }).inputs).toEqual({ a: '{{s_real0001.x}}' })
  })
  it('mapTemplates giữ vị trí và id', () => {
    const s = S('s_each0001', 'flow.each', 'Lặp', each)
    expect(mapTemplates(s, (t) => t.toUpperCase()).id).toBe('s_each0001')
  })
})

describe('validateGraph: biến item, flow.return, tên dành riêng', () => {
  const base = (mid: Step[], extraEdges: Array<ReturnType<typeof E>> = []): Graph => ({
    steps: [S('s_trig0001', 'trigger.manual', 'T', {}), ...mid],
    edges: [E('s_trig0001', 'next', mid[0]!.id), ...extraEdges],
  })
  it('{{item.…}} chỉ trong inputs của flow.each, nơi khác VAR_MISPLACED', () => {
    const ok = base([S('s_each0001', 'flow.each', 'Lặp', { ...each, list: '{{run.id}}' })])
    expect(validateGraph(ok).filter((i) => i.code === 'VAR_MISPLACED')).toEqual([])
    const inList = base([S('s_each0001', 'flow.each', 'Lặp', { ...each, list: '{{item.rows}}' })])
    expect(codes(inList)).toContain('VAR_MISPLACED')
    const inCall = base([S('s_cal00001', 'flow.call', 'Gọi', { workflowId: 'w', inputs: { a: '{{item.Email}}' } })])
    expect(codes(inCall)).toContain('VAR_MISPLACED')
    const inSend = base([S('s_send0001', 'send.message', 'Gửi', { to: 'reply', text: '{{item.Email}}' })])
    expect(codes(inSend)).toContain('VAR_MISPLACED')
    const named = base([S('s_send0001', 'send.message', 'Gửi', { to: 'reply', text: '{{Phần tử.Email}}' })])
    expect(codes(graphNamesToIds(named))).toContain('VAR_MISPLACED')
  })
  it('flow.return ngoài workflow Được gọi là CHILD_INVALID; trong đó thì không', () => {
    const ret = S('s_ret00001', 'flow.return', 'Trả', {})
    const bad = base([ret])
    expect(validateGraph(bad).find((i) => i.code === 'CHILD_INVALID')).toMatchObject({ stepId: 's_ret00001' })
    const good: Graph = { steps: [S('s_trig0001', 'trigger.call', 'Được gọi', {}), ret], edges: [E('s_trig0001', 'next', 's_ret00001')] }
    expect(codes(good)).not.toContain('CHILD_INVALID')
    expect(codes(good)).toEqual([])
  })
  it('tên Phần tử và item bị báo ở validateGraph, nhưng StepZ vẫn đọc được đồ cũ', () => {
    for (const name of ['Phần tử', 'item', 'ITEM', ' phần tử ']) {
      expect(StepZ.safeParse(S('s_ab12cd34', 'trigger.webhook', name, {})).success).toBe(true)
      const g = base([S('s_send0001', 'send.message', name, { to: 'reply', text: 'x' }), S('s_each0001', 'flow.each', 'Lặp', { ...each, list: '{{run.id}}' })])
      expect(validateGraph(g).some((i) => i.stepId === 's_send0001' && /dành riêng/.test(i.message)), name).toBe(true)
    }
    for (const name of ['Lần chạy', 'run']) expect(StepZ.safeParse(S('s_ab12cd34', 'trigger.webhook', name, {})).success).toBe(false)
  })
  it('đồ NC24 hợp lệ: từng tệp mẫu parse y nguyên, đổi tên hai chiều không đổi, validate sạch', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const { graph } = fromFile(t.file)
      const names = graphIdsToNames(graph)
      expect(graphNamesToIds(names), t.id).toEqual(graph)
      expect(validateGraph(graph).filter((i) => i.code !== 'MISSING_CONFIG'), t.id).toEqual([])
      for (const s of t.file.graph.steps) expect(StepZ.safeParse(s).success, `${t.id}/${s.name}`).toBe(true)
    }
  })
})

describe('tệp: workflowId thành chỗ trống loại workflow, parallelId đi theo mã mới', () => {
  const names: FileNames = { workflow: { w_src_111: 'Soạn thư' } }
  const g: Graph = {
    steps: [
      S('s_trig0001', 'trigger.manual', 'T', {}),
      S('s_par00001', 'flow.parallel', 'Song song', par),
      S('s_cal00001', 'flow.call', 'Gọi', { workflowId: 'w_src_111', inputs: { a: 'x' } }),
      S('s_each0001', 'flow.each', 'Lặp', { ...each, workflowId: 'w_src_111' }),
      S('s_join0001', 'flow.join', 'Gộp', { parallelId: 's_par00001' }),
    ],
    edges: [E('s_trig0001', 'next', 's_par00001'), E('s_par00001', 'a', 's_cal00001'), E('s_par00001', 'b', 's_each0001'), E('s_cal00001', 'done', 's_join0001'), E('s_each0001', 'done', 's_join0001')],
  }
  it('refIds liệt kê workflow', () => {
    expect(refIds(g).workflow).toEqual(['w_src_111'])
  })
  it('toFile bỏ mã workflow, ghi needs loại workflow kèm tên', () => {
    const f = toFile(g, names, { name: 'X', description: '' })
    expect(JSON.stringify(f)).not.toContain('w_src_111')
    const need = f.needs.filter((n) => n.kind === 'workflow')
    expect(need.map((n) => [n.stepId, n.path, n.name]).sort()).toEqual([['s_cal00001', '/workflowId', 'Soạn thư'], ['s_each0001', '/workflowId', 'Soạn thư']])
    expect((f.graph.steps[2]!.config as { workflowId: string }).workflowId).toBe('')
  })
  it('fromFile tạo lại mã bước, parallelId theo mã mới, chỗ trống workflow giữ', () => {
    const f = toFile(g, names, { name: 'X', description: '' })
    const r = fromFile(f)
    const par2 = r.graph.steps.find((s) => s.kind === 'flow.parallel')!
    const join2 = r.graph.steps.find((s) => s.kind === 'flow.join')!
    expect(par2.id).not.toBe('s_par00001')
    expect((join2.config as { parallelId: string }).parallelId).toBe(par2.id)
    expect(r.needs.filter((n) => n.kind === 'workflow')).toHaveLength(2)
    expect(r.graph.steps.filter((s) => s.kind === 'flow.call' || s.kind === 'flow.each').every((s) => (s.config as { workflowId: string }).workflowId === '')).toBe(true)
  })
  it('fromFile không tin workflowId cố định trong tệp', () => {
    const f = toFile(g, names, { name: 'X', description: '' })
    const forged = JSON.parse(JSON.stringify(f)) as typeof f
    ;(forged.graph.steps[2]!.config as { workflowId: string }).workflowId = 'w_cua_nguoi_khac'
    const r = fromFile(forged)
    expect((r.graph.steps.find((s) => s.kind === 'flow.call')!.config as { workflowId: string }).workflowId).toBe('')
  })
  it('{{item.…}} trong tệp sống sót qua xuất và nhập (không bị xem là tên bước)', () => {
    const f = toFile(g, names, { name: 'X', description: '' })
    const r = fromFile(f)
    expect((r.graph.steps.find((s) => s.kind === 'flow.each')!.config as { inputs: Record<string, string> }).inputs.email).toBe('{{item.Email}}')
  })
})

describe('diff và layout với loại bước mới', () => {
  it('diffGraphs thấy đổi inputs và nhánh', () => {
    const a: Graph = { steps: [S('s_each0001', 'flow.each', 'Lặp', each), S('s_par00001', 'flow.parallel', 'P', par)], edges: [] }
    const b: Graph = { steps: [S('s_each0001', 'flow.each', 'Lặp', { ...each, inputs: { email: 'x' } }), S('s_par00001', 'flow.parallel', 'P', { branches: [...par.branches, { key: 'c', name: 'C' }] })], edges: [E('s_each0001', 'done', 's_par00001')] }
    expect(diffGraphs(a, b)).toEqual({ added: [], removed: [], changed: ['s_each0001', 's_par00001'], edges: 1 })
  })
  it('autoLayout xếp được đồ hợp lệ có song song và gộp', () => {
    const g: Graph = {
      steps: [S('s_trig0001', 'trigger.manual', 'T', {}), S('s_par00001', 'flow.parallel', 'P', par), S('s_aaaaaaaa', 'send.message', 'A', { to: 'reply', text: 'a' }),
        S('s_bbbbbbbb', 'send.message', 'B', { to: 'reply', text: 'b' }), S('s_join0001', 'flow.join', 'J', { parallelId: 's_par00001' })],
      edges: [E('s_trig0001', 'next', 's_par00001'), E('s_par00001', 'a', 's_aaaaaaaa'), E('s_par00001', 'b', 's_bbbbbbbb'), E('s_aaaaaaaa', 'done', 's_join0001'), E('s_bbbbbbbb', 'done', 's_join0001')],
    }
    expect(validateGraph(g)).toEqual([])
    const pos = autoLayout(g)
    expect(Object.keys(pos).sort()).toEqual(g.steps.map((s) => s.id).sort())
    expect(pos.s_aaaaaaaa!.y).toBeGreaterThan(pos.s_par00001!.y)
    expect(pos.s_join0001!.y).toBeGreaterThan(pos.s_aaaaaaaa!.y)
  })
})

describe('vòng sửa 1', () => {
  const issue = (kind: string, config: unknown) => configIssue(S('s_ab12cd34', kind, 'B', config))
  it('I1: có bước thật tên Phần tử thì idsToNames giữ {{item.…}}, khứ hồi không đổi nghĩa', () => {
    const g: Graph = {
      steps: [S('s_real0001', 'bot.task', 'Phần tử', { botId: 'b', instruction: 'x' }), S('s_each0001', 'flow.each', 'Lặp', { ...each, inputs: { a: '{{item.Email}}', b: '{{s_real0001.x}}' } })],
      edges: [],
    }
    expect(idsToNames(g, '{{item.Email}}', true)).toBe('{{item.Email}}')
    expect(idsToNames(g, '{{s_real0001.x}}', true)).toBe('{{Phần tử.x}}')
    const names = graphIdsToNames(g)
    expect((names.steps[1]!.config as { inputs: unknown }).inputs).toEqual({ a: '{{item.Email}}', b: '{{Phần tử.x}}' })
    expect(graphNamesToIds(names)).toEqual(g)
    // tên có khoảng trắng và dạng NFD cũng tính là trùng
    const g2: Graph = { ...g, steps: [{ ...g.steps[0]!, name: ' Phần tử '.normalize('NFD') }, g.steps[1]!] }
    expect(idsToNames(g2, '{{item.Email}}', true)).toBe('{{item.Email}}')
  })
  it('I3: DUPLICATE_NAME cho Phần tử/item chỉ khi đồ có flow.each', () => {
    const named = (name: string, withEach: boolean): Graph => ({
      steps: [S('s_trig0001', 'trigger.manual', 'T', {}), S('s_send0001', 'send.message', name, { to: 'reply', text: 'x' }), ...(withEach ? [S('s_each0001', 'flow.each', 'Lặp', { ...each, list: '{{run.id}}' })] : [])],
      edges: [E('s_trig0001', 'next', 's_send0001'), ...(withEach ? [E('s_send0001', 'done', 's_each0001')] : [])],
    })
    expect(validateGraph(named('Phần tử', false))).toEqual([])
    expect(validateGraph(named('item', false))).toEqual([])
    expect(validateGraph(named('Phần tử', true)).some((i) => i.code === 'DUPLICATE_NAME' && /dành riêng/.test(i.message))).toBe(true)
    expect(validateGraph(named('item', true)).some((i) => i.code === 'DUPLICATE_NAME')).toBe(true)
  })
  it('minor a: too_big và mã nhánh sai định dạng có câu riêng', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ key: `n${i}`, name: 'N' }))
    expect(issue('flow.parallel', { branches: six })).toMatch(/tối đa 5 nhánh/)
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: 'A' }, { key: 'B!', name: 'B' }] })).toMatch(/mã nhánh/)
    expect(issue('flow.parallel', { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'x'.repeat(41) }] })).toMatch(/tên nhánh.*40/)
    expect(issue('flow.each', { ...each, list: 'x'.repeat(501) })).toMatch(/danh sách.*500/)
    expect(issue('flow.each', { ...each, parallel: 6 })).toMatch(/cùng lúc/)
    expect(issue('flow.each', { ...each, maxItems: 101 })).toMatch(/phần tử.*100/)
    expect(issue('flow.each', { ...each, inputs: { 'Sai Mã': 'x' } })).toMatch(/mã trường/)
  })
  it('minor d: flow.return tên trường toàn dấu cách là thiếu', () => {
    expect(issue('flow.return', { fields: [{ key: 'a', name: '   ', value: '1' }] })).toMatch(/thiếu tên trường/)
    expect(issue('flow.return', { fields: [{ key: 'a', name: 'A', value: '' }] })).toBeNull()
  })
  it('minor e: nhập tệp với inputs, branches, fields sai kiểu và parallelId lạ không làm nổ', () => {
    const f = toFile({
      steps: [S('s_trig0001', 'trigger.call', 'T', { fields: [] }), S('s_par00001', 'flow.parallel', 'P', par), S('s_join0001', 'flow.join', 'J', { parallelId: 's_par00001' }),
        S('s_cal00001', 'flow.call', 'G', { workflowId: '', inputs: {} }), S('s_ret00001', 'flow.return', 'R', { fields: [] })],
      edges: [],
    }, {}, { name: 'X', description: '' })
    const bad = JSON.parse(JSON.stringify(f)) as typeof f
    ;(bad.graph.steps[0]!.config as Record<string, unknown>).fields = 'x'
    ;(bad.graph.steps[1]!.config as Record<string, unknown>).branches = 'x'
    ;(bad.graph.steps[2]!.config as Record<string, unknown>).parallelId = 's_khonglac'
    ;(bad.graph.steps[3]!.config as Record<string, unknown>).inputs = 'x'
    ;(bad.graph.steps[4]!.config as Record<string, unknown>).fields = { a: 1 }
    let r!: ReturnType<typeof fromFile>
    expect(() => { r = fromFile(bad) }).not.toThrow()
    expect((r.graph.steps[2]!.config as { parallelId: string }).parallelId).toBe('')
    const odd = JSON.parse(JSON.stringify(f)) as typeof f
    ;(odd.graph.steps[2]!.config as Record<string, unknown>).parallelId = 7
    expect(() => fromFile(odd)).not.toThrow()
    for (const s of r.graph.steps) expect(() => validateGraph({ steps: [s], edges: [] })).not.toThrow()
  })
})

describe('vòng sửa 1, I2: mã cột trong {{item.values.<mã>}} và cột của thẻ duyệt lô', () => {
  const ID = { table: 'tbl_goc_1', colA: 'c_ten_khach', colB: 'c_date', gone: 'c_da_xoa' }
  const names: FileNames = { table: { [ID.table]: 'Khách' }, column: { [ID.colA]: 'Tên khách', [ID.colB]: 'Ngày gọi' } }
  const cols = () => [{ id: ID.colA, name: 'Tên khách' }, { id: ID.colB, name: 'Ngày gọi' }]
  const graph = (src: 'read' | 'bot'): Graph => ({
    steps: [
      S('s_trig0001', 'trigger.manual', 'T', {}),
      src === 'read' ? S('s_read0001', 'table.read', 'Tìm khách', { tableId: ID.table, match: 'all', filters: [], sort: [], limit: 20, columns: [] }) : S('s_read0001', 'bot.task', 'Tìm khách', { botId: '', instruction: 'x', fields: [], timeoutMin: 60 }),
      S('s_appr0001', 'wait.approval', 'Duyệt', { approvers: ['u'], proposal: 'p', list: '{{s_read0001.rows}}', columns: [{ label: 'Tên', path: `values.${ID.colA}` }, { label: 'Đã xoá', path: `values.${ID.gone}` }, { label: 'Mã', path: 'id' }] }),
      S('s_each0001', 'flow.each', 'Lặp', { list: '{{s_read0001.rows}}', workflowId: '', inputs: { ten: `{{item.values.${ID.colA}}}`, id: '{{item.id}}', cu: `{{item.values.${ID.gone}}}` } }),
    ],
    edges: [],
  })
  const inputs = (g: Graph) => (g.steps[3]!.config as { inputs: Record<string, string> }).inputs
  const columns = (g: Graph) => (g.steps[2]!.config as { columns: Array<{ path: string }> }).columns.map((c) => c.path)
  it('toFile đổi mã cột sang tên (cột không còn thành Cột không còn), không lọt mã ra tệp', () => {
    const f = toFile(graph('read'), names, { name: 'X', description: '' })
    const json = JSON.stringify(f)
    expect(json).not.toContain(ID.colA)
    expect(json).not.toContain(ID.gone)
    expect(inputs(f.graph as Graph)).toEqual({ ten: '{{item.values.Tên khách}}', id: '{{item.id}}', cu: '{{item.values.Cột không còn}}' })
    expect(columns(f.graph as Graph)).toEqual(['values.Tên khách', 'values.Cột không còn', 'id'])
  })
  it('nhập tệp rồi nối bảng thì nối lại mã cột; vòng đọc của bot (columnNamesFor) đi về như cũ', () => {
    const f = toFile(graph('read'), names, { name: 'X', description: '' })
    const { graph: g0, needs } = fromFile(f)
    const picks = needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
    const out = applyPicks(g0, picks, cols).graph
    expect(inputs(out).ten).toBe(`{{item.values.${ID.colA}}}`)
    expect(columns(out)[0]).toBe(`values.${ID.colA}`)
    const read = columnNamesFor(out, cols)
    expect(inputs(read).ten).toBe('{{item.values.Tên khách}}')
    expect(columns(read)[0]).toBe('values.Tên khách')
    expect(applyPicks(read, [], cols).graph).toEqual(out)
  })
  it('nguồn không phải table.read thì giữ nguyên', () => {
    const f = toFile(graph('bot'), names, { name: 'X', description: '' })
    expect(inputs(f.graph as Graph).ten).toBe(`{{item.values.${ID.colA}}}`)
    expect(columns(f.graph as Graph)[0]).toBe(`values.${ID.colA}`)
  })
})

describe('vòng sửa 2', () => {
  const ID = { table: 'tbl_goc_1', colA: 'c_ten_khach' }
  const names: FileNames = { table: { [ID.table]: 'Khách' }, column: { [ID.colA]: 'Tên khách' } }
  const cols = () => [{ id: ID.colA, name: 'Tên khách' }]
  const chain = (listOfEach: string): Graph => ({
    steps: [
      S('s_trig0001', 'trigger.manual', 'T', {}),
      S('s_read0001', 'table.read', 'Tìm khách', { tableId: ID.table, match: 'all', filters: [], sort: [], limit: 20, columns: [] }),
      S('s_appr0001', 'wait.approval', 'Duyệt lô', { approvers: ['u'], proposal: 'p', list: '{{s_read0001.rows}}', columns: [{ label: 'Tên', path: `values.${ID.colA}` }] }),
      S('s_appr0002', 'wait.approval', 'Duyệt lại', { approvers: ['u'], proposal: 'p', list: '{{s_appr0001.items}}', columns: [{ label: 'Tên', path: `values.${ID.colA}` }] }),
      S('s_each0001', 'flow.each', 'Lặp', { list: listOfEach, workflowId: '', inputs: { ten: `{{item.values.${ID.colA}}}` } }),
    ],
    edges: [],
  })
  const eachInputs = (g: Graph) => (g.steps[4]!.config as { inputs: Record<string, string> }).inputs.ten
  const colsOf = (g: Graph, i: number) => (g.steps[i]!.config as { columns: Array<{ path: string }> }).columns[0]!.path
  it('Tìm dòng, Duyệt lô (một hoặc hai lần), Lặp list={{Duyệt.items}}: mã cột đi theo nguồn ở cả ba chiều', () => {
    for (const list of ['{{s_appr0001.items}}', '{{s_appr0002.items}}']) {
      const f = toFile(chain(list), names, { name: 'X', description: '' })
      expect(JSON.stringify(f), list).not.toContain(ID.colA)
      expect(eachInputs(f.graph as Graph)).toBe('{{item.values.Tên khách}}')
      expect(colsOf(f.graph as Graph, 3)).toBe('values.Tên khách')
      const { graph: g0, needs } = fromFile(f)
      const picks = needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
      const out = applyPicks(g0, picks, cols).graph
      expect(eachInputs(out)).toBe(`{{item.values.${ID.colA}}}`)
      expect(colsOf(out, 3)).toBe(`values.${ID.colA}`)
      const read = columnNamesFor(out, cols)
      expect(eachInputs(read)).toBe('{{item.values.Tên khách}}')
      expect(colsOf(read, 3)).toBe('values.Tên khách')
      expect(applyPicks(read, [], cols).graph).toEqual(out)
    }
  })
  it('vòng Duyệt trỏ nhau không treo, nguồn rỗng giữ nguyên', () => {
    const g = chain('{{s_appr0001.items}}')
    ;(g.steps[2]!.config as { list: string }).list = '{{s_appr0002.items}}'
    const f = toFile(g, names, { name: 'X', description: '' })
    expect(eachInputs(f.graph as Graph)).toContain(ID.colA)
  })
  it('flow.each ở dạng lưu: item luôn là biến phần tử, dù có bước tên item', () => {
    const g = chain('{{s_read0001.rows}}')
    g.steps.push(S('s_real0001', 'bot.task', 'item', { botId: '', instruction: 'x', fields: [], timeoutMin: 60 }))
    const f = toFile(g, names, { name: 'X', description: '' })
    expect(eachInputs(f.graph as Graph)).toBe('{{item.values.Tên khách}}')
  })
  it('configIssue: flow.return.fields không phải mảng, inputs không phải object', () => {
    const q = (kind: string, config: unknown) => configIssue(S('s_ab12cd34', kind, 'B', config))
    expect(q('flow.return', { fields: 'x' })).toMatch(/danh sách trường/)
    expect(q('flow.return', { fields: { a: 1 } })).toMatch(/danh sách trường/)
    expect(q('flow.call', { workflowId: 'w', inputs: 'x' })).toMatch(/truyền vào phải là/)
    expect(q('flow.each', { ...each, inputs: ['x'] })).toMatch(/truyền vào phải là/)
    expect(q('flow.call', { workflowId: 'w' })).toMatch(/truyền vào phải là/)
  })
})
