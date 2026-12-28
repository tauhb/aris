// NC25a Task 6: dựng chung cho test lần chạy con (handler giả tiêm qua `handlers`).
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, getWorkflow, newWrappedSpaceKey, notifyIn, readStepState, runMigrations, schema, type ChildSpec, type Db, type RunRow } from '@aris/db'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepCtx, StepHandler, StepResult, StepServices } from '../src/workflows/types.ts'

export const master = randomBytes(32)
const linkSecret = randomBytes(32)
export const env = { t: null as TestDatabase | null, db: null as unknown as Db, end: async () => {}, clock: new Date() }
export const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret } as unknown as StepServices

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
export const TRIG = 's_trig0001', CALL = 's_call0001', AFTER = 's_after001', CT = 's_ctrig001', KS = 's_kid00001', KSEND = 's_ksend001', RET = 's_ret00001'
const edge = (from: string, port: string, to: string) => ({ from, port, to })
export const G = (steps: unknown[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
export { edge, S }

/** Cha: thủ công → Gọi (flow.call giả) → Sau (logic.if giả, đếm số lần chạy). */
export const parentGraph = () => G(
  [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(CALL, 'flow.call', 'Gọi con', { workflowId: 'x', inputs: {} }), S(AFTER, 'logic.if', 'Sau', { mode: 'all', conditions: [{ left: 'a', op: 'eq', right: 'a' }] })],
  [edge(TRIG, 'next', CALL), edge(CALL, 'done', AFTER)],
)
/** Con: được gọi → bước giả (logic.switch) làm theo `mode` trong đầu vào. */
export const childGraph = () => G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(KS, 'logic.switch', 'Việc con', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })], [edge(CT, 'next', KS)])
/** Con có bước tác dụng ngoài (send.message giả, gọi ngoài chờ cổng). */
export const sideGraph = () => G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), S(KSEND, 'send.message', 'Gửi', { to: 'member', userIds: ['u1'], text: 'x' })], [edge(CT, 'next', KSEND)])

export type Kid = { mode: 'ok' | 'fail' | 'wait' | 'call' | 'flaky' | 'hold' | 'resumecall'; gate?: string; entered?: string }
/** Đã vào handler (giữ khoá con, chờ cổng). */
export const entered = new Set<string>()
export const ENDED = ['succeeded', 'failed', 'cancelled']

// ---------- cổng (giữ bước trong `call` tới khi mở) ----------
const gates = new Map<string, { p: Promise<void>; open: () => void }>()
export function gate(name: string) {
  let g = gates.get(name)
  if (!g) { let open!: () => void; const p = new Promise<void>((r) => { open = r }); g = { p, open }; gates.set(name, g) }
  return g
}

// ---------- kiểm khoá: không giao dịch nào giữ khoá ghi trên cả dòng cha và dòng con ----------
export const lockViolations: string[] = []
export async function probeLocks(where: string): Promise<void> {
  // pgrowlocks cho dòng bị khoá ghi và xid giữ khoá; khoá lấy trong savepoint mang xid của giao dịch con (pids = 0), nên đổi xid ra tiến trình qua pg_locks.
  const rows = await env.db.execute(sql`
    select distinct l.pid, r.id, r.parent_run_id, r.status from pgrowlocks('workflow_run') x
    cross join lateral unnest(x.xids) as xi(xid)
    join pg_locks l on l.locktype = 'transactionid' and l.transactionid = xi.xid and l.mode = 'ExclusiveLock'
    join workflow_run r on r.ctid = x.locked_row
    where x.modes && array['For Update','For No Key Update','Update','No Key Update']::text[]`)
  const byPid = new Map<number, Array<{ id: string; parent: string | null; status: string }>>()
  for (const r of rows.rows as Array<{ pid: number; id: string; parent_run_id: string | null; status: string }>) {
    const l = byPid.get(r.pid) ?? []; l.push({ id: r.id, parent: r.parent_run_id, status: r.status }); byPid.set(r.pid, l)
  }
  for (const [pid, l] of byPid) {
    if (l.length < 2) continue
    // Ngoại lệ duy nhất: claimQueued đưa một lô lần chạy đang 'queued' (bản đã commit) lên running trong một giao dịch, dưới khoá advisory của space.
    // Lô đó không bao giờ có cả cha và con (cha queued chưa có con sống). Ghi riêng để test thấy nếu lô có cặp cha-con.
    const claim = l.every((r) => r.status === 'queued')
    const kin = l.some((a) => l.some((b) => b.parent === a.id))
    if (!claim || kin) lockViolations.push(`${where}: pid ${pid} khoá ${l.length} dòng workflow_run ${l.map((r) => `${r.id}(${r.status})`).join(', ')}`)
  }
}

// ---------- handler giả ----------
export const counters = { after: new Map<string, number>(), concluded: new Map<string, number>(), resumes: 0 }
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
type ParentInput = { child: string; kids: Kid[]
  /** Chạy lại bước: hồi sinh mọi con (kể cả con đã xong). */ reviveAll?: boolean
  /** Kết luận ngay ở lần child_done đầu, mặc con còn sống. */ early?: boolean
  /** Lần child_done đầu: dừng con còn sống rồi trả lỗi. */ stopFail?: boolean
  /** Sau khi chèn con, chờ cổng này (đang giữ khoá cha). */ holdAfterSpawn?: string }

async function specsOf(ctx: StepCtx): Promise<ChildSpec[]> {
  const inp = ctx.input as ParentInput
  const w = await getWorkflow(ctx.tx, inp.child)
  return inp.kids.map((k, i) => ({ index: i, kind: 'call' as const, input: k, workflow: w, versionId: w.currentVersionId, taintSeq: null }))
}

export const handlers: Partial<Record<StepKind, StepHandler>> = {
  'flow.call': {
    kind: 'flow.call',
    async run(ctx) {
      await probeLocks('cha.run')
      const inp = ctx.input as ParentInput
      const ids = await ctx.children.spawn(await specsOf(ctx))
      if (inp.holdAfterSpawn) { entered.add(inp.holdAfterSpawn); await gate(inp.holdAfterSpawn).p }
      // Chạy lại bước: con xong giữ nguyên, con khác hồi sinh.
      const kids = await ctx.children.list()
      const dead = kids.filter((k) => inp.reviveAll || k.status === 'failed' || k.status === 'cancelled').map((k) => k.id)
      if (dead.length) ctx.children.revive(dead)
      return { wait: { reason: 'children', dueAt: null, state: { ids } } }
    },
    async resume(ctx, ev) {
      counters.resumes++
      await probeLocks('cha.resume')
      if (ev.kind !== 'child_done') return { wait: { reason: 'children', dueAt: null } }
      const kids = await ctx.children.list()
      const inp = ctx.input as ParentInput
      const live = kids.filter((k) => !ENDED.includes(k.status))
      if (inp.early) { bump(counters.concluded, ctx.run.id); return { port: 'done', output: {} } }
      if (inp.stopFail && live.length) { ctx.children.stop(live.map((k) => k.id)); return { error: { code: 'CHILD_FAILED', message: 'Dừng các con còn lại' } } }
      if (live.length) return { wait: { reason: 'children', dueAt: null } }
      if (kids.length < await ctx.children.created()) return { error: { code: 'CHILD_FAILED', message: 'Có lần chạy con không còn' } }
      if (kids.some((k) => k.status !== 'succeeded')) return { error: { code: 'CHILD_FAILED', message: `Workflow con lỗi ở ${kids.filter((k) => k.status !== 'succeeded').length} lần chạy` } }
      bump(counters.concluded, ctx.run.id)
      return { port: 'done', output: { outs: await Promise.all(kids.map((k) => ctx.children.output(k))) } }
    },
    async cancel() { await probeLocks('cha.cancel') },
  },
  'logic.if': { kind: 'logic.if', async run(ctx) { bump(counters.after, ctx.run.id); return { port: 'true', output: {} } } },
  'logic.switch': {
    kind: 'logic.switch',
    async run(ctx): Promise<StepResult> {
      await probeLocks('con.run')
      const k = ctx.input as Kid
      if (k.mode === 'fail') return { error: { code: 'OTHER_ERROR', message: 'Con hỏng' } }
      if (k.mode === 'flaky' && ctx.stepRun.attempt === 1) return { error: { code: 'OTHER_ERROR', message: 'Con hỏng lần đầu' } }
      if (k.mode === 'wait') return { wait: { reason: 'timer', dueAt: null } } // chỉ đi tiếp khi test đánh thức
      if (k.mode === 'call') return { call: async () => { await gate(k.gate!).p; return () => ({ port: 'a', output: { v: 'call' } }) } }
      if (k.mode === 'hold') { entered.add(k.gate!); await gate(k.gate!).p }
      return { port: 'a', output: { v: ctx.run.id } }
    },
    async resume(_ctx, ev) { await probeLocks('con.resume'); return ev.kind === 'due' ? { port: 'a', output: { v: 'due' } } : { wait: { reason: 'timer', dueAt: null } } },
    async cancel() { await probeLocks('con.cancel') },
  },
  'send.message': {
    kind: 'send.message',
    async run(ctx) {
      const k = ctx.input as Kid
      if (k.mode === 'resumecall') return { wait: { reason: 'timer', dueAt: null } }
      return { call: async () => { await gate(k.gate!).p; return () => ({ port: 'done', output: {} }) } }
    },
    // Chờ xong rồi gọi ra ngoài trong resume: bước vẫn 'waiting' trong lúc gọi.
    async resume(ctx) { const k = ctx.input as Kid; return { call: async () => { entered.add(k.gate!); await gate(k.gate!).p; return () => ({ port: 'done', output: {} }) } } },
  },
  'flow.return': { kind: 'flow.return', async run() { return { port: 'done', output: { tra: 1 } } } },
}

/** Bỏ việc xếp hàng sau commit (như tiến trình chết trước khi kịp xếp): con nằm ở queued tới khi promoteQueued/recover. */
export const noPromote = (e: WorkflowEngine) => { (e as unknown as { promoteSpace: () => Promise<void> }).promoteSpace = async () => {} }
export const engine = (extra?: Partial<Record<StepKind, StepHandler>>) => new WorkflowEngine({ db: env.db, master, svc, now: () => env.clock, handlers: { ...handlers, ...extra }, lockProbe: probeLocks })

// ---------- dữ liệu ----------
let nWf = 0, nSpace = 0
export async function freshSpace(o: { runAs?: string } = {}) {
  const s = `sp${++nSpace}-${randomUUID().slice(0, 4)}`
  await env.db.insert(schema.space).values({ id: s, orgId: 'o1', name: s, ownerId: 'u1' })
  await env.db.insert(schema.spaceMember).values({ spaceId: s, userId: 'u1', orgId: 'o1', role: 'owner' })
  if (o.runAs && o.runAs !== 'u1') await env.db.insert(schema.spaceMember).values({ spaceId: s, userId: o.runAs, orgId: 'o1', role: 'member' })
  await env.db.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  return s
}
export async function mkWorkflow(graph: Graph, spaceId: string, o: { runAs?: string } = {}) {
  const id = `w${++nWf}-${randomUUID().slice(0, 6)}`
  const versionId = `v-${id}`
  await env.db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId, name: `Quy trình ${nWf}`, draft: graph, createdBy: o.runAs ?? 'u1', status: 'on', runAs: o.runAs ?? 'u1' })
  await env.db.insert(schema.workflowVersion).values({ id: versionId, orgId: 'o1', spaceId, workflowId: id, version: 1, graph, publishedBy: 'u1' })
  await env.db.update(schema.workflow).set({ currentVersionId: versionId }).where(eq(schema.workflow.id, id))
  return id
}
/** Cha và workflow con trong một space mới; trả hàm chạy cha với danh sách con. */
export async function family(o: { child?: Graph; runAs?: string; space?: string } = {}) {
  const space = o.space ?? await freshSpace({ runAs: o.runAs })
  const child = await mkWorkflow(o.child ?? childGraph(), space, { runAs: o.runAs })
  const parent = await mkWorkflow(parentGraph(), space, { runAs: o.runAs })
  const start = (e: WorkflowEngine, kids: Kid[], extra: Omit<ParentInput, 'child' | 'kids'> = {}, opts: { background?: boolean } = {}) =>
    e.start({ workflowId: parent, mode: 'real', trigger: 'manual', input: { child, kids, ...extra }, tainted: false, runAs: o.runAs ?? 'u1', ...opts })
  return { space, child, parent, start }
}

export const runOf = async (id: string) => (await env.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, id)))[0]!
export const kidsOf = (id: string): Promise<RunRow[]> => env.db.select().from(schema.workflowRun).where(eq(schema.workflowRun.parentRunId, id)).orderBy(asc(schema.workflowRun.childIndex))
export const stepsOf = (runId: string) => env.db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
export const summary = async (runId: string) => (await stepsOf(runId)).map((s) => `${s.stepId}#${s.attempt}:${s.status}${s.port ? `:${s.port}` : ''}`)
export const stateOf = async (stepRunId: string) => {
  const [s] = await env.db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.id, stepRunId))
  return env.db.transaction((tx) => readStepState<Record<string, unknown>>(tx as never, master, s!))
}
/** Chờ tới khi engine hết việc nền và `done()` đúng (tối đa ~10 giây). */
export async function settle(e: WorkflowEngine, done: () => Promise<boolean> = async () => true, o: { /** Có vòng đang treo ở cổng: không chờ engine rảnh. */ noIdle?: boolean } = {}) {
  for (let i = 0; i < 200; i++) {
    if (!o.noIdle) await e.idle()
    if (await done()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`settle: hết giờ ${JSON.stringify((await env.db.execute(sql`select r.id, r.parent_run_id, r.status, (select json_agg(json_build_object('s', s.step_id, 'st', s.status, 'w', s.wait_reason, 'e', s.error_code, 'm', s.error) order by s.seq) from workflow_step_run s where s.run_id = r.id) steps from workflow_run r where r.created_at > now() - interval '20 seconds' order by r.created_at desc limit 6`)).rows)}`)
}

export async function setup() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  env.t = await createTestDatabase(); await runMigrations(env.t.ownerUrl)
  const c = createDb(env.t.ownerUrl, 30); env.db = c.db; env.end = () => c.pool.end()
  await env.db.execute(sql`create extension if not exists pgrowlocks`)
  await env.db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }])
  await env.db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await env.db.insert(schema.member).values(['u1', 'u2'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
}
// pool.end() trả về khi đã gỡ client khỏi pool, chưa chắc socket đã đóng; drop (FORCE) cắt ngang thì client đang đóng báo lỗi 57P01 không ai bắt. Chờ socket đóng hẳn.
export async function teardown() { vi.restoreAllMocks(); await env.end(); await new Promise((r) => setTimeout(r, 200)); await env.t?.drop() }
