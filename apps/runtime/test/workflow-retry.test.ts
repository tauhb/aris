// NC24 Task 7: thử lại khi lỗi tạm thời (spec 7). Chỉ thử lại khi chắc chắn chưa làm; bước có tác dụng không bao giờ bị làm hai lần.
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createTable, newWrappedSpaceKey, notifyIn, outputsOf, runMigrations, schema, seal, type Db } from '@aris/db'
import { newColumnId } from '@aris/contracts/tables'
import type { Graph, StepKind } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { WorkflowSweeper } from '../src/workflows/sweeper.ts'
import { GmailRejected } from '../src/workflows/gmail.ts'
import { ConnectorError } from '../src/connectors/client.ts'
import { askModel, candidates } from '../src/memory-review/review.ts'
import { createWorkflowMailer } from '../src/workflows/mailer.ts'
import { transientSql } from '../src/workflows/engine.ts'
import type { StepHandler, StepServices, WorkflowGmail } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
let clock = new Date()
const m = { gmailConn: null as { connectionId: string; address: string } | null, gmailSend: async (): Promise<{ threadId: string; messageId: string }> => ({ threadId: 't', messageId: 'm' }), mailerSend: async (_x?: unknown): Promise<void> => {}, mails: 0 }
const gmail: WorkflowGmail = { connectionOf: async () => m.gmailConn, connectionUsable: async () => true, send: async () => m.gmailSend(), replies: async () => [], search: async () => [], message: async () => null }
const mailer = { send: async (x: unknown) => { m.mails++; return m.mailerSend(x) } }
let askAnswer: unknown = { value: { label: 'gap', confidence: 0.9, reason: 'x' } }
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32), gmail, mailer, helperFor: async () => ({ ref: 'c/m' }), modelDeps: {}, askModel: async () => askAnswer } as unknown as StepServices
const engine = (handlers?: Partial<Record<StepKind, StepHandler>>, o: { callTimeoutMs?: number } = {}) => new WorkflowEngine({ db, master, svc, now: () => clock, handlers, ...o })

const S = (id: string, kind: string, name: string, config: unknown, extra: object = {}) => ({ id, kind, name, config, pos: { x: 0, y: 0 }, ...extra })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const G = (steps: unknown[], edges: ReturnType<typeof edge>[]) => ({ steps, edges }) as Graph
const TRIG = 's_trig0001', READ = 's_read0001', NEXT = 's_next0001', SEND = 's_send0001', CLS = 's_cls00001', BOT = 's_bot00001'
const trig = S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] })
const read = (extra: object = {}) => S(READ, 'table.read', 'Đọc bảng', { tableId: 't1' }, extra)
const next = () => S(NEXT, 'logic.switch', 'Sau đó', { value: 'x', cases: [{ key: 'a', equals: 'x' }] })
const readGraph = (extra: object = {}, withErr = false) => G([trig, read(extra), next()], [edge(TRIG, 'next', READ), edge(READ, 'found', NEXT), edge(READ, 'not_found', NEXT), ...(withErr ? [edge(READ, 'error', NEXT)] : [])])
const emailCfg = { to: 'email', address: 'a@b.vn', subject: 'Chào', text: 'Nội dung' }
const sendGraph = () => G([trig, S(SEND, 'send.message', 'Gửi thư', emailCfg)], [edge(TRIG, 'next', SEND)])
const handler = (kind: StepKind, run: StepHandler['run'], cancel?: StepHandler['cancel']): StepHandler => ({ kind, run, cancel })
const TEMP = { error: { code: 'OTHER_ERROR' as const, message: 'Bảng bận', retryable: true } }
const ok = { port: 'found', output: { count: 1 } }

let nWf = 0
async function mk(graph: Graph, runAs = 'u1') {
  const id = `w${++nWf}-${randomUUID().slice(0, 6)}`
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${nWf}`, draft: graph, createdBy: 'u1', status: 'on', runAs })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const startReal = (e: WorkflowEngine, w: string, runAs = 'u1') => e.start({ workflowId: w, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs })
const stepsOf = (runId: string) => db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
const runOf = async (runId: string) => (await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId)))[0]!
const wfOf = async (id: string) => (await db.select().from(schema.workflow).where(eq(schema.workflow.id, id)))[0]!
const lastOf = async (runId: string) => (await stepsOf(runId)).at(-1)!
const sec = (s: number) => s * 1000
/** Dọn lần chạy còn chờ để không ảnh hưởng bài khác (bộ quét lấy mọi bước tới hạn trong db). */
const clean = (runId: string) => engine().cancel(runId, null)

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // Bẫy DB: còn cờ thì ghi dòng bảng / chốt bước gửi thư thành công đều ném 40P01 (deadlock giả, giao dịch của savepoint hoàn tác).
  await db.execute(sql.raw(`create table wf_flag(k text primary key)`))
  await db.execute(sql.raw(`create function wf_row_boom() returns trigger language plpgsql as $$ begin if exists (select 1 from wf_flag where k = 'row') then raise exception 'deadlock giả' using errcode = '40P01'; end if; return new; end $$`))
  await db.execute(sql.raw('create trigger wf_row_boom before insert on data_table_row for each row execute function wf_row_boom()'))
  await db.execute(sql.raw(`create function wf_step_boom() returns trigger language plpgsql as $$ begin if new.status = 'succeeded' and new.step_id = 's_send0001' and exists (select 1 from wf_flag where k = 'mail') then raise exception 'deadlock giả' using errcode = '40P01'; end if; return new; end $$`))
  await db.execute(sql.raw('create trigger wf_step_boom before update on workflow_step_run for each row execute function wf_step_boom()'))
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

// ---------- engine: lịch thử lại ----------

test('3 lần đúng mốc 30 giây, 2 phút, 10 phút rồi hỏng; failStreak chỉ tăng khi hỏng hẳn; lời thêm "đã thử lại 3 lần", mã TRANSIENT', async () => {
  clock = new Date()
  let calls = 0
  const e = engine({ 'table.read': handler('table.read', async () => { calls++; return TEMP }) })
  const w = await mk(readGraph())
  const r = await startReal(e, w)
  expect(r.status).toBe('waiting')
  let s = await lastOf(r.runId)
  expect(s).toMatchObject({ attempt: 1, status: 'waiting', waitReason: 'retry', retryLeft: 3, errorCode: 'TRANSIENT', error: 'Bảng bận' })
  expect(s.dueAt!.getTime()).toBe(clock.getTime() + sec(30))
  expect((await wfOf(w)).failStreak).toBe(0)

  // chưa tới hạn: bỏ qua
  clock = new Date(clock.getTime() + sec(29))
  expect(await e.wake(s.id, { kind: 'due' })).toBe(false)
  expect(calls).toBe(1)

  clock = new Date(clock.getTime() + sec(1))
  expect(await e.wake(s.id, { kind: 'due' })).toBe(true)
  s = await lastOf(r.runId)
  expect(s).toMatchObject({ attempt: 2, status: 'waiting', waitReason: 'retry', retryLeft: 2 })
  expect(s.dueAt!.getTime()).toBe(clock.getTime() + sec(120))
  expect((await runOf(r.runId)).status).toBe('waiting')

  clock = new Date(clock.getTime() + sec(120))
  await e.wake(s.id, { kind: 'due' })
  s = await lastOf(r.runId)
  expect(s).toMatchObject({ attempt: 3, status: 'waiting', waitReason: 'retry', retryLeft: 1 })
  expect(s.dueAt!.getTime()).toBe(clock.getTime() + sec(600))
  expect((await wfOf(w)).failStreak).toBe(0)

  clock = new Date(clock.getTime() + sec(600))
  await e.wake(s.id, { kind: 'due' })
  const rows = await stepsOf(r.runId)
  expect(rows.filter((x) => x.stepId === READ).map((x) => `${x.attempt}:${x.status}`)).toEqual(['1:failed', '2:failed', '3:failed', '4:failed'])
  expect(rows.at(-1)).toMatchObject({ errorCode: 'TRANSIENT', waitReason: null, dueAt: null })
  expect(rows.at(-1)!.error).toBe('Bảng bận (đã thử lại 3 lần)')
  expect(rows.filter((x) => x.stepId === READ).slice(0, 3).every((x) => x.errorCode === 'TRANSIENT' && x.error === 'Bảng bận')).toBe(true) // dòng cũ giữ lời lỗi lúc đó
  expect(calls).toBe(4)
  const run = await runOf(r.runId)
  expect(run).toMatchObject({ status: 'failed', error: 'Bảng bận (đã thử lại 3 lần)' })
  expect((await wfOf(w)).failStreak).toBe(1)
})

test('hết lượt mới đi cổng Lỗi; mã lỗi riêng của bước được giữ', async () => {
  clock = new Date()
  const e = engine({ 'table.read': handler('table.read', async () => ({ error: { code: 'TABLE_CHANGED' as const, message: 'Bảng bận lâu', retryable: true } })) })
  const w = await mk(readGraph({}, true))
  const r = await startReal(e, w)
  for (const wait of [30, 120, 600]) {
    expect((await runOf(r.runId)).status).toBe('waiting')
    const s = await lastOf(r.runId)
    clock = new Date(clock.getTime() + sec(wait))
    await e.wake(s.id, { kind: 'due' })
  }
  const rows = await stepsOf(r.runId)
  expect(rows.map((x) => `${x.stepId}#${x.attempt}:${x.status}${x.port ? `:${x.port}` : ''}`)).toEqual([
    `${TRIG}#1:succeeded:next`, `${READ}#1:failed`, `${READ}#2:failed`, `${READ}#3:failed`, `${READ}#4:succeeded:error`, `${NEXT}#1:succeeded:a`])
  expect(rows[4]).toMatchObject({ port: 'error' })
  expect((await runOf(r.runId)).status).toBe('succeeded')
})

test('lần 2 thành công: đi tiếp, không còn dòng chờ, failStreak không đổi; outputsOf không lấy dòng failed', async () => {
  clock = new Date()
  let calls = 0
  const e = engine({ 'table.read': handler('table.read', async () => (++calls === 1 ? TEMP : ok)) })
  const w = await mk(readGraph())
  await db.update(schema.workflow).set({ failStreak: 2 }).where(eq(schema.workflow.id, w))
  const r = await startReal(e, w)
  const run1 = await runOf(r.runId)
  const outsWhileWaiting = await db.transaction((tx) => outputsOf(tx, master, run1))
  expect(outsWhileWaiting.has(READ)).toBe(false)
  clock = new Date(clock.getTime() + sec(30))
  await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  const rows = await stepsOf(r.runId)
  expect(rows.map((x) => `${x.stepId}#${x.attempt}:${x.status}`)).toEqual([`${TRIG}#1:succeeded`, `${READ}#1:failed`, `${READ}#2:succeeded`, `${NEXT}#1:succeeded`])
  expect(rows[1]).toMatchObject({ errorCode: 'TRANSIENT', error: 'Bảng bận', waitReason: null, dueAt: null })
  expect(rows[2]).toMatchObject({ retryLeft: 2 })
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect((await wfOf(w)).failStreak).toBe(0) // thành công thì chuỗi lỗi về 0
  const outs = await db.transaction((tx) => outputsOf(tx, master, run1))
  expect(outs.get(READ)).toEqual({ count: 1 })
})

// ---------- engine: khi nào KHÔNG thử lại ----------

test('không thử lại: chạy thử, retry:false, loại bước không thuộc nhóm (bot), lỗi không đặt retryable', async () => {
  clock = new Date()
  const e = engine({ 'table.read': handler('table.read', async () => TEMP) })
  // chạy thử
  const wt = await mk(readGraph())
  const test_ = await e.start({ workflowId: wt, mode: 'test', trigger: 'manual', input: {}, tainted: false, runAs: 'u1' })
  expect((await runOf(test_.runId)).status).toBe('failed')
  expect((await stepsOf(test_.runId)).filter((x) => x.stepId === READ)).toHaveLength(1)
  expect((await lastOf(test_.runId)).error).toBe('Bảng bận') // không có lời "đã thử lại"
  // retry: false
  const w1 = await mk(readGraph({ retry: false }))
  const r1 = await startReal(e, w1)
  expect(r1.status).toBe('failed')
  expect(await lastOf(r1.runId)).toMatchObject({ status: 'failed', attempt: 1 })
  // bot: canRetry false dù handler đặt retryable
  const eb = engine({ 'bot.task': handler('bot.task', async () => TEMP) })
  const wb = await mk(G([trig, S(BOT, 'bot.task', 'Bot', { botId: 'b1', instruction: 'x' })], [edge(TRIG, 'next', BOT)]))
  expect((await startReal(eb, wb)).status).toBe('failed')
  // lỗi cấu hình / quyền / ngân sách: handler không đặt retryable
  for (const code of ['INVALID_VALUE', 'TABLE_CHANGED', 'BUDGET_EXCEEDED', 'GOOGLE_NOT_CONNECTED'] as const) {
    const ec = engine({ 'table.read': handler('table.read', async () => ({ error: { code, message: 'Không được' } })) })
    const rc = await startReal(ec, await mk(readGraph()))
    expect(rc.status).toBe('failed')
    expect(await lastOf(rc.runId)).toMatchObject({ errorCode: code, attempt: 1 })
  }
  // lỗi thiếu biến (engine tự báo) không bao giờ thử lại
  const miss = await startReal(engine(), await mk(G([trig, S(READ, 'table.read', 'Đọc bảng', { tableId: '{{s_zzzz0001.x}}' })], [edge(TRIG, 'next', READ)])))
  expect(miss.status).toBe('failed')
})

// ---------- engine: bước có tác dụng ----------

test('email: chưa gửi chắc chắn (EDNS) thì thử lại và chỉ gửi đúng một thư; mất kết nối không rõ thì INTERRUPTED, không thử lại', async () => {
  clock = new Date()
  m.gmailConn = null
  const e = engine()
  // EDNS lần 1, thành công lần 2
  let n = 0; m.mails = 0
  m.mailerSend = async () => { if (++n === 1) throw Object.assign(new Error('dns'), { code: 'EDNS' }) }
  const w = await mk(sendGraph())
  const r = await startReal(e, w)
  expect(r.status).toBe('waiting')
  let s = await lastOf(r.runId)
  expect(s).toMatchObject({ status: 'waiting', waitReason: 'retry', retryLeft: 3, errorCode: 'CHANNEL_ERROR' })
  expect(s.error).not.toContain('dns') // lời gốc của máy chủ không lên bước
  clock = new Date(clock.getTime() + sec(30))
  await e.wake(s.id, { kind: 'due' })
  s = await lastOf(r.runId)
  expect(s).toMatchObject({ attempt: 2, status: 'succeeded' })
  expect(m.mails).toBe(2) // lần 1 ném (chưa gửi), lần 2 gửi được: đúng một thư đi
  expect((await runOf(r.runId)).status).toBe('succeeded')

  // không rõ kết quả
  m.mailerSend = async () => { throw Object.assign(new Error('socket hang up'), { code: 'ESOCKET', command: 'DATA' }) }
  const r2 = await startReal(e, await mk(sendGraph()))
  expect(r2.status).toBe('failed')
  expect(await lastOf(r2.runId)).toMatchObject({ errorCode: 'INTERRUPTED', attempt: 1 })
  m.mailerSend = async () => { throw new Error('lạ') }
  const r3 = await startReal(e, await mk(sendGraph()))
  expect(await lastOf(r3.runId)).toMatchObject({ errorCode: 'INTERRUPTED', status: 'failed' })
})

test('email: phân loại connect/getaddrinfo, SMTP 4xx trước DATA thử lại; 4xx sau DATA, 5xx, từ chối của hệ thống không thử lại', async () => {
  clock = new Date()
  m.gmailConn = null
  const e = engine()
  const cases: Array<[unknown, boolean]> = [
    [Object.assign(new Error('x'), { syscall: 'connect', code: 'ECONNREFUSED' }), true],
    [Object.assign(new Error('x'), { syscall: 'getaddrinfo', code: 'ENOTFOUND' }), true],
    [Object.assign(new Error('x'), { responseCode: 451, command: 'RCPT TO' }), true],
    [Object.assign(new Error('x'), { responseCode: 421, command: 'MAIL FROM' }), true],
    [Object.assign(new Error('x'), { responseCode: 451, command: 'DATA' }), false],
    [Object.assign(new Error('x'), { responseCode: 450 }), false],
    [Object.assign(new Error('x'), { responseCode: 550, command: 'RCPT TO' }), false],
    [Object.assign(new Error('x'), { code: 'EAUTH' }), false],
    [Object.assign(new Error('x'), { code: 'ETIMEDOUT', command: 'CONN' }), false],
  ]
  for (const [err, retry] of cases) {
    m.mailerSend = async () => { throw err }
    const r = await startReal(e, await mk(sendGraph()))
    expect([JSON.stringify(err, Object.getOwnPropertyNames(err)), (await runOf(r.runId)).status]).toEqual([JSON.stringify(err, Object.getOwnPropertyNames(err)), retry ? 'waiting' : 'failed'])
    if (retry) await clean(r.runId)
  }
})

test('Gmail: 429 thử lại, từ chối khác và lỗi không rõ không thử lại', async () => {
  clock = new Date()
  m.gmailConn = { connectionId: 'c1', address: 'lan@x.vn' }
  const e = engine()
  m.gmailSend = async () => { throw new GmailRejected('Gmail từ chối: quá tần suất', 429) }
  const r = await startReal(e, await mk(sendGraph()))
  expect(r.status).toBe('waiting')
  expect(await lastOf(r.runId)).toMatchObject({ waitReason: 'retry', errorCode: 'CHANNEL_ERROR' })
  await clean(r.runId)
  // theo mã, không đoán lời: lời có chữ 429 mà không có mã thì không thử lại; REFRESH_UNAVAILABLE (token chưa làm mới được, chưa gọi Gmail) thì thử lại
  m.gmailSend = async () => { throw new GmailRejected('Gmail từ chối: 429 trong lời') }
  expect((await startReal(e, await mk(sendGraph()))).status).toBe('failed')
  m.gmailSend = async () => { throw new ConnectorError('REFRESH_UNAVAILABLE', 'máy chủ OAuth bận') }
  const rr = await startReal(e, await mk(sendGraph()))
  expect(await lastOf(rr.runId)).toMatchObject({ waitReason: 'retry', errorCode: 'CHANNEL_ERROR' })
  await clean(rr.runId)
  m.gmailSend = async () => { throw new GmailRejected('Gmail từ chối: địa chỉ sai') }
  expect((await startReal(e, await mk(sendGraph()))).status).toBe('failed')
  m.gmailSend = async () => { throw new Error('mạng đứt giữa chừng') }
  const r3 = await startReal(e, await mk(sendGraph()))
  expect(await lastOf(r3.runId)).toMatchObject({ errorCode: 'INTERRUPTED', status: 'failed' })
  m.gmailConn = null
})

test('bước có tác dụng bị quá hạn ở lần thử 2: INTERRUPTED, không thử tiếp dù còn lượt', async () => {
  clock = new Date()
  let calls = 0
  const h = handler('send.message', async () => {
    if (++calls === 1) return { error: { code: 'CHANNEL_ERROR' as const, message: 'Chưa gửi được', retryable: true } }
    return { call: () => new Promise(() => {}) } as never // treo mãi
  })
  const e = engine({ 'send.message': h }, { callTimeoutMs: 40 })
  const r = await startReal(e, await mk(sendGraph()))
  expect(r.status).toBe('waiting')
  clock = new Date(clock.getTime() + sec(30))
  await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  const rows = await stepsOf(r.runId)
  expect(rows.filter((x) => x.stepId === SEND).map((x) => `${x.attempt}:${x.status}:${x.errorCode}`)).toEqual(['1:failed:CHANNEL_ERROR', '2:failed:INTERRUPTED'])
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(calls).toBe(2)
})

test('bước chỉ đọc bị quá 120 giây: thử lại (TRANSIENT)', async () => {
  clock = new Date()
  let calls = 0
  const e = engine({ 'ai.classify': handler('ai.classify', async () => (++calls === 1 ? ({ call: () => new Promise(() => {}) } as never) : ({ port: 'gap', output: { label: 'gap' } }))) }, { callTimeoutMs: 40 })
  const g = G([trig, S(CLS, 'ai.classify', 'Phân loại', { text: 'x', labels: [{ key: 'gap', name: 'Gấp' }, { key: 'thuong', name: 'Thường' }] })], [edge(TRIG, 'next', CLS)])
  const r = await startReal(e, await mk(g))
  expect(r.status).toBe('waiting')
  expect(await lastOf(r.runId)).toMatchObject({ waitReason: 'retry', errorCode: 'TRANSIENT', retryLeft: 3 })
  clock = new Date(clock.getTime() + sec(30))
  await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  expect((await lastOf(r.runId)).status).toBe('succeeded')
})

test('sập lúc đang làm lần thử 2 của bước có tác dụng: khôi phục báo INTERRUPTED', async () => {
  clock = new Date()
  const e = engine({ 'send.message': handler('send.message', async () => ({ error: { code: 'CHANNEL_ERROR' as const, message: 'Chưa gửi được', retryable: true } })) })
  const r = await startReal(e, await mk(sendGraph()))
  const first = await lastOf(r.runId)
  // mô phỏng: lần thử 2 đã commit 'running' rồi tiến trình chết
  await db.update(schema.workflowStepRun).set({ status: 'failed', waitReason: null, dueAt: null, endedAt: clock }).where(eq(schema.workflowStepRun.id, first.id))
  await db.insert(schema.workflowStepRun).values({ id: randomUUID(), orgId: 'o1', spaceId: 's1', runId: r.runId, stepId: SEND, seq: first.seq + 1, attempt: 2, status: 'running', retryLeft: 2 })
  await db.update(schema.workflowRun).set({ status: 'running' }).where(eq(schema.workflowRun.id, r.runId))
  await engine().recover()
  expect(await lastOf(r.runId)).toMatchObject({ attempt: 2, status: 'failed', errorCode: 'INTERRUPTED' })
  expect((await runOf(r.runId)).status).toBe('failed')
})

// ---------- engine: chờ, huỷ, đua, khôi phục ----------

test('engine mới (sau khi sập) vẫn đánh thức qua bộ quét; huỷ lúc chờ không gọi handler.cancel; hai wake song song chỉ một dòng', async () => {
  clock = new Date()
  let calls = 0, cancels = 0
  const hs = { 'table.read': handler('table.read', async () => (++calls === 1 ? TEMP : ok), async () => { cancels++ }) }
  // bộ quét của engine khác
  const r = await startReal(engine(hs), await mk(readGraph()))
  expect((await runOf(r.runId)).status).toBe('waiting')
  clock = new Date(clock.getTime() + sec(30))
  const e2 = engine(hs)
  await new WorkflowSweeper({ db, engine: e2, now: () => clock, graceMs: 5000 }).tick()
  expect((await lastOf(r.runId)).status).toBe('succeeded')
  expect((await runOf(r.runId)).status).toBe('succeeded')

  // hai wake song song
  calls = 0
  const r2 = await startReal(engine(hs), await mk(readGraph()))
  const waitRow = await lastOf(r2.runId)
  clock = new Date(clock.getTime() + sec(30))
  await Promise.all([engine(hs).wake(waitRow.id, { kind: 'due' }), engine(hs).wake(waitRow.id, { kind: 'due' }), engine(hs).wake(waitRow.id, { kind: 'due' })])
  expect((await stepsOf(r2.runId)).filter((x) => x.stepId === READ).map((x) => `${x.attempt}:${x.status}`)).toEqual(['1:failed', '2:succeeded'])
  expect(calls).toBe(2)

  // huỷ lúc chờ
  calls = 0
  const e3 = engine({ 'table.read': handler('table.read', async () => { calls++; return TEMP }, async () => { cancels++ }) })
  const r3 = await startReal(e3, await mk(readGraph()))
  expect((await lastOf(r3.runId)).waitReason).toBe('retry')
  await e3.cancel(r3.runId, null)
  expect(await lastOf(r3.runId)).toMatchObject({ status: 'cancelled', waitReason: null, dueAt: null })
  expect((await runOf(r3.runId)).status).toBe('cancelled')
  expect(cancels).toBe(0)
  clock = new Date(clock.getTime() + sec(600))
  expect(await e3.wake((await lastOf(r3.runId)).id, { kind: 'due' })).toBe(false) // huỷ rồi thì thôi
  expect(calls).toBe(1)
})

test('skip không bỏ qua dòng thử lại; người chạy rời space lúc chờ thì cancelStrays huỷ', async () => {
  clock = new Date()
  const e = engine({ 'table.read': handler('table.read', async () => TEMP) })
  const r = await startReal(e, await mk(readGraph(), 'u2'), 'u2')
  const row = await lastOf(r.runId)
  expect(row.waitReason).toBe('retry')
  expect(await e.wake(row.id, { kind: 'skip' })).toBe(false)
  expect((await lastOf(r.runId)).status).toBe('waiting')
  await db.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u2')))
  expect(await e.cancelStrays()).toBeGreaterThanOrEqual(1)
  expect(await lastOf(r.runId)).toMatchObject({ status: 'cancelled' })
  expect((await runOf(r.runId)).status).toBe('cancelled')
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
})

test('chạy lại bằng tay đặt lại 3 lượt (dòng mới retry_left null, lần hỏng đầu lại chờ 30 giây với 3 lượt)', async () => {
  clock = new Date()
  const e = engine({ 'table.read': handler('table.read', async () => TEMP) })
  const r = await startReal(e, await mk(readGraph()))
  for (const wait of [30, 120, 600]) {
    clock = new Date(clock.getTime() + sec(wait))
    await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  }
  expect((await runOf(r.runId)).status).toBe('failed')
  expect(await lastOf(r.runId)).toMatchObject({ attempt: 4, status: 'failed', retryLeft: 0 })
  await e.retry(r.runId, { useCurrentConfig: false })
  const s = await lastOf(r.runId)
  expect(s).toMatchObject({ attempt: 5, status: 'waiting', waitReason: 'retry', retryLeft: 3 })
  expect(s.dueAt!.getTime()).toBe(clock.getTime() + sec(30))
  await clean(r.runId)
})

// ---------- phân loại ở từng tầng ----------

test('ai.classify: askModel báo retryable thì bước thử lại; ngân sách thì không', async () => {
  clock = new Date()
  const g = G([trig, S(CLS, 'ai.classify', 'Phân loại', { text: 'x', labels: [{ key: 'gap', name: 'Gấp' }, { key: 'thuong', name: 'Thường' }] })], [edge(TRIG, 'next', CLS)])
  const e = engine()
  askAnswer = { why: 'model c/m lỗi mạng', retryable: true }
  const r = await startReal(e, await mk(g))
  expect(r.status).toBe('waiting')
  expect(await lastOf(r.runId)).toMatchObject({ waitReason: 'retry', errorCode: 'TRANSIENT' })
  askAnswer = { value: { label: 'gap', confidence: 0.9, reason: 'x' } }
  clock = new Date(clock.getTime() + sec(30))
  await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  expect((await runOf(r.runId)).status).toBe('succeeded')
  askAnswer = { why: 'đã chạm trần chi tiêu' }
  expect((await startReal(e, await mk(g))).status).toBe('failed')
  askAnswer = { why: 'model c/m trả lỗi 401' }
  expect((await startReal(e, await mk(g))).status).toBe('failed')
})

test('askModel: mạng, 429, 5xx, quá giờ là retryable; 401, 4xx khác, JSON hỏng thì không', async () => {
  const bot = (await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!
  const cands = [{ ref: 'cr1/ds-chat', model: 'ds-chat', cred: (await db.select().from(schema.modelCredential))[0]! }] as unknown as Awaited<ReturnType<typeof candidates>>
  const parse = (x: string) => { try { return JSON.parse(x) as { a: number } } catch { return null } }
  const ask = (fetch: unknown, timeoutMs?: number) => askModel({ db, master, fetch: fetch as typeof globalThis.fetch, timeoutMs }, bot, null, cands, [{ role: 'user', content: 'x' }], { kind: 'workflow_classify', parse })
  const status = (code: number) => async () => new Response('{}', { status: code })
  const retryable = async (r: Promise<unknown>) => 'retryable' in ((await r) as object)
  expect(await retryable(ask(async () => { throw new Error('ECONNRESET') }))).toBe(true)
  expect(await retryable(ask(status(429)))).toBe(true)
  expect(await retryable(ask(status(503)))).toBe(true)
  expect(await retryable(ask(status(500)))).toBe(true)
  expect(await retryable(ask((_u: string, init: { signal: AbortSignal }) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('abort')))), 20))).toBe(true)
  expect(await retryable(ask(status(401)))).toBe(false)
  expect(await retryable(ask(status(403)))).toBe(false)
  expect(await retryable(ask(status(422)))).toBe(false)
  expect(await retryable(ask(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'không phải json' } }] }), { status: 200 })))).toBe(false)
  expect(await ask(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"a":1}' } }] }), { status: 200 }))).toEqual({ value: { a: 1 } })
})

test('table.read: chỉ lỗi SQL tạm thời (quá thời gian, deadlock, khoá bận) mới retryable', () => {
  expect(transientSql({ code: '57014' })).toBe(true)
  expect(transientSql({ cause: { code: '40P01' } })).toBe(true)
  expect(transientSql({ cause: { cause: { code: '40001' } } })).toBe(true)
  expect(transientSql({ code: '55P03' })).toBe(true)
  expect(transientSql({ code: '08006' })).toBe(false) // mất kết nối thì cả giao dịch đã chết, lỗi ném ra như cũ
  expect(transientSql({ code: '42703' })).toBe(false)
  expect(transientSql(new Error('x'))).toBe(false)
  expect(transientSql(null)).toBe(false)
})

// ---------- vòng sửa 1 ----------


test('I1: deadlock thật (40P01) trong table.write: savepoint hoàn tác, chờ thử lại, rồi ghi đúng một dòng', async () => {
  clock = new Date()
  const col = newColumnId()
  const table = (await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Bảng thử lại', columns: [{ id: col, name: 'Tên', type: 'text' }], actor: 'user:u1' }))).id
  const g = G([trig, S('s_wr000001', 'table.write', 'Ghi', { tableId: table, mode: 'add', values: { [col]: 'An' } })], [edge(TRIG, 'next', 's_wr000001')])
  const rowsOf = () => db.select().from(schema.dataTableRow).where(eq(schema.dataTableRow.tableId, table))
  await db.execute(sql.raw(`insert into wf_flag(k) values ('row')`))
  const e = engine()
  const r = await startReal(e, await mk(g))
  expect(r.status).toBe('waiting')
  expect(await lastOf(r.runId)).toMatchObject({ status: 'waiting', waitReason: 'retry', errorCode: 'TRANSIENT', retryLeft: 3 })
  expect(await rowsOf()).toHaveLength(0)
  await db.execute(sql.raw(`delete from wf_flag where k = 'row'`))
  clock = new Date(clock.getTime() + sec(30))
  await e.wake((await lastOf(r.runId)).id, { kind: 'due' })
  expect((await runOf(r.runId)).status).toBe('succeeded')
  expect(await rowsOf()).toHaveLength(1)
})

test('I1: deadlock khi ÁP KẾT QUẢ của email (thư đã đi): không thử lại, không gửi hai lần', async () => {
  clock = new Date()
  m.gmailConn = null; m.mails = 0; m.mailerSend = async () => {}
  await db.execute(sql.raw(`insert into wf_flag(k) values ('mail')`))
  const r = await startReal(engine(), await mk(sendGraph()))
  await db.execute(sql.raw(`delete from wf_flag where k = 'mail'`))
  expect(m.mails).toBe(1)
  expect(r.status).toBe('failed')
  const s = await lastOf(r.runId)
  expect(s.status).toBe('failed')
  expect(s.waitReason).toBeNull()
  clock = new Date(clock.getTime() + sec(3600))
  await new WorkflowSweeper({ db, engine: engine(), now: () => clock, graceMs: 2000 }).tick()
  expect(m.mails).toBe(1)
})

type Smtp = { ehlo?: number; mail?: number; rcpt?: number; auth?: number; data?: number; afterData?: number }
async function fakeSmtp(o: Smtp) {
  const srv = createServer((sock) => {
    sock.write('220 hi\r\n'); let data = false; let buf = ''
    sock.on('data', (b) => {
      buf += b.toString()
      if (data) { if (buf.includes('\r\n.\r\n')) { buf = ''; data = false; sock.write(o.afterData ? `${o.afterData} nope\r\n` : '250 queued\r\n'); if (o.afterData === 421) sock.destroy() } return }
      const lines = buf.split('\r\n'); buf = lines.pop() ?? ''
      for (const l of lines) {
        if (/^(EHLO|HELO)/i.test(l)) sock.write(o.ehlo ? `${o.ehlo} busy\r\n` : '250-x\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n')
        else if (/^AUTH/i.test(l)) sock.write(o.auth ? `${o.auth} auth busy\r\n` : '235 ok\r\n')
        else if (/^MAIL/i.test(l)) sock.write(o.mail ? `${o.mail} busy\r\n` : '250 ok\r\n')
        else if (/^RCPT/i.test(l)) sock.write(o.rcpt ? `${o.rcpt} busy\r\n` : '250 ok\r\n')
        else if (/^DATA/i.test(l)) { if (o.data) sock.write(`${o.data} busy\r\n`); else { sock.write('354 go\r\n'); data = true } }
        else if (/^QUIT/i.test(l)) sock.end('221 bye\r\n')
      }
    })
    sock.on('error', () => {})
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  return { port: (srv.address() as { port: number }).port, close: () => new Promise<void>((r) => srv.close(() => r())) }
}

test('I2: nodemailer thật + SMTP giả: 4xx trước DATA (RCPT 450, MAIL 451, AUTH 454, EHLO 451) thử lại; DATA 451, sau DATA 451/421 thì không', async () => {
  clock = new Date()
  m.gmailConn = null
  const cases: Array<[string, Smtp, boolean]> = [
    ['RCPT 450', { rcpt: 450 }, true], ['MAIL 451', { mail: 451 }, true], ['AUTH 454', { auth: 454 }, true], ['EHLO 451', { ehlo: 451 }, true],
    ['DATA 451', { data: 451 }, false], ['sau DATA 451', { afterData: 451 }, false], ['sau DATA 421', { afterData: 421 }, false],
  ]
  for (const [name, cfg, retry] of cases) {
    const srv = await fakeSmtp(cfg)
    const real = createWorkflowMailer({ smtpUrl: `smtp://u:p@127.0.0.1:${srv.port}`, from: 'a@b.vn' })
    m.mailerSend = (x) => real.send(x as never)
    const r = await startReal(engine(), await mk(sendGraph()))
    await srv.close()
    const s = await lastOf(r.runId)
    expect([name, s.status, s.waitReason]).toEqual([name, retry ? 'waiting' : 'failed', retry ? 'retry' : null])
    if (retry) await clean(r.runId); else expect([name, s.errorCode]).toEqual([name, name === 'DATA 451' ? 'CHANNEL_ERROR' : 'INTERRUPTED']) // DATA bị từ chối: nodemailer báo EENVELOPE, thất bại như cũ, không thử lại
  }
  m.mailerSend = async () => {}
})

test('M1: redo từ khôi phục mang retry_left của dòng trước trừ 1', async () => {
  clock = new Date()
  const e = engine({ 'table.read': handler('table.read', async () => ok) })
  const r = await startReal(engine({ 'table.read': handler('table.read', async () => TEMP) }), await mk(readGraph()))
  const first = await lastOf(r.runId)
  // mô phỏng: dòng chờ đã chốt failed với lượt còn 2 rồi tiến trình chết, lần chạy còn running không có bước mở
  await db.update(schema.workflowStepRun).set({ status: 'failed', waitReason: null, dueAt: null, endedAt: clock, retryLeft: 2 }).where(eq(schema.workflowStepRun.id, first.id))
  await db.update(schema.workflowRun).set({ status: 'running' }).where(eq(schema.workflowRun.id, r.runId))
  await e.recoverOrphans(0)
  const rows = (await stepsOf(r.runId)).filter((x) => x.stepId === READ)
  expect(rows.map((x) => `${x.attempt}:${x.status}:${x.retryLeft}`)).toEqual(['1:failed:2', '2:succeeded:1'])
})

test('M4: chạy lại với cấu hình mới chép cả công tắc thử lại, và retryNeedsConfig so cả công tắc', async () => {
  clock = new Date()
  const g1 = readGraph()
  const w = await mk(g1)
  const e = engine({ 'table.read': handler('table.read', async () => ({ error: { code: 'INVALID_VALUE' as const, message: 'Sai' } })) })
  const r = await startReal(e, w)
  expect(r.status).toBe('failed')
  expect(await e.retryNeedsConfig(r.runId)).toBe(false)
  const g2 = readGraph({ retry: false })
  await db.insert(schema.workflowVersion).values({ id: `v2-${w}`, orgId: 'o1', spaceId: 's1', workflowId: w, version: 2, graph: g2, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v2-${w}`, draft: g2 }).where(eq(schema.workflow.id, w))
  expect(await e.retryNeedsConfig(r.runId)).toBe(true) // chỉ công tắc khác
  const e2 = engine({ 'table.read': handler('table.read', async () => TEMP) })
  await e2.retry(r.runId, { useCurrentConfig: true })
  expect(await lastOf(r.runId)).toMatchObject({ attempt: 2, status: 'failed' }) // retry:false đã được chép: không chờ thử lại
})

test('M8: sập thật giữa commit của retryDue và đoạn side: khôi phục báo INTERRUPTED, handler không chạy lần hai', async () => {
  clock = new Date()
  let calls = 0
  const hs = { 'send.message': handler('send.message', async () => { calls++; return { error: { code: 'CHANNEL_ERROR' as const, message: 'Chưa gửi được', retryable: true } } }) }
  const e = engine(hs)
  const r = await startReal(e, await mk(sendGraph()))
  const parked = await lastOf(r.runId)
  const seg = (e as unknown as { segment: (...a: unknown[]) => unknown }).segment.bind(e)
  ;(e as unknown as { segment: unknown }).segment = (...a: unknown[]) => { if ((a[2] as { kind: string }).kind === 'side') throw new Error('sập'); return seg(...a) }
  clock = new Date(clock.getTime() + sec(30))
  await expect(e.wake(parked.id, { kind: 'due' })).rejects.toThrow('sập')
  expect(await lastOf(r.runId)).toMatchObject({ attempt: 2, status: 'running', retryLeft: 2 })
  expect(calls).toBe(1)
  await engine(hs).recover()
  expect(await lastOf(r.runId)).toMatchObject({ attempt: 2, status: 'failed', errorCode: 'INTERRUPTED' })
  expect(calls).toBe(1)
})
