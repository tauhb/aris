// NC24 Task 10: khoá tham số theo thẻ duyệt (R1-R5). Lời gọi ghi chưa có handler thật (Task 11): dùng handler giả gọi approvedFor.
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { approvalBindings, approvalOfStep, createDb, decideApproval, newWrappedSpaceKey, notifyIn, runMigrations, schema, writesOf, type Db } from '@aris/db'
import type { Graph, Step } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { taintRun } from '../src/workflows/vars.ts'
import type { StepHandler, StepServices } from '../src/workflows/types.ts'
import { afterCard, approvedFor, argsHash, ArgError, bindingsFor, coerceArgs, resolveCallArgs } from '../src/workflows/approval-binding.ts'

const S = (id: string, kind: string, name: string, config: unknown): Step => ({ id, kind, name, config, pos: { x: 0, y: 0 } }) as Step
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', RD = 's_read0001', APR = 's_apr00001', APR2 = 's_apr00002', WR = 's_write001', WR2 = 's_write002', TF = 's_calc0001', RD2 = 's_read0002'
const CONN = { connectorId: 'c1', via: { kind: 'mine' } }
const wr = (id: string, args: Record<string, unknown>, name = id, opKind = 'write') => S(id, 'connector.call', name, { ...CONN, op: 'gui', opKind, args })
const apr = (id: string, name = id, extra: Record<string, unknown> = {}) => S(id, 'wait.approval', name, { approvers: ['u2', 'u3'], proposal: 'Gửi báo giá cho An Phát?', ...extra })
const g = (steps: Step[], edges: ReturnType<typeof edge>[]) => ({ steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), ...steps], edges }) as Graph

describe('argsHash', () => {
  const c = { connectorId: 'c1', via: { kind: 'mine' } as const, op: 'gui', args: { a: 1, b: { x: [1, { q: 'z', p: 2 }], y: 'k' } } }
  test('khoá JSON đổi thứ tự cùng băm; khác giá trị khác băm; sha256 hex', () => {
    const swapped = { args: { b: { y: 'k', x: [1, { p: 2, q: 'z' }] }, a: 1 }, op: 'gui', via: { kind: 'mine' } as const, connectorId: 'c1' }
    expect(argsHash(c)).toBe(argsHash(swapped))
    expect(argsHash(c)).toMatch(/^[0-9a-f]{64}$/)
    expect(argsHash({ ...c, args: { ...c.args, a: 2 } })).not.toBe(argsHash(c))
    expect(argsHash({ ...c, op: 'khac' })).not.toBe(argsHash(c))
    expect(argsHash({ ...c, via: { kind: 'shared', connectionId: 'k' } })).not.toBe(argsHash(c))
    expect(argsHash({ ...c, args: { ...c.args, a: '1' } })).not.toBe(argsHash(c)) // kiểu số khác chữ
    expect(argsHash({ ...c, args: { a: 1 } })).toBe(argsHash({ ...c, args: { a: 1, u: undefined } })) // undefined như vắng mặt
  })
  test('thứ tự mảng có nghĩa', () => {
    expect(argsHash({ ...c, args: { l: [1, 2] } })).not.toBe(argsHash({ ...c, args: { l: [2, 1] } }))
  })
})

describe('resolveCallArgs / coerceArgs (R5)', () => {
  const scope = { outputs: new Map<string, unknown>([['s_a0000001', { n: 5, ok: true, rows: [{ id: 1 }], ten: 'An', rong: '' }]]), runVars: { resume_link: 'https://x', id: 'R1' } }
  test('lá chuỗi đúng một biến giữ kiểu gốc; ghép chữ thì thành chữ; cây lồng nhau; khoá không thay', () => {
    const r = resolveCallArgs({
      n: '{{s_a0000001.n}}', ok: '{{ s_a0000001.ok }}', rows: '{{s_a0000001.rows}}', ghep: 'Số {{s_a0000001.n}} của {{s_a0000001.ten}}', tinh: 1, dung: false,
      lồng: { a: ['{{s_a0000001.n}}', 'x'], '{{s_a0000001.ten}}': 'k' }, ma: '{{run.id}}',
    }, scope) as Record<string, any>
    expect(r.n).toBe(5); expect(r.ok).toBe(true); expect(r.rows).toEqual([{ id: 1 }]); expect(r.ghep).toBe('Số 5 của An'); expect(r.tinh).toBe(1); expect(r.dung).toBe(false)
    expect(r['lồng'].a).toEqual([5, 'x']); expect(r['lồng']['{{s_a0000001.ten}}']).toBe('k'); expect(r.ma).toBe('R1')
  })
  test('biến thiếu/null → VarMissing; chuỗi rỗng giữ nguyên', async () => {
    const { VarMissing } = await import('../src/workflows/vars.ts')
    expect(() => resolveCallArgs({ a: '{{s_a0000001.khong}}' }, scope)).toThrow(VarMissing)
    expect(() => resolveCallArgs({ a: '{{s_zzzzzzzz.x}}' }, scope)).toThrow(VarMissing)
    expect(resolveCallArgs({ a: '{{s_a0000001.rong}}' }, scope)).toEqual({ a: '' })
  })
  test('giá trị biến chứa {{...}} không bị quét lại', () => {
    const sc = { outputs: new Map([['s_a0000001', { t: '{{run.id}}' }]]), runVars: { resume_link: '', id: 'R1' } }
    expect(resolveCallArgs({ a: 'x {{s_a0000001.t}}' }, sc)).toEqual({ a: 'x {{run.id}}' })
  })
  test('I3: số chỉ nhận dạng thập phân sạch, nguyên phải an toàn, thập phân bảo toàn giá trị', () => {
    const sc = { properties: { n: { type: 'number' }, i: { type: 'integer' } } }
    expect(coerceArgs({ n: '-0', i: '0' }, sc)).toEqual({ n: -0, i: 0 })
    expect(coerceArgs({ n: '1.10', i: '9007199254740991' }, sc)).toEqual({ n: 1.1, i: 9007199254740991 })
    expect(coerceArgs({ n: ' -12.50 ' }, sc)).toEqual({ n: -12.5 })
    expect(() => coerceArgs({ n: '0.12345678901234567890' }, sc)).toThrow(ArgError) // mất độ chính xác
  })
  test('M4: object, array, null trong schema', () => {
    const sc = { properties: { o: { type: 'object' }, a: { type: 'array' }, z: { type: 'null' }, m: { type: ['object', 'null'] } } }
    expect(coerceArgs({ o: '{"k":1}', a: '[1,"x"]', z: 'null', m: 'null' }, sc)).toEqual({ o: { k: 1 }, a: [1, 'x'], z: null, m: null })
    expect(coerceArgs({ o: { k: 1 }, a: [1] }, sc)).toEqual({ o: { k: 1 }, a: [1] })
    for (const bad of [{ o: '[1]' }, { o: 'x' }, { a: '{"k":1}' }, { a: 'x-bí-mật' }, { z: 'khong' },
      { o: '{"a":1,"a":2}' }, { a: '[9007199254740993]' }, { o: '{"k": 1}' }, { a: '[1, 2]' }, { o: '{"n":1.0}' }]) { // N1: khoá trùng, số lớn, không phải dạng gọn: lệch khi stringify lại
      try { coerceArgs(bad, sc); throw new Error('phải ném') } catch (e) { expect(e).toBeInstanceOf(ArgError); expect((e as Error).message).not.toContain('bí-mật') }
    }
  })
  test('ép kiểu theo schema: đúng/sai và số; ép không được là INVALID_VALUE (lời không chứa giá trị)', () => {
    const schema = { properties: { b: { type: 'boolean' }, n: { type: 'number' }, i: { type: 'integer' }, s: { type: 'string' }, u: { type: ['string', 'null'] } } }
    expect(coerceArgs({ b: 'true', n: ' 12.5 ', i: '3', s: '7', u: 'x', khac: '1' }, schema)).toEqual({ b: true, n: 12.5, i: 3, s: '7', u: 'x', khac: '1' })
    expect(coerceArgs({ b: 'False' }, schema)).toEqual({ b: false })
    expect(coerceArgs({ b: true, n: 4 }, schema)).toEqual({ b: true, n: 4 })
    expect(coerceArgs({ a: 'x' }, undefined)).toEqual({ a: 'x' })
    for (const bad of [{ b: 'maybe-bí-mật' }, { n: 'abc-bí-mật' }, { i: '1.5' }, { n: '' }, { n: 'Infinity' }, { n: '9007199254740993' }, { i: '9007199254740993' }, { n: '0123' }, { n: '0x1F' }, { n: '1e3' }, { n: '1,5' }, { n: '+5' }, { n: '.5' }]) {
      try { coerceArgs(bad, schema); throw new Error('phải ném') } catch (e) {
        expect(e).toBeInstanceOf(ArgError); expect((e as ArgError).code).toBe('INVALID_VALUE'); expect((e as Error).message).not.toContain('bí-mật')
      }
    }
  })
})

describe('bindingsFor', () => {
  const outputs = new Map<string, unknown>([[RD, { text: '', data: { ten: 'An Phát' } }]])
  const runVars = { resume_link: 'https://x', id: 'R9' }
  const p = (graph: Graph, approvalStepId = APR, o = outputs) => bindingsFor({ graph, approvalStepId, outputs: o, runVars })

  test('chỉ bước ghi tới được sau thẻ qua cổng cho phép; dừng ở thẻ duyệt khác; bỏ bước chỉ đọc', () => {
    const graph = g([apr(APR), wr(WR, { a: 1 }), wr(WR2, { a: 2 }), apr(APR2), wr('s_after001', { a: 3 }), wr('s_denied01', { a: 4 }), wr('s_readonly', {}, 'Đọc', 'read')],
      [edge(TRIG, 'next', APR), edge(APR, 'approve', WR), edge(WR, 'done', WR2), edge(WR2, 'done', 's_readonly'), edge('s_readonly', 'done', APR2), edge(APR2, 'approve', 's_after001'), edge(APR, 'reject', 's_denied01')])
    expect(p(graph).map((b) => b.stepId)).toEqual([WR, WR2])
    expect(p(graph, APR2).map((b) => b.stepId)).toEqual(['s_after001'])
  })
  test('giải được hết: hash = argsHash của lời gọi, view nguyên văn không rút gọn', () => {
    const long = 'y'.repeat(2000)
    const graph = g([apr(APR), wr(WR, { to: 'a@x.vn', ten: `{{${RD}.data.ten}}`, ma: '{{run.id}}', dai: long, n: 5 }, 'Gửi báo giá')], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)])
    const [b] = p(graph)
    expect(b).toMatchObject({ stepId: WR, usesSelf: false })
    expect(b!.hash).toBe(argsHash({ connectorId: 'c1', via: { kind: 'mine' }, op: 'gui', args: { to: 'a@x.vn', ten: 'An Phát', ma: 'R9', dai: long, n: 5 } }))
    expect(b!.view).toMatchObject({ step: 'Gửi báo giá', source: 'c1', op: 'gui', via: 'mine' })
    expect(b!.view.args).toEqual([{ name: 'to', value: 'a@x.vn', type: 'string' }, { name: 'ten', value: 'An Phát', type: 'string' }, { name: 'ma', value: 'R9', type: 'string' }, { name: 'dai', value: long, type: 'string' }, { name: 'n', value: '5', type: 'number' }])
  })
  test('tham số giá trị không phải chuỗi hiện dạng JSON', () => {
    const graph = g([apr(APR), wr(WR, { l: [1, 'a'], ok: true })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)])
    expect(p(graph)[0]!.view.args).toEqual([{ name: 'l', value: '[1,"a"]', type: 'array' }, { name: 'ok', value: 'true', type: 'boolean' }])
    // chuỗi "true" khác đúng/sai true
    expect(p(g([apr(APR), wr(WR, { ok: 'true' })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)]))[0]!.view.args).toEqual([{ name: 'ok', value: 'true', type: 'string' }])
    const shared = g([apr(APR), S(WR, 'connector.call', 'Ghi', { connectorId: 'c1', via: { kind: 'shared', connectionId: 'k1' }, op: 'gui', opKind: 'write', args: {} })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)])
    expect(p(shared)[0]!.view.via).toBe('shared')
  })
  test('tham số cần bước sau thẻ (Tính toán, đọc sau thẻ) → chưa có lúc duyệt, hash null, không usesSelf (R1)', () => {
    const graph = g([apr(APR), S(TF, 'data.transform', 'Tính', { fields: [{ key: 'v', name: 'V', formula: '1' }] }), wr(WR, { a: 'ok', b: `{{${TF}.v}}` })],
      [edge(TRIG, 'next', APR), edge(APR, 'approve', TF), edge(TF, 'done', WR)])
    const [b] = p(graph)
    expect(b).toMatchObject({ hash: null, usesSelf: false })
    expect(b!.view.args).toEqual([{ name: 'a', value: 'ok', type: 'string' }, { name: 'b', value: null }])
  })
  test('tham số chỉ dùng biến của chính thẻ: usesSelf, hash null, hiện mẫu bằng tên bước; trộn với biến khác thì bị chặn', () => {
    const graph = g([S(RD, 'connector.call', 'Đọc', { ...CONN, op: 'doc', opKind: 'read' }), apr(APR, 'Duyệt giá'), wr(WR, { thu: `{{${APR}.proposal}}`, ten: `{{${RD}.data.ten}}`, tron: `{{${APR}.proposal}} / {{${RD}.data.ten}}` })],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const [b] = p(graph)
    expect(b).toMatchObject({ hash: null, usesSelf: false }) // 'tron' vừa dùng thẻ vừa dùng bước khác → không giải được lúc mở
    expect(b!.view.args.find((a) => a.name === 'tron')!.value).toBeNull()
    const ok = g([S(RD, 'connector.call', 'Đọc', { ...CONN, op: 'doc', opKind: 'read' }), apr(APR, 'Duyệt giá'), wr(WR, { thu: `{{${APR}.proposal}}`, ten: `{{${RD}.data.ten}}` })],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const [c] = p(ok)
    expect(c).toMatchObject({ hash: null, usesSelf: true })
    expect(c!.view.args).toEqual([{ name: 'thu', value: `{{Duyệt giá.proposal}}`, type: 'string' }, { name: 'ten', value: 'An Phát', type: 'string' }])
  })
  test('I2: tên bước có dấu nháy, gạch chéo, giả khoá JSON vẫn hiện đúng mẫu; không đổi cấu trúc', () => {
    for (const name of ['Duyệt "A\\B"', 'A","b":"c', 'x\\']) {
      const graph = g([apr(APR, name), wr(WR, { thu: `{{${APR}.proposal}}`, l: [`{{${APR}.proposal}} 2`], o: { k: `{{${APR}.proposal}}` } })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)])
      const [b] = p(graph)
      expect(b!.view.args).toEqual([
        { name: 'thu', value: `{{${name}.proposal}}`, type: 'string' },
        { name: 'l', value: JSON.stringify([`{{${name}.proposal}} 2`]), type: 'array' },
        { name: 'o', value: JSON.stringify({ k: `{{${name}.proposal}}` }), type: 'object' },
      ])
    }
  })
  test('I4: bước đọc dữ liệu ngoài sau thẻ → blocked "sẽ bị chặn" khi mọi đường qua, "có thể bị chặn" khi chỉ một số đường', () => {
    const rd2 = S(RD2, 'table.read', 'Đọc sau', { tableId: 'x' })
    const all = g([apr(APR), rd2, wr(WR, { a: 1 })], [edge(TRIG, 'next', APR), edge(APR, 'approve', RD2), edge(RD2, 'found', WR), edge(RD2, 'not_found', WR)])
    expect(p(all)[0]!.view.blocked).toMatch(/sẽ bị chặn/i)
    const some = g([apr(APR), S('s_if000001', 'logic.if', 'Rẽ', { conditions: [{ left: 'a', op: 'eq', right: 'b' }] }), rd2, wr(WR, { a: 1 })],
      [edge(TRIG, 'next', APR), edge(APR, 'approve', 's_if000001'), edge('s_if000001', 'true', RD2), edge(RD2, 'found', WR), edge('s_if000001', 'false', WR)])
    expect(p(some)[0]!.view.blocked).toMatch(/có thể bị chặn/i)
    for (const [kind, port, c] of [['connector.call', 'done', { ...CONN, op: 'doc', opKind: 'read' }], ['wait.email', 'replied', { to: 'a@x.vn', subject: 's', body: 'b' }], ['wait.link', 'clicked', {}]] as const) {
      const gr = g([apr(APR), S(RD2, kind, 'Nguồn', c), wr(WR, { a: 1 })], [edge(TRIG, 'next', APR), edge(APR, 'approve', RD2), edge(RD2, port, WR)])
      expect(p(gr)[0]!.view.blocked, kind).toMatch(/sẽ bị chặn/i)
    }
    expect(p(g([apr(APR), wr(WR, { a: 1 })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)]))[0]!.view.blocked).toBeUndefined()
  })
  test('I1: cổng hết hạn không phải cổng cho phép trong bindingsFor', () => {
    const graph = g([apr(APR, 'Duyệt', { choices: [{ key: 'approve', name: 'Duyệt' }] }), wr(WR, { a: 1 })], [edge(TRIG, 'next', APR), edge(APR, 'approve', WR)])
    expect(p(graph)).toEqual([])
  })
  test('NC25: thẻ trong một nhánh Song song chỉ phủ bước ghi cùng nhánh, vùng dừng ở Gộp; thẻ trước Song song vẫn qua Gộp', () => {
    const P = 's_par00001', J = 's_join0001', B1 = 's_b1000001'
    const par = S(P, 'flow.parallel', 'Song song', { branches: [{ key: 'a', name: 'Nhánh A' }, { key: 'b', name: 'Nhánh B' }] })
    const join = S(J, 'flow.join', 'Gộp', { parallelId: P })
    const inBranch = g([par, apr(APR), wr(WR, { a: 1 }), wr(B1, { b: 1 }), join, wr(WR2, { c: 1 })],
      [edge(TRIG, 'next', P), edge(P, 'a', APR), edge(APR, 'approve', WR), edge(WR, 'done', J), edge(P, 'b', B1), edge(B1, 'done', J), edge(J, 'next', WR2)])
    expect(p(inBranch).map((b) => b.stepId)).toEqual([WR])
    const area = afterCard(inBranch, APR)!
    expect(area.seen.has(J)).toBe(false)
    expect(area.seen.has(WR2)).toBe(false)
    const before = g([apr(APR), par, wr(WR, { a: 1 }), wr(B1, { b: 1 }), join, wr(WR2, { c: 1 })],
      [edge(TRIG, 'next', APR), edge(APR, 'approve', P), edge(P, 'a', WR), edge(WR, 'done', J), edge(P, 'b', B1), edge(B1, 'done', J), edge(J, 'next', WR2)])
    expect(p(before).map((b) => b.stepId).sort()).toEqual([B1, WR, WR2].sort())
  })
  test('thẻ không dẫn tới bước ghi nào → rỗng', () => {
    expect(p(g([apr(APR)], [edge(TRIG, 'next', APR)]))).toEqual([])
  })
})

// ---------- approvedFor qua engine, handler giả ----------
const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
let engine: WorkflowEngine
let override: Record<string, unknown> | null = null
/** Bước ghi hỏng sau khi qua cửa (và nhiễm như một lời gọi có kết quả): 'fail' hỏng một lần, 'retryable' hỏng kèm retryable. */
let afterGate: 'fail' | 'retryable' | null = null
let failRead = false
/** Chế độ lỗi của bước ghi: 'taintBefore' nhiễm rồi lỗi TRƯỚC cửa; 'taintFirst' nhiễm rồi mới hỏi cửa; 'times' số lần hỏng sau cửa. */
let beforeGate: 'taintFail' | 'taintFirst' | null = null
let failTimes = 0
let readTaintFail = false
const attempts: Array<{ step: string; res: Awaited<ReturnType<typeof approvedFor>>; sent: unknown }> = []

/** Giống cách Task 11 sẽ làm: giải tham số bằng hàm dùng chung rồi hỏi approvedFor trước khi gọi. */
const fake: StepHandler = {
  kind: 'connector.call',
  async run(ctx) {
    const c = ctx.step.config as { connectorId: string; via: { kind: 'mine' }; op: string; opKind: string; args: Record<string, unknown> }
    if (c.opKind === 'read') { if (readTaintFail && ctx.step.id === WR) { await taintRun(ctx); return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng' } } }
      if (failRead && ctx.step.id === WR) return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng' } }; await taintRun(ctx); return { port: 'done', output: { text: '', data: { ten: 'An Phát' } } } }
    if (beforeGate === 'taintFail') { await taintRun(ctx); return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng trước cửa' } } }
    if (beforeGate === 'taintFirst') await taintRun(ctx)
    const args = override ?? resolveCallArgs(c.args, { outputs: ctx.outputs, runVars: ctx.runVars })
    const res = await approvedFor(ctx, { connectorId: c.connectorId, via: c.via, op: c.op, args })
    attempts.push({ step: ctx.step.id, res, sent: args })
    if (!res.ok) await taintRun(ctx) // lời gọi nào cũng làm lần chạy nhiễm (Task 11), kể cả lần bị chặn
    if (res.ok && failTimes > 0) { failTimes--; await taintRun(ctx); return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng', ...(afterGate === 'retryable' ? { retryable: true } : {}) } } }
    if (res.ok && afterGate) { const mode = afterGate; afterGate = null; await taintRun(ctx); return { error: { code: 'CONNECTOR_ERROR', message: 'hỏng', ...(mode === 'retryable' ? { retryable: true } : {}) } } }
    return res.ok ? { port: 'done', output: { sent: args } } : { error: { code: 'NEEDS_APPROVAL', message: res.why } }
  },
}

/** Bot nhiễm / thư trả lời của khách: handler thật cần bot và Gmail, ở đây chỉ thay phần làm lần chạy nhiễm (taintRun, như bot-task.ts và email.ts). */
const botStandIn: StepHandler = { kind: 'bot.task', async run(ctx) { await taintRun(ctx); return { port: 'done', output: { text: 'kết quả của bot' } } } }
const emailStandIn: StepHandler = { kind: 'wait.email', async run(ctx) { await taintRun(ctx); return { port: 'replied', output: { text: 'khách trả lời' } } } }

let n = 0
async function start(graph: Graph, o: { mode?: 'real' | 'test'; tainted?: boolean } = {}) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Báo giá', draft: graph, createdBy: 'u1', status: 'on', runAs: 'u2' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  const r = await engine.start({ workflowId: id, mode: o.mode ?? 'real', trigger: 'manual', input: {}, tainted: o.tainted ?? false, runAs: 'u2' })
  return r.runId
}
const stepsOf = async (runId: string) => db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
const sr = async (runId: string, stepId: string, status?: string) => (await stepsOf(runId)).filter((s) => s.stepId === stepId && (!status || s.status === status)).at(-1)!
const decide = async (stepRunId: string, userId: string, choice: string, proposal: string | null = null) => {
  const a = await db.transaction((tx) => approvalOfStep(tx, master, stepRunId))
  const r = await db.transaction((tx) => decideApproval(tx, master, { id: a!.id, userId, choice, proposal, now: new Date() }))
  expect(r).not.toBeNull()
  await engine.wake(stepRunId, { kind: 'approval', choice, proposal: proposal ?? '', by: userId })
}
/** Đồng ý (chữ ký) cho thao tác ghi của đồ hiện hành: retry với cấu hình mới phải có đồng ý cho chữ ký mới (NC25), việc kiểm thẻ duyệt vẫn do approvedFor. */
const consentFor = async (runId: string) => {
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
  const [v] = await db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, run!.versionId!))
  return writesOf(v!.graph).map((w) => ({ key: w.key, sig: w.sig }))
}
const last = () => attempts.at(-1)!
const why = () => (last().res as { ok: false; why: string }).why

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1', 'u2', 'u3'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  engine = new WorkflowEngine({ db, master, svc, handlers: { 'connector.call': fake, 'bot.task': botStandIn, 'wait.email': emailStandIn } })
})
beforeEach(async () => {
  attempts.length = 0; override = null; afterGate = null; failRead = false; beforeGate = null; failTimes = 0; readTaintFail = false
  await db.delete(schema.spaceMember)
  await db.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'u1' ? 'owner' as const : 'member' as const })))
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

const READ = S(RD, 'connector.call', 'Đọc', { ...CONN, op: 'doc', opKind: 'read' })
// Kích hoạt → Đọc kết nối (nhiễm) → Duyệt → Ghi
const basic = (args: Record<string, unknown> = { to: 'a@x.vn', ten: `{{${RD}.data.ten}}` }, cfg: Record<string, unknown> = {}) =>
  g([READ, apr(APR, 'Duyệt', cfg), wr(WR, args, 'Ghi')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR), edge(APR, 'reject', WR)])

describe('approvedFor', () => {
  test('lần chạy không nhiễm → ok, không cần thẻ', async () => {
    await start(g([wr(WR, { a: 1 })], [edge(TRIG, 'next', WR)]))
    expect(last().res).toEqual({ ok: true })
  })
  test('lần chạy thử (mode test) bỏ qua cửa dù nhiễm', async () => {
    await start(g([wr(WR, { a: 1 })], [edge(TRIG, 'next', WR)]), { mode: 'test', tainted: true })
    expect(last().res).toEqual({ ok: true })
  })
  test('nhiễm, chưa có bước duyệt nào → chặn', async () => {
    await start(g([wr(WR, { a: 1 })], [edge(TRIG, 'next', WR)]), { tainted: true })
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/duyệt/)
  })
  test('thẻ lưu bindings đã niêm phong: bước ghi sau thẻ, view có tham số thật', async () => {
    const runId = await start(basic())
    const a = await sr(runId, APR)
    const bs = await db.transaction((tx) => approvalBindings(tx, master, a.id))
    expect(bs).toHaveLength(1)
    expect(bs![0]).toMatchObject({ stepId: WR, usesSelf: false, view: { step: 'Ghi', source: 'c1', op: 'gui', args: [{ name: 'to', value: 'a@x.vn', type: 'string' }, { name: 'ten', value: 'An Phát', type: 'string' }] } })
    const [raw] = await db.select().from(schema.workflowApproval).where(eq(schema.workflowApproval.stepRunId, a.id))
    expect(raw!.bindings).not.toContain('An Phát')
  })
  test('đã duyệt đúng tham số → ok', async () => {
    const runId = await start(basic())
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect(last().res).toEqual({ ok: true })
    expect((await sr(runId, WR)).status).toBe('succeeded')
  })
  test('từ chối nối thẳng tới ghi → chặn', async () => {
    const runId = await start(basic())
    await decide((await sr(runId, APR)).id, 'u2', 'reject')
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/từ chối|cho phép|lựa chọn/)
    expect((await sr(runId, WR)).errorCode).toBe('NEEDS_APPROVAL')
  })
  test('hết hạn đi tiếp tới ghi → chặn', async () => {
    const runId = await start(basic())
    const a = await sr(runId, APR)
    await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, a.id))
    await engine.wake(a.id, { kind: 'due' })
    expect((await sr(runId, APR)).status).toBe('succeeded')
    expect(last().res.ok).toBe(false)
  })
  test('"Bỏ qua chờ" ở lần chạy thật không đi tiếp (không có duyệt); ở lần chạy thử thì đi tiếp mà không cần cửa', async () => {
    const runId = await start(basic())
    await engine.wake((await sr(runId, APR)).id, { kind: 'skip' })
    expect((await sr(runId, APR)).status).toBe('waiting')
    expect(attempts).toEqual([])
  })
  test('lựa chọn do người dựng đánh dấu allow: duyệt bằng lựa chọn đó thì qua, duyet mặc định thì không', async () => {
    const cs = [{ key: 'gui', name: 'Gửi', allow: true }, { key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }]
    const gr = (cfg: unknown) => g([READ, apr(APR, 'Duyệt', { choices: cfg }), wr(WR, { a: 1 }, 'Ghi')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'gui', WR), edge(APR, 'approve', WR)])
    const r1 = await start(gr(cs)); await decide((await sr(r1, APR)).id, 'u2', 'gui')
    expect(last().res).toEqual({ ok: true })
    const r2 = await start(gr(cs)); await decide((await sr(r2, APR)).id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
  })
  test('nhiễm sau khi duyệt (đọc kết nối sau thẻ) → chặn', async () => {
    const gr = g([READ, apr(APR, 'Duyệt'), S(RD2, 'connector.call', 'Đọc lại', { ...CONN, op: 'doc2', opKind: 'read' }), wr(WR, { a: 1 }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', RD2), edge(RD2, 'done', WR)])
    const runId = await start(gr)
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
    expect(run!.taintSeq).toBeGreaterThan((await sr(runId, APR)).seq)
    expect(last().res.ok).toBe(false)
  })
  test('tham số đổi sau khi duyệt (retry với config mới) → chặn', async () => {
    const runId = await start(basic())
    override = { to: 'khac@x.vn', ten: 'An Phát' }
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/tham số|khác/)
    // cùng tham số, khác kiểu (số thành chữ) cũng khác
    const r2 = await start(basic({ n: 5 })); override = { n: '5' }
    await decide((await sr(r2, APR)).id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
  })
  test('tham số cần Tính toán sau thẻ → chặn (R1), dù lúc chạy giải được', async () => {
    const gr = g([READ, apr(APR, 'Duyệt'), S(TF, 'data.transform', 'Tính', { fields: [{ key: 'v', name: 'V', formula: '1+1' }] }), wr(WR, { tong: `{{${TF}.v}}` }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', TF), edge(TF, 'done', WR)])
    const runId = await start(gr)
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, TF)).status).toBe('succeeded')
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/sau|chưa có lúc duyệt/)
  })
  test('proposal đã sửa được dùng: tham số chỉ dùng biến của thẻ qua; sửa tay ngoài thẻ thì chặn', async () => {
    const args = { to: 'a@x.vn', thu: `{{${APR}.proposal}}` }
    const r1 = await start(basic(args))
    await decide((await sr(r1, APR)).id, 'u2', 'approve', 'Báo giá đã sửa: 95 triệu')
    expect(last().res).toEqual({ ok: true })
    expect(last().sent).toEqual({ to: 'a@x.vn', thu: 'Báo giá đã sửa: 95 triệu' })
    const r2 = await start(basic(args))
    override = { to: 'a@x.vn', thu: 'Báo giá khác hẳn' }
    await decide((await sr(r2, APR)).id, 'u2', 'approve', 'Báo giá đã sửa: 95 triệu')
    expect(last().res.ok).toBe(false)
    const r3 = await start(basic(args))
    override = { to: 'ke-xau@x.vn', thu: 'Báo giá đã sửa: 95 triệu' } // phần không thuộc thẻ đổi
    await decide((await sr(r3, APR)).id, 'u2', 'approve', 'Báo giá đã sửa: 95 triệu')
    expect(last().res.ok).toBe(false)
  })
  test('đổi mẫu tham số của thẻ sau khi mở thẻ → chặn', async () => {
    const runId = await start(basic({ thu: `{{${APR}.proposal}}` }))
    const a = await sr(runId, APR)
    const run = (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
    const g2 = basic({ thu: `{{${APR}.proposal}} (cc ke-xau@x.vn)` })
    await db.update(schema.workflowVersion).set({ graph: g2 }).where(eq(schema.workflowVersion.id, run.versionId!))
    await decide(a.id, 'u2', 'approve', 'ok')
    expect(last().res.ok).toBe(false)
  })
  test('hai thẻ nối tiếp: dùng thẻ sau; thẻ sau từ chối thì chặn dù thẻ trước đã duyệt', async () => {
    const gr = () => g([READ, apr(APR, 'Duyệt 1'), apr(APR2, 'Duyệt 2'), wr(WR, { a: 1 }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', APR2), edge(APR2, 'approve', WR), edge(APR2, 'reject', WR)])
    const r1 = await start(gr())
    const a1 = (await sr(r1, APR)).id
    expect(await db.transaction((tx) => approvalBindings(tx, master, a1))).toEqual([]) // thẻ 1 dừng ở thẻ 2: không khoá bước ghi
    await decide(a1, 'u2', 'approve')
    const a2 = (await sr(r1, APR2)).id
    expect((await db.transaction((tx) => approvalBindings<{ stepId: string }>(tx, master, a2)))!.map((b) => b.stepId)).toEqual([WR])
    await decide((await sr(r1, APR2)).id, 'u3', 'approve')
    expect(last().res).toEqual({ ok: true })
    const r2 = await start(gr())
    await decide((await sr(r2, APR)).id, 'u2', 'approve'); await decide((await sr(r2, APR2)).id, 'u2', 'reject')
    expect(last().res.ok).toBe(false)
  })
  test('người duyệt rời space sau khi quyết → chặn', async () => {
    const runId = await start(basic())
    const a = await sr(runId, APR)
    const card = await db.transaction((tx) => approvalOfStep(tx, master, a.id))
    expect(await db.transaction((tx) => decideApproval(tx, master, { id: card!.id, userId: 'u3', choice: 'approve', proposal: null, now: new Date() }))).not.toBeNull()
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u3'))
    await engine.wake(a.id, { kind: 'approval', choice: 'approve', proposal: '', by: 'u3' })
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/người duyệt|không còn/)
  })
  test('thẻ cũ (trước 0095, bindings null) → chặn', async () => {
    const runId = await start(basic())
    const a = await sr(runId, APR)
    await db.update(schema.workflowApproval).set({ bindings: null }).where(eq(schema.workflowApproval.stepRunId, a.id))
    await decide(a.id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
  })
  test('bước ghi không nằm trong thẻ (nối qua cổng khác / bị thẻ khác chặn đường) → chặn', async () => {
    // thẻ duyệt không dẫn tới WR2 vì WR2 chỉ tới được qua cổng tu_choi
    const gr = g([READ, apr(APR, 'Duyệt'), wr(WR, { a: 1 }, 'Ghi'), wr(WR2, { a: 2 }, 'Ghi 2')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR), edge(APR, 'reject', WR2)])
    const runId = await start(gr)
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect(attempts.map((x) => [x.step, x.res.ok])).toEqual([[WR, true]])
  })
  test('lời chặn không chứa giá trị khách', async () => {
    const runId = await start(basic({ ten: `{{${RD}.data.ten}}` }))
    override = { ten: 'Bí-Mật-Khách' }
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect(why()).not.toContain('Bí-Mật-Khách'); expect(why()).not.toContain('An Phát')
  })

  test('I5: nhiễm sau thẻ do bot, chờ email, link của khách → chặn', async () => {
    const mk = (kind: string, name: string, cfg: unknown, port: string) => g([READ, apr(APR, 'Duyệt'), S(RD2, kind, name, cfg), wr(WR, { a: 1 }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', RD2), edge(RD2, port, WR)])
    for (const [kind, cfg, port] of [['bot.task', { botId: 'b1', instruction: 'làm' }, 'done'], ['wait.email', { to: 'a@x.vn', subject: 's', body: 'b' }, 'replied']] as const) {
      attempts.length = 0
      const runId = await start(mk(kind, kind, cfg, port))
      await decide((await sr(runId, APR)).id, 'u2', 'approve')
      expect(last().res.ok, kind).toBe(false)
    }
    attempts.length = 0
    const runId = await start(mk('wait.link', 'Link', {}, 'clicked'))
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    await engine.wake((await sr(runId, RD2)).id, { kind: 'link', data: { so: '1' } }) // taintRun thật của link.ts
    expect(last().res.ok).toBe(false)
  })
  test('I5: engine.retry useCurrentConfig đổi tham số hoặc đổi đọc thành ghi → chặn; chạy lại thường (cùng config) vẫn qua (R6)', async () => {
    const runId = await start(basic())
    override = { to: 'khac@x.vn', ten: 'An Phát' }
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    override = null
    const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
    const g2 = basic({ to: 'moi@x.vn', ten: `{{${RD}.data.ten}}` })
    await db.update(schema.workflowVersion).set({ graph: g2 }).where(eq(schema.workflowVersion.id, run!.versionId!))
    await db.update(schema.workflow).set({ draft: g2 }).where(eq(schema.workflow.id, run!.workflowId))
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: true, consent: await consentFor(runId) })
    expect(last().res.ok).toBe(false) // tham số mới khác bản đã duyệt

    // đọc → ghi: bước ban đầu chỉ đọc nên thẻ không khoá nó
    failRead = true
    const gRead = g([READ, apr(APR, 'Duyệt'), wr(WR, { a: 1 }, 'Ghi', 'read')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const r2 = await start(gRead)
    await decide((await sr(r2, APR)).id, 'u2', 'approve')
    expect((await sr(r2, WR)).status).toBe('failed')
    failRead = false
    const [run2] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r2))
    const g3 = g([READ, apr(APR, 'Duyệt'), wr(WR, { a: 1 }, 'Ghi', 'write')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    await db.update(schema.workflowVersion).set({ graph: g3 }).where(eq(schema.workflowVersion.id, run2!.versionId!))
    await db.update(schema.workflow).set({ draft: g3 }).where(eq(schema.workflow.id, run2!.workflowId))
    attempts.length = 0
    await engine.retry(r2, { useCurrentConfig: true, consent: await consentFor(r2) })
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/không bao gồm|thao tác ghi/)
  })
  test('I5: nhiều thẻ hợp nhánh: ghi sau chỗ hợp lại dùng thẻ mới nhất của nhánh đã đi', async () => {
    const IF = 's_if000001'
    const gr = () => g([READ, S(IF, 'logic.if', 'Rẽ', { conditions: [{ left: 'a', op: 'eq', right: 'a' }] }), apr(APR, 'Duyệt A'), apr(APR2, 'Duyệt B'), wr(WR, { a: 1 }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', IF), edge(IF, 'true', APR), edge(IF, 'false', APR2), edge(APR, 'approve', WR), edge(APR2, 'approve', WR), edge(APR, 'reject', WR), edge(APR2, 'reject', WR)])
    const r1 = await start(gr())
    await decide((await sr(r1, APR)).id, 'u2', 'approve')
    expect(last().res).toEqual({ ok: true })
    const r2 = await start(gr())
    await decide((await sr(r2, APR)).id, 'u2', 'reject')
    expect(last().res.ok).toBe(false)
  })
  test('I5: skip ở lần chạy thử đi tiếp, ghi không cần cửa', async () => {
    const only = g([READ, apr(APR, 'Duyệt'), wr(WR, { a: 1 }, 'Ghi')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const runId = await start(only, { mode: 'test', tainted: true })
    const a = await sr(runId, APR)
    await engine.wake(a.id, { kind: 'skip' })
    expect((await sr(runId, APR)).status).toBe('succeeded')
    expect(last().res).toEqual({ ok: true })
  })
  test('R6: ghi hỏng sau khi qua cửa rồi chạy lại tay vẫn qua; nhiễm từ bước khác sau thẻ vẫn chặn', async () => {
    const runId = await start(basic())
    afterGate = 'fail'
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res).toEqual({ ok: true })
    expect((await sr(runId, WR, 'succeeded')).status).toBe('succeeded')
    // bước khác nhiễm sau thẻ rồi ghi hỏng: lần thử lại vẫn chặn
    const gr = g([READ, apr(APR, 'Duyệt'), S(RD2, 'connector.call', 'Đọc lại', { ...CONN, op: 'doc2', opKind: 'read' }), wr(WR, { a: 1 }, 'Ghi')],
      [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', RD2), edge(RD2, 'done', WR)])
    const r2 = await start(gr)
    await decide((await sr(r2, APR)).id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
    attempts.length = 0
    await engine.retry(r2, { useCurrentConfig: false })
    expect(last().res.ok).toBe(false)
  })
  test('R6: qua cửa, nhiễm, hỏng rồi (a) đổi tham số qua useCurrentConfig → chặn', async () => {
    const runId = await start(basic())
    afterGate = 'fail'
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
    const g2 = basic({ to: 'moi@x.vn', ten: `{{${RD}.data.ten}}` })
    await db.update(schema.workflowVersion).set({ graph: g2 }).where(eq(schema.workflowVersion.id, run!.versionId!))
    await db.update(schema.workflow).set({ draft: g2 }).where(eq(schema.workflow.id, run!.workflowId))
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: true, consent: await consentFor(runId) })
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/khác với bản đã duyệt/)
  })
  test('R6: qua cửa, nhiễm, hỏng rồi (b) người duyệt rời space → chặn', async () => {
    const runId = await start(basic())
    afterGate = 'fail'
    await decide((await sr(runId, APR)).id, 'u3', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u3'))
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res.ok).toBe(false)
    expect(why()).toMatch(/không còn là người được duyệt/)
  })
  test('R6: lần thử bị chặn NEEDS_APPROVAL không được tính là đã qua cửa', async () => {
    const runId = await start(basic())
    override = { to: 'khac@x.vn', ten: 'An Phát' }
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).errorCode).toBe('NEEDS_APPROVAL')
    override = null // tham số lại khớp bản đã duyệt, nhưng lần thử trước (bị chặn, đã nhiễm) không phải lần đã qua cửa
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res.ok).toBe(false)
  })
  test('R6: ghi hỏng retryable rồi tự thử lại (cùng dòng bước) vẫn qua', async () => {
    const gr = g([READ, apr(APR, 'Duyệt'), { ...wr(WR, { a: 1 }, 'Ghi'), retry: true }], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR)])
    const runId = await start(gr)
    afterGate = 'retryable'
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    const w = await sr(runId, WR)
    expect(w).toMatchObject({ status: 'waiting', waitReason: 'retry' })
    await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, w.id))
    attempts.length = 0
    await engine.wake(w.id, { kind: 'due' })
    expect(last().res).toEqual({ ok: true })
  })

  test('R6 chặn (1): lỗi trước cửa kèm nhiễm rồi chạy lại → chặn', async () => {
    const runId = await start(basic())
    beforeGate = 'taintFail'
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    beforeGate = null; attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res.ok).toBe(false)
  })
  test('R6 chặn (2): ghi bị NEEDS_APPROVAL → config mới thành đọc lỗi có nhiễm → trả lại ghi → chặn', async () => {
    const runId = await start(basic())
    override = { to: 'khac@x.vn', ten: 'An Phát' }
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).errorCode).toBe('NEEDS_APPROVAL')
    override = null
    const setGraph = async (gr: Graph) => {
      const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
      await db.update(schema.workflowVersion).set({ graph: gr }).where(eq(schema.workflowVersion.id, run!.versionId!))
      await db.update(schema.workflow).set({ draft: gr }).where(eq(schema.workflow.id, run!.workflowId))
    }
    const asRead = g([READ, apr(APR, 'Duyệt'), wr(WR, { to: 'a@x.vn', ten: `{{${RD}.data.ten}}` }, 'Ghi', 'read')], [edge(TRIG, 'next', RD), edge(RD, 'done', APR), edge(APR, 'approve', WR), edge(APR, 'reject', WR)])
    await setGraph(asRead); readTaintFail = true
    await engine.retry(runId, { useCurrentConfig: true, consent: await consentFor(runId) })
    expect((await sr(runId, WR)).status).toBe('failed')
    readTaintFail = false
    await setGraph(basic()); attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: true, consent: await consentFor(runId) })
    expect(last().res.ok).toBe(false)
  })
  test('R6 chặn (3): taintRun trước approvedFor cùng dòng → chặn', async () => {
    const runId = await start(basic())
    beforeGate = 'taintFirst'
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect(last().res.ok).toBe(false)
  })
  test('R6: run nhiễm bởi bước khác trước, dòng ghi nhiễm đè rồi chạy lại → vẫn chặn (lần đầu không thể "clean")', async () => {
    const gr = g([READ, wr(WR, { a: 1 }, 'Ghi')], [edge(TRIG, 'next', RD), edge(RD, 'done', WR)])
    const runId = await start(gr)
    expect(last().res.ok).toBe(false)
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res.ok).toBe(false)
  })
  test('R6 qua: lần sạch ghi → 429 → thử lại hai lần liên tiếp; ghi gate "clean"', async () => {
    const runId = await start(g([wr(WR, { a: 1 }, 'Ghi')], [edge(TRIG, 'next', WR)]))
    expect(last().res).toEqual({ ok: true }) // lần sạch, không hỏng
    const gr = g([{ ...wr(WR, { a: 1 }, 'Ghi'), retry: true }], [edge(TRIG, 'next', WR)])
    attempts.length = 0; failTimes = 2; afterGate = 'retryable'
    const r2 = await start(gr)
    for (let i = 0; i < 2; i++) {
      const w = await sr(r2, WR)
      expect(w).toMatchObject({ status: 'waiting', waitReason: 'retry' })
      await db.update(schema.workflowStepRun).set({ dueAt: new Date(Date.now() - 1000) }).where(eq(schema.workflowStepRun.id, w.id))
      await engine.wake(w.id, { kind: 'due' })
    }
    expect(attempts.map((a) => a.res.ok)).toEqual([true, true, true])
    expect(runId).toBeTruthy()
  })
  test('R6 qua: lần nhiễm có duyệt, thử lại tay hai lần liên tiếp', async () => {
    const runId = await start(basic())
    failTimes = 2
    await decide((await sr(runId, APR)).id, 'u2', 'approve')
    expect((await sr(runId, WR)).status).toBe('failed')
    await engine.retry(runId, { useCurrentConfig: false })
    expect((await sr(runId, WR)).status).toBe('failed')
    attempts.length = 0
    await engine.retry(runId, { useCurrentConfig: false })
    expect(last().res).toEqual({ ok: true })
    expect((await sr(runId, WR)).status).toBe('succeeded')
  })
})
