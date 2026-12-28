import { expect, test } from 'vitest'
import { STEP_KINDS, validateGraph, type Graph, type Step } from '@aris/contracts/workflows'
import { CATALOG } from '../src/workflows/catalog.ts'
import { missingConfig, portsFor, reduce, summaryOf, uniqueName, type EditorState } from '../src/workflows/graph-state.ts'

const step = (id: string, kind: Step['kind'], name: string, config: unknown, x = 0, y = 0): Step => ({ id, kind, name, config, pos: { x, y } })
const bot = (id: string, name = 'Bot Lan') => step(id, 'bot.task', name, { botId: 'b1', instruction: 'Làm đi', fields: [], timeoutMin: 60 })
const trig = step('s_trigger1', 'trigger.manual', 'Chạy tay', { fields: [] })
const init = (g: Graph): EditorState => ({ graph: g, past: [], future: [], selected: [] })
const base = (): EditorState => init({ steps: [trig, bot('s_botaaaa1')], edges: [{ from: 's_trigger1', port: 'next', to: 's_botaaaa1' }] })

test('add có from: nối luôn vào cổng và đặt bước mới dưới 140px', () => {
  const s0 = base()
  const s1 = reduce(s0, { t: 'add', kind: 'send.message', pos: { x: 500, y: 500 }, from: { stepId: 's_botaaaa1', port: 'done' } })
  const added = s1.graph.steps.find((x) => x.kind === 'send.message')!
  expect(added.pos).toEqual({ x: 0, y: 140 })
  expect(s1.graph.edges).toContainEqual({ from: 's_botaaaa1', port: 'done', to: added.id })
  expect(added.id).toMatch(/^s_[a-z0-9]{8}$/)
  expect(s1.selected).toEqual([added.id])
  expect(s1.past).toHaveLength(1)
})

test('add không from: đặt đúng vị trí, tên không trùng', () => {
  let s = base()
  s = reduce(s, { t: 'add', kind: 'bot.task', pos: { x: 10, y: 20 } })
  s = reduce(s, { t: 'add', kind: 'bot.task', pos: { x: 10, y: 20 } })
  const names = s.graph.steps.filter((x) => x.kind === 'bot.task').map((x) => x.name)
  expect(names).toEqual(['Bot Lan', CATALOG['bot.task'].name, `${CATALOG['bot.task'].name} 2`])
  expect(s.graph.steps.at(-1)!.pos).toEqual({ x: 10, y: 20 })
})

test('add bước kích hoạt thứ hai bị bỏ', () => {
  const s0 = base()
  expect(reduce(s0, { t: 'add', kind: 'trigger.webhook', pos: { x: 0, y: 0 } })).toBe(s0)
})

test('connect vào cổng đã nối thì thay cạnh cũ', () => {
  let s = base()
  s = reduce(s, { t: 'add', kind: 'send.message', pos: { x: 0, y: 300 } })
  const m = s.graph.steps.at(-1)!
  s = reduce(s, { t: 'connect', from: 's_trigger1', port: 'next', to: m.id })
  expect(s.graph.edges).toEqual([{ from: 's_trigger1', port: 'next', to: m.id }])
})

test('connect: không nối vào kích hoạt, không tạo vòng, không nối cổng lạ hay chính nó', () => {
  const s0 = base()
  expect(reduce(s0, { t: 'connect', from: 's_botaaaa1', port: 'done', to: 's_trigger1' })).toBe(s0)
  expect(reduce(s0, { t: 'connect', from: 's_botaaaa1', port: 'done', to: 's_botaaaa1' })).toBe(s0)
  expect(reduce(s0, { t: 'connect', from: 's_botaaaa1', port: 'khong_co', to: 's_trigger1' })).toBe(s0)
  let s = reduce(s0, { t: 'add', kind: 'send.message', pos: { x: 0, y: 300 }, from: { stepId: 's_botaaaa1', port: 'done' } })
  const m = s.graph.steps.at(-1)!
  const looped = reduce(s, { t: 'connect', from: m.id, port: 'done', to: 's_botaaaa1' })
  expect(looped).toBe(s)
  s = reduce(s, { t: 'connect', from: 's_botaaaa1', port: 'error', to: m.id })
  expect(s.graph.edges).toHaveLength(3)
  expect(validateGraph(s.graph).filter((i) => i.code === 'HAS_CYCLE')).toEqual([])
})

test('disconnect, remove: bước kích hoạt không xoá được, xoá bước kéo theo cạnh', () => {
  let s = base()
  expect(reduce(s, { t: 'remove', ids: ['s_trigger1'] })).toBe(s)
  s = reduce(s, { t: 'disconnect', from: 's_trigger1', port: 'next' })
  expect(s.graph.edges).toEqual([])
  s = base()
  s = reduce(s, { t: 'select', ids: ['s_botaaaa1'] })
  s = reduce(s, { t: 'remove', ids: ['s_trigger1', 's_botaaaa1'] })
  expect(s.graph.steps.map((x) => x.id)).toEqual(['s_trigger1'])
  expect(s.graph.edges).toEqual([])
  expect(s.selected).toEqual([])
})

test('move dời đúng các bước', () => {
  const s = reduce(base(), { t: 'move', ids: ['s_botaaaa1'], dx: 30, dy: -5 })
  expect(s.graph.steps.find((x) => x.id === 's_botaaaa1')!.pos).toEqual({ x: 30, y: -5 })
  expect(s.graph.steps.find((x) => x.id === 's_trigger1')!.pos).toEqual({ x: 0, y: 0 })
})

test('undo, redo; thay đổi mới xoá nhánh làm lại; select không vào lịch sử', () => {
  const s0 = base()
  const s1 = reduce(s0, { t: 'move', ids: ['s_botaaaa1'], dx: 10, dy: 0 })
  const s2 = reduce(s1, { t: 'select', ids: ['s_botaaaa1'] })
  expect(s2.past).toHaveLength(1)
  expect(s2.graph).toBe(s1.graph)
  const u = reduce(s2, { t: 'undo' })
  expect(u.graph).toBe(s0.graph)
  expect(u.future).toHaveLength(1)
  const r = reduce(u, { t: 'redo' })
  expect(r.graph).toBe(s1.graph)
  const u2 = reduce(r, { t: 'undo' })
  const s3 = reduce(u2, { t: 'move', ids: ['s_botaaaa1'], dx: 1, dy: 1 })
  expect(s3.future).toEqual([])
  expect(reduce(s0, { t: 'undo' })).toBe(s0)
  expect(reduce(s0, { t: 'redo' })).toBe(s0)
})

test('lịch sử tối đa 50 bước', () => {
  let s = base()
  for (let i = 0; i < 60; i++) s = reduce(s, { t: 'move', ids: ['s_botaaaa1'], dx: 1, dy: 0 })
  expect(s.past).toHaveLength(50)
})

test('rename: đổi tên và cập nhật biến trỏ tới tên cũ; tên trùng hay không hợp lệ bị bỏ', () => {
  const user = step('s_botaaaa2', 'send.message' as never, 'Gửi', { to: 'reply', text: 'Kết quả: {{Bot Lan.text}}' })
  const s0 = init({ steps: [trig, bot('s_botaaaa1'), user], edges: [] })
  const s1 = reduce(s0, { t: 'rename', id: 's_botaaaa1', name: 'Bot Hoa' })
  expect(s1.graph.steps[1]!.name).toBe('Bot Hoa')
  expect((s1.graph.steps[2]!.config as { text: string }).text).toBe('Kết quả: {{Bot Hoa.text}}')
  expect(reduce(s0, { t: 'rename', id: 's_botaaaa1', name: 'gửi' })).toBe(s0)
  expect(reduce(s0, { t: 'rename', id: 's_botaaaa1', name: 'a.b' })).toBe(s0)
  expect(reduce(s0, { t: 'rename', id: 's_botaaaa1', name: '  ' })).toBe(s0)
})

test('config thay config bước', () => {
  const s = reduce(base(), { t: 'config', id: 's_botaaaa1', config: { botId: 'b2', instruction: 'x', fields: [], timeoutMin: 5 } })
  expect((s.graph.steps[1]!.config as { botId: string }).botId).toBe('b2')
})

test('paste: id mới, đổi tên trùng, giữ cạnh nội bộ, bỏ kích hoạt và cạnh ra ngoài', () => {
  const a = bot('s_copya001', 'Bot Lan')
  const b = step('s_copyb001', 'send.message', 'Gửi', { to: 'reply', text: '{{Bot Lan.text}}' }, 0, 140)
  const s0 = init({ steps: [trig, a, b], edges: [{ from: 's_trigger1', port: 'next', to: 's_copya001' }, { from: 's_copya001', port: 'done', to: 's_copyb001' }] })
  const s1 = reduce(s0, {
    t: 'paste', at: { x: 400, y: 400 },
    steps: [trig, a, b],
    edges: s0.graph.edges,
  })
  expect(s1.graph.steps).toHaveLength(5)
  const [na, nb] = s1.graph.steps.slice(3)
  expect(na!.id).not.toBe('s_copya001')
  expect(na!.name).toBe('Bot Lan 2')
  expect(nb!.name).toBe('Gửi 2')
  expect(na!.pos).toEqual({ x: 400, y: 400 })
  expect(nb!.pos).toEqual({ x: 400, y: 540 })
  expect(s1.graph.edges).toHaveLength(3)
  expect(s1.graph.edges).toContainEqual({ from: na!.id, port: 'done', to: nb!.id })
  expect((nb!.config as { text: string }).text).toBe('{{Bot Lan 2.text}}')
  expect(s1.selected).toEqual([na!.id, nb!.id])
})

test('paste quá 60 bước bị bỏ', () => {
  const steps = [trig, ...Array.from({ length: 59 }, (_, i) => bot(`s_aaaaaa${String(i).padStart(2, '0')}`, `B${i}`))]
  const s0 = init({ steps, edges: [] })
  expect(reduce(s0, { t: 'paste', at: { x: 0, y: 0 }, steps: [bot('s_zzzzzzz1', 'Z')], edges: [] }).graph.steps).toHaveLength(60)
  const s1 = reduce(s0, { t: 'paste', at: { x: 0, y: 0 }, steps: [bot('s_zzzzzzz1', 'Z')], edges: [] })
  expect(reduce(s1, { t: 'paste', at: { x: 0, y: 0 }, steps: [bot('s_zzzzzzz2', 'Y')], edges: [] })).toBe(s1)
})

test('uniqueName', () => {
  const g: Graph = { steps: [bot('s_aaaaaaa1', 'Chờ duyệt'), bot('s_aaaaaaa2', 'chờ duyệt 2')], edges: [] }
  expect(uniqueName(g, 'Xong')).toBe('Xong')
  expect(uniqueName(g, 'Chờ duyệt')).toBe('Chờ duyệt 3')
})

test('replaceTrigger giữ cạnh ra và vị trí, đổi kiểu', () => {
  const s1 = reduce(base(), { t: 'replaceTrigger', kind: 'trigger.webhook' })
  const t = s1.graph.steps.find((x) => x.kind === 'trigger.webhook')!
  expect(t.id).toBe('s_trigger1')
  expect(t.name).toBe(CATALOG['trigger.webhook'].name)
  expect(s1.graph.steps.filter((x) => x.kind.startsWith('trigger.'))).toHaveLength(1)
  expect(s1.graph.edges).toEqual([{ from: 's_trigger1', port: 'next', to: 's_botaaaa1' }])
  const same = base()
  expect(reduce(same, { t: 'replaceTrigger', kind: 'trigger.manual' })).toBe(same)
  expect(reduce(same, { t: 'replaceTrigger', kind: 'bot.task' })).toBe(same)
})

test('layout đặt vị trí', () => {
  const s1 = reduce(base(), { t: 'layout', pos: { s_botaaaa1: { x: 9, y: 9 } } })
  expect(s1.graph.steps[1]!.pos).toEqual({ x: 9, y: 9 })
})

test('load từ máy chủ xoá lịch sử; chỉ keepHistory (Khôi phục bản của tôi) mới hoàn tác được', () => {
  const moved = reduce(base(), { t: 'move', ids: ['s_botaaaa1'], dx: 5, dy: 5 })
  const loaded = reduce(moved, { t: 'load', graph: { steps: [trig], edges: [] } })
  expect(loaded.graph.steps).toHaveLength(1)
  expect(loaded.past).toEqual([])
  expect(loaded.future).toEqual([])
  const kept = reduce(moved, { t: 'load', graph: { steps: [trig], edges: [] }, keepHistory: true })
  expect(reduce(kept, { t: 'undo' }).graph).toBe(moved.graph)
})

test('replaceTrigger đổi tên qua dạng mã nên biến trỏ tới kích hoạt đi theo tên mới', () => {
  const user = step('s_botaaaa1', 'bot.task', 'Bot Lan', { botId: 'b1', instruction: 'Chào {{Chạy tay.ten}}', fields: [], timeoutMin: 60 })
  const s1 = reduce(init({ steps: [trig, user], edges: [] }), { t: 'replaceTrigger', kind: 'trigger.webhook' })
  expect((s1.graph.steps[1]!.config as { instruction: string }).instruction).toBe(`Chào {{${CATALOG['trigger.webhook'].name}.ten}}`)
})

test('portsFor: cổng dự phòng khi config chưa đủ, đọc nhãn thô', () => {
  const keys = (s: Step) => portsFor(s).map((p) => p.key)
  expect(keys(step('s_aaaaaaa1', 'bot.task', 'B', { botId: '' }))).toEqual(['done', 'error'])
  expect(keys(step('s_aaaaaaa1', 'logic.if', 'I', {}))).toEqual(['true', 'false'])
  expect(keys(step('s_aaaaaaa1', 'logic.switch', 'S', { cases: [{ key: 'a' }, { key: 'b', equals: 'x' }, { nope: 1 }] }))).toEqual(['a', 'b', 'other'])
  expect(portsFor(step('s_aaaaaaa1', 'ai.classify', 'C', { labels: [{ key: 'ok', name: 'Tốt' }, { key: 'xau' }] })).map((p) => p.label)).toEqual(['Tốt', 'xau', 'Khác', 'Không chắc'])
  expect(keys(step('s_aaaaaaa1', 'wait.approval', 'A', {}))).toEqual(['approve', 'reject'])
  expect(keys(step('s_aaaaaaa1', 'wait.link', 'L', {}))).toEqual(['clicked', 'expired'])
  expect(keys(step('s_aaaaaaa1', 'wait.email', 'E', {}))).toEqual(['replied', 'expired'])
  expect(keys(step('s_aaaaaaa1', 'wait.delay', 'D', {}))).toEqual(['next'])
  expect(keys(trig)).toEqual(['next'])
})

test('connect dùng cổng dự phòng; config dọn cạnh của cổng đã bị xoá khi bộ cổng xác định', () => {
  const cls = (labels: string[]) => ({ text: 'x', labels: labels.map((k) => ({ key: k, name: k, description: '' })), minConfidence: 0.7 })
  const c = step('s_cccccccc1', 'ai.classify', 'Phân loại', cls(['a', 'b', 'c']))
  const t1 = bot('s_tttttttt1', 'T1')
  const s0 = init({ steps: [trig, c, t1], edges: [{ from: 's_trigger1', port: 'next', to: 's_cccccccc1' }, { from: 's_cccccccc1', port: 'c', to: 's_tttttttt1' }] })
  const pruned = reduce(s0, { t: 'config', id: 's_cccccccc1', config: cls(['a', 'b']) })
  expect(pruned.graph.edges).toEqual([{ from: 's_trigger1', port: 'next', to: 's_cccccccc1' }])
  const half = reduce(s0, { t: 'config', id: 's_cccccccc1', config: { labels: [{ key: 'a' }] } })
  expect(half.graph.edges).toHaveLength(2)
  const incomplete = step('s_dddddddd1', 'bot.task', 'Chưa xong', { botId: '' })
  const s1 = init({ steps: [trig, incomplete, t1], edges: [] })
  expect(reduce(s1, { t: 'connect', from: 's_dddddddd1', port: 'done', to: 's_tttttttt1' }).graph.edges).toHaveLength(1)
})

test('uniqueName không vượt 60 ký tự', () => {
  const long = 'x'.repeat(60)
  const g: Graph = { steps: [bot('s_aaaaaaa1', long)], edges: [] }
  const n = uniqueName(g, long)
  expect(n.length).toBeLessThanOrEqual(60)
  expect(n.endsWith(' 2')).toBe(true)
  expect(n).not.toBe(long)
})

test('missingConfig và summaryOf', () => {
  expect(missingConfig(step('s_aaaaaaa1', 'bot.task', 'B', { botId: '', instruction: '', fields: [], timeoutMin: 60 }))).toBe(true)
  expect(missingConfig(bot('s_aaaaaaa1'))).toBe(false)
  expect(missingConfig(step('s_aaaaaaa1', 'trigger.table_row', 'T', { tableId: '', filters: [] }))).toBe(true)
  const ctx = { bots: new Map([['b1', 'Bot Lan']]), tables: new Map([['t1', 'Đơn hàng']]) }
  const withFields = step('s_aaaaaaa1', 'bot.task', 'B', { botId: 'b1', instruction: 'x', fields: [{ key: 'a', name: 'A', type: 'text', required: true, description: '' }, { key: 'b', name: 'B', type: 'text', required: true, description: '' }, { key: 'c', name: 'C', type: 'text', required: true, description: '' }], timeoutMin: 60 })
  expect(summaryOf(withFields, ctx)).toBe('Bot Lan · 3 trường kết quả')
  expect(summaryOf(step('s_aaaaaaa2', 'wait.delay', 'W', { mode: 'for', minutes: 2880 }), ctx)).toBe('Chờ 2 ngày')
  expect(summaryOf(step('s_aaaaaaa2', 'wait.delay', 'W', { mode: 'for', minutes: 90 }), ctx)).toBe('Chờ 90 phút')
  expect(summaryOf(step('s_aaaaaaa3', 'table.write', 'T', { tableId: 't1', mode: 'add', values: {} }), ctx)).toBe('Thêm dòng · Đơn hàng')
  expect(summaryOf(step('s_aaaaaaa4', 'bot.task', 'B', { botId: '' }), ctx)).toBe('Chưa cấu hình')
  expect(summaryOf(trig, ctx)).toBe('Chạy tay')
})

test('catalog đủ mọi loại bước, nhóm hợp lệ, config mặc định của kích hoạt đủ cấu hình', () => {
  for (const k of Object.keys(CATALOG) as Step['kind'][]) {
    expect(CATALOG[k].name.length).toBeGreaterThan(0)
    expect(CATALOG[k].desc.length).toBeGreaterThan(0)
  }
  expect(Object.keys(CATALOG).sort()).toEqual([...STEP_KINDS].sort()) // danh mục phủ đúng mọi loại bước, không ghim số
  for (const k of ['trigger.manual', 'trigger.webhook', 'trigger.schedule', 'wait.delay', 'wait.link'] as const) {
    expect(missingConfig(step('s_aaaaaaa1', k, 'X', CATALOG[k].config()))).toBe(false)
  }
})

test('autoLayout: con nằm dưới cha, hai con cùng cha không chồng nhau, mọi bước đều có vị trí', async () => {
  const { autoLayout } = await import('../src/workflows/layout.ts')
  const sw = step('s_swwwwww1', 'logic.if', 'Nếu', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'b' }] })
  const a = bot('s_aaaaaaa1', 'A')
  const b = bot('s_bbbbbbb1', 'B')
  const g: Graph = { steps: [trig, sw, a, b], edges: [{ from: 's_trigger1', port: 'next', to: 's_swwwwww1' }, { from: 's_swwwwww1', port: 'true', to: 's_aaaaaaa1' }, { from: 's_swwwwww1', port: 'false', to: 's_bbbbbbb1' }] }
  const p = autoLayout(g)
  expect(Object.keys(p)).toHaveLength(4)
  expect(p.s_swwwwww1!.y).toBeGreaterThan(p.s_trigger1!.y)
  expect(p.s_aaaaaaa1!.y).toBeGreaterThan(p.s_swwwwww1!.y)
  expect(Math.abs(p.s_aaaaaaa1!.x - p.s_bbbbbbb1!.x)).toBeGreaterThanOrEqual(220)
  expect(autoLayout({ steps: [], edges: [] })).toEqual({})
})

test('NC24: ba loại bước mới có cổng dự phòng, mục catalog và dòng tóm tắt', () => {
  const keys = (s: Step) => portsFor(s).map((p) => p.key)
  expect(keys(step('s_aaaaaaa1', 'table.read', 'Đọc', {}))).toEqual(['found', 'not_found', 'error'])
  expect(keys(step('s_aaaaaaa2', 'data.transform', 'Tính', {}))).toEqual(['done', 'error'])
  expect(keys(step('s_aaaaaaa3', 'connector.call', 'Gọi', {}))).toEqual(['done', 'error'])
  for (const k of ['table.read', 'data.transform', 'connector.call'] as const) {
    expect(CATALOG[k].name).toBeTruthy()
    expect(summaryOf(step('s_aaaaaaa4', k, 'X', CATALOG[k].config()), { bots: new Map(), tables: new Map() } as never)).toBeTruthy()
  }
  expect(CATALOG['send.message'].group).toBe('connect')
})
