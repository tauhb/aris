import { describe, expect, it } from 'vitest'
import { alwaysBefore, regionOf, regionsOf, portKeysOf } from '../src/workflow-graph.ts'
import { alwaysBefore as alwaysBeforeCompat, portsOf, portsKnown, validateGraph, STEP_KINDS, STEP_CONFIG, type Edge, type Graph, type Step } from '../src/workflows.ts'

const id = (n: string) => `s_${n.padEnd(8, '0')}`
const cfgOf = (kind: string, extra?: unknown): unknown => {
  if (extra !== undefined) return extra
  if (kind === 'bot.task') return { botId: 'b1', instruction: 'làm' }
  if (kind === 'logic.if') return { conditions: [{ left: 'a', op: 'eq', right: 'b' }] }
  return {}
}
const st = (n: string, kind: string, config?: unknown): Step => ({ id: id(n), kind: kind as Step['kind'], name: `Bước ${n}`, config: cfgOf(kind, config), pos: { x: 0, y: 0 } })
const bot = (n: string) => st(n, 'bot.task')
const iff = (n: string) => st(n, 'logic.if')
const par = (n: string, keys: string[]) => st(n, 'flow.parallel', { branches: keys.map((k) => ({ key: k, name: k.toUpperCase() })) })
const join = (n: string, p: string) => st(n, 'flow.join', { parallelId: id(p) })
const e = (a: string, port: string, b: string): Edge => ({ from: id(a), port, to: id(b) })
const g = (steps: Step[], edges: Edge[]): Graph => ({ steps: [st('t', 'trigger.manual'), ...steps], edges })
const ab = (gr: Graph, n: string) => [...alwaysBefore(gr, id(n))].sort()
const names = (...ns: string[]) => ns.map(id).sort()
const codes = (gr: Graph) => regionsOf(gr).issues.map((i) => i.code)

describe('Task 4: vùng nhánh và luôn đứng trước', () => {
  it('hai nhánh mỗi nhánh một bước: sau Gộp thấy cả hai', () => {
    const gr = g([bot('pre'), par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p'), bot('end')],
      [e('t', 'next', 'pre'), e('pre', 'done', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('a1', 'done', 'j'), e('b1', 'done', 'j'), e('j', 'next', 'end')])
    expect(regionsOf(gr).issues).toEqual([])
    expect(ab(gr, 'end')).toEqual(names('t', 'pre', 'p', 'a1', 'b1', 'j'))
    expect(ab(gr, 'j')).toEqual(names('t', 'pre', 'p', 'a1', 'b1'))
    expect(ab(gr, 'a1')).toEqual(names('t', 'pre', 'p'))
    expect(ab(gr, 'b1')).toEqual(names('t', 'pre', 'p'))
    expect(validateGraph(gr)).toEqual([])
  })
  it('cổng không nối trong nhánh đi thẳng Gộp (không cần nối tay)', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p')], [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1')])
    expect(regionsOf(gr).issues).toEqual([])
    expect(ab(gr, 'j')).toEqual(names('t', 'p', 'a1', 'b1'))
    expect(validateGraph(gr)).toEqual([])
  })
  it('nhánh có Nếu với Sai hở: sau Gộp thấy bước trước Nếu, không thấy bước trên Đúng', () => {
    const gr = g([par('p', ['a', 'b']), bot('a0'), iff('a1'), bot('a2'), bot('b1'), join('j', 'p')],
      [e('t', 'next', 'p'), e('p', 'a', 'a0'), e('a0', 'done', 'a1'), e('a1', 'true', 'a2'), e('p', 'b', 'b1')])
    expect(ab(gr, 'j')).toEqual(names('t', 'p', 'a0', 'a1', 'b1'))
    expect(ab(gr, 'a2')).toEqual(names('t', 'p', 'a0', 'a1'))
  })
  it('không đọc chéo nhánh', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p')], [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1')])
    expect(ab(gr, 'a1')).not.toContain(id('b1'))
    expect(ab(gr, 'b1')).not.toContain(id('a1'))
  })
  it('ba nhánh, một nhánh rỗng (nối thẳng Gộp)', () => {
    const gr = g([par('p', ['a', 'b', 'c']), bot('a1'), bot('b1'), join('j', 'p'), bot('end')],
      [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('p', 'c', 'j'), e('j', 'next', 'end')])
    expect(regionsOf(gr).issues).toEqual([])
    const r = regionsOf(gr).regions[0]!
    expect(r.joinId).toBe(id('j'))
    expect(r.branches.find((b) => b.key === 'c')).toMatchObject({ entry: null })
    expect(r.branches.find((b) => b.key === 'c')!.steps.size).toBe(0)
    expect(ab(gr, 'end')).toEqual(names('t', 'p', 'a1', 'b1', 'j'))
  })
  it('không có Gộp: nhánh hợp lệ, không đọc chéo', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('a2'), bot('b1')], [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('a1', 'done', 'a2'), e('p', 'b', 'b1')])
    expect(regionsOf(gr)).toMatchObject({ issues: [] })
    expect(regionsOf(gr).regions[0]!.joinId).toBeNull()
    expect(ab(gr, 'a2')).toEqual(names('t', 'p', 'a1'))
    expect(validateGraph(gr)).toEqual([])
  })
  it('hai vùng nối tiếp', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p'), par('q', ['c', 'd']), bot('c1'), bot('d1'), join('k', 'q'), bot('end')],
      [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('j', 'next', 'q'), e('q', 'c', 'c1'), e('q', 'd', 'd1'), e('k', 'next', 'end')])
    expect(regionsOf(gr).regions).toHaveLength(2)
    expect(regionsOf(gr).issues).toEqual([])
    expect(ab(gr, 'c1')).toEqual(names('t', 'p', 'a1', 'b1', 'j', 'q'))
    expect(ab(gr, 'end')).toEqual(names('t', 'p', 'a1', 'b1', 'j', 'q', 'c1', 'd1', 'k'))
  })
  it('bước sau cổng Lỗi của Song song không thấy biến trong nhánh', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p'), bot('err')], [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('p', 'error', 'err')])
    expect(ab(gr, 'err')).toEqual(names('t', 'p'))
    expect(ab(gr, 'j')).toEqual(names('t', 'p', 'a1', 'b1'))
  })
  it('regionOf trả vùng và mã nhánh', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p'), bot('end')], [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('j', 'next', 'end')])
    expect(regionOf(gr, id('b1'))).toMatchObject({ branchKey: 'b', region: { parallelId: id('p') } })
    expect(regionOf(gr, id('end'))).toBeNull()
    expect(regionOf(gr, id('p'))).toBeNull()
  })
  it('co_loi của Lặp là đường thường: bước trên co_loi không luôn chạy', () => {
    const each = st('ea', 'flow.each', { workflowId: 'w1', list: '[]', inputs: {}, parallel: 1, maxItems: 10 })
    const gr = g([par('p', ['a', 'b']), each, bot('x'), bot('b1'), join('j', 'p')],
      [e('t', 'next', 'p'), e('p', 'a', 'ea'), e('ea', 'has_errors', 'x'), e('p', 'b', 'b1')])
    expect(ab(gr, 'j')).toEqual(names('t', 'p', 'ea', 'b1'))
  })

  describe('BRANCH_INVALID: mỗi luật một ca', () => {
    const base = (): { steps: Step[]; edges: Edge[] } => ({
      steps: [par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p')],
      edges: [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1')],
    })
    it('hai nhánh giao nhau', () => {
      const b = base()
      expect(codes(g(b.steps, [...b.edges, e('a1', 'done', 'b1')]))).toContain('BRANCH_INVALID')
    })
    it('cạnh từ ngoài vào giữa nhánh', () => {
      const b = base()
      const gr = g([bot('o'), ...b.steps, bot('a2')], [...b.edges, e('t', 'next', 'o'), e('a1', 'done', 'a2'), e('o', 'done', 'a2')])
      expect(codes({ ...gr, edges: gr.edges.filter((x) => !(x.from === id('t') && x.to === id('o'))).concat(e('p', 'error', 'o')) })).toContain('BRANCH_INVALID')
    })
    it('cạnh ra ngoài không qua Gộp', () => {
      const b = base()
      const gr = g([...b.steps, bot('after')], [...b.edges, e('j', 'next', 'after'), e('a1', 'done', 'after')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('Song song lồng trong nhánh', () => {
      const gr = g([par('p', ['a', 'b']), par('q', ['c', 'd']), bot('c1'), bot('d1'), bot('b1'), join('j', 'p')], [e('t', 'next', 'p'), e('p', 'a', 'q'), e('q', 'c', 'c1'), e('q', 'd', 'd1'), e('p', 'b', 'b1')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('Gộp trỏ sai (không phải Song song)', () => {
      const b = base()
      const gr = g([...b.steps.slice(0, 3), st('j', 'flow.join', { parallelId: id('a1') })], b.edges)
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('Gộp trỏ tới Song song không có thật', () => {
      const gr = g([bot('a1'), st('j', 'flow.join', { parallelId: 's_zzzzzzzz' })], [e('t', 'next', 'a1'), e('a1', 'done', 'j')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('một Song song có hai Gộp', () => {
      const b = base()
      expect(codes(g([...b.steps, join('j2', 'p')], [...b.edges, e('a1', 'done', 'j2')]))).toContain('BRANCH_INVALID')
    })
    it('Gộp không tới được từ Song song (mồ côi)', () => {
      const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), bot('o'), join('j', 'p')],
        [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('p', 'b', 'b1'), e('o', 'done', 'j'), e('t', 'next', 'o')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('Gộp nhận cạnh từ ngoài vùng', () => {
      const b = base()
      const gr = g([bot('o'), ...b.steps], [...b.edges, e('p', 'error', 'o'), e('o', 'done', 'j')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('Trả kết quả trong nhánh', () => {
      const gr = g([par('p', ['a', 'b']), st('r', 'flow.return', { fields: [] }), bot('b1'), join('j', 'p')], [e('t', 'next', 'p'), e('p', 'a', 'r'), e('p', 'b', 'b1')])
      expect(codes(gr)).toContain('BRANCH_INVALID')
    })
    it('validateGraph gọi regionsOf và báo BRANCH_INVALID', () => {
      const b = base()
      expect(validateGraph(g(b.steps, [...b.edges, e('a1', 'done', 'b1')])).map((i) => i.code)).toContain('BRANCH_INVALID')
    })
  })

  it('tương thích: workflows.ts vẫn export alwaysBefore', () => {
    expect(alwaysBeforeCompat).toBe(alwaysBefore)
  })
  it('portKeysOf khớp portsOf cho mọi loại bước với config tối thiểu hợp lệ', () => {
    const minimal: Record<string, unknown> = {
      'trigger.manual': {}, 'trigger.schedule': { schedule: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh' }, 'trigger.webhook': {}, 'trigger.table_row': { tableId: 'x' },
      'trigger.channel': { channelId: 'k', match: { mode: 'any' } }, 'trigger.form': { title: 'f', fields: [{ key: 'a', label: 'A', type: 'text' }] },
      'bot.task': { botId: 'b', instruction: 'x' }, 'logic.if': { conditions: [{ left: 'a', op: 'eq', right: 'b' }] },
      'logic.switch': { value: 'x', cases: [{ key: 'c1', equals: '1' }] },
      'ai.classify': { text: 'x', labels: [{ key: 'l1', name: 'L1' }, { key: 'l2', name: 'L2' }] },
      'wait.approval': { approvers: ['u1'], proposal: 'x' }, 'wait.delay': { mode: 'for', minutes: 5 }, 'wait.link': {},
      'wait.email': { to: 'a@x.vn', subject: 's', body: 'b' }, 'table.write': { tableId: 't', mode: 'add', values: {} }, 'send.message': { to: 'reply', text: 'x' },
      'table.read': { tableId: 'x' }, 'data.transform': { fields: [{ key: 'a', name: 'A', formula: '1' }] },
      'connector.call': { connectorId: 'c', via: { kind: 'mine' }, op: 'o', opKind: 'read' },
      'trigger.call': {}, 'flow.call': { workflowId: 'w', inputs: {} }, 'flow.each': { workflowId: 'w', list: 'x', inputs: {} },
      'flow.parallel': { branches: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }] }, 'flow.join': { parallelId: id('p') }, 'flow.return': {},
      'trigger.email': { from: 'khach@x.vn' }, // NC25b Task 8
    }
    for (const kind of STEP_KINDS) {
      const step = { kind, config: minimal[kind] } as Pick<Step, 'kind' | 'config'>
      expect(portsKnown(step), `${kind}: config tối thiểu phải hợp lệ`).toBe(true)
      expect(portKeysOf(step), kind).toEqual(portsOf(step).map((p) => p.key))
    }
    expect(Object.keys(STEP_CONFIG).sort()).toEqual([...STEP_KINDS].filter((k) => k in STEP_CONFIG).sort())
    // config chưa parse được (editor đang dở) vẫn đọc lỏng, không ném lỗi
    expect(portKeysOf({ kind: 'flow.parallel', config: { branches: [{ key: 'a' }, 7, null] } })).toEqual(['a', 'error'])
    expect(portKeysOf({ kind: 'bot.task', config: null })).toEqual(['done', 'error'])
  })
  const apr = (n: string, choices?: unknown) => st(n, 'wait.approval', { approvers: ['u1'], proposal: 'x', ...(choices ? { choices } : {}) })
  const send = (n: string, text: string) => st(n, 'send.message', { to: 'reply', text })
  const usesVar = (gr: Graph) => validateGraph(gr).filter((i) => i.code === 'VAR_MISPLACED').map((i) => i.stepId)
  it('C1 Chờ duyệt không ghi lựa chọn có cổng mặc định: bước trên nhánh Duyệt không luôn chạy (đồ lọt)', () => {
    const gr = g([par('p', ['a', 'b']), apr('w'), bot('x'), bot('y'), join('j', 'p'), send('end', `{{${id('x')}.text}}`)],
      [e('t', 'next', 'p'), e('p', 'a', 'w'), e('w', 'approve', 'x'), e('x', 'done', 'j'), e('p', 'b', 'y'), e('y', 'done', 'j'), e('j', 'next', 'end')])
    expect(ab(gr, 'end')).not.toContain(id('x'))
    expect(usesVar(gr)).toEqual([id('end')])
  })
  it('C1 chiều ngược: nhánh chỉ có Chờ duyệt thì dùng biến của nó sau Gộp không bị báo oan', () => {
    const gr = g([par('p', ['a', 'b']), apr('w'), bot('y'), join('j', 'p'), send('end', `{{${id('w')}.text}}`)],
      [e('t', 'next', 'p'), e('p', 'a', 'w'), e('p', 'b', 'y'), e('j', 'next', 'end')])
    expect(ab(gr, 'end')).toContain(id('w'))
    expect(usesVar(gr)).toEqual([])
    expect(validateGraph(gr)).toEqual([])
  })

  describe('I1 MISSING_APPROVAL trên đồ ảo', () => {
    const wr = (n: string) => st(n, 'connector.call', { connectorId: 'c1', via: { kind: 'mine' }, op: 'gui', opKind: 'write', args: {} })
    const tr = (n: string) => st(n, 'table.read', { tableId: 'x' })
    const web = st('t', 'trigger.webhook', {})
    const gw = (steps: Step[], edges: Edge[]): Graph => ({ steps: [web, ...steps], edges })
    const dup = (x: Graph) => validateGraph(x).filter((i) => i.code === 'MISSING_APPROVAL').map((i) => i.stepId)
    it('nguồn ngoài trong nhánh, cổng hở đi thẳng Gộp rồi tới bước ghi: báo', () => {
      const gr = g([par('p', ['a', 'b']), tr('r'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'r'), e('p', 'b', 'y'), e('j', 'next', 'w')])
      expect(dup(gr)).toEqual([id('w')])
    })
    it('nguồn ngoài trước Song song, thẻ chỉ ở nhánh a, nhánh b hở: bước ghi sau Gộp bị báo', () => {
      const gr = gw([par('p', ['a', 'b']), apr('w1'), bot('x'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'w1'), e('w1', 'approve', 'x'), e('x', 'done', 'j'), e('p', 'b', 'y'), e('j', 'next', 'w')])
      expect(dup(gr)).toEqual([id('w')])
    })
    it('thẻ ở cả hai nhánh vẫn không là cửa cho bước ghi sau Gộp', () => {
      const gr = gw([par('p', ['a', 'b']), apr('w1'), apr('w2'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'w1'), e('p', 'b', 'w2'), e('j', 'next', 'w')])
      expect(dup(gr)).toEqual([id('w')])
    })
    it('cổng cho phép để hở vẫn là cạnh qua cửa: thẻ trước Song song che cả các nhánh lẫn sau Gộp', () => {
      const gr = gw([apr('w1'), par('p', ['a', 'b']), bot('x'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'w1'), e('w1', 'approve', 'p'), e('p', 'a', 'x'), e('p', 'b', 'y'), e('j', 'next', 'w')])
      expect(dup(gr)).toEqual([])
    })
    it('thẻ trong nhánh che bước ghi cùng nhánh', () => {
      const gr = gw([par('p', ['a', 'b']), apr('w1'), wr('w'), bot('y'), join('j', 'p')],
        [e('t', 'next', 'p'), e('p', 'a', 'w1'), e('w1', 'approve', 'w'), e('p', 'b', 'y')])
      expect(dup(gr)).toEqual([])
    })
    it('thẻ để hở cổng duyệt trong nhánh vẫn là cửa của đường tới Gộp (không báo thêm cho bước trong nhánh)', () => {
      const gr = gw([par('p', ['a', 'b']), apr('w1'), wr('w'), bot('y'), join('j', 'p')],
        [e('t', 'next', 'p'), e('p', 'a', 'w1'), e('w1', 'reject', 'w'), e('p', 'b', 'y')])
      expect(dup(gr)).toEqual([id('w')])
    })
    // Task 10 (phán quyết): cổng Lỗi của Song song lan nhiễm của nhánh lên cha, nên nguồn ngoài trong nhánh tới được đích của cổng Lỗi.
    it('nguồn ngoài trong nhánh, bước ghi sau cổng Lỗi của Song song: báo', () => {
      const gr = g([par('p', ['a', 'b']), tr('r'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'r'), e('p', 'b', 'y'), e('p', 'error', 'w')])
      expect(dup(gr)).toEqual([id('w')])
    })
    it('không Gộp, nguồn ngoài trong nhánh, bước ghi sau cổng Lỗi: báo', () => {
      const gr = g([par('p', ['a', 'b']), tr('r'), bot('y'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'r'), e('p', 'b', 'y'), e('p', 'error', 'w')])
      expect(dup(gr)).toEqual([id('w')])
    })
    it('nhánh sạch, bước ghi sau cổng Lỗi: không báo', () => {
      const gr = g([par('p', ['a', 'b']), bot('x'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'x'), e('p', 'b', 'y'), e('p', 'error', 'w')])
      expect(dup(gr)).toEqual([])
    })
    it('thẻ trong nhánh không che đường cổng Lỗi; thẻ sau cổng Lỗi thì che', () => {
      const open = g([par('p', ['a', 'b']), tr('r'), apr('w1'), bot('x'), bot('y'), join('j', 'p'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'r'), e('r', 'found', 'w1'), e('w1', 'approve', 'x'), e('p', 'b', 'y'), e('p', 'error', 'w')])
      expect(dup(open)).toEqual([id('w')])
      const shut = g([par('p', ['a', 'b']), tr('r'), bot('y'), join('j', 'p'), apr('w2'), wr('w')],
        [e('t', 'next', 'p'), e('p', 'a', 'r'), e('p', 'b', 'y'), e('p', 'error', 'w2'), e('w2', 'approve', 'w')])
      expect(dup(shut)).toEqual([])
    })
  })

  it('đồ có vòng và config rác: không ném lỗi, báo HAS_CYCLE/MISSING_CONFIG', () => {
    const cyc = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p')],
      [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('a1', 'done', 'p'), e('p', 'b', 'b1'), e('b1', 'done', 'j')])
    expect(() => regionsOf(cyc)).not.toThrow()
    expect(() => alwaysBefore(cyc, id('j'))).not.toThrow()
    expect(validateGraph(cyc).map((i) => i.code)).toContain('HAS_CYCLE')
    const junk = g([st('p', 'flow.parallel', { branches: 'x' }), st('j', 'flow.join', { parallelId: 42 }), st('k', 'flow.join', null), bot('a1')],
      [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('a1', 'done', 'j')])
    expect(() => regionsOf(junk)).not.toThrow()
    expect(() => alwaysBefore(junk, id('a1'))).not.toThrow()
    expect(() => validateGraph(junk)).not.toThrow()
    expect(validateGraph(junk).map((i) => i.code)).toContain('MISSING_CONFIG')
  })
  it('nhánh đi ra sau Gộp: báo BRANCH_INVALID mà không sinh HAS_CYCLE giả', () => {
    const gr = g([par('p', ['a', 'b']), bot('a1'), bot('b1'), join('j', 'p'), bot('after')],
      [e('t', 'next', 'p'), e('p', 'a', 'a1'), e('a1', 'done', 'after'), e('p', 'b', 'b1'), e('b1', 'done', 'j'), e('j', 'next', 'after')])
    const cs = validateGraph(gr).map((i) => i.code)
    expect(cs).toContain('BRANCH_INVALID')
    expect(cs).not.toContain('HAS_CYCLE')
  })

  // ----- Ngẫu nhiên: 300 đồ hợp lệ, bộ chạy mô phỏng -----
  const mulberry = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }

  function genGraph(rnd: () => number): Graph {
    const steps: Step[] = [st('t', 'trigger.manual')]
    const edges: Edge[] = []
    let n = 0
    const nid = () => (++n).toString(36).padStart(3, 'x')
    const mk = (kind: string, config?: unknown): string => { const k = nid(); steps.push(st(k, kind, config)); return id(k) }
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!
    const wire = (from: string, port: string, to: string) => edges.push({ from, port, to })
    type Pend = { id: string; port: string }
    const side = (from: string, port: string) => { const s = mk('bot.task'); wire(from, port, s) }
    let reenter: string | null = null // Song song có Gộp: cổng Lỗi của nó có thể nhập lại ở bước kế sau Gộp
    function chain(len: number, inBranch: boolean, joinId: string | null): { entry: string | null; pend: Pend[] } {
      let entry: string | null = null
      let pend: Pend[] = []
      /** Cổng Lỗi: nối vào bước phụ, vào Gộp (trong nhánh) hoặc để hở. */
      const errPort = (x: string) => { const c = rnd(); if (c < 0.25) side(x, 'error'); else if (c < 0.45 && inBranch && joinId) wire(x, 'error', joinId) }
      for (let i = 0; i < len; i++) {
        const roll = rnd()
        const kind = roll < 0.25 ? 'bot.task' : roll < 0.45 ? 'logic.if' : roll < 0.55 ? 'wait.approval' : roll < 0.65 ? 'table.read' : roll < 0.75 ? 'flow.each' : inBranch ? 'bot.task' : 'flow.parallel'
        if (kind === 'flow.parallel') {
          const keys = ['a', 'b', 'c', 'd'].slice(0, 2 + Math.floor(rnd() * 3))
          const p = mk('flow.parallel', { branches: keys.map((k) => ({ key: k, name: k })) })
          for (const q of pend) wire(q.id, q.port, p)
          if (reenter) { wire(reenter, 'error', p); reenter = null }
          if (entry === null) entry = p
          const hasJoin = rnd() < 0.7
          const j = hasJoin ? mk('flow.join', { parallelId: p }) : null
          for (const k of keys) {
            const sub = chain(Math.floor(rnd() * 4), true, j)
            if (sub.entry) wire(p, k, sub.entry)
            else if (j && rnd() < 0.5) wire(p, k, j)
            if (j) for (const t of sub.pend) if (rnd() < 0.6) wire(t.id, t.port, j)
          }
          const c = rnd()
          if (c < 0.3) side(p, 'error')
          else if (c < 0.55 && j) reenter = p
          if (!j) { pend = []; break }
          pend = [{ id: j, port: 'next' }]
          continue
        }
        const x = mk(kind, kind === 'wait.approval' ? { approvers: ['u1'], proposal: 'x' } : kind === 'table.read' ? { tableId: 'x' }
          : kind === 'flow.each' ? { workflowId: 'w', list: 'x', inputs: {} } : undefined)
        for (const q of pend) wire(q.id, q.port, x)
        if (reenter) { wire(reenter, 'error', x); reenter = null }
        if (entry === null) entry = x
        if (kind === 'bot.task') { errPort(x); pend = [{ id: x, port: 'done' }] }
        else if (kind === 'flow.each') { errPort(x); pend = [{ id: x, port: 'done' }]; if (rnd() < 0.5) pend.push({ id: x, port: 'has_errors' }) }
        else {
          if (kind === 'table.read') errPort(x)
          const ports = kind === 'wait.approval' ? ['approve', 'reject'] : kind === 'table.read' ? ['found', 'not_found'] : ['true', 'false']
          if (rnd() < 0.5) ports.reverse()
          pend = [{ id: x, port: ports[0]! }]
          const c = rnd()
          if (c < 0.5) pend.push({ id: x, port: ports[1]! })
          else if (c < 0.75) side(x, ports[1]!)
        }
      }
      return { entry, pend }
    }
    const top = chain(1 + Math.floor(rnd() * 5), false, null)
    if (top.entry) wire(id('t'), 'next', top.entry)
    return { steps, edges }
  }

  function simulate(gr: Graph, rnd: () => number): void {
    const byId = new Map(gr.steps.map((s) => [s.id, s]))
    const next = (from: string, port: string) => gr.edges.find((x) => x.from === from && x.port === port)?.to ?? null
    type Out = 'end' | 'join' | 'fail'
    const walk = (start: string | null, base: Set<string>, joinId: string | null, inBranch: boolean): { out: Out; ran: Set<string> } => {
      const mine = new Set<string>()
      let cur = start
      while (cur) {
        if (inBranch && cur === joinId) return { out: 'join', ran: mine }
        const s = byId.get(cur)!
        const visible = new Set([...base, ...mine])
        for (const b of alwaysBefore(gr, cur)) expect(visible.has(b), `bước ${cur} chạy khi chưa chạy ${b}`).toBe(true)
        if (s.kind === 'flow.parallel') {
          const base2 = new Set([...visible, cur])
          const region = regionsOf(gr).regions.find((r) => r.parallelId === cur)!
          let failed = false
          const all = new Set<string>()
          for (const br of region.branches) {
            const r = br.entry === null ? { out: (region.joinId ? 'join' : 'end') as Out, ran: new Set<string>() } : walk(br.entry, base2, region.joinId, true)
            if (r.out === 'fail') failed = true
            for (const x of r.ran) all.add(x)
          }
          mine.add(cur)
          if (failed) {
            const nx = next(cur, 'error')
            if (!nx) return { out: 'fail', ran: mine }
            cur = nx
            continue
          }
          if (!region.joinId) return { out: 'end', ran: new Set([...mine, ...all]) }
          for (const x of all) mine.add(x)
          cur = region.joinId
          // Gộp: kiểm và chạy như bước thường, nhưng không còn ở chế độ nhánh
          const jv = new Set([...base, ...mine])
          for (const b of alwaysBefore(gr, cur)) expect(jv.has(b), `Gộp ${cur} chạy khi chưa chạy ${b}`).toBe(true)
          mine.add(cur)
          cur = next(cur, 'next')
          continue
        }
        mine.add(cur)
        const ports = portsOf(s).map((p) => p.key)
        const port = ports.length ? pick(ports) : null
        if (!port) return { out: 'end', ran: mine }
        const nx = next(cur, port)
        if (nx) { cur = nx; continue }
        if (port === 'error') return { out: 'fail', ran: mine }
        return { out: inBranch && joinId ? 'join' : 'end', ran: mine }
      }
      return { out: inBranch && joinId ? 'join' : 'end', ran: mine }
    }
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]!
    walk(next(id('t'), 'next') ? id('t') : null, new Set(), null, false)
  }

  it('ngẫu nhiên 300 đồ hợp lệ: mọi bước trong alwaysBefore đã chạy khi bước chạy', () => {
    const rnd = mulberry(20261204)
    let withParallel = 0
    for (let i = 0; i < 300; i++) {
      const gr = genGraph(rnd)
      const bad = validateGraph(gr)
      expect(bad, `đồ ${i} phải hợp lệ`).toEqual([])
      if (gr.steps.some((s) => s.kind === 'flow.parallel')) withParallel++
      for (let k = 0; k < 25; k++) simulate(gr, rnd)
    }
    expect(withParallel).toBeGreaterThan(60)
  })
})
