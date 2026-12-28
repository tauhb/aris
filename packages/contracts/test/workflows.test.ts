import { describe, expect, it } from 'vitest'
import {
  STEP_CONFIG, STEP_KINDS, sideEffectOf, canRetry, RETRY_DELAYS_MS, configIssue, validateGraph, StepIdZ, StepZ, portsOf, expiryPort, varsIn, namesToIds, idsToNames, templatesOf,
  graphNamesToIds, graphIdsToNames, newStepId, isTriggerKind, hasErrorPort, WORKFLOW_LIMITS, type Graph,
} from '../src/workflows.ts'

const keys = (s: Parameters<typeof portsOf>[0]) => portsOf(s).map((p) => p.key)

describe('connector.call: trần lá chuỗi của args chỉ kiểm ở mẫu', () => {
  const cfg = (args: unknown) => ({ connectorId: 'c', via: { kind: 'mine' }, op: 'x', opKind: 'read', args })
  const step = (args: unknown) => ({ id: 's_aaaaaaaa', kind: 'connector.call' as const, name: 'Gọi', config: cfg(args), pos: { x: 0, y: 0 } })
  it('schema chạy không giới hạn (giá trị đã giải biến có thể dài); mẫu lá quá 10.000 ký tự bị báo ở configIssue', () => {
    expect(STEP_CONFIG['connector.call'].safeParse(cfg({ a: 'x'.repeat(20_000) })).success).toBe(true)
    expect(configIssue(step({ a: 'x'.repeat(10_000), b: { c: ['y'.repeat(10_000)] } }))).toBeNull()
    for (const args of [{ a: 'x'.repeat(10_001) }, { b: { c: [{ d: 'y'.repeat(10_001) }] } }]) expect(configIssue(step(args))).toMatch(/10000/)
  })
})

describe('workflows contracts', () => {
  it('cổng hết hạn của Chờ duyệt là reject', () => {
    expect(expiryPort([{ key: 'approve' }, { key: 'reject' }])).toBe('reject')
  })

  it('portsOf theo loại', () => {
    const labels = [{ key: 'gap', name: 'Gấp' }, { key: 'thuong', name: 'Thường' }]
    expect(keys({ kind: 'ai.classify', config: { text: 'x', labels } })).toEqual(['gap', 'thuong', 'other', 'unsure'])
    expect(keys({ kind: 'wait.approval', config: { approvers: ['u1'], proposal: 'p' } })).toEqual(['approve', 'reject'])
    expect(keys({ kind: 'trigger.form', config: { title: 't', fields: [{ key: 'a', label: 'A', type: 'text' }] } })).toEqual(['next'])
    expect(keys({ kind: 'logic.if', config: { conditions: [{ left: 'a', op: 'eq' }] } })).toEqual(['true', 'false'])
    expect(keys({ kind: 'logic.switch', config: { value: 'v', cases: [{ key: 'a', equals: '1' }] } })).toEqual(['a', 'other'])
    expect(keys({ kind: 'bot.task', config: { botId: 'b', instruction: 'x' } })).toEqual(['done', 'error'])
    expect(keys({ kind: 'wait.link', config: {} })).toEqual(['clicked', 'expired'])
    expect(keys({ kind: 'wait.email', config: { to: 'a', subject: 's', body: 'b' } })).toEqual(['replied', 'expired'])
    expect(keys({ kind: 'wait.delay', config: { mode: 'for', minutes: 5 } })).toEqual(['next'])
    expect(portsOf({ kind: 'ai.classify', config: { nope: 1 } })).toEqual([])
    expect(portsOf({ kind: 'wait.approval', config: null })).toEqual([])
    expect(portsOf({ kind: 'logic.if', config: { conditions: [] } })).toEqual([])
  })

  it('STEP_CONFIG mặc định và giới hạn', () => {
    const r = STEP_CONFIG['bot.task'].parse({ botId: 'b1', instruction: 'x' })
    expect(r.timeoutMin).toBe(60)
    expect(r.fields).toEqual([])
    expect(STEP_CONFIG['wait.delay'].safeParse({ mode: 'for', minutes: 43_201 }).success).toBe(false)
    expect(STEP_CONFIG['wait.delay'].safeParse({ mode: 'for', minutes: 43_200 }).success).toBe(true)
    expect(Object.keys(STEP_CONFIG).sort()).toEqual([...STEP_KINDS].sort())
    expect(WORKFLOW_LIMITS.steps).toBe(60)
  })

  it('loại có tác dụng ngoài, loại trigger, cổng lỗi', () => {
    const on = STEP_KINDS.filter((k) => sideEffectOf({ kind: k, config: {} }))
    expect(on.sort()).toEqual(['bot.task', 'connector.call', 'send.message', 'table.write', 'wait.approval', 'wait.email'])
    expect(isTriggerKind('trigger.form')).toBe(true)
    expect(isTriggerKind('bot.task')).toBe(false)
    expect(hasErrorPort('send.message')).toBe(true)
    expect(hasErrorPort('logic.if')).toBe(false)
    for (const k of ['table.read', 'data.transform', 'connector.call'] as const) expect(hasErrorPort(k)).toBe(true)
  })

  it('cổng của ba bước mới', () => {
    expect(keys({ kind: 'table.read', config: { tableId: 't' } })).toEqual(['found', 'not_found', 'error'])
    expect(portsOf({ kind: 'table.read', config: { tableId: 't' } })[0]).toEqual({ key: 'found', label: 'Thấy' })
    expect(portsOf({ kind: 'table.read', config: { tableId: 't' } })[1]).toEqual({ key: 'not_found', label: 'Không thấy' })
    expect(keys({ kind: 'data.transform', config: { fields: [{ key: 'a', name: 'A', formula: '1' }] } })).toEqual(['done', 'error'])
    expect(keys({ kind: 'connector.call', config: { connectorId: 'c', via: { kind: 'mine' }, op: 'x', opKind: 'read' } })).toEqual(['done', 'error'])
  })

  it('sideEffectOf: connector.call theo opKind, thiếu opKind là true', () => {
    expect(sideEffectOf({ kind: 'connector.call', config: { opKind: 'read' } })).toBe(false)
    expect(sideEffectOf({ kind: 'connector.call', config: { opKind: 'write' } })).toBe(true)
    expect(sideEffectOf({ kind: 'connector.call', config: {} })).toBe(true)
    expect(sideEffectOf({ kind: 'connector.call', config: null })).toBe(true)
    expect(sideEffectOf({ kind: 'table.read', config: {} })).toBe(false)
    expect(sideEffectOf({ kind: 'data.transform', config: {} })).toBe(false)
    expect(sideEffectOf({ kind: 'table.write', config: {} })).toBe(true)
    expect(sideEffectOf({ kind: 'logic.if', config: {} })).toBe(false)
  })

  it('thử lại: độ trễ và loại bước', () => {
    expect(RETRY_DELAYS_MS).toEqual([30_000, 120_000, 600_000])
    expect(STEP_KINDS.filter(canRetry).sort()).toEqual(['ai.classify', 'connector.call', 'send.message', 'table.read', 'table.write'])
  })

  it('đồ cũ không có retry vẫn parse; retry bool được giữ', () => {
    const base = { id: 's_ab12cd34', kind: 'trigger.webhook', name: 'A', config: {}, pos: { x: 0, y: 0 } }
    expect(StepZ.safeParse(base).success).toBe(true)
    expect(StepZ.parse({ ...base, retry: true }).retry).toBe(true)
    expect(STEP_CONFIG['wait.approval'].parse({ approvers: ['u'], proposal: 'p', choices: [{ key: 'a', name: 'A', allow: true }] }).choices[0]).toMatchObject({ allow: true })
  })

  it('config mặc định của ba bước mới', () => {
    expect(STEP_CONFIG['table.read'].parse({ tableId: 't' })).toEqual({ tableId: 't', match: 'all', filters: [], sort: [], limit: 20, columns: [] })
    expect(STEP_CONFIG['connector.call'].parse({ connectorId: 'c', via: { kind: 'mine' }, op: 'a.b', opKind: 'read' }).args).toEqual({})
    expect(STEP_CONFIG['connector.call'].safeParse({ connectorId: 'c', via: { kind: 'mine' }, op: 'a@b', opKind: 'read' }).success).toBe(false)
    expect(STEP_CONFIG['connector.call'].safeParse({ connectorId: 'c', via: { kind: 'mine' }, op: 'a b', opKind: 'read' }).success).toBe(false)
    expect(STEP_CONFIG['table.read'].safeParse({ tableId: 't', limit: 101 }).success).toBe(false)
  })

  describe('biến trong ba bước mới', () => {
    const bot = { id: 's_ab12cd34', kind: 'bot.task', name: 'Bot Lan', config: { botId: 'b', instruction: 'x' }, pos: { x: 0, y: 0 } } as const
    const mk = (kind: string, name: string, config: unknown) => ({ id: 's_zz99yy88', kind, name, config, pos: { x: 0, y: 0 } })
    const call = mk('connector.call', 'Gọi', { connectorId: 'c', via: { kind: 'mine' }, op: 'x', opKind: 'read', args: { a: '{{Bot Lan.x}}', sâu: { b: ['{{Bot Lan.y}}', 3], '{{Bot Lan.k}}': 'tĩnh' } } })
    it('connector.call: lá chuỗi của args, không đi khoá', () => {
      expect(templatesOf(call as never).sort()).toEqual(['tĩnh', '{{Bot Lan.x}}', '{{Bot Lan.y}}'].sort())
      const ids = graphNamesToIds({ steps: [bot as never, call as never], edges: [] })
      expect((ids.steps[1]!.config as { args: unknown }).args).toEqual({ a: '{{s_ab12cd34.x}}', sâu: { b: ['{{s_ab12cd34.y}}', 3], '{{Bot Lan.k}}': 'tĩnh' } })
    })
    it('table.read: giá trị lọc chuỗi và mảng chuỗi', () => {
      const t = mk('table.read', 'Đọc', { tableId: 't', filters: [{ column: 'a', op: 'eq', value: '{{Bot Lan.x}}' }, { column: 'b', op: 'in', value: ['{{Bot Lan.y}}', 'z'] }, { column: 'c', op: 'empty' }] })
      expect(templatesOf(t as never).sort()).toEqual(['z', '{{Bot Lan.x}}', '{{Bot Lan.y}}'].sort())
      const ids = graphNamesToIds({ steps: [bot as never, t as never], edges: [] })
      expect((ids.steps[1]!.config as { filters: Array<{ value?: unknown }> }).filters.map((f) => f.value)).toEqual(['{{s_ab12cd34.x}}', ['{{s_ab12cd34.y}}', 'z'], undefined])
    })
    it('data.transform: đổi tên trong formula và kiểm biến', () => {
      const t = mk('data.transform', 'Tính', { fields: [{ key: 'a', name: 'A', formula: '{{Bot Lan.x}} * 2' }] })
      const g: Graph = { steps: [mk('trigger.webhook', 'T', {}) as never, bot as never, t as never], edges: [] }
      const ids = graphNamesToIds(g)
      expect((ids.steps[2]!.config as { fields: Array<{ formula: string }> }).fields[0]!.formula).toBe('{{s_ab12cd34.x}} * 2')
      expect(templatesOf(t as never)).toEqual(['{{Bot Lan.x}} * 2'])
    })
  })

  describe('NC25b: trigger.table_row on/watch', () => {
    const C = STEP_CONFIG['trigger.table_row']
    const st = (config: unknown) => ({ id: 's_ab12cd34', kind: 'trigger.table_row', name: 'Dòng', config, pos: { x: 0, y: 0 } }) as never
    it('mặc định on created, watch trống (đồ cũ không ghi on/watch vẫn đọc được)', () => {
      expect(C.parse({ tableId: 't' })).toEqual({ tableId: 't', filters: [], on: 'created', watch: [] })
      expect(C.parse({ tableId: 't', filters: [], on: 'both', watch: ['c1'] })).toMatchObject({ on: 'both', watch: ['c1'] })
    })
    it('on chỉ nhận created/updated/both; watch tối đa 100 mã', () => {
      expect(C.safeParse({ tableId: 't', on: 'deleted' }).success).toBe(false)
      expect(C.safeParse({ tableId: 't', watch: Array.from({ length: 100 }, (_, i) => `c${i}`) }).success).toBe(true)
      expect(C.safeParse({ tableId: 't', watch: Array.from({ length: 101 }, (_, i) => `c${i}`) }).success).toBe(false)
      expect(C.safeParse({ tableId: 't', watch: [1] }).success).toBe(false)
    })
    it('configIssue: mã cột theo dõi trống bị báo; cấu hình hợp lệ thì không', () => {
      expect(configIssue(st({ tableId: 't', on: 'updated', watch: ['c1'] }))).toBeNull()
      expect(configIssue(st({ tableId: 't', on: 'updated', watch: ['c1', ' '] }))).toMatch(/cột theo dõi/)
    })
  })

  describe('configIssue của ba bước mới', () => {
    const st = (kind: string, config: unknown) => ({ id: 's_ab12cd34', kind, name: 'B', config, pos: { x: 0, y: 0 } }) as never
    it('thiếu bảng, công thức, kết nối; trùng key', () => {
      expect(configIssue(st('table.read', { tableId: '' }))).toMatch(/thiếu bảng/)
      expect(configIssue(st('table.read', { tableId: 't' }))).toBeNull()
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: 'A', formula: '' }] }))).toMatch(/thiếu công thức/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: 'A', formula: '1' }, { key: 'a', name: 'B', formula: '2' }] }))).toMatch(/trùng mã/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: 'A', formula: '1' }] }))).toBeNull()
      expect(configIssue(st('connector.call', { connectorId: 'c', via: { kind: 'shared', connectionId: '' }, op: 'x', opKind: 'read' }))).toMatch(/thiếu kết nối/)
      expect(configIssue(st('connector.call', { connectorId: 'c', via: { kind: 'shared', connectionId: 'k' }, op: 'x', opKind: 'read' }))).toBeNull()
      expect(configIssue(st('connector.call', { connectorId: '', via: { kind: 'mine' }, op: 'x', opKind: 'read' }))).toMatch(/thiếu kết nối/)
    })
    it('parse hỏng: thông báo đúng nguyên nhân', () => {
      expect(configIssue(st('table.read', {}))).toMatch(/thiếu bảng/)
      expect(configIssue(st('connector.call', {}))).toMatch(/chưa chọn kết nối/)
      expect(configIssue(st('connector.call', { connectorId: '', op: '' }))).toMatch(/chưa chọn kết nối/)
      expect(configIssue(st('connector.call', { connectorId: 'c', op: 'x', opKind: 'read' }))).toMatch(/chưa chọn kết nối/)
      expect(configIssue(st('connector.call', { connectorId: 'c', via: { kind: 'mine' }, opKind: 'read' }))).toMatch(/chưa chọn thao tác/)
      expect(configIssue(st('connector.call', { connectorId: 'c', via: { kind: 'mine' }, op: '', opKind: 'read' }))).toMatch(/chưa chọn thao tác/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: 'A', formula: 'x'.repeat(2001) }] }))).toMatch(/công thức quá dài/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'A!', name: 'A', formula: '1' }] }))).toMatch(/mã trường hoặc tên trường không đúng/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: '', formula: '1' }] }))).toMatch(/mã trường hoặc tên trường không đúng/)
      expect(configIssue(st('data.transform', { fields: [{ key: 'a', name: 'A' }] }))).toMatch(/thiếu công thức/)
      expect(configIssue(st('data.transform', { fields: [] }))).toMatch(/cần ít nhất một trường/)
    })
    it('validateGraph: biến trong formula trỏ bước không đứng trước là VAR_MISPLACED', () => {
      const t = { id: 's_aaaaaaaa', kind: 'trigger.webhook', name: 'T', config: {}, pos: { x: 0, y: 0 } }
      const calc = { id: 's_bbbbbbbb', kind: 'data.transform', name: 'Tính', config: { fields: [{ key: 'a', name: 'A', formula: '{{s_cccccccc.x}} + 1' }] }, pos: { x: 0, y: 0 } }
      const later = { id: 's_cccccccc', kind: 'bot.task', name: 'Bot', config: { botId: 'b', instruction: 'x' }, pos: { x: 0, y: 0 } }
      const g = { steps: [t, calc, later], edges: [{ from: 's_aaaaaaaa', port: 'next', to: 's_bbbbbbbb' }, { from: 's_bbbbbbbb', port: 'done', to: 's_cccccccc' }] } as Graph
      expect(validateGraph(g).map((i) => i.code)).toContain('VAR_MISPLACED')
    })
    it('validateGraph báo MISSING_CONFIG cho bước mới thiếu bảng', () => {
      const g: Graph = { steps: [{ id: 's_aaaaaaaa', kind: 'trigger.webhook', name: 'T', config: {}, pos: { x: 0, y: 0 } }, st('table.read', { tableId: '' })], edges: [{ from: 's_aaaaaaaa', port: 'next', to: 's_ab12cd34' }] }
      expect(validateGraph(g).map((i) => i.code)).toContain('MISSING_CONFIG')
    })
  })

  it('varsIn', () => {
    const r = varsIn('Xin chào {{s_ab12cd34.values.Tên}} và {{run.resume_link}}')
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ stepId: 's_ab12cd34', path: ['values', 'Tên'] })
    expect(r[1]).toMatchObject({ stepId: 'run', path: ['resume_link'] })
    expect(varsIn('{{ không đóng')).toEqual([])
  })

  const g: Graph = {
    steps: [
      { id: 's_ab12cd34', kind: 'bot.task', name: 'Bot Lan', config: { botId: 'b', instruction: 'Làm {{s_ab12cd34.x}}' }, pos: { x: 1, y: 2 } },
      { id: 's_ef56gh78', kind: 'table.write', name: 'Ghi bảng', config: { tableId: 't', mode: 'update_by_match', rowId: '{{Bot Lan.id}}', match: { columnId: 'c', value: '{{Bot Lan.m}}' }, values: { a: '{{Bot Lan.so_tien}}', b: 'tĩnh' } }, pos: { x: 3, y: 4 } },
    ],
    edges: [{ from: 's_ab12cd34', port: 'done', to: 's_ef56gh78' }],
  }

  it('namesToIds / idsToNames', () => {
    expect(namesToIds(g, '{{Bot Lan.so_tien}}')).toBe('{{s_ab12cd34.so_tien}}')
    expect(namesToIds(g, '{{Lần chạy.id}}')).toBe('{{run.id}}')
    expect(namesToIds(g, '{{Lạ.x}}')).toBe('{{Lạ.x}}')
    expect(idsToNames(g, '{{s_ab12cd34.so_tien}} {{run.resume_link}}')).toBe('{{Bot Lan.so_tien}} {{Lần chạy.resume_link}}')
    expect(idsToNames(g, namesToIds(g, '{{Bot Lan.so_tien}}'))).toBe('{{Bot Lan.so_tien}}')
  })

  it('templatesOf và đổi cả đồ', () => {
    const t = templatesOf(g.steps[1]!)
    expect(t).toEqual(expect.arrayContaining(['{{Bot Lan.id}}', '{{Bot Lan.m}}', '{{Bot Lan.so_tien}}', 'tĩnh']))
    const ids = graphNamesToIds(g)
    expect(ids.steps[1]!.config).toMatchObject({ rowId: '{{s_ab12cd34.id}}', match: { value: '{{s_ab12cd34.m}}' }, values: { a: '{{s_ab12cd34.so_tien}}' } })
    expect(ids.steps[1]!.pos).toEqual({ x: 3, y: 4 })
    expect(ids.edges).toEqual(g.edges)
    expect((graphIdsToNames(ids).steps[1]!.config as { rowId: string }).rowId).toBe('{{Bot Lan.id}}')
  })

  it('tên bước không có . { }', () => {
    const base = { id: 's_ab12cd34', kind: 'trigger.webhook', config: {}, pos: { x: 0, y: 0 } }
    expect(StepZ.safeParse({ ...base, name: 'Bước 1' }).success).toBe(true)
    for (const n of ['a.b', 'a{b', 'a}b']) expect(StepZ.safeParse({ ...base, name: n }).success).toBe(false)
  })

  it('newStepId', () => {
    for (let i = 0; i < 20; i++) expect(StepIdZ.safeParse(newStepId()).success).toBe(true)
  })
})
