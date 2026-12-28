import { describe, expect, it } from 'vitest'
import { allowPorts, batchCardOf, childGated, grantPlan, GRANT_BLOCKED, expiryPort, configIssue, normChoices, validateGraph, alwaysBefore, triggerOf, nextStep, varsIn, namesToIds, GraphZ, StepZ, AlertZ, WorkflowDetailZ, RunDetailZ, type Graph, type Step, type Edge } from '../src/workflows.ts'

const cfg: Record<string, unknown> = {
  'trigger.manual': {},
  'bot.task': { botId: 'b1', instruction: 'làm' },
  'logic.if': { conditions: [{ left: 'a', op: 'eq', right: 'b' }] },
  'send.message': { to: 'reply', text: 'xin chào' },
  'wait.approval': { approvers: ['u1'], proposal: 'duyệt không' },
}
const st = (n: string, kind: string, name = n, config?: unknown): Step =>
  ({ id: `s_${n.padEnd(8, '0')}`, kind: kind as Step['kind'], name, config: config ?? cfg[kind] ?? {}, pos: { x: 0, y: 0 } })
const id = (n: string) => `s_${n.padEnd(8, '0')}`
const e = (a: string, port: string, b: string): Edge => ({ from: id(a), port, to: id(b) })
const g = (steps: Step[], edges: Edge[]): Graph => ({ steps, edges })
const codes = (x: Graph) => validateGraph(x).map((i) => i.code)

// manual → bot → if → (A | B) → send
const diamond = (sendText: string): Graph => g(
  [st('t', 'trigger.manual', 'Bắt đầu'), st('bot', 'bot.task', 'Bot'), st('if', 'logic.if', 'Rẽ'), st('a', 'bot.task', 'Nhánh A'), st('b', 'bot.task', 'Nhánh B'),
    st('end', 'send.message', 'Gửi', { to: 'reply', text: sendText })],
  [e('t', 'next', 'bot'), e('bot', 'done', 'if'), e('if', 'true', 'a'), e('if', 'false', 'b'), e('a', 'done', 'end'), e('b', 'done', 'end')],
)

describe('validateGraph', () => {
  it('đồ hợp lệ', () => {
    expect(validateGraph(diamond('hi'))).toEqual([])
  })
  it('kích hoạt', () => {
    expect(codes(g([st('t', 'trigger.manual'), st('u', 'trigger.manual', 'Khác')], []))).toContain('MULTIPLE_TRIGGERS')
    expect(codes(g([st('a', 'bot.task')], []))).toContain('MISSING_TRIGGER')
  })
  it('cổng', () => {
    const base = [st('t', 'trigger.manual'), st('a', 'bot.task', 'A'), st('b', 'bot.task', 'B')]
    expect(codes(g(base, [e('t', 'next', 'a'), e('t', 'next', 'b')]))).toContain('PORT_DOUBLE_LINKED')
    expect(codes(g(base, [e('t', 'next', 'a'), e('a', 'khongco', 'b')]))).toContain('UNKNOWN_PORT')
    expect(codes(g(base, [e('t', 'next', 'a'), e('a', 'done', 't')]))).toContain('UNKNOWN_PORT')
  })
  it('vòng và bước rời', () => {
    const base = [st('t', 'trigger.manual'), st('a', 'bot.task', 'A'), st('b', 'bot.task', 'B')]
    expect(codes(g(base, [e('t', 'next', 'a'), e('a', 'done', 'b'), e('b', 'done', 'a')]))).toContain('HAS_CYCLE')
    const r = validateGraph(g(base, [e('t', 'next', 'a')]))
    expect(r.find((i) => i.code === 'UNREACHABLE')?.stepId).toBe(id('b'))
  })
  it('thiếu cấu hình và tên trùng', () => {
    const r = validateGraph(g([st('t', 'trigger.manual'), st('w', 'wait.approval', 'Chờ duyệt', { proposal: 'p' })], [e('t', 'next', 'w')]))
    const i = r.find((x) => x.code === 'MISSING_CONFIG')!
    expect(i.message).toBe("Bước 'Chờ duyệt' thiếu người duyệt")
    expect(codes(g([st('t', 'trigger.manual'), st('a', 'bot.task', 'Việc'), st('b', 'bot.task', ' việc ')], [e('t', 'next', 'a'), e('a', 'done', 'b')]))).toContain('DUPLICATE_NAME')
  })
  it('biến sai chỗ', () => {
    expect(codes(diamond('{{s_a0000000.text}}'))).toContain('VAR_MISPLACED')
    expect(codes(diamond('{{s_bot00000.text}}'))).not.toContain('VAR_MISPLACED')
    expect(codes(diamond('{{run.id}}'))).not.toContain('VAR_MISPLACED')
    expect(codes(diamond('{{run.khong_co}}'))).toContain('VAR_MISPLACED')
    expect(codes(diamond('{{s_zzzzzzzz.x}}'))).toContain('VAR_MISPLACED')
  })
  it('quá nhiều bước', () => {
    const steps = [st('t', 'trigger.manual'), ...Array.from({ length: 60 }, (_, i) => st(`x${i}`, 'bot.task', `B${i}`))]
    expect(codes(g(steps, []))).toContain('TOO_MANY_STEPS')
  })
})

describe('alwaysBefore / triggerOf / nextStep', () => {
  it('nút gặp lại chỉ gồm bước chung trước điểm rẽ', () => {
    expect([...alwaysBefore(diamond('x'), id('end'))].sort()).toEqual([id('bot'), id('if'), id('t')].sort())
    expect(alwaysBefore(diamond('x'), id('t')).size).toBe(0)
  })
  it('triggerOf và nextStep', () => {
    const d = diamond('x')
    expect(triggerOf(d)?.id).toBe(id('t'))
    expect(nextStep(d, id('if'), 'false')?.id).toBe(id('b'))
    expect(nextStep(d, id('if'), 'other')).toBeNull()
  })
})

describe('R4: tên bước và biến', () => {
  const mk = (name: string) => StepZ.safeParse({ id: 's_ab12cd34', kind: 'bot.task', name, config: {}, pos: { x: 0, y: 0 } })
  it('trim và tên dành riêng', () => {
    const ok = mk('  Chờ  ')
    expect(ok.success && ok.data.name).toBe('Chờ')
    expect(mk('Lần chạy').success).toBe(false)
    expect(mk('RUN').success).toBe(false)
    expect(mk(' lần chạy ').success).toBe(false)
  })
  it('trim đoạn đường dẫn biến', () => {
    expect(varsIn('{{s_ab12cd34.x }}')[0]?.path).toEqual(['x'])
    expect(varsIn('{{ s_ab12cd34 . a . b }}').map((v) => v.path)).toEqual([['a', 'b']])
  })
})

describe('schema đầu ra', () => {
  it('WorkflowDetailZ và RunDetailZ nhận dữ liệu đúng, từ chối sai', () => {
    const now = new Date().toISOString()
    const detail = {
      id: 'w1', name: 'N', description: null, status: 'draft', triggerKind: null, lastRun: null, runs7d: 0, updatedAt: now, archivedAt: null,
      spaceId: 'sp', draft: { steps: [], edges: [] }, draftRevision: 1, pins: {}, currentVersion: null, runAs: null, createdBy: 'u', canDelete: true,
      trigger: { webhookUrl: null, formUrl: null, routineId: null }, alert: { mode: 'first', userIds: [] },
    }
    expect(WorkflowDetailZ.safeParse(detail).success).toBe(true)
    expect(WorkflowDetailZ.safeParse({ ...detail, alert: { mode: 'every', userIds: Array.from({ length: 11 }, (_, i) => `u${i}`) } }).success).toBe(false)
    expect(AlertZ.parse({ mode: 'off' })).toEqual({ mode: 'off', userIds: [] })
    expect(WorkflowDetailZ.safeParse({ ...detail, status: 'x' }).success).toBe(false)
    const run = { id: 'r', mode: 'real', trigger: 'manual', status: 'queued', error: null, createdAt: now, endedAt: null, at: null, graph: { steps: [], edges: [] }, input: null, steps: [], versionId: null, linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: false }
    expect(RunDetailZ.safeParse(run).success).toBe(true)
    expect(RunDetailZ.safeParse({ ...run, trigger: 'nope' }).success).toBe(false)
  })
})

const only = (x: Graph) => [...new Set(codes(x))].sort()

describe('vòng sửa 1', () => {
  it('I1: bước nguồn config hỏng có cạnh ra: chỉ MISSING_CONFIG', () => {
    const r = g([st('t', 'trigger.manual'), st('w', 'wait.approval', 'Chờ duyệt', { proposal: 'p' }), st('a', 'bot.task', 'A')], [e('t', 'next', 'w'), e('w', 'approve', 'a')])
    expect(only(r)).toEqual(['MISSING_CONFIG'])
  })
  it('I1: vẫn báo PORT_DOUBLE_LINKED khi bước nguồn hỏng', () => {
    const r = g([st('t', 'trigger.manual'), st('w', 'wait.approval', 'Chờ duyệt', { proposal: 'p' }), st('a', 'bot.task', 'A'), st('b', 'bot.task', 'B')],
      [e('t', 'next', 'w'), e('w', 'approve', 'a'), e('w', 'approve', 'b')])
    expect(only(r)).toEqual(['MISSING_CONFIG', 'PORT_DOUBLE_LINKED'])
  })
  const one = (mid: Step) => g([st('t', 'trigger.manual'), mid], [{ from: id('t'), port: 'next', to: mid.id }])
  const blankCases: Array<[string, string, unknown]> = [
    ['bot.task', 'botId', { botId: '  ', instruction: 'x' }],
    ['bot.task', 'instruction', { botId: 'b', instruction: '   ' }],
    ['trigger.schedule', 'tz', { schedule: { kind: 'schedule', every: 'day' }, timezone: ' ' }],
    ['wait.delay', 'at', { mode: 'until', at: ' ' }],
    ['wait.email', 'to', { to: ' ', subject: 's', body: 'b' }],
    ['wait.approval', 'approvers', { approvers: [' '], proposal: 'p' }],
    ['wait.approval', 'proposal', { approvers: ['u'], proposal: '  ' }],
    ['logic.if', 'left', { conditions: [{ left: ' ', op: 'eq' }] }],
    ['logic.switch', 'value', { value: ' ', cases: [{ key: 'a', equals: '1' }] }],
    ['ai.classify', 'text', { text: ' ', labels: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }],
    ['table.write', 'tableId', { tableId: ' ', mode: 'add', values: {} }],
    ['table.write', 'rowId thiếu', { tableId: 't1', mode: 'update_by_id', values: {} }],
    ['table.write', 'match thiếu', { tableId: 't1', mode: 'update_by_match', values: {} }],
    ['send.message', 'channelId', { to: 'channel', channelId: ' ', threadId: 'th', text: 'x' }],
    ['send.message', 'threadId', { to: 'channel', channelId: 'c', threadId: ' ', text: 'x' }],
    ['send.message', 'text', { to: 'reply', text: '  ' }],
    ['send.message', 'address', { to: 'email', address: ' ', subject: 's', text: 't' }],
    ['trigger.table_row', 'tableId', { tableId: ' ' }],
    ['trigger.channel', 'channelId', { channelId: ' ', match: { mode: 'any' } }],
    ['trigger.form', 'title', { title: ' ', fields: [{ key: 'a', label: 'A', type: 'text' }] }],
  ]
  it.each(blankCases)('I2: %s rỗng/thiếu %s → MISSING_CONFIG', (kind, _f, config) => {
    const mid = kind.startsWith('trigger.') ? st('m', kind, 'Mid', config) : st('m', kind, 'Mid', config)
    const graph = kind.startsWith('trigger.') ? g([st('m', kind, 'Mid', config)], []) : one(mid)
    expect(only(graph)).toEqual(['MISSING_CONFIG'])
  })
  it('I2: update_by_id/update_by_match đủ thì hợp lệ', () => {
    expect(validateGraph(one(st('m', 'table.write', 'Ghi', { tableId: 't1', mode: 'update_by_id', rowId: 'r1', values: {} })))).toEqual([])
    expect(validateGraph(one(st('m', 'table.write', 'Ghi', { tableId: 't1', mode: 'update_by_match', match: { columnId: 'c', value: 'v' }, values: {} })))).toEqual([])
  })
  it('M1: GraphZ từ chối hai bước trùng id', () => {
    const s1 = st('a', 'bot.task', 'A')
    expect(GraphZ.safeParse({ steps: [s1, { ...s1, name: 'B' }], edges: [] }).success).toBe(false)
    expect(GraphZ.safeParse({ steps: [s1], edges: [] }).success).toBe(true)
  })
  it('M2: mã trùng hoặc trùng cổng cố định → MISSING_CONFIG nói rõ', () => {
    const sw = (cases: Array<{ key: string; equals: string }>) => one(st('m', 'logic.switch', 'Rẽ', { value: 'v', cases }))
    const dup = validateGraph(sw([{ key: 'a', equals: '1' }, { key: 'a', equals: '2' }]))
    expect(dup.map((i) => i.code)).toEqual(['MISSING_CONFIG'])
    expect(dup[0]!.message).toContain("'a'")
    expect(only(sw([{ key: 'other', equals: '1' }]))).toEqual(['MISSING_CONFIG'])
    expect(only(one(st('m', 'wait.approval', 'Duyệt', { approvers: ['u'], proposal: 'p', choices: [{ key: 'x', name: 'X' }, { key: 'x', name: 'Y' }] })))).toEqual(['MISSING_CONFIG'])
    expect(only(one(st('m', 'ai.classify', 'Phân', { text: 't', labels: [{ key: 'unsure', name: 'A' }, { key: 'b', name: 'B' }] })))).toEqual(['MISSING_CONFIG'])
  })
  it('M3: tên so theo NFC', () => {
    const nfd = 'Chờ'.normalize('NFD')
    expect(StepZ.safeParse({ id: 's_ab12cd34', kind: 'bot.task', name: 'Lần chạy'.normalize('NFD'), config: {}, pos: { x: 0, y: 0 } }).success).toBe(false)
    expect(only(g([st('t', 'trigger.manual'), st('a', 'bot.task', 'Chờ'), st('b', 'bot.task', nfd)], [e('t', 'next', 'a'), e('a', 'done', 'b')]))).toEqual(['DUPLICATE_NAME'])
    const gr = g([st('t', 'trigger.manual'), st('a', 'bot.task', 'Chờ', { botId: 'b', instruction: 'x' })], [])
    expect(namesToIds(gr, `{{${nfd}.x}}`)).toBe(`{{${id('a')}.x}}`)
  })
  it('M4: alwaysBefore trên đồ có vòng trả rỗng cho bước trong vòng', () => {
    const cyc = g([st('t', 'trigger.manual'), st('a', 'bot.task', 'A'), st('b', 'bot.task', 'B')], [e('t', 'next', 'a'), e('a', 'done', 'b'), e('b', 'done', 'a')])
    expect(alwaysBefore(cyc, id('a')).size).toBe(0)
  })
})

describe('R8: cấu hình trigger rỗng và trường trùng mã', () => {
  const one1 = (kind: string, config: unknown) => g([st('m', kind, 'Mid', config)], [])
  it.each([
    ['channel keywords rỗng', 'trigger.channel', { channelId: 'c', match: { mode: 'keywords', value: ' ' } }],
    ['channel regex rỗng', 'trigger.channel', { channelId: 'c', match: { mode: 'regex', value: '' } }],
    ['schedule minutes thiếu', 'trigger.schedule', { schedule: { kind: 'schedule', every: 'minutes' }, timezone: 'Asia/Ho_Chi_Minh' }],
    ['schedule cron rỗng', 'trigger.schedule', { schedule: { kind: 'schedule', every: 'cron', cron: ' ' }, timezone: 'Asia/Ho_Chi_Minh' }],
    ['manual fields trùng', 'trigger.manual', { fields: [{ key: 'a', name: 'A', type: 'text' }, { key: 'a', name: 'B', type: 'text' }] }],
    ['form fields trùng', 'trigger.form', { title: 'T', fields: [{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'B', type: 'text' }] }],
  ])('%s → MISSING_CONFIG', (_n, kind, config) => {
    expect(validateGraph(one1(kind, config)).map((i) => i.code)).toEqual(['MISSING_CONFIG'])
  })
  it('I3: trường choice cần ít nhất một lựa chọn không trống (sau khi cắt khoảng trắng), thông báo tiếng Việt', () => {
    for (const choices of [undefined, [], [' ', ''], ['  ']]) {
      const r = validateGraph(one1('trigger.form', { title: 'T', fields: [{ key: 'a', label: 'Gói', type: 'choice', choices }] }))
      expect(r.map((i) => i.code)).toEqual(['MISSING_CONFIG'])
      expect(r[0]!.message).toContain('lựa chọn')
    }
    expect(validateGraph(one1('trigger.form', { title: 'T', fields: [{ key: 'a', label: 'Gói', type: 'choice', choices: [' Cơ bản '] }] }))).toEqual([])
    expect(normChoices([' A ', '', 'A', 'B ', '  '])).toEqual(['A', 'B'])
    expect(normChoices(undefined)).toEqual([])
    // giống clean() của trang công khai: xuống dòng thành cách, bỏ ký tự điều khiển
    expect(normChoices(['A\nB', 'C\u0000D', 'A B', 'E\r\nF'])).toEqual(['A B', 'CD', 'E F'])
  })
  it('bot.task fields trùng mã', () => {
    const r = validateGraph(g([st('t', 'trigger.manual'), st('b', 'bot.task', 'Bot', { botId: 'b', instruction: 'x', fields: [{ key: 'a', name: 'A', type: 'text' }, { key: 'a', name: 'B', type: 'text' }] })], [e('t', 'next', 'b')]))
    expect(r.map((i) => i.code)).toEqual(['MISSING_CONFIG'])
  })
  it('M2: bot.task không được có trường mã "text" (dành cho tin cuối của bot); trigger.manual thì được', () => {
    const r = validateGraph(g([st('t', 'trigger.manual'), st('b', 'bot.task', 'Bot', { botId: 'b', instruction: 'x', fields: [{ key: 'text', name: 'Nội dung', type: 'text' }] })], [e('t', 'next', 'b')]))
    expect(r.map((i) => i.code)).toEqual(['MISSING_CONFIG'])
    expect(r[0]!.message).toContain("'text'")
    expect(validateGraph(g([st('t', 'trigger.manual', 'Bắt đầu', { fields: [{ key: 'text', name: 'Nội dung', type: 'text' }] })], []))).toEqual([])
  })
  it('hợp lệ: any không cần value, minutes và cron đủ', () => {
    expect(validateGraph(one1('trigger.channel', { channelId: 'c', match: { mode: 'any' } }))).toEqual([])
    expect(validateGraph(one1('trigger.schedule', { schedule: { kind: 'schedule', every: 'minutes', minutes: 5 }, timezone: 'Asia/Ho_Chi_Minh' }))).toEqual([])
    expect(validateGraph(one1('trigger.schedule', { schedule: { kind: 'schedule', every: 'cron', cron: '0 9 * * *' }, timezone: 'Asia/Ho_Chi_Minh' }))).toEqual([])
  })
})

describe('data.transform: công thức khi xuất bản', () => {
  const tf = (formula: string, name = 'Tính') => g([st('t', 'trigger.manual', 'Bắt đầu'), st('c', 'data.transform', name, { fields: [{ key: 'a', name: 'Tổng', formula }] })], [e('t', 'next', 'c')])
  it('công thức sai cú pháp thành MISSING_CONFIG có tên trường', () => {
    const issues = validateGraph(tf('1 +'))
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'MISSING_CONFIG', stepId: id('c') })
    expect(issues[0]!.message).toContain('Tổng')
  })
  it('công thức đúng thì sạch; biến nằm trong chữ nháy không phải biến', () => {
    expect(validateGraph(tf(`{{${id('t')}.x}} + 1`))).toEqual([])
    expect(validateGraph(tf('"{{s_khongco1.x}}"'))).toEqual([])
  })
  it('biến thật trong công thức vẫn bị kiểm (bước không tồn tại, chạy sau)', () => {
    expect(codes(tf('{{s_khongco1.x}} + 1'))).toContain('VAR_MISPLACED')
    expect(codes(tf(`{{${id('c')}.x}}`))).toContain('VAR_MISPLACED')
  })
  it('công thức sai cú pháp: biến vẫn được quét thô', () => {
    expect(codes(tf('{{s_khongco1.x}} +'))).toEqual(expect.arrayContaining(['MISSING_CONFIG', 'VAR_MISPLACED']))
  })
})

// NC24 Task 10: MISSING_APPROVAL, bước ghi qua kết nối phải có thẻ duyệt (cổng cho phép) sau mọi nguồn ngoài.
describe('MISSING_APPROVAL', () => {
  const wr = (name: string, args: Record<string, unknown> = {}, opKind = 'write') => st(name, 'connector.call', name, { connectorId: 'c1', via: { kind: 'mine' }, op: 'gui', opKind, args })
  const apr = (name: string, choices?: unknown) => st(name, 'wait.approval', name, { approvers: ['u1'], proposal: 'duyệt không', ...(choices ? { choices } : {}) })
  const dup = (x: Graph) => validateGraph(x).filter((i) => i.code === 'MISSING_APPROVAL')

  it('nguồn ngoài nối thẳng tới ghi: báo; không nguồn ngoài thì không', () => {
    for (const k of ['trigger.form', 'trigger.webhook', 'trigger.channel', 'trigger.table_row']) {
      const t = st('t', k, 'Nguồn', k === 'trigger.form' ? { title: 'f', fields: [{ key: 'a', label: 'A', type: 'text' }] } : k === 'trigger.table_row' ? { tableId: 'x' } : k === 'trigger.channel' ? { channelId: 'k', match: { mode: 'any' } } : {})
      const r = dup(g([t, wr('w')], [{ from: id('t'), port: 'next', to: id('w') }]))
      expect(r.map((i) => i.stepId), k).toEqual([id('w')])
    }
    expect(dup(g([st('t', 'trigger.manual'), wr('w')], [e('t', 'next', 'w')]))).toEqual([])
  })
  it('đọc kết nối, đọc bảng, chờ email, chờ link cũng là nguồn ngoài', () => {
    const src: Array<[string, unknown, string]> = [
      ['connector.call', { connectorId: 'c1', via: { kind: 'mine' }, op: 'doc', opKind: 'read' }, 'done'], ['table.read', { tableId: 'x' }, 'found'],
      ['wait.email', { to: 'a@x.vn', subject: 's', body: 'b' }, 'replied'], ['wait.link', {}, 'clicked'],
    ]
    for (const [k, c, port] of src) expect(dup(g([st('t', 'trigger.manual'), st('r', k, 'Nguồn', c), wr('w')], [e('t', 'next', 'r'), e('r', port, 'w')])).length, k).toBe(1)
  })
  it('có Chờ duyệt đi ra cổng cho phép giữa nguồn và ghi: không báo', () => {
    const base = [st('t', 'trigger.webhook'), apr('a'), wr('w')]
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'approve', 'w')]))).toEqual([])
  })
  it('cổng từ chối nối thẳng tới ghi: báo', () => {
    const base = [st('t', 'trigger.webhook'), apr('a'), wr('w')]
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'reject', 'w')]))).toHaveLength(1)
  })
  it('cổng cho phép do người dựng đánh dấu allow; mặc định là duyet', () => {
    const cs = [{ key: 'ok', name: 'OK', allow: true }, { key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }]
    const base = [st('t', 'trigger.webhook'), apr('a', cs), wr('w')]
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'ok', 'w')]))).toEqual([])
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'approve', 'w')]))).toHaveLength(1)
    expect(allowPorts([{ key: 'approve', name: 'a' }, { key: 'x', name: 'b' }])).toEqual(['approve'])
    expect(allowPorts([{ key: 'approve', name: 'a' }, { key: 'x', name: 'b', allow: true }])).toEqual(['x'])
  })
  it('hết hạn/từ chối đi tiếp tới ghi: báo; ghi chỉ đọc không báo', () => {
    const base = [st('t', 'trigger.webhook'), apr('a'), wr('w'), wr('d', {}, 'read')]
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'approve', 'w'), e('a', 'reject', 'd')]))).toEqual([])
    const two = [st('t', 'trigger.webhook'), apr('a'), st('s', 'logic.if', 'Rẽ'), wr('w')]
    expect(dup(g(two, [e('t', 'next', 'a'), e('a', 'approve', 's'), e('s', 'true', 'w')]))).toEqual([])
    expect(dup(g(two, [e('t', 'next', 'a'), e('a', 'reject', 's'), e('s', 'true', 'w')]))).toHaveLength(1)
  })
  it('hai thẻ nối tiếp: thẻ sau che nguồn trước thẻ đó; nguồn nằm giữa hai thẻ vẫn cần thẻ sau', () => {
    const rd = st('r', 'table.read', 'Đọc', { tableId: 'x' })
    const base = [st('t', 'trigger.webhook'), apr('a'), rd, apr('b'), wr('w')]
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'approve', 'r'), e('r', 'found', 'w')]))).toHaveLength(1) // r tới w không qua thẻ
    expect(dup(g(base, [e('t', 'next', 'a'), e('a', 'approve', 'r'), e('r', 'found', 'b'), e('b', 'approve', 'w')]))).toEqual([])
  })
  it('args dùng biến của bước nằm sau thẻ duyệt gần nhất: báo; biến của chính thẻ và bước trước thẻ thì được', () => {
    const rd = st('r', 'table.read', 'Đọc', { tableId: 'x' })
    const tf = st('f', 'data.transform', 'Tính', { fields: [{ key: 'v', name: 'V', formula: '1' }] })
    const edges = [e('t', 'next', 'r'), e('r', 'found', 'a'), e('a', 'approve', 'f'), e('f', 'done', 'w')]
    const gr = (args: Record<string, unknown>) => g([st('t', 'trigger.manual'), rd, apr('a'), tf, wr('w', args)], edges)
    expect(dup(gr({ x: `{{${id('f')}.v}}` })).length).toBe(1)
    expect(dup(gr({ x: { y: [`a {{${id('f')}.v}}`] } })).length).toBe(1)
    expect(dup(gr({ x: '{{Chờ.proposal}}' }))).toEqual([]) // biến không phải mã bước: VAR_MISPLACED lo, không phải MISSING_APPROVAL
    expect(dup(gr({ x: `{{${id('a')}.proposal}}`, y: `{{${id('r')}.rows}}` }))).toEqual([])
  })
  it('biến trong op hoặc tên tham số là lỗi cấu hình; biến ở giá trị thì được', () => {
    const bad1 = st('w', 'connector.call', 'Ghi', { connectorId: 'c1', via: { kind: 'mine' }, op: '{{a.b}}', opKind: 'write', args: {} })
    const bad2 = wr('w', { '{{a.b}}': 1 })
    const bad3 = wr('w', { ok: { '{{a.b}}': 1 } })
    for (const b of [bad1, bad2, bad3]) expect(configIssue(b)).toMatch(/tên/)
    expect(configIssue(wr('w', { ok: '{{a.b}}' }))).toBeNull()
  })

  it('I1: cổng hết hạn (tu_choi, hoặc lựa chọn cuối) không bao giờ là cổng cho phép, kể cả đánh dấu allow', () => {
    expect(expiryPort([{ key: 'approve' }])).toBe('approve')
    expect(expiryPort([{ key: 'huy' }, { key: 'ok' }])).toBe('ok')
    expect(expiryPort([{ key: 'reject' }, { key: 'approve' }])).toBe('reject')
    for (const cs of [[{ key: 'approve', name: 'Duyệt' }], [{ key: 'reject', name: 'Từ chối', allow: true }], [{ key: 'huy', name: 'Hủy' }, { key: 'ok', name: 'OK', allow: true }]]) {
      const key = cs.find((c) => c.key === 'ok' || c.key === 'reject' || c.key === 'approve')!.key
      const base = [st('t', 'trigger.webhook'), apr('a', cs), wr('w')]
      const r = dup(g(base, [e('t', 'next', 'a'), e('a', key, 'w')]))
      expect(r, key).toHaveLength(1)
      expect(r[0]!.message).toMatch(/Từ chối.*hết hạn/)
    }
  })
  it('M1/M2: tham số trộn biến thẻ với biến khác báo khi có nguồn ngoài phía trước; đồ không nhiễm xuất bản được', () => {
    const rd = st('r', 'table.read', 'Đọc', { tableId: 'x' })
    const tf = st('f', 'data.transform', 'Tính', { fields: [{ key: 'v', name: 'V', formula: '1' }] })
    const mix = { x: `{{${id('a')}.proposal}} / {{${id('r')}.rows}}` }
    const ext = g([st('t', 'trigger.manual'), rd, apr('a'), wr('w', mix)], [e('t', 'next', 'r'), e('r', 'found', 'a'), e('a', 'approve', 'w')])
    expect(dup(ext).length).toBe(1)
    expect(dup(ext)[0]!.message).toMatch(/trộn|cùng/)
    const clean = g([st('t', 'trigger.manual'), apr('a'), tf, wr('w', { y: `{{${id('f')}.v}}`, ...mix })], [e('t', 'next', 'a'), e('a', 'approve', 'f'), e('f', 'done', 'w')])
    expect(dup(clean)).toEqual([]) // không nguồn ngoài phía trước
  })
  it('M3: connectorId hoặc kết nối dùng chung chứa biến là lỗi cấu hình', () => {
    const c = (patch: Record<string, unknown>) => st('w', 'connector.call', 'Ghi', { connectorId: 'c1', via: { kind: 'mine' }, op: 'gui', opKind: 'write', args: {}, ...patch })
    expect(configIssue(c({ connectorId: '{{a.b}}' }))).toMatch(/kết nối/)
    expect(configIssue(c({ via: { kind: 'shared', connectionId: '{{a.b}}' } }))).toMatch(/kết nối/)
    expect(configIssue(c({}))).toBeNull()
  })
})

// ---------- NC25a Task 9: giấy phép duyệt cả lô ----------
describe('childGated / grantPlan / batchCardOf (giấy phép)', () => {
  const conn = (n: string, args: Record<string, unknown>, opKind = 'write') => st(n, 'connector.call', `Ghi ${n}`, { connectorId: 'c', via: { kind: 'mine' }, op: 'gui', opKind, args })
  const card = (n: string, list?: string) => st(n, 'wait.approval', 'Duyệt', { approvers: ['u1'], proposal: 'ok?', ...(list ? { list } : {}) })
  const each = (list: string, inputs: Record<string, string> = { email: '{{item.values.email}}' }) => st('each', 'flow.each', 'Lặp', { list, workflowId: 'w', inputs, parallel: 1, onError: 'continue', maxItems: 100 })
  const call = (inputs: Record<string, string>) => st('call', 'flow.call', 'Gọi', { workflowId: 'w', inputs })
  const read = st('rd', 'table.read', 'Tìm', { tableId: 't', filters: [] })
  const trig = st('t', 'trigger.manual', 'Bắt đầu')

  it('Lặp sau thẻ duyệt lô có ô danh sách {{Thẻ.items}}: được phủ; ô danh sách khác, thẻ thường, không thẻ: không', () => {
    const ok = g([trig, read, card('apr', `{{${id('rd')}.rows}}`), each(`{{${id('apr')}.items}}`)], [e('t', 'next', 'rd'), e('rd', 'found', 'apr'), e('apr', 'approve', 'each')])
    expect(batchCardOf(ok, ok.steps[3]!)?.id).toBe(id('apr'))
    expect(childGated(ok, id('each'))).toBe(true)
    const viaRows = g([trig, read, card('apr', `{{${id('rd')}.rows}}`), each(`{{${id('rd')}.rows}}`)], [e('t', 'next', 'rd'), e('rd', 'found', 'apr'), e('apr', 'approve', 'each')])
    expect(childGated(viaRows, id('each'))).toBe(false)
    const plain = g([trig, read, card('apr'), each(`{{${id('apr')}.items}}`)], [e('t', 'next', 'rd'), e('rd', 'found', 'apr'), e('apr', 'approve', 'each')])
    expect(batchCardOf(plain, plain.steps[3]!)).toBeNull()
    expect(childGated(plain, id('each'))).toBe(false)
    const bypass = g([trig, read, card('apr', `{{${id('rd')}.rows}}`), each(`{{${id('apr')}.items}}`)], [e('t', 'next', 'rd'), e('rd', 'found', 'apr'), e('apr', 'approve', 'each'), e('rd', 'found', 'each')])
    expect(childGated(bypass, id('each'))).toBe(false)
  })
  it('Gọi sau thẻ thường: được phủ khi ô nhập chỉ dùng biến có trước thẻ; dùng biến của thẻ hay bước sau thẻ thì không', () => {
    const mk = (inp: Record<string, string>, extra: Step[] = [], edges: Edge[] = [e('apr', 'approve', 'call')]) =>
      g([trig, read, card('apr'), ...extra, call(inp)], [e('t', 'next', 'rd'), e('rd', 'found', 'apr'), ...edges])
    expect(childGated(mk({ ten: `{{${id('rd')}.rows.0.ten}}` }), id('call'))).toBe(true)
    expect(childGated(mk({ ten: `{{${id('apr')}.proposal}}` }), id('call'))).toBe(false)
    expect(childGated(mk({ ten: `{{${id('x')}.v}}` }, [st('x', 'data.transform', 'Tính', { fields: [{ key: 'v', name: 'V', formula: '1' }] })], [e('apr', 'approve', 'x'), e('x', 'done', 'call')]), id('call'))).toBe(false)
  })
  it('grantPlan: ghi chỉ dùng trường của kích hoạt thì khoá được; biến run, bước khác, index (con là phần tử), đọc ngoài hay bot phía trước: bị chặn; sau Chờ duyệt trong con: không tính', () => {
    const ct = st('ct', 'trigger.call', 'Được gọi', { fields: [{ key: 'email', name: 'Email', type: 'text' }] })
    const T = id('ct')
    const lineOf = (...xs: Step[]) => g([ct, ...xs], xs.map((x, i) => ({ from: i ? xs[i - 1]!.id : T, port: i ? (xs[i - 1]!.kind === 'wait.approval' ? 'approve' : xs[i - 1]!.kind === 'table.read' ? 'found' : 'done') : 'next', to: x.id })))
    const plan = (x: Graph, item = false) => grantPlan(x, { item }).map((p) => [p.step.id, p.kind, p.blocked ?? null])
    expect(plan(lineOf(conn('w', { to: `{{${T}.email}}`, n: 1 })))).toEqual([[id('w'), 'write', null]])
    expect(plan(lineOf(conn('w', { to: '{{run.id}}' })))[0]![2]).toBe(GRANT_BLOCKED.vars)
    expect(plan(lineOf(conn('w', { to: `{{${T}.index}}` })), true)[0]![2]).toBe(GRANT_BLOCKED.vars)
    expect(plan(lineOf(conn('w', { to: `{{${T}.index}}` })), false)[0]![2]).toBeNull()
    expect(plan(lineOf(st('rd', 'table.read', 'Đọc', { tableId: 't', filters: [] }), conn('w', { to: `{{${T}.email}}` })))).toEqual([[id('w'), 'write', GRANT_BLOCKED.outside]])
    expect(plan(lineOf(st('b', 'bot.task', 'Bot', { botId: 'b', instruction: 'x' }), conn('w', { to: `{{${T}.email}}` })))[0]![2]).toBe(GRANT_BLOCKED.outside)
    expect(plan(lineOf(card('a2'), conn('w', { to: `{{${id('rd')}.x}}` })))).toEqual([])
    expect(plan(lineOf(st('k', 'flow.call', 'Gọi cháu', { workflowId: 'w', inputs: { email: `{{${T}.email}}` } })))).toEqual([[id('k'), 'call', null]])
    expect(plan(lineOf(st('k', 'flow.each', 'Lặp', { list: `{{${T}.ds}}`, workflowId: 'w', inputs: {}, parallel: 1, onError: 'continue', maxItems: 10 })))).toEqual([[id('k'), 'each', GRANT_BLOCKED.each]])
  })
})
