// NC25a Task 8: bước Lặp từng phần tử (flow.each) với handler thật; bước thân trong con là handler giả (đếm số lần chạy từng phần tử).
import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { insertChildren, outputsOf, schema, writeStepState } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { WorkflowSweeper } from '../src/workflows/sweeper.ts'
import type { StepHandler, StepResult } from '../src/workflows/types.ts'
import { edge, env, freshSpace, G, gate, kidsOf, lockViolations, master, probeLocks, runOf, S, settle, setup, stepsOf, svc, teardown } from './workflow-children-helpers.ts'

beforeAll(setup)
afterAll(teardown)

const TRIG = 's_trig0001', EACH = 's_each0001', AFTER = 's_after001', BAD = 's_bad00001', READ = 's_read0001'
const CT = 's_ctrig001', KB = 's_kbody001', RET = 's_ret00001', APR = 's_apr00001', KCALL = 's_kcall001'
const ENDED = ['succeeded', 'failed', 'cancelled']
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------- handler giả ----------
type Item = { m?: 'ok' | 'fail' | 'flaky' | 'wait' | 'waitfail' | 'gate'; v?: unknown; big?: number; gate?: string; ms?: number; ten?: string }
const log: string[] = []
const runs = new Map<string, number>() // `${cha}:${index}` → số lần thân chạy
const live = { all: 0, maxAll: 0, by: new Map<string, number>(), maxBy: new Map<string, number>() }
const failing = new Set<number>() // index đang lỗi (chạy lại chỉ phần tử lỗi)
let readOut: unknown = { rows: [], hasMore: false }
const fakes: Partial<Record<StepKind, StepHandler>> = {
  // Thân của con (kind table.read: thử lại được). Ở cha (không có cha) thì là bước Đọc bảng trả `readOut`.
  'table.read': {
    kind: 'table.read',
    async run(ctx): Promise<StepResult> {
      if (!ctx.run.parentRunId) return { port: 'found', output: readOut }
      const inp = ctx.input as { item: Item; index: number }
      const it = inp.item ?? {}
      const key = `${ctx.run.parentRunId}:${inp.index}`
      runs.set(key, (runs.get(key) ?? 0) + 1)
      const p = ctx.run.parentRunId
      if (failing.has(inp.index) || it.m === 'fail') return { error: { code: 'OTHER_ERROR', message: 'Phần tử hỏng khach-bi-mat' } }
      if (it.m === 'flaky' && ctx.stepRun.attempt === 1) return { error: { code: 'OTHER_ERROR', message: 'Lỗi tạm', retryable: true } }
      if (it.m === 'wait' || it.m === 'waitfail') return { wait: { reason: 'timer', dueAt: null } }
      return {
        call: async () => {
          log.push(`s${inp.index}`)
          live.all++; live.maxAll = Math.max(live.maxAll, live.all)
          live.by.set(p, (live.by.get(p) ?? 0) + 1); live.maxBy.set(p, Math.max(live.maxBy.get(p) ?? 0, live.by.get(p)!))
          try {
            if (it.m === 'gate') await gate(it.gate!).p
            await sleep(it.ms ?? 5)
          } finally { live.all--; live.by.set(p, live.by.get(p)! - 1) }
          log.push(`e${inp.index}`)
          return () => ({ port: 'found', output: { v: it.big ? 'x'.repeat(it.big) : it.v ?? inp.index } })
        },
      }
    },
    async resume(ctx, ev) {
      if (ev.kind !== 'due') return { wait: { reason: 'timer', dueAt: null } }
      if ((ctx.input as { item?: Item }).item?.m === 'waitfail') return { error: { code: 'OTHER_ERROR', message: 'Hỏng sau khi chờ' } }
      return { port: 'found', output: { v: 'due' } }
    },
  },
  'logic.if': { kind: 'logic.if', async run() { return { port: 'true', output: {} } } },
}
const engine = (extra: Partial<Record<StepKind, StepHandler>> = {}) => new WorkflowEngine({ db: env.db, master, svc, now: () => env.clock, handlers: { ...fakes, ...extra }, lockProbe: probeLocks })
const sweeper = (e: WorkflowEngine) => new WorkflowSweeper({ db: env.db, engine: e, now: () => env.clock, graceMs: 2000 })

// ---------- đồ ----------
const childG = (o: { approval?: boolean; call?: string } = {}): Graph => {
  const steps: unknown[] = [S(CT, 'trigger.call', 'Được gọi', { fields: [{ key: 'ten', name: 'Tên', type: 'text', required: false }] })]
  const edges = [edge(CT, 'next', KB)]
  steps.push(S(KB, 'table.read', 'Việc', { tableId: 't', filters: [] }))
  if (o.approval) steps.push(S(APR, 'wait.approval', 'Duyệt', { approvers: ['u1'], proposal: 'ok?', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }] }))
  if (o.call) steps.push(S(KCALL, 'flow.call', 'Gọi cháu', { workflowId: o.call, inputs: {} }))
  steps.push(S(RET, 'flow.return', 'Trả', { fields: [{ key: 'v', name: 'V', value: `{{${KB}.v}}` }] }))
  edges.push(edge(KB, 'found', RET))
  return G(steps, edges)
}
type EachOpts = { parallel?: number; onError?: 'continue' | 'stop'; maxItems?: number; list?: string; withErrors?: boolean; loi?: boolean; read?: boolean }
const parentG = (child: string, o: EachOpts = {}): Graph => {
  const steps: unknown[] = [S(TRIG, 'trigger.manual', 'Bắt đầu', { fields: [] })]
  const edges = []
  let prev = TRIG, port = 'next'
  if (o.read) { steps.push(S(READ, 'table.read', 'Tìm khách', { tableId: 't', filters: [] })); edges.push(edge(prev, port, READ)); prev = READ; port = 'found' }
  steps.push(S(EACH, 'flow.each', 'Lặp khách', {
    list: o.list ?? (o.read ? `{{${READ}.rows}}` : `{{${TRIG}.items}}`), workflowId: child, inputs: { ten: '{{item.ten}}' },
    parallel: o.parallel ?? 1, onError: o.onError ?? 'continue', maxItems: o.maxItems ?? 100,
  }))
  edges.push(edge(prev, port, EACH))
  steps.push(S(AFTER, 'logic.if', 'Sau', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] }))
  edges.push(edge(EACH, 'done', AFTER))
  if (o.withErrors || o.loi) steps.push(S(BAD, 'logic.if', 'Xử lỗi', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] }))
  if (o.withErrors) edges.push(edge(EACH, 'has_errors', BAD))
  if (o.loi) edges.push(edge(EACH, 'error', BAD))
  return G(steps, edges)
}

let nWf = 0
async function mk(graph: Graph, spaceId: string, children?: Record<string, string>) {
  const id = `fe${++nWf}-${randomUUID().slice(0, 6)}`
  const versionId = `v1-${id}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Lặp ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1', children: children ?? null })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return { id, versionId }
}
async function loop(o: EachOpts & { child?: Graph; space?: string } = {}) {
  const space = o.space ?? await freshSpace()
  const child = await mk(o.child ?? childG(), space)
  const parent = await mk(parentG(child.id, o), space, { [EACH]: child.versionId })
  return { space, child, parent }
}
const start = (e: WorkflowEngine, wf: string, items: unknown, o: { background?: boolean } = {}) =>
  e.start({ workflowId: wf, mode: 'real', trigger: 'manual', input: { items }, tainted: false, runAs: 'u1', ...o })
const ended = (id: string) => async () => ENDED.includes((await runOf(id)).status)
const outs = (runId: string) => env.db.transaction(async (tx) => outputsOf(tx, master, await runOf(runId)))
const eachRow = async (runId: string) => (await stepsOf(runId)).filter((s) => s.stepId === EACH).at(-1)!
const items = (n: number, f: (i: number) => Item = () => ({})) => Array.from({ length: n }, (_, i) => ({ ten: `K${i + 1}`, ...f(i + 1) }))
const countOf = (runId: string, i: number) => runs.get(`${runId}:${i}`) ?? 0

beforeEach(() => { log.length = 0; failing.clear(); live.all = 0; live.maxAll = 0 })

test('0 phần tử: đi cổng Xong ngay; 1 phần tử: chạy con với item, index và trường theo {{Phần tử.…}}', async () => {
  const e = engine()
  const f = await loop()
  const r0 = await start(e, f.parent.id, [])
  await settle(e, ended(r0.runId))
  expect((await runOf(r0.runId)).status).toBe('succeeded')
  expect((await outs(r0.runId)).get(EACH)).toEqual({ count: 0, ok: 0, failed: 0, results: [] })
  expect(await kidsOf(r0.runId)).toEqual([])

  const r1 = await start(e, f.parent.id, [{ ten: 'Lan', v: 7 }])
  await settle(e, ended(r1.runId))
  expect((await runOf(r1.runId)).status).toBe('succeeded')
  const [k] = await kidsOf(r1.runId)
  expect(k).toMatchObject({ childKind: 'item', childIndex: 0, status: 'succeeded', held: false, versionId: f.child.versionId })
  expect((await outs(k!.id)).get(CT)).toEqual({ ten: 'Lan', item: { ten: 'Lan', v: 7 }, index: 1 })
  expect((await outs(r1.runId)).get(EACH)).toEqual({ count: 1, ok: 1, failed: 0, results: [{ index: 1, ok: true, output: { v: 7 } }] })
  expect(lockViolations).toEqual([])
})

test('100 phần tử chạy hết (5 cùng lúc), kết quả to bị cắt ≤ 60 KB từ cuối; 101 phần tử: TOO_MANY_ITEMS, không tạo con', async () => {
  const e = engine()
  const f = await loop({ parallel: 5 })
  const r = await start(e, f.parent.id, items(100, () => ({ big: 1000, ms: 1 })))
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  const out = (await outs(r.runId)).get(EACH) as { count: number; ok: number; failed: number; truncated?: boolean; results: Array<{ index: number; ok: boolean; output?: unknown }> }
  expect(out).toMatchObject({ count: 100, ok: 100, failed: 0, truncated: true })
  expect(out.results).toHaveLength(100)
  expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(60 * 1024)
  expect(out.results[0]).toEqual({ index: 1, ok: true, output: { v: 'x'.repeat(1000) } })
  expect(out.results[99]).toEqual({ index: 100, ok: true })
  // Bỏ từ cuối: phần đầu còn output, phần cuối không.
  const firstGone = out.results.findIndex((x) => !('output' in x))
  expect(out.results.slice(firstGone).every((x) => !('output' in x))).toBe(true)
  for (let i = 1; i <= 100; i++) expect(countOf(r.runId, i)).toBe(1)

  const r2 = await start(e, f.parent.id, items(101))
  await settle(e, ended(r2.runId))
  expect(await eachRow(r2.runId)).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  expect(await kidsOf(r2.runId)).toEqual([])
})

test('maxItems nhỏ hơn danh sách: TOO_MANY_ITEMS; không phải danh sách: NOT_A_LIST; ô ghép chữ: NOT_A_LIST', async () => {
  const e = engine()
  const f = await loop({ maxItems: 3 })
  const r = await start(e, f.parent.id, items(4))
  await settle(e, ended(r.runId))
  expect(await eachRow(r.runId)).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  const r2 = await start(e, f.parent.id, { a: 1 })
  await settle(e, ended(r2.runId))
  expect(await eachRow(r2.runId)).toMatchObject({ status: 'failed', errorCode: 'NOT_A_LIST' })
  const g = await loop({ list: `Danh sách: {{${TRIG}.items}}` })
  const r3 = await start(e, g.parent.id, items(2))
  await settle(e, ended(r3.runId))
  expect(await eachRow(r3.runId)).toMatchObject({ status: 'failed', errorCode: 'NOT_A_LIST' })
})

test('parallel 1 giữ thứ tự (phần tử 2 bắt đầu sau khi 1 kết thúc); parallel 5 không quá 5 cùng lúc', async () => {
  const e = engine()
  const f = await loop({ parallel: 1 })
  const r = await start(e, f.parent.id, items(4, () => ({ ms: 15 })))
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(log).toEqual(['s1', 'e1', 's2', 'e2', 's3', 'e3', 's4', 'e4'])

  const g = await loop({ parallel: 5 })
  const r2 = await start(e, g.parent.id, items(12, () => ({ ms: 40 })))
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(live.maxBy.get(r2.runId)).toBeLessThanOrEqual(5)
  expect(live.maxBy.get(r2.runId)).toBeGreaterThan(1)
  expect((await kidsOf(r2.runId)).every((k) => k.status === 'succeeded' && !k.held)).toBe(true)
})

test('chạy tiếp khi lỗi: cổng Có lỗi chưa nối → CHILD_FAILED "2 trên 5 phần tử lỗi"; nối thì đi Có lỗi với kết quả từng phần tử', async () => {
  const e = engine()
  const f = await loop({ parallel: 2 })
  const its = items(5, (i) => (i === 2 || i === 4 ? { m: 'fail' } : {}))
  const r = await start(e, f.parent.id, its)
  await settle(e, ended(r.runId))
  const row = await eachRow(r.runId)
  expect(row).toMatchObject({ status: 'failed', errorCode: 'CHILD_FAILED' })
  expect(row.error).toContain('2 trên 5 phần tử lỗi')
  expect(row.error).not.toContain('bi-mat')
  for (let i = 1; i <= 5; i++) expect(countOf(r.runId, i)).toBe(1)

  const g = await loop({ parallel: 2, withErrors: true })
  const r2 = await start(e, g.parent.id, its)
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect(await eachRow(r2.runId)).toMatchObject({ status: 'succeeded', port: 'has_errors' })
  const out = (await outs(r2.runId)).get(EACH) as { results: unknown[] }
  expect(out).toMatchObject({ count: 5, ok: 3, failed: 2 })
  expect(out.results[1]).toEqual({ index: 2, ok: false, error_code: 'OTHER_ERROR' })
  expect(out.results[2]).toEqual({ index: 3, ok: true, output: { v: 3 } })
})

test('dừng ngay: phần đang chạy chạy xong, phần giữ bị huỷ (không chạy), bước đi cổng Lỗi', async () => {
  const e = engine()
  const f = await loop({ parallel: 2, onError: 'stop', loi: true })
  const its = items(5, (i) => (i === 1 ? { m: 'fail' } : i === 2 ? { m: 'gate', gate: 'stop-2' } : {}))
  const r = await start(e, f.parent.id, its)
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'failed' && log.includes('s2'), { noIdle: true })
  await settle(e, async () => (await kidsOf(r.runId)).slice(2).every((k) => k.status === 'cancelled'), { noIdle: true })
  expect((await runOf(r.runId)).status).toBe('waiting') // còn phần tử 2 đang chạy
  gate('stop-2').open()
  await settle(e, ended(r.runId))
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['failed', 'succeeded', 'cancelled', 'cancelled', 'cancelled'])
  for (const i of [3, 4, 5]) expect(countOf(r.runId, i)).toBe(0)
  expect(await eachRow(r.runId)).toMatchObject({ status: 'succeeded', port: 'error' })
  const out = (await outs(r.runId)).get(EACH) as Record<string, unknown>
  expect(out).toMatchObject({ error_code: 'CHILD_FAILED', count: 5, ok: 1, failed: 1 })
  expect(lockViolations).toEqual([])
})

test('lỗi tạm trong con tự thử lại (bước con chờ thử lại, cha vẫn chờ)', async () => {
  const e = engine()
  const f = await loop()
  const r = await start(e, f.parent.id, items(2, (i) => (i === 1 ? { m: 'flaky' } : {})))
  await settle(e, async () => (await stepsOf((await kidsOf(r.runId))[0]!.id)).some((s) => s.waitReason === 'retry'))
  expect((await runOf(r.runId)).status).toBe('waiting')
  env.clock = new Date(env.clock.getTime() + 31_000)
  await sweeper(e).tick()
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(countOf(r.runId, 1)).toBe(2)
  expect(countOf(r.runId, 2)).toBe(1)
})

test('sập ở từng mốc (trước xếp hàng, sau khi con xong, sau khi cha chọn phần tử kế mà chưa nhả) rồi khôi phục: không phần tử nào chạy hai lần', async () => {
  const sabotage = (e: WorkflowEngine, what: 'promote' | 'notify' | 'release') => {
    const x = e as unknown as Record<string, unknown>
    if (what === 'promote') x.promoteSpace = async () => {}
    if (what === 'notify') x.notifyParent = () => {}
    if (what === 'release') x.releaseKids = async () => {}
    return e
  }
  for (const what of ['promote', 'notify', 'release'] as const) {
    const f = await loop({ parallel: 2 })
    const e1 = sabotage(engine(), what)
    const r = await start(e1, f.parent.id, items(5))
    await e1.idle()
    // "Khởi động lại" nhiều lần: mỗi lần một tiến trình hỏng đúng mốc đó, rồi khôi phục.
    for (let i = 0; i < 30 && !(await ended(r.runId)()); i++) {
      const e2 = sabotage(engine(), what)
      await e2.recover()
      await sweeper(e2).tick()
      await e2.idle()
    }
    const e3 = engine()
    await e3.recover()
    await sweeper(e3).tick()
    await settle(e3, ended(r.runId))
    expect((await runOf(r.runId)).status, what).toBe('succeeded')
    for (let i = 1; i <= 5; i++) expect(countOf(r.runId, i), `${what} #${i}`).toBe(1)
  }
  expect(lockViolations).toEqual([])
})

test('chạy lại lần chạy cha: chỉ phần tử lỗi chạy lại, phần tử đã xong giữ nguyên', async () => {
  const e = engine()
  const f = await loop({ parallel: 2 })
  failing.add(2); failing.add(4)
  const r = await start(e, f.parent.id, items(5))
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  const before = (await kidsOf(r.runId)).map((k) => k.id)
  failing.clear()
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await kidsOf(r.runId)).map((k) => k.id)).toEqual(before)
  expect([1, 2, 3, 4, 5].map((i) => countOf(r.runId, i))).toEqual([1, 2, 1, 2, 1])
  expect((await outs(r.runId)).get(EACH)).toMatchObject({ count: 5, ok: 5, failed: 0 })
})

test('danh sách chụp lúc bắt đầu: bảng đổi sau đó không ảnh hưởng; Tìm dòng báo hasMore: TOO_MANY_ITEMS', async () => {
  const e = engine()
  const f = await loop({ read: true })
  readOut = { count: 2, hasMore: false, rows: [{ ten: 'A', m: 'gate', gate: 'snap-1' }, { ten: 'B' }] }
  const r = await start(e, f.parent.id, null, { background: true })
  await settle(e, async () => log.includes('s1'), { noIdle: true })
  readOut = { count: 2, hasMore: false, rows: [{ ten: 'ĐỔI' }, { ten: 'ĐỔI' }] }
  gate('snap-1').open()
  await settle(e, ended(r.runId))
  const kids = await kidsOf(r.runId)
  expect((await outs(kids[1]!.id)).get(CT)).toMatchObject({ ten: 'B', index: 2 })

  readOut = { count: 2, hasMore: true, rows: [{ ten: 'A' }, { ten: 'B' }] }
  const r2 = await start(e, f.parent.id, null)
  await settle(e, ended(r2.runId))
  expect(await eachRow(r2.runId)).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  expect(await kidsOf(r2.runId)).toEqual([])
})

test('huỷ cha giữa chừng: con đang chạy và con giữ đều bị huỷ, con giữ không chạy', async () => {
  const e = engine()
  const f = await loop({ parallel: 2 })
  const r = await start(e, f.parent.id, items(5, () => ({ m: 'wait' })))
  await settle(e, async () => (await kidsOf(r.runId)).filter((k) => k.status === 'waiting').length === 2)
  await e.cancel(r.runId, 'u1')
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => ENDED.includes(k.status)))
  expect((await runOf(r.runId)).status).toBe('cancelled')
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled', 'cancelled'])
  for (const i of [3, 4, 5]) expect(countOf(r.runId, i)).toBe(0)
})

// Đếm con (lần chạy cha vừa được đánh thức thì chạy tiếp không qua trần, như mọi lần chạy đang chờ của NC19; nó chỉ 'running' thoáng qua giữa hai đoạn).
test('năm bước Lặp parallel 5 cùng một space (đòi 25 chỗ): con running không quá 20 (trần space), mỗi lặp không quá 5', async () => {
  const e = engine()
  const space = await freshSpace()
  const loops = await Promise.all([0, 1, 2, 3, 4].map(() => loop({ parallel: 5, space })))
  let maxRunning = 0
  /** Cận lỏng (Task 9): mọi lần chạy 'running' của space (cả cha vừa được đánh thức) không quá 20 cộng số cha đang chờ con. */
  let overLoose = 0
  const watch = setInterval(() => {
    void env.db.execute(sql`select count(*)::int n from workflow_run where space_id = ${space} and status = 'running' and parent_run_id is not null`).then((x) => { maxRunning = Math.max(maxRunning, Number(x.rows[0]!.n)) }, () => {})
    void env.db.execute(sql`select (select count(*)::int from workflow_run where space_id = ${space} and status = 'running') - (select count(distinct s.run_id)::int from workflow_step_run s join workflow_run r on r.id = s.run_id where r.space_id = ${space} and s.status = 'waiting' and s.wait_reason = 'children') - 20 as n`)
      .then((x) => { overLoose = Math.max(overLoose, Number(x.rows[0]!.n)) }, () => {})
  }, 10)
  try {
    const rs = await Promise.all(loops.map((l) => start(e, l.parent.id, items(30, () => ({ ms: 20 })), { background: true })))
    await settle(e, async () => (await Promise.all(rs.map((r) => ended(r.runId)()))).every(Boolean))
    for (const r of rs) {
      expect((await runOf(r.runId)).status).toBe('succeeded')
      expect(live.maxBy.get(r.runId)).toBeLessThanOrEqual(5)
    }
  } finally { clearInterval(watch) }
  expect(maxRunning).toBeLessThanOrEqual(20)
  expect(live.maxAll).toBeLessThanOrEqual(20)
  expect(overLoose).toBeLessThanOrEqual(0)
}, 60_000)

test('thân có Chờ duyệt (kể cả ở con của con theo bản ghim): quá 20 phần tử → TOO_MANY_ITEMS kèm gợi ý duyệt cả lô', async () => {
  const e = engine()
  const f = await loop({ child: childG({ approval: true }) })
  const r = await start(e, f.parent.id, items(21))
  await settle(e, ended(r.runId))
  const row = await eachRow(r.runId)
  expect(row).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  expect(row.error).toMatch(/duyệt cả lô/)
  expect(await kidsOf(r.runId)).toEqual([])

  const space = await freshSpace()
  const grand = await mk(childG({ approval: true }), space)
  const mid = await mk(childG({ call: grand.id }), space, { [KCALL]: grand.versionId })
  const parent = await mk(parentG(mid.id), space, { [EACH]: mid.versionId })
  const r2 = await start(e, parent.id, items(21))
  await settle(e, ended(r2.runId))
  expect(await eachRow(r2.runId)).toMatchObject({ status: 'failed', errorCode: 'TOO_MANY_ITEMS' })
  expect(await kidsOf(r2.runId)).toEqual([])
})

test('chạy thử chỉ chạy 3 phần tử đầu, ghi tested {n: 3, of: tổng}', async () => {
  const e = engine()
  const f = await loop()
  const r = await e.start({ workflowId: f.parent.id, mode: 'test', trigger: 'manual', input: { items: items(5) }, tainted: false, runAs: 'u1', graph: parentG(f.child.id) })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await kidsOf(r.runId)).toHaveLength(3)
  expect((await outs(r.runId)).get(EACH)).toMatchObject({ count: 3, ok: 3, tested: { n: 3, of: 5 } })
})

test('thử riêng bước Lặp: {{Phần tử.…}} không làm INVALID; thiếu dữ liệu cho ô danh sách thì INVALID', async () => {
  const e = engine()
  const f = await loop()
  const g = parentG(f.child.id)
  const t = await e.testStep({ workflowId: f.parent.id, stepId: EACH, runAs: 'u1', pins: { [TRIG]: { items: items(2) } }, lastOutputs: new Map(), graph: g })
  await settle(e, ended(t.runId))
  expect(await eachRow(t.runId)).toMatchObject({ status: 'succeeded', port: 'done' })
  await expect(e.testStep({ workflowId: f.parent.id, stepId: EACH, runAs: 'u1', pins: { [TRIG]: { khac: 1 } }, lastOutputs: new Map(), graph: g })).rejects.toThrow(/Bắt đầu\.items/)
})

test('tạo con vượt 500 con mỗi gốc: LOOP_BLOCKED, không con nào của lượt được tạo', async () => {
  const OTHER = 's_other001'
  const f = await loop()
  const [cw] = await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, f.child.id))
  // Bước kích hoạt giả chèn sẵn 450 con giữ (không chạy) cho lần chạy gốc.
  const e = engine({
    'trigger.manual': {
      kind: 'trigger.manual',
      async run(ctx) {
        await insertChildren(ctx.tx, master, { parent: ctx.run, stepId: OTHER, now: ctx.now, children: Array.from({ length: 450 }, (_, i) => ({ index: i, kind: 'item' as const, input: {}, workflow: cw!, versionId: f.child.versionId, taintSeq: null, held: true })) })
        return { port: 'next', output: ctx.input }
      },
    },
  })
  const r = await start(e, f.parent.id, items(60))
  await settle(e, ended(r.runId))
  expect(await eachRow(r.runId)).toMatchObject({ status: 'failed', errorCode: 'LOOP_BLOCKED' })
  const kids = await kidsOf(r.runId)
  expect(kids.filter((k) => k.parentStepId === EACH)).toEqual([])
  await settle(e, async () => (await kidsOf(r.runId)).every((k) => ENDED.includes(k.status)))
})

// ---------- Vòng sửa 1 ----------
const republish = async (id: string, graph: Graph) => {
  const [w] = await env.db.select().from(schema.workflow).where(eq(schema.workflow.id, id))
  const [v] = await env.db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.id, w!.currentVersionId!))
  const n = (await env.db.select().from(schema.workflowVersion).where(eq(schema.workflowVersion.workflowId, id))).length + 1
  const versionId = `v${n}-${id}`
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId: w!.spaceId, workflowId: id, version: n, graph, publishedBy: 'u1', children: v!.children })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId, draft: graph }).where(eq(schema.workflow.id, id))
}

test('I1 dừng ngay khi việc nhả con kế (đã quyết trước lỗi) chưa xong: con đó không bị huỷ, chạy xong, không tính là lỗi', async () => {
  const e = engine()
  const x = e as unknown as { releaseKids: (...a: unknown[]) => Promise<void> }
  const real = x.releaseKids.bind(e)
  let block = false
  x.releaseKids = async (...a: unknown[]) => { if (block) await gate('i1-rel').p; return real(...a) }
  const f = await loop({ parallel: 2, onError: 'stop', loi: true })
  const r = await start(e, f.parent.id, items(5, (i) => (i === 1 ? { m: 'gate', gate: 'i1-g1' } : i === 2 ? { m: 'waitfail' } : {})), { background: true })
  await settle(e, async () => (await kidsOf(r.runId))[1]?.status === 'waiting' && log.includes('s1'), { noIdle: true })
  block = true
  gate('i1-g1').open()
  // Phần tử 1 xong, cha chọn nhả phần tử 3 nhưng việc nhả đang bị chặn.
  await settle(e, async () => (await kidsOf(r.runId))[0]?.status === 'succeeded' && (await runOf(r.runId)).status === 'waiting', { noIdle: true })
  await sleep(100)
  expect((await kidsOf(r.runId))[2]).toMatchObject({ status: 'queued', held: true })
  const [, k2] = await kidsOf(r.runId)
  await e.wake((await stepsOf(k2!.id)).find((s) => s.status === 'waiting')!.id, { kind: 'due' })
  // Phần tử 2 lỗi, cha vào chế độ dừng ngay (việc nhả và huỷ sau commit còn chờ cổng).
  await settle(e, async () => (await kidsOf(r.runId))[1]?.status === 'failed', { noIdle: true })
  await sleep(200)
  expect((await kidsOf(r.runId))[2]!.status).not.toBe('cancelled')
  gate('i1-rel').open()
  await settle(e, ended(r.runId))
  expect((await kidsOf(r.runId)).map((k) => k.status)).toEqual(['succeeded', 'failed', 'succeeded', 'cancelled', 'cancelled'])
  expect(countOf(r.runId, 3)).toBe(1)
  expect((await outs(r.runId)).get(EACH)).toMatchObject({ count: 5, ok: 2, failed: 1 })
})

test('I2 "Dùng cấu hình mới" ở bước Lặp: ô nhập hoặc ô danh sách đổi thì INVALID_VALUE, không tạo con, không chạy lại con cũ', async () => {
  const e = engine()
  for (const change of ['inputs', 'list'] as const) {
    const f = await loop()
    failing.add(2)
    const r = await start(e, f.parent.id, items(3))
    await settle(e, ended(r.runId))
    failing.clear()
    const g = parentG(f.child.id)
    const each = g.steps.find((s) => s.id === EACH)! as { config: Record<string, unknown> }
    if (change === 'inputs') each.config = { ...each.config, inputs: { ten: 'Mới {{item.ten}}' } }
    else each.config = { ...each.config, list: "{{run.id}}" }
    await republish(f.parent.id, g)
    await e.retry(r.runId, { useCurrentConfig: true })
    await settle(e, ended(r.runId))
    const row = await eachRow(r.runId)
    expect(row, change).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
    expect(row.error).toContain("Lặp khách")
    expect(await kidsOf(r.runId)).toHaveLength(3)
    expect(countOf(r.runId, 2), change).toBe(1)
  }
})

test('chạy lại sau dừng ngay: con giữ đã bị huỷ được hồi sinh với held=false và chạy', async () => {
  const e = engine()
  const f = await loop({ parallel: 1, onError: 'stop' })
  failing.add(1)
  const r = await start(e, f.parent.id, items(3))
  await settle(e, ended(r.runId))
  expect((await kidsOf(r.runId)).map((k) => [k.status, k.held])).toEqual([['failed', false], ['cancelled', true], ['cancelled', true]])
  failing.clear()
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await kidsOf(r.runId)).map((k) => [k.status, k.held])).toEqual([['succeeded', false], ['succeeded', false], ['succeeded', false]])
  expect([1, 2, 3].map((i) => countOf(r.runId, i))).toEqual([2, 1, 1])
})

test('chạy thử rồi chạy lại: giữ tested.of', async () => {
  const e = engine()
  const f = await loop()
  failing.add(2)
  const r = await e.start({ workflowId: f.parent.id, mode: 'test', trigger: 'manual', input: { items: items(5) }, tainted: false, runAs: 'u1', graph: parentG(f.child.id) })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('failed')
  failing.clear()
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await outs(r.runId)).get(EACH)).toMatchObject({ count: 3, ok: 3, tested: { n: 3, of: 5 } })
})

// ---------- Vòng sửa 2 ----------
test('N1 đổi ô danh sách rồi chạy lại hai lần (cấu hình mới, rồi chạy lại thường): lần nào cũng INVALID_VALUE, con cũ không hồi sinh', async () => {
  const e = engine()
  const f = await loop()
  failing.add(2)
  const r = await start(e, f.parent.id, items(3))
  await settle(e, ended(r.runId))
  failing.clear()
  const g = parentG(f.child.id)
  const each = g.steps.find((s) => s.id === EACH)! as { config: Record<string, unknown> }
  each.config = { ...each.config, list: '{{run.id}}' }
  await republish(f.parent.id, g)
  for (const useCurrentConfig of [true, false]) {
    await e.retry(r.runId, { useCurrentConfig })
    await settle(e, ended(r.runId))
    expect(await eachRow(r.runId), String(useCurrentConfig)).toMatchObject({ status: 'failed', errorCode: 'INVALID_VALUE' })
  }
  expect(countOf(r.runId, 2)).toBe(1)
  expect(await kidsOf(r.runId)).toHaveLength(3)
})

test('N2 dòng chạy lại trước đó hỏng (đầu vào, state trống): chạy lại tìm dòng gần nhất có state Lặp; mọi con đã xong thì không cần cấu hình cũ', async () => {
  const e = engine()
  const f = await loop()
  failing.add(2)
  const r = await start(e, f.parent.id, items(3))
  await settle(e, ended(r.runId))
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  // Dòng chạy lại thứ hai như thể lỗi lúc giải biến: không có đầu vào, không có state.
  const last = await eachRow(r.runId)
  await env.db.update(schema.workflowStepRun).set({ input: null, state: null }).where(eq(schema.workflowStepRun.id, last.id))
  failing.clear()
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(countOf(r.runId, 2)).toBe(3)

  // Mọi con đã xong, dòng Lặp hỏng: chạy lại kết luận luôn.
  const g = await loop()
  const r2 = await start(e, g.parent.id, items(2))
  await settle(e, ended(r2.runId))
  const row = await eachRow(r2.runId)
  await env.db.delete(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, r2.runId), eq(schema.workflowStepRun.stepId, AFTER)))
  await env.db.update(schema.workflowStepRun).set({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'x', input: null, state: null }).where(eq(schema.workflowStepRun.id, row.id))
  await env.db.update(schema.workflowRun).set({ status: 'failed' }).where(eq(schema.workflowRun.id, r2.runId))
  await e.retry(r2.runId, { useCurrentConfig: false })
  await settle(e, ended(r2.runId))
  expect((await runOf(r2.runId)).status).toBe('succeeded')
  expect((await outs(r2.runId)).get(EACH)).toMatchObject({ count: 2, ok: 2 })
})

test('T9 (hoãn từ T8): dòng chạy lại trước đó mang state dựng lại (không có nguồn list): bỏ qua, lấy nguồn ở dòng trước nữa', async () => {
  const e = engine()
  const f = await loop()
  failing.add(2)
  const r = await start(e, f.parent.id, items(3))
  await settle(e, ended(r.runId))
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  // Dòng chạy lại thứ hai mang state dựng lại (state hỏng lúc đánh thức): có total/next, không có list/workflowId.
  const last = await eachRow(r.runId)
  await env.db.transaction((tx) => writeStepState(tx as never, master, last, { total: 3, next: 3, revive: [] }))
  failing.clear()
  await e.retry(r.runId, { useCurrentConfig: false })
  await settle(e, ended(r.runId))
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(countOf(r.runId, 2)).toBe(3)
})
