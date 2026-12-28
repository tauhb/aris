// NC25a Task 11: chặn vòng qua chuỗi khi workflow kích hoạt nhau qua bảng, bot, routine thường và lần chạy con.
// Dựng thật: engine + Scheduler + TableRowDispatcher; "bot" ghi bảng bằng TableTools với mã lượt bot thật (lượt của bước Giao việc hoặc của routine thường).
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addBotMessage, createDb, createRoutine, createRows, createTable, newWrappedSpaceKey, notifyIn, runMigrations, schema, threadForPerson, threadPerson, type Db } from '@aris/db'
import { newColumnId } from '@aris/contracts/tables'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Graph } from '@aris/contracts/workflows'
import { Scheduler } from '../src/routines/scheduler.ts'
import { TableRowDispatcher } from '../src/routines/table-rows.ts'
import { TableTools } from '../src/table-tools.ts'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const T0 = new Date()
const now = () => T0
const prompts: Array<{ runId: string }> = []
const svc = {
  notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32),
  supervisor: { prompt: async (p: { runId: string }) => { prompts.push(p) }, cancel: async () => {}, failRun: async () => {} },
} as unknown as StepServices
const projector = { onFinish: () => {}, holdText: () => {}, skipRun: () => {}, postSystem: async () => {}, postText: async () => {}, failRun: async () => {} } as never
let engine: WorkflowEngine, sch: Scheduler, disp: TableRowDispatcher, tools: TableTools

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const G = (steps: unknown[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
const TRIG = 's_trig0001', WR = 's_write001', BOT = 's_bot00001', CALL = 's_call0001', CT = 's_ctrig001'

type Tb = { id: string; name: string; col: string }
let nT = 0
async function mkTable(): Promise<Tb> {
  const col = newColumnId(), name = `Bảng ${++nT}`
  const tb = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name, columns: [{ id: col, name: 'Tên', type: 'text' }], actor: 'user:u1' }))
  return { id: tb.id, name, col }
}
const trig = (tb: Tb) => S(TRIG, 'trigger.table_row', 'Dòng mới', { tableId: tb.id, filters: [] })
const write = (tb: Tb) => S(WR, 'table.write', 'Ghi bảng', { tableId: tb.id, mode: 'add', values: { [tb.col]: 'từ quy trình' } })
/** Dòng mới ở `from` → ghi một dòng vào `to`. */
const relay = (from: Tb, to: Tb) => G([trig(from), write(to)], [edge(TRIG, 'next', WR)])

let nW = 0
/** Quy trình đã xuất bản, đang bật; có `on` thì kèm routine ẩn kích hoạt theo dòng mới của bảng đó. */
async function wf(graph: Graph, on?: Tb, children?: Record<string, string>) {
  const id = `w${++nW}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${nW}`, draft: graph, createdBy: 'u1', status: 'on', runAs: 'u1' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1', children: children ?? null })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  if (on) {
    await db.insert(schema.bot).values({ id: `b-${id}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${id}` })
    await db.insert(schema.routine).values({
      id: `r-${id}`, orgId: 'o1', spaceId: 's1', botId: `b-${id}`, name: `wf ${id}`, instruction: '', kind: 'workflow', workflowId: id, enabled: true,
      trigger: { kind: 'table_row', tableId: on.id, filters: [] }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1',
    })
  }
  return id
}
let nB = 0
async function mkBot() {
  const id = `bot${++nB}`
  await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot ${nB}` })
  return id
}
/** Routine thường (lượt bot) kích hoạt theo dòng mới của `on`. */
async function plainRoutine(on: Tb) {
  const botId = await mkBot()
  const r = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId, name: `Xử lý ${on.name}`, instruction: 'Xử lý', trigger: { kind: 'table_row', tableId: on.id, filters: [] }, createdBy: 'user:u1', now: new Date() }))
  return { id: r.id, botId }
}

const userRow = (tb: Tb) => db.transaction((tx) => createRows(tx, { tableId: tb.id, rows: [{ [tb.col]: 'người nhập' }], actor: 'user:u1' }))
/** Bot (lượt `runId`) thêm một dòng bằng tool bảng. */
async function botAdds(botId: string, runId: string, tb: Tb) {
  const r = await tools.handleCall('space:s1', { type: 'computer.call', callId: randomUUID(), botId, runId, tool: 'table.add', args: { table: tb.name, rows: [{ values: { Tên: 'bot ghi' } }] } } as never)
  expect(r.ok, r.text).toBe(true)
}
/** Phát sự kiện bảng tới khi hết việc. */
async function pump() {
  for (let i = 0; i < 40; i++) {
    await engine.idle(); await sch.idle()
    const n = await disp.tick()
    await sch.idle(); await engine.idle()
    if (n === 0) return
  }
  throw new Error('sự kiện bảng không dừng')
}
const runsOf = (workflowId: string) => db.select().from(schema.workflowRun).where(and(eq(schema.workflowRun.workflowId, workflowId))).orderBy(asc(schema.workflowRun.createdAt), asc(schema.workflowRun.id))
const routineRuns = (routineId: string) => db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, routineId)).orderBy(asc(schema.routineRun.createdAt), asc(schema.routineRun.scheduledFor))
const chainOf = (r: { chain: unknown }) => r.chain as Chain
const blockedOf = <R extends { status: string; error: unknown }>(rs: R[]) => rs.filter((r) => r.status === 'failed' && String(r.error ?? '').startsWith('Bị chặn'))

/** Cảnh báo in ra trong test: mẫu nào mong đợi thì bỏ qua, còn lại (nhất là "[bảng] không kích hoạt được routine") làm test hỏng. */
const warns: string[] = []
const EXPECTED_WARNS: RegExp[] = []
afterEach(() => {
  const bad = warns.filter((w) => !EXPECTED_WARNS.some((re) => re.test(w)))
  warns.length = 0
  expect(bad).toEqual([])
})

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warns.push(a.map(String).join(' ')) })
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl, 20); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  engine = new WorkflowEngine({ db, master, svc, now })
  sch = new Scheduler({ db, master, projector, now, supervisor: { prompt: async (p) => { prompts.push(p as { runId: string }) } }, workflows: engine })
  disp = new TableRowDispatcher({ db, master, now, fire: (id, trigger, payload, chain) => sch.fire(id, trigger, payload, chain) })
  tools = new TableTools({ db, master })
})
afterAll(async () => { vi.restoreAllMocks(); await sch?.stop(); await engine?.idle(); await end?.(); await t?.drop() })

test('A ghi bảng 1 → B → ghi bảng 2 → A: A bị chặn, lịch sử có "Bị chặn", chủ nhận một tin dù bị chặn 5 lần; người sửa tay mở chuỗi mới', async () => {
  const t1 = await mkTable(), t2 = await mkTable()
  const A = await wf(relay(t1, t2), t1), B = await wf(relay(t2, t1), t2)
  for (let i = 0; i < 5; i++) { await userRow(t1); await pump() }
  const a = await runsOf(A), b = await runsOf(B)
  const ok = a.filter((r) => r.status === 'succeeded')
  expect(ok).toHaveLength(5)
  // Người sửa tay: mỗi lần là một chuỗi mới, sâu 0.
  expect(new Set(ok.map((r) => chainOf(r).id)).size).toBe(5)
  expect(ok.every((r) => chainOf(r).depth === 0 && chainOf(r).path.join() === A)).toBe(true)
  expect(b.filter((r) => r.status === 'succeeded')).toHaveLength(5)
  expect(b.every((r) => chainOf(r).depth === 1 && chainOf(r).path.join() === [A, B].join())).toBe(true)
  const blocked = blockedOf(a)
  expect(blocked).toHaveLength(5)
  expect(blocked[0]!.error).toMatch(/^Bị chặn: Chặn vòng/)
  expect(chainOf(blocked[0]!)).toMatchObject({ depth: 2, path: [A, B, A] })
  const [st] = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, blocked[0]!.id))
  expect(st).toMatchObject({ stepId: TRIG, status: 'failed', errorCode: 'LOOP_BLOCKED' })
  const notes = await db.select().from(schema.notification).where(and(eq(schema.notification.userId, 'u1'), eq(schema.notification.link, `/app/workflow/${A}`)))
  expect(notes.filter((n) => n.title.includes('bị chặn vòng'))).toHaveLength(1)
})

test('A → bot → bảng → B → bảng → A: dòng bot của bước Giao việc mang chuỗi của A', async () => {
  const t3 = await mkTable(), t4 = await mkTable()
  const botId = await mkBot()
  const A = await wf(G([trig(t3), S(BOT, 'bot.task', 'Giao bot', { botId, instruction: 'Ghi bảng', fields: [], timeoutMin: 30 })], [edge(TRIG, 'next', BOT)]), t3)
  const B = await wf(relay(t4, t3), t4)
  await userRow(t3); await pump()
  const [a1] = await runsOf(A)
  expect(a1!.status).toBe('waiting')
  const [step] = await db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, a1!.id), eq(schema.workflowStepRun.stepId, BOT)))
  await botAdds(botId, step!.botRunId!, t4)
  await pump()
  const [b1] = await runsOf(B)
  expect(b1).toMatchObject({ status: 'succeeded' })
  expect(chainOf(b1!)).toMatchObject({ id: chainOf(a1!).id, depth: 1, path: [A, B] })
  const blocked = blockedOf(await runsOf(A))
  expect(blocked).toHaveLength(1)
  expect(chainOf(blocked[0]!).path).toEqual([A, B, A])
})

test('A → bảng → routine thường → bảng → A: routine chuyển tiếp chuỗi (không thêm vào path), A bị chặn', async () => {
  const t5 = await mkTable(), t6 = await mkTable()
  const A = await wf(relay(t5, t6), t5)
  const R = await plainRoutine(t6)
  await userRow(t5); await pump()
  const [a1] = await runsOf(A)
  expect(a1!.status).toBe('succeeded')
  const [rr] = await routineRuns(R.id)
  expect(rr!.runId).toBeTruthy()
  expect(rr!.chain).toEqual(a1!.chain)
  await botAdds(R.botId, rr!.runId!, t5)
  await pump()
  const blocked = blockedOf(await runsOf(A))
  expect(blocked).toHaveLength(1)
  expect(chainOf(blocked[0]!)).toMatchObject({ id: chainOf(a1!).id, depth: 1, path: [A, A] })
})

test('qua con: A gọi C, C ghi bảng → B → bảng → A: A bị chặn (chuỗi của con có A)', async () => {
  const t7 = await mkTable(), t8 = await mkTable()
  const C = await wf(G([S(CT, 'trigger.call', 'Được gọi', { fields: [] }), write(t8)], [edge(CT, 'next', WR)]))
  const [cv] = await db.select({ id: schema.workflow.currentVersionId }).from(schema.workflow).where(eq(schema.workflow.id, C))
  const A = await wf(G([trig(t7), S(CALL, 'flow.call', 'Gọi con', { workflowId: C, inputs: {} })], [edge(TRIG, 'next', CALL)]), t7, { [CALL]: cv!.id! })
  const B = await wf(relay(t8, t7), t8)
  await userRow(t7); await pump()
  const a = await runsOf(A)
  expect(a[0]!.status).toBe('succeeded')
  const [b1] = await runsOf(B)
  expect(b1).toMatchObject({ status: 'succeeded' })
  expect(chainOf(b1!)).toMatchObject({ id: chainOf(a[0]!).id, depth: 2, path: [A, C, B] })
  const blocked = blockedOf(a)
  expect(blocked).toHaveLength(1)
  expect(chainOf(blocked[0]!).path).toEqual([A, C, B, A])
})

test('chuỗi các workflow khác nhau: sâu tới 5 thì dừng (workflow thứ 7 bị chặn)', async () => {
  const tbs = await Promise.all(Array.from({ length: 8 }, () => mkTable()))
  const ws: string[] = []
  for (let i = 0; i < 7; i++) ws.push(await wf(relay(tbs[i]!, tbs[i + 1]!), tbs[i]!))
  await userRow(tbs[0]!); await pump()
  for (let i = 0; i < 6; i++) {
    const [r] = await runsOf(ws[i]!)
    expect(r, `quy trình ${i + 1}`).toMatchObject({ status: 'succeeded' })
    expect(chainOf(r!).depth).toBe(i)
  }
  const [last] = await runsOf(ws[6]!)
  expect(last).toMatchObject({ status: 'failed' })
  expect(last!.error).toMatch(/sâu quá 5/)
})

test('chuỗi đã có 100 lần chạy: sự kiện bảng mang chuỗi đó bị chặn', async () => {
  const t9 = await mkTable(), t10 = await mkTable()
  const M = await wf(G([S(TRIG, 'trigger.manual', 'Tay', { fields: [] })], []))
  const chain: Chain = { id: randomUUID(), depth: 0, path: ['w-ngoai'] }
  for (let i = 0; i < 100; i++) await engine.start({ workflowId: M, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u1', chain })
  const W = await wf(relay(t9, t10), t9)
  await db.transaction((tx) => createRows(tx, { tableId: t9.id, rows: [{ [t9.col]: 'x' }], actor: 'workflow:w-ngoai', chain }))
  await pump()
  const [r] = await runsOf(W)
  expect(r).toMatchObject({ status: 'failed' })
  expect(r!.error).toMatch(/100 lần chạy/)
})

test('hai routine thường gọi nhau giữ hành vi cũ (không bị chặn, chuyển tiếp chuỗi); luật origin_routine_id còn nguyên', async () => {
  const t11 = await mkTable(), t12 = await mkTable(), t13 = await mkTable()
  const A = await wf(relay(t13, t11), t13)
  const R1 = await plainRoutine(t11), R2 = await plainRoutine(t12)
  await userRow(t13); await pump()
  const [a1] = await runsOf(A)
  // R1 (t11) → bot ghi t12 → R2 → bot ghi t11 → R1 lần hai → bot ghi t12 → R2 lần hai.
  for (let round = 0; round < 2; round++) {
    const r1 = await routineRuns(R1.id)
    expect(r1).toHaveLength(round + 1)
    await botAdds(R1.botId, r1[round]!.runId!, t12); await pump()
    const r2 = await routineRuns(R2.id)
    expect(r2).toHaveLength(round + 1)
    await botAdds(R2.botId, r2[round]!.runId!, t11); await pump()
  }
  const all = [...await routineRuns(R1.id), ...await routineRuns(R2.id)]
  expect(all).toHaveLength(5) // R1 ba lượt (lần ba do R2 ghi ở vòng cuối), R2 hai lượt
  expect(all.every((r) => r.status !== 'skipped' && r.runId)).toBe(true)
  expect(all.every((r) => (r.chain as Chain).id === chainOf(a1!).id && (r.chain as Chain).depth === 0)).toBe(true)
  // Dòng do chính R1 ghi vào bảng kích hoạt của nó không gọi lại R1.
  const before = (await routineRuns(R1.id)).length
  await botAdds(R1.botId, (await routineRuns(R1.id))[0]!.runId!, t11); await pump()
  expect(await routineRuns(R1.id)).toHaveLength(before)
})

/** Lượt bot đang chờ (như lượt nhận tin của bot khác, hay lượt chat của người). */
async function botRun(botId: string, trigger: string) {
  return db.transaction(async (tx) => {
    const th = await threadForPerson(tx, { botId, userId: 'u1' })
    const [r] = await tx.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: th.id, botId, userId: threadPerson(th, 'u1'), trigger, status: 'running' }).returning({ id: schema.run.id })
    return r!.id
  })
}
/** Bot `from` (lượt `fromRunId`) giao việc cho bot `to`, lượt nhận `toRunId`. */
const ask = (from: string, fromRunId: string, to: string, toRunId: string) => db.transaction((tx) => addBotMessage(tx, master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: from, toBotId: to, fromRunId, toRunId, text: 'Ghi giúp vào bảng' }))

test('A → bước Giao việc (bot X) → X nhắn bot Y → Y ghi bảng → B → bảng → A: A bị chặn (lượt của Y mang chuỗi của A)', async () => {
  const ta = await mkTable(), tb = await mkTable()
  const X = await mkBot(), Y = await mkBot()
  const A = await wf(G([trig(ta), S(BOT, 'bot.task', 'Giao bot', { botId: X, instruction: 'Nhờ bot Y ghi bảng', fields: [], timeoutMin: 30 })], [edge(TRIG, 'next', BOT)]), ta)
  const B = await wf(relay(tb, ta), tb)
  await userRow(ta); await pump()
  const [a1] = await runsOf(A)
  const [step] = await db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.runId, a1!.id), eq(schema.workflowStepRun.stepId, BOT)))
  const yRun = await botRun(Y, 'bot_message')
  await ask(X, step!.botRunId!, Y, yRun)
  await botAdds(Y, yRun, tb)
  await pump()
  const [b1] = await runsOf(B)
  expect(b1).toMatchObject({ status: 'succeeded' })
  expect(chainOf(b1!)).toMatchObject({ id: chainOf(a1!).id, depth: 1, path: [A, B] })
  const blocked = blockedOf(await runsOf(A))
  expect(blocked).toHaveLength(1)
  expect(chainOf(blocked[0]!).path).toEqual([A, B, A])
})

test('người chat với bot X → X nhắn bot Y → Y ghi bảng: mở chuỗi mới', async () => {
  const tc = await mkTable(), td = await mkTable()
  const X = await mkBot(), Y = await mkBot()
  const B = await wf(relay(tc, td), tc)
  const xRun = await botRun(X, 'user')
  const yRun = await botRun(Y, 'bot_message')
  await ask(X, xRun, Y, yRun)
  await botAdds(Y, yRun, tc)
  await pump()
  const [b1] = await runsOf(B)
  expect(b1).toMatchObject({ status: 'succeeded' })
  expect(chainOf(b1!)).toMatchObject({ depth: 0, path: [B] })
})
