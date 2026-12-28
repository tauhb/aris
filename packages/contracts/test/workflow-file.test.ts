// NC24 Task 13: tệp .aris-workflow.json (xuất, nhập, nối lại), 5 mẫu.
import { describe, expect, it } from 'vitest'
import { parseFormula } from '../src/formula/index.ts'
import { validateGraph, templatesOf, type Graph, type Step } from '../src/workflows.ts'
import { NEED_CAP, applyPicks, applyTablePick, columnNamesFor, convertColumnVars, fromFile, refIds, suggestPicks, toFile, WorkflowFileZ, type FileNames } from '../src/workflow-file.ts'
import { OPS_BY_TYPE, type ColumnType } from '../src/tables.ts'
import { WORKFLOW_TEMPLATES } from '../src/workflow-templates/index.ts'

const S = (id: string, kind: string, name: string, config: unknown): Step => ({ id, kind: kind as Step['kind'], name, config, pos: { x: 10, y: 20 } })
const E = (from: string, port: string, to: string) => ({ from, port, to })

// Mã gốc của space: không mã nào được sót trong tệp xuất.
const ID = {
  bot: 'bot_goc_111', table: 'tbl_goc_222', table2: 'tbl_goc_999', colA: 'c_ten_khach', colB: 'c_call_date', colC: 'c_trang_thai', optMoi: 'o_moi_777',
  chan: 'chan_goc_333', thread: 'thr_goc_444', conn: 'conn_goc_555', share: 'share_goc_666', u1: 'user_goc_aaa', u2: 'user_goc_bbb', room: 'room_goc_888',
}
const names: FileNames = {
  bot: { [ID.bot]: 'Bot chăm khách' }, table: { [ID.table]: 'Khách hàng', [ID.table2]: 'Việc cần làm' },
  column: { [ID.colA]: 'Tên khách', [ID.colB]: 'Ngày gọi', [ID.colC]: 'Trạng thái' }, option: { [ID.optMoi]: 'Mới' },
  channel: { [ID.chan]: 'Zalo cửa hàng' }, connector: { [ID.conn]: 'Máy chủ MCP' }, person: { [ID.u1]: 'Lan', [ID.u2]: 'Bảo' },
}

const sample = (): Graph => ({
  steps: [
    S('s_trig0001', 'trigger.channel', 'Tin kênh', { channelId: ID.chan, roomId: ID.room, match: { mode: 'any', value: '' }, guestsOnly: true }),
    S('s_read0001', 'table.read', 'Tìm khách', {
      tableId: ID.table, match: 'all', filters: [{ column: ID.colC, op: 'eq', value: ID.optMoi }, { column: ID.colC, op: 'eq', value: [ID.optMoi, 'Cũ'] }],
      sort: [{ column: ID.colB, dir: 'desc' }], limit: 20, columns: [ID.colA, ID.colB],
    }),
    S('s_calc0001', 'data.transform', 'Tính', { fields: [
      { key: 'ten', name: 'Tên', formula: `{{s_read0001.first.values.${ID.colA}}}` },
      { key: 'ds', name: 'Danh sách', formula: `NỐI(LẤY({{s_read0001.rows}}; "${ID.colA}"); ", ")` },
      { key: 'loc', name: 'Lọc', formula: `LỌC({{s_read0001.rows}}; "${ID.colC}"; "="; "${ID.optMoi}")` },
    ] }),
    S('s_bot00001', 'bot.task', 'Soạn', { botId: ID.bot, instruction: `Khách ${'{{s_read0001.first.values.' + ID.colA + '}}'} và {{s_read0001.rows.0.values.${ID.colB}}}`, fields: [], timeoutMin: 60 }),
    S('s_appr0001', 'wait.approval', 'Duyệt', { approvers: [ID.u1, ID.u2], proposal: 'Gửi {{s_bot00001.text}}', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 72 }),
    S('s_writ0001', 'table.write', 'Ghi', { tableId: ID.table2, mode: 'update_by_match', match: { columnId: ID.colA, value: `{{s_read0001.first.values.${ID.colA}}}` }, values: { [ID.colC]: ID.optMoi, [ID.colB]: '{{s_calc0001.ten}}' } }),
    S('s_send0001', 'send.message', 'Báo', { to: 'channel', channelId: ID.chan, threadId: ID.thread, text: 'Xong {{s_calc0001.ds}}' }),
    S('s_send0002', 'send.message', 'Báo người', { to: 'member', userIds: [ID.u1], text: 'ok' }),
    S('s_call0001', 'connector.call', 'Gọi', { connectorId: ID.conn, via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { ten: `{{s_read0001.first.values.${ID.colA}}}`, ds: [{ a: `x {{s_read0001.rows.0.values.${ID.colB}}}` }] } }),
  ],
  edges: [E('s_trig0001', 'next', 's_read0001'), E('s_read0001', 'found', 's_calc0001'), E('s_calc0001', 'done', 's_bot00001'), E('s_bot00001', 'done', 's_appr0001'),
    E('s_appr0001', 'approve', 's_writ0001'), E('s_writ0001', 'done', 's_send0001'), E('s_send0001', 'done', 's_send0002'), E('s_send0002', 'done', 's_call0001')],
})

const originals = Object.values(ID)
const columnsOf = (t: string) => (t === ID.table || t === ID.table2 ? [{ id: ID.colA, name: 'Tên khách' }, { id: ID.colB, name: 'Ngày gọi' }, { id: ID.colC, name: 'Trạng thái', options: [{ id: ID.optMoi, label: 'Mới' }] }] : [])
const head = { name: 'Chăm khách', description: 'Mẫu thử' }

describe('toFile', () => {
  it('không còn mã gốc nào trong JSON (biến, công thức, args, bộ lọc, nhãn cột chọn)', () => {
    const f = toFile(sample(), names, head)
    const json = JSON.stringify(f)
    for (const id of originals) expect(json, id).not.toContain(id)
    expect(WorkflowFileZ.safeParse(f).success).toBe(true)
    expect(f).toMatchObject({ format: 'aris-workflow', version: 1, name: 'Chăm khách', description: 'Mẫu thử' })
  })
  it('thay mã bằng tên: biến, chuỗi cột của LẤY/LỌC, bộ lọc, nhãn của cột chọn', () => {
    const f = toFile(sample(), names, head)
    const by = (id: string) => f.graph.steps.find((s) => s.id === id)!
    const calc = by('s_calc0001').config as { fields: Array<{ formula: string }> }
    expect(calc.fields[0]!.formula).toBe('{{s_read0001.first.values.Tên khách}}')
    expect(calc.fields[1]!.formula).toBe('NỐI(LẤY({{s_read0001.rows}}; "Tên khách"); ", ")')
    expect(calc.fields[2]!.formula).toBe('LỌC({{s_read0001.rows}}; "Trạng thái"; "="; "Mới")')
    const read = by('s_read0001').config as { tableId: string; filters: Array<{ column: string; value: unknown }>; sort: Array<{ column: string }>; columns: string[] }
    expect(read.tableId).toBe('')
    expect(read.filters.map((x) => x.value)).toEqual(['Mới', ['Mới', 'Cũ']])
    expect(read.filters[0]!.column).toBe('Trạng thái')
    expect(read.sort[0]!.column).toBe('Ngày gọi')
    expect(read.columns).toEqual(['Tên khách', 'Ngày gọi'])
    const write = by('s_writ0001').config as { match: { columnId: string; value: string }; values: Record<string, string> }
    expect(write.match.columnId).toBe('Tên khách')
    expect(write.match.value).toBe('{{s_read0001.first.values.Tên khách}}')
    expect(write.values).toEqual({ 'Trạng thái': 'Mới', 'Ngày gọi': '{{s_calc0001.ten}}' })
    expect((by('s_bot00001').config as { instruction: string }).instruction).toBe('Khách {{s_read0001.first.values.Tên khách}} và {{s_read0001.rows.0.values.Ngày gọi}}')
    expect((by('s_call0001').config as { args: unknown }).args).toEqual({ ten: '{{s_read0001.first.values.Tên khách}}', ds: [{ a: 'x {{s_read0001.rows.0.values.Ngày gọi}}' }] })
  })
  it('bỏ mã bot, bảng, kênh, phòng, luồng, người, kết nối; kết nối dùng chung thành của tôi; chỗ trống có nhãn ở needs', () => {
    const g = sample()
    ;(g.steps[8]!.config as { via: unknown }).via = { kind: 'shared', connectionId: ID.share }
    const f = toFile(g, names, head)
    const by = (id: string) => f.graph.steps.find((s) => s.id === id)!
    expect(by('s_trig0001').config).toMatchObject({ channelId: '', roomId: null })
    expect(by('s_bot00001').config).toMatchObject({ botId: '' })
    expect(by('s_appr0001').config).toMatchObject({ approvers: ['', ''] })
    expect(by('s_send0001').config).toMatchObject({ channelId: '', threadId: '' })
    expect(by('s_send0002').config).toMatchObject({ userIds: [''] })
    expect(by('s_call0001').config).toMatchObject({ connectorId: '', via: { kind: 'mine' } })
    expect(JSON.stringify(f)).not.toContain(ID.share)
    const need = (stepId: string, kind: string) => f.needs.filter((n) => n.stepId === stepId && n.kind === kind)
    expect(need('s_bot00001', 'bot')).toEqual([{ stepId: 's_bot00001', path: '/botId', kind: 'bot', name: 'Bot chăm khách', stepName: 'Soạn' }])
    expect(need('s_appr0001', 'person').map((n) => [n.path, n.name])).toEqual([['/approvers/0', 'Lan'], ['/approvers/1', 'Bảo']])
    expect(need('s_read0001', 'table')[0]).toMatchObject({ path: '/tableId', name: 'Khách hàng' })
    expect(need('s_trig0001', 'channel')[0]).toMatchObject({ path: '/channelId', name: 'Zalo cửa hàng' })
    expect(need('s_call0001', 'connector')[0]).toMatchObject({ path: '/connectorId', name: 'Máy chủ MCP' })
    expect(need('s_read0001', 'column').map((n) => n.name)).toContain('Trạng thái')
  })
  it('không đổi đồ gốc', () => {
    const g = sample()
    const before = JSON.stringify(g)
    toFile(g, names, head)
    expect(JSON.stringify(g)).toBe(before)
  })
  it('tên cột có dấu chấm hay ngoặc không làm vỡ biến', () => {
    const g = sample()
    const nm: FileNames = { ...names, column: { ...names.column, [ID.colA]: 'Tên.khách {x}' } }
    const f = toFile(g, nm, head)
    const calc = f.graph.steps.find((s) => s.id === 's_calc0001')!.config as { fields: Array<{ formula: string }> }
    expect(calc.fields[0]!.formula).toBe('{{s_read0001.first.values.Tên khách x}}')
  })
  it('refIds liệt kê mã bot, bảng, kênh, kết nối, người', () => {
    const r = refIds(sample())
    expect(r.bot).toEqual([ID.bot])
    expect(r.table.sort()).toEqual([ID.table, ID.table2].sort())
    expect(r.channel).toEqual([ID.chan])
    expect(r.connector).toEqual([ID.conn])
    expect(r.person.sort()).toEqual([ID.u1, ID.u2].sort())
  })
})

describe('fromFile', () => {
  const file = () => JSON.stringify(toFile(sample(), names, head))

  it('xuất rồi nhập ra đồ tương đương: mã bước mới, nối lại bằng applyPicks', () => {
    const { graph, needs } = fromFile(file())
    const oldIds = sample().steps.map((s) => s.id)
    expect(graph.steps.map((s) => s.id).some((x) => oldIds.includes(x))).toBe(false)
    expect(new Set(graph.steps.map((s) => s.id)).size).toBe(graph.steps.length)
    for (const s of graph.steps) expect(s.id).toMatch(/^s_[a-z0-9]{8}$/)
    expect(needs.length).toBeGreaterThan(5)
    // nối lại: chọn đúng các mã gốc
    const picks = needs.filter((n) => n.kind !== 'column' && n.kind !== 'note').map((n) => ({ stepId: n.stepId, path: n.path, id: Object.entries(names[n.kind]!).find(([, nm]) => nm === n.name)![0] }))
    const bound = applyPicks(graph, picks, columnsOf)
    expect(bound.warnings).toEqual([expect.stringContaining('Cũ')]) // 'Cũ' không phải lựa chọn nào của cột
    // đổi mã bước cũ → mới trong đồ gốc rồi so
    const map = new Map(sample().steps.map((s, i) => [s.id, graph.steps[i]!.id]))
    let want = JSON.stringify(sample())
    for (const [o, n] of map) want = want.split(o).join(n)
    want = want.split(ID.optMoi).join('Mới') // nhãn của cột chọn thay cho mã lựa chọn (applyPicks đổi lại ở bộ lọc, nên bộ lọc giữ mã)
    want = want.replace(/"value":"Mới"/, `"value":"${ID.optMoi}"`).replace(/"value":\["Mới","Cũ"\]/, `"value":["${ID.optMoi}","Cũ"]`)
    const wantG = JSON.parse(want) as Graph
    // thread/roomId không có tên để nối lại: người dùng chọn lại
    for (const s of wantG.steps) {
      if (s.kind === 'trigger.channel') (s.config as { roomId: unknown }).roomId = null
      if (s.kind === 'send.message' && (s.config as { to: string }).to === 'channel') (s.config as { threadId: string }).threadId = ''
    }
    expect(bound.graph).toEqual(wantG)
  })

  it('không nối được cột thì cảnh báo và giữ tên', () => {
    const { graph, needs } = fromFile(file())
    const tablePicks = needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
    const out = applyPicks(graph, tablePicks, () => [{ id: 'c_khac', name: 'Cột khác' }])
    expect(out.warnings.length).toBeGreaterThan(0)
    expect(JSON.stringify(out.graph)).toContain('Tên khách')
  })

  it('tên cột trùng thì không nối và cảnh báo', () => {
    const { graph, needs } = fromFile(file())
    const tablePicks = needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
    const out = applyPicks(graph, tablePicks, () => [{ id: 'c_1', name: 'Tên khách' }, { id: 'c_2', name: 'tên khách' }, { id: ID.colB, name: 'Ngày gọi' }, { id: ID.colC, name: 'Trạng thái' }])
    expect(out.warnings.some((w) => w.includes('Tên khách'))).toBe(true)
    expect(JSON.stringify(out.graph)).not.toContain('c_1')
  })

  it('file xuất từ tệp lạ: mã thật trong chỗ trống bị bỏ, không tin', () => {
    const f = JSON.parse(file()) as { graph: { steps: Array<{ id: string; kind: string; config: Record<string, unknown> }> } }
    f.graph.steps.find((s) => s.kind === 'bot.task')!.config.botId = 'bot_cua_nguoi_khac'
    f.graph.steps.find((s) => s.kind === 'connector.call')!.config.via = { kind: 'shared', connectionId: 'conn_la' }
    f.graph.steps.find((s) => s.kind === 'wait.approval')!.config.approvers = ['u_la']
    const { graph, needs } = fromFile(JSON.stringify(f))
    const json = JSON.stringify(graph)
    expect(json).not.toContain('bot_cua_nguoi_khac')
    expect(json).not.toContain('conn_la')
    expect(json).not.toContain('u_la')
    expect(needs.some((n) => n.kind === 'bot')).toBe(true)
  })

  it('từ chối: không phải JSON, sai format, version 2, quá 1 MB, __proto__, 61 bước', () => {
    expect(() => fromFile('không phải json')).toThrow(/JSON/)
    expect(() => fromFile(JSON.stringify({ ...JSON.parse(file()), format: 'khac' }))).toThrow(/tệp quy trình/)
    expect(() => fromFile(JSON.stringify({ ...JSON.parse(file()), version: 2 }))).toThrow(/phiên bản/)
    expect(() => fromFile('x'.repeat(1024 * 1024 + 1))).toThrow(/1 MB/)
    expect(() => fromFile(file().replace('"graph":{', '"graph":{"__proto__":{"x":1},'))).toThrow(/không được phép/)
    const many = JSON.parse(file()) as { graph: { steps: Array<{ id: string; name: string }> } }
    const base = many.graph.steps[0]!
    many.graph.steps = Array.from({ length: 61 }, (_, i) => ({ ...base, id: `s_${String(i).padStart(8, '0')}`, name: `B${i}` }))
    expect(() => fromFile(JSON.stringify(many))).toThrow(/60/)
    expect(() => fromFile(null)).toThrow()
    expect(() => fromFile({ format: 'aris-workflow', version: 1, name: '', graph: { steps: [], edges: [] }, needs: [] })).toThrow()
  })

  it('đường nối tới bước không có thì từ chối bằng lời tiếng Việt', () => {
    const f = JSON.parse(file()) as { graph: { edges: Array<{ to: string }> } }
    f.graph.edges[0]!.to = 's_khongco1'
    expect(() => fromFile(JSON.stringify(f))).toThrow(/không có/)
  })
})

describe('suggestPicks', () => {
  it('chỉ gợi ý khi trùng tên duy nhất (không phân biệt hoa thường, dấu cách thừa)', () => {
    const needs = [
      { stepId: 's_a0000001', path: '/botId', kind: 'bot' as const, name: 'Bot chăm khách' },
      { stepId: 's_a0000002', path: '/botId', kind: 'bot' as const, name: 'Bot trùng' },
      { stepId: 's_a0000003', path: '/botId', kind: 'bot' as const, name: 'Không có' },
      { stepId: 's_a0000004', path: '/tableId', kind: 'table' as const, name: 'Khách hàng' },
      { stepId: 's_a0000005', path: '/botId', kind: 'bot' as const, name: '' },
    ]
    const out = suggestPicks(needs, { bot: [{ id: 'b1', name: ' bot  Chăm khách ' }, { id: 'b2', name: 'Bot trùng' }, { id: 'b3', name: 'bot trùng' }], table: [{ id: 't1', name: 'Khách hàng' }] })
    expect(out).toEqual([{ need: 0, id: 'b1', name: ' bot  Chăm khách ' }, { need: 3, id: 't1', name: 'Khách hàng' }])
  })
})

describe('5 mẫu', () => {
  it('đủ 5 mẫu, mã duy nhất', () => {
    expect(WORKFLOW_TEMPLATES.map((t) => t.id)).toEqual(['customer-request', 'customer-reminder', 'expense-approval', 'morning-digest', 'channel-to-task'])
  })
  for (const t of WORKFLOW_TEMPLATES) {
    it(`${t.id}: qua schema, nhập được, validateGraph chỉ còn MISSING_CONFIG ở chỗ trống`, () => {
      expect(WorkflowFileZ.safeParse(t.file).success).toBe(true)
      const { graph, needs } = fromFile(t.file)
      const issues = validateGraph(graph)
      expect(issues.map((i) => i.code).filter((c) => c !== 'MISSING_CONFIG')).toEqual([])
      expect(issues.length).toBeGreaterThan(0)
      // mỗi chỗ trống (không phải cột) có nhãn ở needs
      for (const n of needs.filter((x) => x.kind !== 'column')) {
        const step = graph.steps.find((s) => s.id === n.stepId)!
        const at = n.path.split('/').slice(1).reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], step.config)
        expect(at === '' || at === null, `${t.id} ${n.path}`).toBe(true)
        expect(n.name.length, `${t.id} nhãn ${n.path}`).toBeGreaterThan(0)
      }
      for (const s of graph.steps) for (const x of templatesOf(s)) if (s.kind === 'data.transform') expect(() => parseFormula(x), `${t.id} ${x}`).not.toThrow()
    })
  }
})

describe('vòng 1', () => {
  const lone = (steps: Step[], edges: Graph['edges'] = []): Graph => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), ...steps], edges })
  const cfgOf = (f: ReturnType<typeof toFile>, id: string) => f.graph.steps.find((x) => x.id === id)!.config as Record<string, any>

  it('I1: khoá lạ của config bị bỏ khi xuất và khi nhập (to reply kèm channelId, userIds)', () => {
    const g = lone([S('s_send0001', 'send.message', 'Trả lời', { to: 'reply', text: 'ok', channelId: ID.chan, userIds: [ID.u1], rac: ID.bot }), S('s_bot00001', 'bot.task', 'Bot', { botId: ID.bot, instruction: 'x', fields: [], timeoutMin: 5, thua: ID.table })])
    const f = toFile(g, names, head)
    expect(cfgOf(f, 's_send0001')).toEqual({ to: 'reply', text: 'ok' })
    expect(cfgOf(f, 's_bot00001')).not.toHaveProperty('thua')
    const raw = JSON.parse(JSON.stringify(f))
    raw.graph.steps[1].config.userIds = ['u_la']
    raw.graph.steps[1].config.unknownKey = 'x'
    const back = fromFile(raw)
    expect(JSON.stringify(back.graph)).not.toContain('u_la')
    expect(JSON.stringify(back.graph)).not.toContain('unknownKey')
  })

  it('I1: giá trị lọc/ghi của cột Người bỏ trống kèm need person, giữ biến', () => {
    const nm: FileNames = { ...names, column: { ...names.column, c_person: 'Người phụ trách' }, columnType: { c_person: 'person', [ID.colA]: 'text' } }
    const g = lone([
      S('s_read0001', 'table.read', 'Tìm', { tableId: ID.table, match: 'all', filters: [{ column: 'c_person', op: 'any_of', value: [ID.u1, 'me', '{{s_trig0001.nguoi}}'] }, { column: ID.colA, op: 'eq', value: ID.u2 }], sort: [], limit: 5, columns: [] }),
      S('s_writ0001', 'table.write', 'Ghi', { tableId: ID.table, mode: 'add', values: { c_person: ID.u2, [ID.colA]: 'Lan' } }),
    ])
    const f = toFile(g, nm, head)
    expect(cfgOf(f, 's_read0001').filters[0].value).toEqual(['', 'me', '{{s_trig0001.nguoi}}'])
    expect(f.needs.filter((n) => n.stepId === 's_read0001' && n.kind === 'person')).toEqual([{ stepId: 's_read0001', path: '/filters/0/value/0', kind: 'person', name: 'Lan', stepName: 'Tìm' }])
    expect(cfgOf(f, 's_writ0001').values).not.toHaveProperty('Người phụ trách') // bỏ khoá: '' ở ô Người là xoá người
    expect(f.needs.some((n) => n.stepId === 's_writ0001' && n.kind === 'note' && n.path === '/values/Người phụ trách' && n.name.includes('Bảo'))).toBe(true)
    expect(JSON.stringify(f)).not.toContain(ID.u1)
    // nhập: chọn người điền được vào chỗ trống
    const { graph, needs } = fromFile(f)
    const i = needs.findIndex((n) => n.kind === 'person' && n.path === '/filters/0/value/0')
    const out = applyPicks(graph, [{ stepId: needs[i]!.stepId, path: needs[i]!.path, id: ID.u1, kind: 'person' }], () => [])
    expect((out.graph.steps.find((x) => x.kind === 'table.read')!.config as any).filters[0].value[0]).toBe(ID.u1)
  })

  it('I1: mã cột không tra được tên thành "Cột không còn"; không sót mã c_...', () => {
    const g = lone([
      S('s_read0001', 'table.read', 'Tìm', { tableId: ID.table, match: 'all', filters: [{ column: 'c_cu1', op: 'eq', value: 'x' }], sort: [{ column: 'c_cu2', dir: 'asc' }], limit: 5, columns: ['c_cu3'] }),
      S('s_calc0001', 'data.transform', 'Tính', { fields: [{ key: 'a', name: 'A', formula: 'LẤY({{s_read0001.rows}}; "c_cu4")' }, { key: 'b', name: 'B', formula: '{{s_read0001.first.values.c_cu5}}' }] }),
      S('s_writ0001', 'table.write', 'Ghi', { tableId: ID.table, mode: 'add', values: { c_cu6: 'x' } }),
    ], [E('s_trig0001', 'next', 's_read0001')])
    const json = JSON.stringify(toFile(g, names, head))
    for (const k of ['c_cu1', 'c_cu2', 'c_cu3', 'c_cu4', 'c_cu5', 'c_cu6']) expect(json, k).not.toContain(k)
    expect(json).toContain('Cột không còn')
  })

  it('I1: lá chuỗi trong args trùng mã đã biết bị bỏ; quét mọi mã, kể cả khoá', () => {
    const g = lone([S('s_call0001', 'connector.call', 'Gọi', { connectorId: ID.conn, via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { chu: ID.u1, bang: ID.table2, kenh: ID.chan, cot: ID.colA, nhan: ID.optMoi, bot: ID.bot, [ID.u2]: 'khoá là mã người', ds: [ID.table], viet: 'Gửi cho anh Lan' } })])
    const f = toFile(g, names, head)
    const json = JSON.stringify(f)
    for (const id of originals) expect(json, id).not.toContain(id)
    expect(cfgOf(f, 's_call0001').args).toMatchObject({ chu: '', bang: '', kenh: '', cot: 'Tên khách', nhan: 'Mới', bot: '', ds: [''], viet: 'Gửi cho anh Lan' })
  })

  it('I1: email literal bỏ trống kèm cảnh báo, giữ biến', () => {
    const g = lone([S('s_send0001', 'send.message', 'Thư', { to: 'email', address: 'khach@x.vn', subject: 'Chào', text: 'a' }), S('s_wait0001', 'wait.email', 'Chờ', { to: '{{s_trig0001.mail}}', subject: 's', body: 'b', hours: 1 }), S('s_wait0002', 'wait.email', 'Chờ 2', { to: 'a@b.vn', subject: 's', body: 'b', hours: 1 })])
    const w: string[] = []
    const f = toFile(g, names, head, w)
    expect(cfgOf(f, 's_send0001').address).toBe('')
    expect(cfgOf(f, 's_wait0001').to).toBe('{{s_trig0001.mail}}')
    expect(cfgOf(f, 's_wait0002').to).toBe('')
    expect(JSON.stringify(f)).not.toContain('@')
    expect(w.filter((x) => x.includes('email')).length).toBe(2)
  })

  it('I5, M6: threadId chỉ xoá mã literal; roomId bỏ thành need; có cảnh báo', () => {
    const g = lone([S('s_send0001', 'send.message', 'A', { to: 'channel', channelId: ID.chan, threadId: ID.thread, text: 'x' }), S('s_send0002', 'send.message', 'B', { to: 'channel', channelId: ID.chan, threadId: '{{s_trig0001.thread}}', text: 'x' }),
      S('s_writ0001', 'table.write', 'Ghi', { tableId: ID.table, mode: 'update_by_id', rowId: 'row-literal-1', values: {} })])
    const w: string[] = []
    const f = toFile(g, names, head, w)
    expect(cfgOf(f, 's_send0001').threadId).toBe('')
    expect(cfgOf(f, 's_send0002').threadId).toBe('{{s_trig0001.thread}}')
    expect(w.some((x) => x.includes('luồng'))).toBe(true)
    expect(w.some((x) => x.includes('dòng'))).toBe(true)
    const t = toFile(sample(), names, head, w)
    expect(t.needs.some((n) => n.stepId === 's_trig0001' && n.path === '/roomId')).toBe(true)
    expect(w.some((x) => x.includes('phòng'))).toBe(true)
  })

  it('M5: kết nối dùng chung đổi thành của tôi có cảnh báo', () => {
    const g = sample()
    ;(g.steps[8]!.config as { via: unknown }).via = { kind: 'shared', connectionId: ID.share }
    const w: string[] = []
    toFile(g, names, head, w)
    expect(w.some((x) => x.includes('dùng chung'))).toBe(true)
  })

  it('M1: needs không vượt trần dù nhiều cột', () => {
    const values = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`c_k${i}`, 'x']))
    const nm: FileNames = { column: Object.fromEntries(Object.keys(values).map((k) => [k, `Cột ${k}`])) }
    const g = lone(Array.from({ length: 12 }, (_, i) => S(`s_w${String(i).padStart(7, '0')}`, 'table.write', `Ghi ${i}`, { tableId: 't', mode: 'add', values })))
    const f = toFile(g, nm, head)
    expect(f.needs.length).toBeLessThanOrEqual(NEED_CAP)
    expect(WorkflowFileZ.safeParse(f).success).toBe(true)
  })

  it('M2: công thức dài quá sau khi đổi thành tên có cảnh báo', () => {
    const long = `{{s_read0001.first.values.${ID.colA}}}`.repeat(70)
    const g = lone([S('s_calc0001', 'data.transform', 'Tính', { fields: [{ key: 'a', name: 'A', formula: long }] })])
    const nm: FileNames = { column: { [ID.colA]: 'Tên khách hàng rất dài dòng' } }
    const w: string[] = []
    toFile(g, nm, head, w)
    expect(w.some((x) => x.includes('công thức'))).toBe(true)
  })

  it('M3: ký tự NUL từ chối bằng lời Việt; cấu hình lạ không gây TypeError', () => {
    const f = JSON.parse(JSON.stringify(toFile(sample(), names, head))) as any
    f.name = 'a\u0000b'
    expect(() => fromFile(f)).toThrow(/ký tự không hợp lệ/)
    const g = lone([S('s_if000001', 'logic.if', 'Rẽ', { mode: 'all', conditions: [null, 5] }), S('s_sw000001', 'logic.switch', 'Chọn', { value: 'x', cases: [null] }), S('s_tr000001', 'table.read', 'Đọc', { tableId: 't', filters: [null, 'x'], sort: [7], columns: [null] })])
    for (const run of [() => toFile(g, names, head), () => fromFile({ format: 'aris-workflow', version: 1, name: 'x', description: '', graph: g, needs: [] })]) {
      try { run() } catch (e) { expect((e as Error).constructor.name).toBe('WorkflowFileError') }
    }
  })

  it('M4, m1: công thức đổi bằng AST; chuỗi khác trùng mã cột hoặc lựa chọn cũng đổi, chuỗi thường giữ', () => {
    const g = lone([S('s_calc0001', 'data.transform', 'Tính', { fields: [{ key: 'a', name: 'A', formula: `GHÉP("${ID.colA}"; LẤY({{s_read0001.rows}}; "${ID.colA}"))` }] })])
    const f = toFile(g, names, head)
    expect((cfgOf(f, 's_calc0001').fields[0] as { formula: string }).formula).toBe(`GHÉP("Tên khách"; LẤY({{s_read0001.rows}}; "Tên khách"))`)
  })

  it('I4: nhãn lựa chọn trong bộ lọc nối lại thành mã; không thấy hoặc trùng nhãn thì cảnh báo', () => {
    const src = toFile(sample(), names, head)
    const { graph, needs } = fromFile(src)
    const tp = needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
    const ok = applyPicks(graph, tp, columnsOf)
    const read = ok.graph.steps.find((x) => x.kind === 'table.read')!.config as any
    expect(read.filters.map((f: any) => f.value)).toEqual([ID.optMoi, [ID.optMoi, 'Cũ']].map((v) => v))
    expect(ok.warnings.some((m) => m.includes('Cũ'))).toBe(true)
    const dup = applyPicks(graph, tp, (t) => columnsOf(t).map((c) => (c.id === ID.colC ? { ...c, options: [{ id: 'o_1', label: 'Mới' }, { id: 'o_2', label: 'mới' }] } : c)))
    expect(dup.warnings.some((m) => m.includes('Mới'))).toBe(true)
    // kích hoạt dòng bảng
    const t = lone([S('s_row00001', 'trigger.table_row', 'Dòng', { tableId: '', filters: [{ column: 'Trạng thái', op: 'is', value: 'Mới' }] })])
    t.steps.shift()
    const r = applyPicks(t, [{ stepId: 's_row00001', path: '/tableId', id: ID.table }], columnsOf)
    expect((r.graph.steps[0]!.config as any).filters[0]).toMatchObject({ column: ID.colC, value: ID.optMoi })
  })

  it('NC25b: cột theo dõi (watch) của kích hoạt dòng bảng đi qua tệp bằng tên cột và nối lại thành mã', () => {
    const g = lone([S('s_row00001', 'trigger.table_row', 'Dòng', { tableId: ID.table, filters: [], on: 'updated', watch: [ID.colC, ID.colA] })])
    g.steps.shift()
    const f = toFile(g, names, head)
    expect(JSON.stringify(f)).not.toContain(ID.colC)
    expect((f.graph.steps[0]!.config as any).watch).toEqual(['Trạng thái', 'Tên khách'])
    expect((f.graph.steps[0]!.config as any).on).toBe('updated')
    const t = fromFile(f).graph
    const r = applyTablePick(t, t.steps[0]!.id, { id: ID.table, columns: columnsOf(ID.table) })
    expect((r.graph.steps[0]!.config as any).watch).toEqual([ID.colC, ID.colA])
  })

  it('NC25b: {{Dòng.before.cols.<mã>}} và on/watch xuất, nhập giữ đúng (biến theo tên bước, mã cột nối lại)', () => {
    const g = lone([
      S('s_row00001', 'trigger.table_row', 'Dòng', { tableId: ID.table, filters: [], on: 'both', watch: [ID.colC] }),
      S('s_send0002', 'send.message', 'Báo người', { to: 'member', userIds: [ID.u1], text: `Cũ {{s_row00001.before.cols.${ID.colC}}} mới {{s_row00001.cols.${ID.colC}}}` }),
    ])
    g.steps.shift()
    const f = toFile(g, names, head)
    const text = (f.graph.steps[1]!.config as any).text as string
    expect(text).not.toContain(ID.colC)
    expect(text).toMatch(/before\.cols\.Trạng thái/)
    const t = fromFile(f).graph
    const trig = t.steps[0]!
    const r = applyTablePick(t, trig.id, { id: ID.table, columns: columnsOf(ID.table) })
    expect((r.graph.steps[0]!.config as any)).toMatchObject({ on: 'both', watch: [ID.colC] })
    const back = (r.graph.steps[1]!.config as any).text as string
    expect(back).toContain(`{{${trig.id}.before.cols.${ID.colC}}}`)
    expect(back).toContain(`{{${trig.id}.cols.${ID.colC}}}`)
  })

  it('I6: applyTablePick điền bảng đang trống, nối lại cột, giữ filters/sort/columns/values', () => {
    const g = fromFile(toFile(sample(), names, head)).graph
    const read = g.steps.find((x) => x.kind === 'table.read')!
    const out = applyTablePick(g, read.id, { id: ID.table, columns: columnsOf(ID.table) })
    const cfg = out.graph.steps.find((x) => x.id === read.id)!.config as any
    expect(cfg).toMatchObject({ tableId: ID.table, sort: [{ column: ID.colB }], columns: [ID.colA, ID.colB], filters: [{ column: ID.colC, value: ID.optMoi }, { column: ID.colC }] })
    expect(out.warnings).toEqual([expect.stringContaining('Cũ')])
    // chỉ một bước: bước ghi vẫn còn tên cột và bảng trống
    const w = out.graph.steps.find((x) => x.kind === 'table.write')!.config as any
    expect(w.tableId).toBe('')
    expect(w.match.columnId).toBe('Tên khách')
    // biến của bước khác trỏ tới bước vừa chọn bảng được nối
    expect(JSON.stringify(out.graph)).toContain(`${read.id}.first.values.${ID.colA}`)
    // không ghi đè bảng đã có
    const again = applyTablePick(out.graph, read.id, { id: 'tbl_khac', columns: [] })
    expect((again.graph.steps.find((x) => x.id === read.id)!.config as any).tableId).toBe(ID.table)
  })

  it('I2, I3: bộ lọc của mọi mẫu dùng phép so hợp kiểu cột khai trong mẫu', () => {
    const types: Record<string, Record<string, ColumnType>> = {
      'customer-reminder': { 'Lần liên hệ cuối': 'date' }, 'morning-digest': { 'Hạn': 'date', 'Trạng thái': 'select' },
    }
    for (const t of WORKFLOW_TEMPLATES) {
      for (const st of t.file.graph.steps) {
        const c = st.config as { filters?: Array<{ column: string; op: string }> }
        if (!Array.isArray(c.filters)) continue
        for (const f of c.filters) {
          const ty = types[t.id]?.[f.column]
          expect(ty, `${t.id}: cột ${f.column} chưa khai kiểu`).toBeTruthy()
          expect(OPS_BY_TYPE[ty!], `${t.id}: ${f.op} không hợp kiểu ${ty}`).toContain(f.op)
        }
      }
    }
  })

  it('M8, M10: nhãn cột nêu rõ kiểu cột; bot Tổng hợp nhận danh sách có tên, không nhận rows thô', () => {
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === 'morning-digest')!
    expect(t.file.needs.filter((n) => n.kind === 'column').every((n) => /kiểu/.test(n.hint ?? ''))).toBe(true)
    const bot = t.file.graph.steps.find((x) => x.kind === 'bot.task')!.config as { instruction: string }
    expect(bot.instruction).not.toMatch(/\.rows\}\}/)
  })
})

describe('vòng 2', () => {
  const lone = (steps: Step[], edges: Graph['edges'] = []): Graph => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), ...steps], edges })
  const read = (id: string, name: string, over: Record<string, unknown> = {}) => S(id, 'table.read', name, { tableId: '', match: 'all', filters: [], sort: [], limit: 5, columns: [], ...over })
  const calc = (id: string, name: string, formula: string) => S(id, 'data.transform', name, { fields: [{ key: 'a', name: 'A', formula }] })
  const formulaOf = (g: Graph, id: string) => ((g.steps.find((x) => x.id === id)!.config as any).fields[0].formula as string)
  const cfgOf = (f: ReturnType<typeof toFile>, id: string) => f.graph.steps.find((x) => x.id === id)!.config as Record<string, any>

  it('N1: đồ dạng tên (đầu biến là tên bước) cũng nối được cột, cả trong công thức', () => {
    const g = lone([read('s_read0001', 'Tìm khách', { filters: [{ column: 'Tên khách', op: 'eq', value: 'x' }] }), calc('s_calc0001', 'Tính', 'NỐI(LẤY({{Tìm khách.rows}}; "Tên khách"); ",")'),
      S('s_bot00001', 'bot.task', 'Bot', { botId: '', instruction: 'K {{Tìm khách.first.values.Tên khách}}', fields: [], timeoutMin: 5 })])
    const out = applyTablePick(g, 's_read0001', { id: 't1', columns: [{ id: 'c_a', name: 'Tên khách' }] })
    expect(out.warnings).toEqual([])
    expect(formulaOf(out.graph, 's_calc0001')).toBe('NỐI(LẤY({{Tìm khách.rows}}; "c_a"); ",")')
    expect((out.graph.steps[3]!.config as any).instruction).toBe('K {{Tìm khách.first.values.c_a}}')
    expect((out.graph.steps[1]!.config as any).filters[0].column).toBe('c_a')
  })

  it('N2: hai bước Tìm dòng cùng tên cột: chọn lần lượt, chỉ nối đúng bước; công thức trộn thì để yên', () => {
    const g = lone([read('s_read0001', 'A'), read('s_read0002', 'B'), calc('s_calc0001', 'CA', 'LẤY({{s_read0001.rows}}; "Tên")'), calc('s_calc0002', 'CB', 'LẤY({{s_read0002.rows}}; "Tên")'),
      calc('s_calc0003', 'CC', 'GHÉP(LẤY({{s_read0001.rows}}; "Tên"); LẤY({{s_read0002.rows}}; "Tên"))'), calc('s_calc0004', 'CD', 'LẤY(LỌC({{s_read0001.rows}}; "Tên"; "="; "x"); "Tên")')])
    const one = applyTablePick(g, 's_read0001', { id: 't1', columns: [{ id: 'c_1', name: 'Tên' }] })
    expect(formulaOf(one.graph, 's_calc0001')).toBe('LẤY({{s_read0001.rows}}; "c_1")')
    expect(formulaOf(one.graph, 's_calc0002')).toBe('LẤY({{s_read0002.rows}}; "Tên")')
    expect(formulaOf(one.graph, 's_calc0003')).toBe('GHÉP(LẤY({{s_read0001.rows}}; "c_1"); LẤY({{s_read0002.rows}}; "Tên"))')
    expect(formulaOf(one.graph, 's_calc0004')).toBe('LẤY(LỌC({{s_read0001.rows}}; "c_1"; "="; "x"); "c_1")')
    expect(one.warnings).toEqual([])
    const two = applyTablePick(one.graph, 's_read0002', { id: 't2', columns: [{ id: 'c_2', name: 'Tên' }] })
    expect(formulaOf(two.graph, 's_calc0002')).toBe('LẤY({{s_read0002.rows}}; "c_2")')
    expect(formulaOf(two.graph, 's_calc0003')).toBe('GHÉP(LẤY({{s_read0001.rows}}; "c_1"); LẤY({{s_read0002.rows}}; "c_2"))')
    // biến nằm ở đối số khác: không có bước nào thuộc bảng đã chọn thì để yên
    const mix = lone([read('s_read0001', 'A'), read('s_read0002', 'B'), calc('s_calc0001', 'C', 'LẤY({{s_read0001.rows}}; "Tên") & {{s_read0002.count}}')])
    expect(formulaOf(applyTablePick(mix, 's_read0002', { id: 't2', columns: [{ id: 'c_2', name: 'Tên' }] }).graph, 's_calc0001')).toBe('LẤY({{s_read0001.rows}}; "Tên") & {{s_read0002.count}}')
  })

  it('N3: bộ lọc rỗng với phép cần giá trị là MISSING_CONFIG; empty/not_empty thì không', () => {
    const mk = (kind: string, filters: unknown[]) => lone([S('s_x0000001', kind, 'L', kind === 'table.read' ? { tableId: 't', match: 'all', filters, sort: [], limit: 5, columns: [] } : { tableId: 't', filters })], [E('s_trig0001', 'next', 's_x0000001')])
    const bad = (g: Graph) => validateGraph(g).filter((i) => i.code === 'MISSING_CONFIG').map((i) => i.message)
    for (const kind of ['table.read', 'trigger.table_row']) {
      const g = kind === 'table.read' ? mk(kind, [{ column: 'c_a', op: 'eq', value: '' }]) : { steps: [S('s_x0000001', kind, 'L', { tableId: 't', filters: [{ column: 'c_a', op: 'eq', value: '' }] })], edges: [] }
      expect(bad(g).some((m) => m.includes('bộ lọc')), kind).toBe(true)
      const g2 = kind === 'table.read' ? mk(kind, [{ column: 'c_a', op: 'any_of', value: [] }, { column: 'c_a', op: 'eq' }]) : { steps: [S('s_x0000001', kind, 'L', { tableId: 't', filters: [{ column: 'c_a', op: 'eq' }] })], edges: [] }
      expect(bad(g2).some((m) => m.includes('bộ lọc')), kind).toBe(true)
      const ok = kind === 'table.read' ? mk(kind, [{ column: 'c_a', op: 'empty' }, { column: 'c_a', op: 'eq', value: 'x' }, { column: 'c_a', op: 'eq', value: '{{s_trig0001.x}}' }]) : { steps: [S('s_x0000001', kind, 'L', { tableId: 't', filters: [{ column: 'c_a', op: 'not_empty' }] })], edges: [] }
      expect(bad(ok).some((m) => m.includes('bộ lọc')), kind).toBe(false)
    }
  })

  it('N3: ghi bảng giữ nghĩa của "" chủ ý; ô Người bỏ khoá kèm cảnh báo và ghi chú', () => {
    const nm: FileNames = { column: { c_person: 'Người', c_ten: 'Tên' }, columnType: { c_person: 'person', c_ten: 'text' }, person: { [ID.u1]: 'Lan' } }
    const g = lone([S('s_writ0001', 'table.write', 'Ghi', { tableId: ID.table, mode: 'add', values: { c_person: ID.u1, c_ten: '' } })])
    const w: string[] = []
    const f = toFile(g, nm, head, w)
    expect(cfgOf(f, 's_writ0001').values).toEqual({ Tên: '' })
    expect(w.some((x) => x.includes('Người'))).toBe(true)
    expect(f.needs.find((n) => n.kind === 'note')).toMatchObject({ path: '/values/Người' })
    const back = fromFile(JSON.parse(JSON.stringify(f)))
    expect((back.graph.steps[1]!.config as any).values).toEqual({ Tên: '' })
    // tệp lạ cài mã người vào ô Người: nhập bỏ khoá
    const raw = JSON.parse(JSON.stringify(f))
    raw.graph.steps[1].config.values.Người = 'user_la'
    raw.needs.push({ stepId: 's_writ0001', path: '/values/Người', kind: 'person', name: '' })
    expect(JSON.stringify(fromFile(raw).graph)).not.toContain('user_la')
  })

  it('N4: chỉ cắt needs cột (có cảnh báo); chỗ trống thường giữ đủ 60 bước x 50; nhập bù need cho ô bắt buộc đang trống', () => {
    const values = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`c_k${i}`, 'x']))
    const nm: FileNames = { column: Object.fromEntries(Object.keys(values).map((k) => [k, `Cột ${k}`])) }
    const g: Graph = { steps: [S('s_trig0001', 'trigger.manual', 'T', { fields: [] }), ...Array.from({ length: 59 }, (_, i) => S(`s_w${String(i).padStart(7, '0')}`, 'table.write', `Ghi ${i}`, { tableId: 't', mode: 'add', values }))], edges: [] }
    const w: string[] = []
    const f = toFile(g, nm, head, w)
    expect(f.needs.filter((n) => n.kind === 'table')).toHaveLength(59)
    expect(w.some((x) => x.includes('cột'))).toBe(true)
    expect(WorkflowFileZ.safeParse(f).success).toBe(true)
    const apr = lone(Array.from({ length: 59 }, (_, i) => S(`s_a${String(i).padStart(7, '0')}`, 'wait.approval', `Duyệt ${i}`, { approvers: Array.from({ length: 20 }, (_, j) => `u${j}`), proposal: 'p', choices: [{ key: 'approve', name: 'D' }], hours: 1 })))
    const f2 = toFile(apr, { person: Object.fromEntries(Array.from({ length: 20 }, (_, j) => [`u${j}`, `N${j}`])) }, head)
    expect(f2.needs.filter((n) => n.kind === 'person')).toHaveLength(59 * 20)
    const raw = JSON.parse(JSON.stringify(toFile(lone([S('s_bot00001', 'bot.task', 'Bot', { botId: '', instruction: 'x', fields: [], timeoutMin: 5 })]), {}, head)))
    expect(fromFile(raw).needs).toEqual([expect.objectContaining({ kind: 'bot', path: '/botId' })])
  })

  it('m1: chuỗi trong công thức trùng mã cột hoặc lựa chọn đổi, chuỗi thường giữ', () => {
    const g = lone([calc('s_calc0001', 'C', `GHÉP("${ID.colA}"; "${ID.optMoi}"; "chữ thường")`)])
    expect(formulaOf(toFile(g, names, head).graph as Graph, 's_calc0001')).toBe('GHÉP("Tên khách"; "Mới"; "chữ thường")')
  })

  it('m2: via luôn đúng khoá; nhánh lạ bỏ khoá mang mã; lọc khoá trong filters[] và fields[]', () => {
    const g = lone([
      S('s_call0001', 'connector.call', 'G', { connectorId: ID.conn, via: { kind: 'mine', connectionId: ID.share, x: 1 }, op: 'ghi', opKind: 'read', args: {} }),
      S('s_send0001', 'send.message', 'S', { to: 'la', channelId: ID.chan, userIds: [ID.u1], text: 'x' }),
      read('s_read0001', 'R', { filters: [{ column: ID.colA, op: 'eq', value: 'x', leak: ID.u1 }] }),
      S('s_calc0001', 'data.transform', 'C', { fields: [{ key: 'a', name: 'A', formula: '1', leak: ID.u1 }] }),
    ])
    const f = toFile(g, names, head)
    expect(cfgOf(f, 's_call0001').via).toEqual({ kind: 'mine' })
    expect(cfgOf(f, 's_send0001')).toEqual({ to: 'la' })
    expect(cfgOf(f, 's_read0001').filters[0]).not.toHaveProperty('leak')
    expect(cfgOf(f, 's_calc0001').fields[0]).not.toHaveProperty('leak')
    expect(JSON.stringify(f)).not.toContain(ID.u1)
    const raw = JSON.parse(JSON.stringify(f))
    raw.graph.steps[1].config.via = { kind: 'mine', connectionId: 'conn_la' }
    expect(JSON.stringify(fromFile(raw).graph)).not.toContain('conn_la')
  })

  it('m3: đoạn sau values chỉ đổi khi đầu biến là Tìm dòng hoặc kích hoạt dòng bảng', () => {
    const g = lone([S('s_bot00001', 'bot.task', 'Bot', { botId: '', instruction: `x {{s_bot00001.first.values.${ID.colA}}} {{s_read0001.first.values.${ID.colA}}}`, fields: [], timeoutMin: 5 }), read('s_read0001', 'R')])
    const ins = (cfgOf(toFile(g, names, head), 's_bot00001').instruction as string)
    expect(ins).toBe(`x {{s_bot00001.first.values.${ID.colA}}} {{s_read0001.first.values.Tên khách}}`.replace(ID.colA, ID.colA))
  })

  it('m4: cột không tra được thì giá trị literal của bộ lọc bỏ trống', () => {
    const g = lone([read('s_read0001', 'R', { filters: [{ column: 'c_la', op: 'eq', value: 'user_la' }, { column: 'c_la', op: 'eq', value: '{{s_trig0001.x}}' }] })])
    const v = cfgOf(toFile(g, names, head), 's_read0001').filters.map((x: any) => x.value)
    expect(v).toEqual(['', '{{s_trig0001.x}}'])
  })

  it('m5, m6: gợi ý tách khỏi nhãn (mọi mẫu), phòng riêng là ghi chú không chọn được', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      for (const n of t.file.needs) {
        expect(n.name, `${t.id} ${n.path}`).not.toMatch(/[()]/)
        if (n.kind === 'column') expect(n.hint, `${t.id} ${n.path}`).toMatch(/kiểu/)
      }
    }
    const tbl = WORKFLOW_TEMPLATES.find((t) => t.id === 'customer-reminder')!.file.needs.find((n) => n.kind === 'table')!
    expect(suggestPicks([{ ...tbl, stepId: 's_a0000001' }], { table: [{ id: 't1', name: tbl.name }] })).toHaveLength(1)
    const f = toFile(sample(), names, head)
    expect(f.needs.find((n) => n.path === '/roomId')!.kind).toBe('note')
  })
})


describe('stepName của chỗ trống (vòng 2)', () => {
  it('toFile và fromFile ghi tên bước vào mỗi chỗ trống (fromFile tạo mã bước mới, tên là thứ tra được)', () => {
    const f = toFile(sample(), names, head)
    const nameOfOld = new Map(sample().steps.map((s) => [s.id, s.name]))
    expect(f.needs.length).toBeGreaterThan(0)
    for (const n of f.needs) expect(n.stepName).toBe(nameOfOld.get(n.stepId))
    const r = fromFile(JSON.parse(JSON.stringify(f)))
    const nameOfNew = new Map(r.graph.steps.map((s) => [s.id, s.name]))
    expect(r.needs.length).toBeGreaterThan(0)
    for (const n of r.needs) expect(n.stepName).toBe(nameOfNew.get(n.stepId))
  })
  it('chỗ trống do fromFile bù (tệp không khai) cũng có tên bước; tên trong tệp không đánh lừa được', () => {
    const f = toFile(sample(), names, head)
    const forged = JSON.parse(JSON.stringify(f)) as typeof f
    for (const n of forged.needs) n.stepName = 'Tên giả'
    const r = fromFile(forged)
    const nameOfNew = new Map(r.graph.steps.map((s) => [s.id, s.name]))
    for (const n of r.needs) expect(n.stepName).toBe(nameOfNew.get(n.stepId))
  })
})

describe('biến cột theo mã ở kích hoạt dòng bảng (NC25a task 2)', () => {
  const T = 's_trigrow1'
  const rowGraph = (): Graph => ({
    steps: [
      S(T, 'trigger.table_row', 'Kích hoạt', { tableId: ID.table, filters: [] }),
      S('s_bot00001', 'bot.task', 'Soạn', { botId: ID.bot, instruction: `Khách {{${T}.values.Tên khách}} ngày {{Kích hoạt.values.Ngày gọi}} mã {{${T}.rowId}}`, fields: [], timeoutMin: 60 }),
      S('s_calc0001', 'data.transform', 'Tính', { fields: [{ key: 'ten', name: 'Tên', formula: `{{${T}.values.Tên khách}}` }] }),
      S('s_read0001', 'table.read', 'Tìm khách', { tableId: ID.table, match: 'all', filters: [], sort: [], limit: 20, columns: [] }),
      S('s_send0001', 'send.message', 'Báo', { to: 'member', userIds: [ID.u1], text: '{{s_read0001.first.values.Tên khách}} và {{s_calc0001.ten}}' }),
    ],
    edges: [E(T, 'next', 's_bot00001'), E('s_bot00001', 'done', 's_calc0001'), E('s_calc0001', 'done', 's_read0001'), E('s_read0001', 'found', 's_send0001')],
  })
  const cols = [{ id: ID.colA, name: 'Tên khách' }, { id: ID.colB, name: 'Ngày gọi' }, { id: ID.colC, name: 'Trạng thái' }]

  it('convertColumnVars đổi values.<tên> thành cols.<mã> ở bước của kích hoạt (cả đầu là mã lẫn đầu là tên), đếm số chỗ', () => {
    const r = convertColumnVars(rowGraph(), T, cols)
    expect(r.changed).toBe(3)
    expect(r.unresolved).toEqual([])
    const by = (id: string) => r.graph.steps.find((s) => s.id === id)!
    const bot = by('s_bot00001').config as { instruction: string }
    expect(bot.instruction).toBe(`Khách {{${T}.cols.${ID.colA}}} ngày {{Kích hoạt.cols.${ID.colB}}} mã {{${T}.rowId}}`)
    expect((by('s_calc0001').config as { fields: Array<{ formula: string }> }).fields[0]!.formula).toBe(`{{${T}.cols.${ID.colA}}}`)
  })
  it('convertColumnVars không đụng biến của bước khác và không sửa đồ gốc', () => {
    const g = rowGraph()
    const before = JSON.stringify(g)
    const r = convertColumnVars(g, T, cols)
    expect(JSON.stringify(g)).toBe(before)
    expect((r.graph.steps.find((s) => s.id === 's_send0001')!.config as { text: string }).text).toBe('{{s_read0001.first.values.Tên khách}} và {{s_calc0001.ten}}')
  })
  it('convertColumnVars: tên trùng ở hai cột hoặc không còn cột thì giữ nguyên và ghi vào unresolved', () => {
    const dup = [{ id: 'c_a', name: 'Tên khách' }, { id: 'c_b', name: ' tên  KHÁCH ' }, { id: ID.colB, name: 'Ngày gọi' }]
    const r = convertColumnVars(rowGraph(), T, dup)
    expect(r.changed).toBe(1)
    expect(r.unresolved).toEqual(['Tên khách'])
    expect((r.graph.steps.find((s) => s.id === 's_bot00001')!.config as { instruction: string }).instruction).toContain(`{{${T}.values.Tên khách}}`)
    const gone = convertColumnVars(rowGraph(), T, [{ id: ID.colB, name: 'Ngày gọi' }])
    expect(gone.unresolved).toEqual(['Tên khách'])
  })
  it('convertColumnVars: không phải bước kích hoạt dòng bảng thì không đổi gì', () => {
    const r = convertColumnVars(rowGraph(), 's_read0001', cols)
    expect(r.changed).toBe(0)
  })
  const g2 = (): Graph => ({
    steps: [
      S(T, 'trigger.table_row', 'Kích hoạt', { tableId: ID.table, filters: [] }),
      S('s_bot00001', 'bot.task', 'Soạn', { botId: ID.bot, instruction: `Khách {{${T}.cols.${ID.colA}}} / {{Kích hoạt.cols.${ID.colB}}} / {{${T}.values.Tên khách}}`, fields: [], timeoutMin: 60 }),
    ],
    edges: [E(T, 'next', 's_bot00001')],
  })
  it('xuất tệp đổi mã cột trong cols sang tên; nhập tệp (applyPicks) đổi tên về mã; values giữ nguyên', () => {
    const f = toFile(g2(), names, head)
    const text = (f.graph.steps[1]!.config as { instruction: string }).instruction
    expect(text).toBe(`Khách {{${T}.cols.Tên khách}} / {{Kích hoạt.cols.Ngày gọi}} / {{${T}.values.Tên khách}}`)
    expect(JSON.stringify(f)).not.toContain(ID.colA)
    const r = fromFile(JSON.parse(JSON.stringify(f)))
    const picks = r.needs.filter((n) => n.kind === 'table').map((n) => ({ stepId: n.stepId, path: n.path, id: ID.table }))
    const out = applyPicks(r.graph, picks, columnsOf)
    const trig = out.graph.steps[0]!
    const bot = out.graph.steps[1]!.config as { instruction: string }
    expect(bot.instruction).toBe(`Khách {{${trig.id}.cols.${ID.colA}}} / {{Kích hoạt.cols.${ID.colB}}} / {{${trig.id}.values.Tên khách}}`)
    expect(out.warnings).toEqual([])
  })
  it('tên cột có dấu chấm và ngoặc: toFile đổi thành đoạn dùng được, nhập lại vẫn nối đúng mã', () => {
    const odd = 'c_la_lung'
    const nm: FileNames = { ...names, column: { ...names.column, [odd]: 'a.b {x}' } }
    const g: Graph = { steps: [S(T, 'trigger.table_row', 'Kích hoạt', { tableId: ID.table, filters: [] }), S('s_bot00001', 'bot.task', 'Soạn', { botId: ID.bot, instruction: `{{${T}.cols.${odd}}}`, fields: [], timeoutMin: 60 })], edges: [E(T, 'next', 's_bot00001')] }
    const f = toFile(g, nm, head)
    expect((f.graph.steps[1]!.config as { instruction: string }).instruction).toBe(`{{${T}.cols.a b x}}`)
    const r = fromFile(JSON.parse(JSON.stringify(f)))
    const pick = r.needs.find((n) => n.kind === 'table')!
    const out = applyPicks(r.graph, [{ stepId: pick.stepId, path: pick.path, id: ID.table }], () => [{ id: odd, name: 'a.b {x}' }])
    expect((out.graph.steps[1]!.config as { instruction: string }).instruction).toBe(`{{${out.graph.steps[0]!.id}.cols.${odd}}}`)
  })
  it('columnNamesFor đổi cols mã → tên khi bot đọc; applyPicks đổi ngược khi lưu (vòng đọc-lưu không đổi đồ); tên trùng giữ mã', () => {
    const g: Graph = { steps: [S(T, 'trigger.table_row', 'Kích hoạt', { tableId: ID.table, filters: [] }), S('s_bot00001', 'bot.task', 'Soạn', { botId: ID.bot, instruction: `{{${T}.cols.${ID.colA}}} {{${T}.values.Tên khách}}`, fields: [], timeoutMin: 60 })], edges: [E(T, 'next', 's_bot00001')] }
    const read = columnNamesFor(g, columnsOf)
    expect((read.steps[1]!.config as { instruction: string }).instruction).toBe(`{{${T}.cols.Tên khách}} {{${T}.values.Tên khách}}`)
    expect(applyPicks(read, [], columnsOf).graph).toEqual(g)
    const dup = columnNamesFor(g, () => [{ id: ID.colA, name: 'Tên khách' }, { id: 'c_khac', name: 'tên  khách' }])
    expect((dup.steps[1]!.config as { instruction: string }).instruction).toContain(`{{${T}.cols.${ID.colA}}}`)
  })
})

describe('nhập tệp v1 dùng tên cũ', () => {
  it('cổng, khoá duyệt và biến lần chạy được đổi sang tên mới', () => {
    const step = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
    const { graph } = fromFile({
      format: 'aris-workflow', version: 1, name: 'Tệp cũ', description: '', needs: [],
      graph: {
        steps: [
          step('s_start001', 'trigger.manual', 'Bắt đầu', {}),
          step('s_apv00001', 'wait.approval', 'Duyệt', { approvers: [], proposal: '{{run.link_tiep_tuc}}', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }),
          step('s_cho00001', 'wait.delay', 'Chờ', { mode: 'for', amount: 1, unit: 'minutes' }),
        ],
        edges: [{ from: 's_start001', port: 'next', to: 's_apv00001' }, { from: 's_apv00001', port: 'approve', to: 's_cho00001' }],
      },
    })
    expect(graph.edges.map((e) => e.port)).toEqual(['next', 'approve'])
    const approval = graph.steps.find((s) => s.kind === 'wait.approval')!.config as { proposal: string; choices: Array<{ key: string }> }
    expect(approval.choices.map((c) => c.key)).toEqual(['approve', 'reject'])
    expect(approval.proposal).toBe('{{run.resume_link}}')
  })
})
