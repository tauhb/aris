// NC19 Task 19: API workflows.runs.*, workflows.approvals.decide và thẻ duyệt ở Hôm nay.
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { and, eq, inArray } from 'drizzle-orm'
import type { Graph } from '@aris/contracts/workflows'
import { createApproval, getWorkflow, insertChildren, writesOf, insertRun, insertStepRun, linkToken, parkStepRun, finishStepRun, schema, threadForPerson, workflowLinkSecret } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { getRunW } from '../src/workflows/rpc.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi
let a: Rpc, c: Rpc, e: Rpc, d: Rpc, x: Rpc
let aId: string, cId: string, eId: string, orgId: string, spaceId: string, botId: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey
let n = 0

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const manual = (): Graph => ({ steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] })], edges: [] }) as Graph
const APR = 's_apr00001', LNK = 's_lnk00001', BOT = 's_bot00001'
/** Đồ chứa các bước đặc biệt, chỉ dùng làm graphSnapshot của lần chạy dựng tay (không qua kiểm xuất bản). */
const rich = (): Graph => ({
  steps: [
    S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }),
    S(APR, 'wait.approval', 'Duyệt giá', { approvers: [cId, eId], proposal: 'Giảm 10%', choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], hours: 24 }),
    S(LNK, 'wait.link', 'Chờ khách bấm', { hours: 24 }),
    S(BOT, 'bot.task', 'Bot soạn', { botId, prompt: 'x', timeoutMin: 60 }),
  ],
  edges: [{ from: 's_trig0001', port: 'next', to: APR }],
}) as Graph

const rt: Array<[string, any]> = []
let reply: (op: string, body: any) => Promise<unknown> = async () => ({ ok: true })
const rtOf = (op: string) => rt.filter(([k]) => k === op)
const audits = async (targetId: string) => (await sys().select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.targetId, targetId)))).map((r) => r.action).sort()

async function mk(client: Rpc, o: { publish?: boolean } = {}) {
  const { id } = await client.workflows.create({ spaceId, name: `Quy trình ${++n}`, graph: manual() })
  if (o.publish !== false) await client.workflows.publish({ id })
  return id
}
/** Lần chạy dựng thẳng trong db: không qua runtime. */
async function mkRun(workflowId: string, o: { runAs?: string; status?: 'queued' | 'running'; mode?: 'real' | 'test'; graph?: Graph; input?: unknown; trigger?: 'manual' | 'channel' } = {}) {
  return sys().transaction(async (tx) => insertRun(tx, master(), {
    workflow: await getWorkflow(tx, workflowId), versionId: null, graphSnapshot: o.graph ?? rich(), mode: o.mode ?? 'real', trigger: o.trigger ?? 'manual', input: o.input ?? {}, tainted: false, runAs: o.runAs ?? aId, status: o.status ?? 'running' }))
}
/** Lần chạy đang chờ duyệt: bước chờ + thẻ. */
async function mkApproval(o: { approvers?: string[]; expiresIn?: number; runAs?: string; workflowId?: string; mode?: 'real' | 'test'; items?: unknown[] } = {}) {
  const wid = o.workflowId ?? await mk(a)
  const run = await mkRun(wid, { runAs: o.runAs, status: 'running', mode: o.mode })
  return sys().transaction(async (tx) => {
    const step = await insertStepRun(tx, master(), { run, stepId: APR, input: { x: 1 } })
    await parkStepRun(tx, master(), { stepRun: step, reason: 'approval', dueAt: new Date(Date.now() + 3600_000) })
    const ap = await createApproval(tx, master(), {
      stepRun: step, workflowId: wid, approvers: o.approvers ?? [cId, eId], proposal: 'Giảm 10% cho An Phát',
      choices: [{ key: 'approve', name: 'Duyệt' }, { key: 'reject', name: 'Từ chối' }], expiresAt: new Date(Date.now() + (o.expiresIn ?? 3600_000)),
      ...(o.items ? { items: o.items, columns: [{ key: 'values.ten', name: 'Tên' }] } : {}) })
    await tx.update(schema.workflowRun).set({ status: 'waiting' }).where(eq(schema.workflowRun.id, run.id))
    return { workflowId: wid, runId: run.id, stepRunId: step.id, approvalId: ap.id }
  })
}

beforeAll(async () => {
  api = await startTestApi()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  api.deps.runtime.workflows = async (op, body) => { rt.push([op, body]); return reply(op, body) as never }
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'e@anphat.vn', role: 'member' })
  await a.members.invite({ email: 'd@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  e = rpcClient(api, await api.signUp('e@anphat.vn', 'Chị Lan'))
  d = rpcClient(api, await api.signUp('d@anphat.vn', 'Dũng'))
  x = rpcClient(api, await api.signUp('x@khac.vn', 'Người ngoài'))
  cId = (await c.me.get()).user.id; eId = (await e.me.get()).user.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kho', userIds: [cId, eId] })).id
  botId = (await a.bots.create({ spaceId, name: 'Kho nhập' })).id
})
afterAll(async () => { vi.restoreAllMocks(); await api?.close() })

const failed = (runId: string) => sys().update(schema.workflowRun).set({ status: 'failed', error: 'x' }).where(eq(schema.workflowRun.id, runId))

// ---------- start / test / testStep ----------

test('start: chưa xuất bản → BAD_REQUEST; đã xuất bản thì gọi runtime với runAs là người gọi, trigger manual, và ghi nhật ký', async () => {
  const draft = await mk(a, { publish: false })
  await expect(a.workflows.runs.start({ id: draft, input: {} })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('xuất bản') })
  expect(rtOf('start')).toEqual([])
  const id = await mk(a)
  reply = async () => ({ runId: 'run-moi', status: 'running' })
  expect(await c.workflows.runs.start({ id, input: { ten: 'An' } })).toEqual({ runId: 'run-moi' })
  expect(rtOf('start')).toEqual([['start', { workflowId: id, mode: 'real', trigger: 'manual', input: { ten: 'An' }, runAs: cId }]])
  expect(await audits(id)).toContain('workflows.run')
})

test('start: người ngoài space hoặc ngoài công ty → NOT_FOUND, không gọi runtime; đầu vào quá 64 KB → BAD_REQUEST', async () => {
  const id = await mk(a)
  rt.length = 0
  await expect(d.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.workflows.runs.start({ id, input: { big: 'x'.repeat(65 * 1024) } })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('64 KB') })
  await expect(a.workflows.runs.test({ id, input: { big: 'x'.repeat(65 * 1024) } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(rt).toEqual([])
})

test('lỗi runtime ra lỗi RPC tiếng Việt: 409 → CONFLICT, 404 → NOT_FOUND, 400 → BAD_REQUEST; lỗi lạ không lộ tên nội bộ', async () => {
  const id = await mk(a)
  reply = async () => { throw new RuntimeError('CONFLICT', 'Đã có 20 lần chạy đang chạy', 409) }
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đã có 20 lần chạy đang chạy' })
  reply = async () => { throw new RuntimeError('NOT_FOUND', 'Không tìm thấy quy trình', 404) }
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  reply = async () => { throw new RuntimeError('LIMIT', 'Quy trình đã chạy 200 lần trong giờ qua', 400) }
  await expect(a.workflows.runs.start({ id, input: {} })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Quy trình đã chạy 200 lần trong giờ qua' })
  reply = async () => { throw new Error('ECONNREFUSED 10.0.0.7') }
  const err = await a.workflows.runs.start({ id, input: {} }).catch((x_: unknown) => x_ as { code: string; message: string })
  expect(err).toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
  expect(String((err as { message: string }).message)).not.toContain('10.0.0.7')
  reply = async () => ({ ok: true })
})

test('test và testStep dùng bản nháp với runAs là người gọi; bước không có trong nháp → BAD_REQUEST', async () => {
  const id = await mk(a, { publish: false })
  rt.length = 0
  reply = async () => ({ runId: 'run-thu', status: 'running' })
  expect(await c.workflows.runs.test({ id, input: { k: 1 } })).toEqual({ runId: 'run-thu' })
  expect(await e.workflows.runs.testStep({ id, stepId: 's_trig0001' })).toEqual({ runId: 'run-thu' })
  expect(rtOf('test')).toEqual([['test', { workflowId: id, input: { k: 1 }, runAs: cId }]])
  expect(rtOf('test-step')).toEqual([['test-step', { workflowId: id, stepId: 's_trig0001', runAs: eId }]])
  await expect(a.workflows.runs.testStep({ id, stepId: 's_khong_co' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(x.workflows.runs.test({ id, input: {} })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  reply = async () => ({ ok: true })
})

// ---------- list ----------

test('list: trang 30 dòng mới nhất trước; con trỏ (before, beforeId) không mất không lặp dù nhiều dòng cùng mili giây; lọc status, mode', async () => {
  const id = await mk(a)
  const same = new Date(Date.now() - 60_000)
  same.setMilliseconds(123)
  const ids: string[] = []
  for (let i = 0; i < 35; i++) {
    const r = await mkRun(id, { status: 'running', mode: i % 5 === 0 ? 'test' : 'real' })
    ids.push(r.id)
  }
  // 35 lần chạy: 31 dòng cùng một mili giây, 4 dòng sớm hơn.
  await sys().update(schema.workflowRun).set({ createdAt: same }).where(eq(schema.workflowRun.workflowId, id))
  await sys().update(schema.workflowRun).set({ createdAt: new Date(same.getTime() - 5000) }).where(eq(schema.workflowRun.id, ids[0]!))
  const p1 = await a.workflows.runs.list({ id })
  expect(p1.items).toHaveLength(30)
  expect(p1.nextBefore).not.toBeNull()
  expect(p1.nextBeforeId).not.toBeNull()
  const p2 = await a.workflows.runs.list({ id, before: p1.nextBefore!, beforeId: p1.nextBeforeId! })
  expect(p2.items).toHaveLength(5)
  expect(p2.nextBefore).toBeNull()
  expect(p2.nextBeforeId).toBeNull()
  const got = [...p1.items, ...p2.items].map((r) => r.id)
  expect(new Set(got).size).toBe(35)
  expect(new Set(got)).toEqual(new Set(ids))
  expect((await a.workflows.runs.list({ id, mode: 'test' })).items.every((r) => r.mode === 'test')).toBe(true)
  expect((await a.workflows.runs.list({ id, status: ['failed'] })).items).toEqual([])
  await expect(d.workflows.runs.list({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.runs.list({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('list: dòng "at" cho lần chạy đang chờ trỏ đúng bước kèm tên bước', async () => {
  const w = await mkApproval()
  const { items } = await c.workflows.runs.list({ id: w.workflowId })
  expect(items.find((r) => r.id === w.runId)?.at).toMatchObject({ stepId: APR, name: 'Duyệt giá', status: 'waiting' })
})

// ---------- get ----------

test('get: giải mã vào/ra từng bước và trả đồ của lần chạy; thành viên khác space xem được lần chạy của người khác; người ngoài NOT_FOUND', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { runAs: aId, input: { ten: 'An Phát' } })
  await sys().transaction(async (tx) => {
    const s = await insertStepRun(tx, master(), { run, stepId: 's_trig0001', input: { vao: 1 } })
    await finishStepRun(tx, master(), { stepRun: s, status: 'succeeded', port: 'next', output: { ra: 'xin chào' }, now: new Date() })
  })
  const r = await c.workflows.runs.get({ runId: run.id })
  expect(r).toMatchObject({ id: run.id, mode: 'real', status: 'running', input: { ten: 'An Phát' }, linkUrl: null, retryNeedsConfig: false, canUseCurrentConfig: false })
  // R56: chỉ người chạy (run_as, ở đây là a) dùng được cấu hình mới.
  expect((await a.workflows.runs.get({ runId: run.id })).canUseCurrentConfig).toBe(true)
  expect(r.graph.steps.map((s) => s.id)).toContain(APR)
  expect(r.steps).toHaveLength(1)
  expect(r.steps[0]).toMatchObject({ stepId: 's_trig0001', status: 'succeeded', port: 'next', input: { vao: 1 }, output: { ra: 'xin chào' }, botRunId: null, botThreadId: null, botId: null })
  await expect(d.workflows.runs.get({ runId: run.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.runs.get({ runId: run.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.workflows.runs.get({ runId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('get: linkUrl chỉ khi bước link đang chờ, ký bằng khoá link; bước xong thì null', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { status: 'running' })
  const step = await sys().transaction(async (tx) => {
    const s = await insertStepRun(tx, master(), { run, stepId: LNK, input: {} })
    await parkStepRun(tx, master(), { stepRun: s, reason: 'link', dueAt: new Date(Date.now() + 3600_000) })
    await tx.update(schema.workflowRun).set({ status: 'waiting' }).where(eq(schema.workflowRun.id, run.id))
    return s
  })
  const r = await c.workflows.runs.get({ runId: run.id })
  const base = (api.deps.env.appOrigin ?? api.deps.env.baseUrl).replace(/\/+$/, '')
  expect(r.linkUrl).toBe(`${base}/w/resume/${linkToken(run.id, workflowLinkSecret(master()))}`)
  await sys().transaction((tx) => finishStepRun(tx, master(), { stepRun: step, status: 'succeeded', port: 'clicked', output: {}, now: new Date() }))
  await sys().update(schema.workflowRun).set({ status: 'running' }).where(eq(schema.workflowRun.id, run.id))
  expect((await c.workflows.runs.get({ runId: run.id })).linkUrl).toBeNull()
})

test('get: botThreadId chỉ trả cho người xem được luồng đó (luồng riêng của người chạy: người khác không thấy)', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { runAs: cId, status: 'running' })
  // Bot của a (chủ bot a): lượt chạy của c nằm trong luồng riêng của c; lượt chạy của a nằm trong luồng của a.
  const { cThread, aThread } = await sys().transaction(async (tx) => ({
    cThread: await threadForPerson(tx, { botId, userId: cId }), aThread: await threadForPerson(tx, { botId, userId: aId }) }))
  const mkBotRun = async (threadId: string, userId: string) => {
    const id = crypto.randomUUID()
    await sys().insert(schema.run).values({ id, orgId, spaceId, threadId, botId, userId, status: 'completed', trigger: 'user' })
    return id
  }
  const cBotRun = await mkBotRun(cThread.id, cId)
  const aBotRun = await mkBotRun(aThread.id, aId)
  await sys().transaction(async (tx) => {
    for (const [stepId, botRunId] of [['s_a', cBotRun], ['s_b', aBotRun]] as const) {
      const s = await insertStepRun(tx, master(), { run, stepId, input: {} })
      await parkStepRun(tx, master(), { stepRun: s, reason: 'bot', dueAt: null, botRunId })
      await finishStepRun(tx, master(), { stepRun: s, status: 'succeeded', port: 'next', output: {}, now: new Date() })
    }
  })
  const seen = async (who: Rpc) => Object.fromEntries((await who.workflows.runs.get({ runId: run.id })).steps.map((s) => [s.stepId, s.botThreadId]))
  expect(await seen(c)).toEqual({ s_a: cThread.id, s_b: null })
  expect(await seen(a)).toEqual({ s_a: null, s_b: aThread.id })
  expect(await seen(e)).toEqual({ s_a: null, s_b: null })
  // R56: botId đi cùng botThreadId, người không xem được luồng thì không có.
  const bots = async (who: Rpc) => Object.fromEntries((await who.workflows.runs.get({ runId: run.id })).steps.map((s) => [s.stepId, s.botId]))
  expect(await bots(c)).toEqual({ s_a: botId, s_b: null })
  expect(await bots(a)).toEqual({ s_a: null, s_b: botId })
  expect(await bots(e)).toEqual({ s_a: null, s_b: null })
})

test('get: retryNeedsConfig lấy từ runtime (chỉ khi failed); runtime lỗi thì false, get không hỏng', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { status: 'running' })
  await sys().update(schema.workflowRun).set({ status: 'failed', error: 'x' }).where(eq(schema.workflowRun.id, run.id))
  rt.length = 0
  reply = async (op) => (op === 'retry-needs-config' ? { needs: true } : { ok: true })
  expect((await a.workflows.runs.get({ runId: run.id })).retryNeedsConfig).toBe(true)
  expect(rtOf('retry-needs-config')).toEqual([['retry-needs-config', { runId: run.id }]])
  reply = async () => { throw new Error('runtime chết') }
  expect((await a.workflows.runs.get({ runId: run.id })).retryNeedsConfig).toBe(false)
  reply = async () => ({ ok: true })
})

// ---------- retry / cancel / skipWait ----------

test('NC25: chạy lại với cấu hình mới có chữ ký chưa đồng ý → BAD_REQUEST NEED_CONSENT kèm writes; chữ ký giả vẫn từ chối; đồng ý đúng thì gửi runtime kèm consent', async () => {
  const step = { id: 's_call0009', kind: 'connector.call', name: 'Ghi', config: { connectorId: 'cn-x', via: { kind: 'mine' }, op: 'ghi', opKind: 'write', args: { to: 'moi' } }, pos: { x: 0, y: 0 } }
  const graph = { steps: [step], edges: [] } as unknown as Graph
  const [w] = writesOf(graph)
  const run = await mkRun(await mk(a), { runAs: aId, status: 'running' })
  await failed(run.id)
  const prev = reply
  reply = async (op) => (op === 'retry-consent' ? { writes: [w], graph } : { ok: true })
  rt.length = 0
  const e = await a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true }).catch((r) => r)
  expect(e).toMatchObject({ code: 'BAD_REQUEST', data: { code: 'NEED_CONSENT', writes: [{ stepId: 's_call0009', key: w!.key, sig: w!.sig, op: 'ghi' }] } })
  expect(rtOf('retry')).toEqual([])
  const fake = await a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true, consent: [{ key: w!.key, sig: 'gia' }] }).catch((r) => r)
  expect(fake).toMatchObject({ data: { code: 'NEED_CONSENT' } })
  expect(rtOf('retry')).toEqual([])
  await a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true, consent: [{ key: w!.key, sig: w!.sig }] })
  expect(rtOf('retry')).toEqual([['retry', { runId: run.id, useCurrentConfig: true, consent: [{ key: w!.key, sig: w!.sig }] }]])
  reply = prev
})

test('cancel, retry, skipWait gọi runtime đúng thủ tục, kiểm lần chạy thuộc space người gọi trước, ghi nhật ký', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { runAs: aId, status: 'running' })
  const test_ = await mkRun(wid, { runAs: aId, status: 'running', mode: 'test' })
  rt.length = 0
  await c.workflows.runs.cancel({ runId: run.id })
  expect(rtOf('cancel')).toEqual([['cancel', { runId: run.id, by: cId }]])
  await failed(run.id)
  await a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true })
  await c.workflows.runs.retry({ runId: run.id })
  expect(rtOf('retry')).toEqual([['retry', { runId: run.id, useCurrentConfig: true }], ['retry', { runId: run.id, useCurrentConfig: false }]])
  await a.workflows.runs.skipWait({ runId: test_.id })
  expect(rtOf('skip')).toEqual([['skip', { runId: test_.id }]])
  const acts = await audits(wid)
  expect(acts).toEqual(expect.arrayContaining(['workflows.cancel', 'workflows.retry']))
  // lần chạy thật không có "bỏ qua chờ"
  await expect(a.workflows.runs.skipWait({ runId: run.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('chạy thử') })
  // người ngoài space: không chuyển mù sang runtime
  rt.length = 0
  for (const who of [d, x]) {
    await expect(who.workflows.runs.cancel({ runId: run.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.runs.retry({ runId: run.id, useCurrentConfig: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(who.workflows.runs.skipWait({ runId: test_.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  }
  await expect(a.workflows.runs.cancel({ runId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(rt).toEqual([])
})

test('lỗi runtime của cancel/retry ra CONFLICT hoặc NOT_FOUND tiếng Việt', async () => {
  const run = await mkRun(await mk(a), { status: 'running' })
  reply = async () => { throw new RuntimeError('CONFLICT', 'Lần chạy đã kết thúc', 409) }
  await expect(a.workflows.runs.cancel({ runId: run.id })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Lần chạy đã kết thúc' })
  await failed(run.id)
  reply = async () => { throw new RuntimeError('NOT_FOUND', 'Không tìm thấy lần chạy', 404) }
  await expect(a.workflows.runs.retry({ runId: run.id, useCurrentConfig: false })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  reply = async () => { throw new RuntimeError('INVALID', 'Lần chạy không ở trạng thái lỗi', 400) }
  await expect(a.workflows.runs.retry({ runId: run.id, useCurrentConfig: false })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Lần chạy không ở trạng thái lỗi' })
  reply = async () => ({ ok: true })
})

// ---------- approvals.decide ----------

test('decide: người trong danh sách quyết, ghi thẻ, gọi runtime approval và ghi nhật ký; người trong space không tên → FORBIDDEN; ngoài space → NOT_FOUND', async () => {
  const w = await mkApproval({ approvers: [cId] })
  rt.length = 0
  await expect(e.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(d.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(c.workflows.approvals.decide({ approvalId: 'khong-co', choice: 'approve' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(rt).toEqual([])
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'lung_tung' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve', proposal: 'Giảm 8%' })).toEqual({ ok: true })
  expect(rtOf('approval')).toEqual([['approval', { stepRunId: w.stepRunId, choice: 'approve', proposal: 'Giảm 8%', by: cId }]])
  const [row] = await sys().select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, w.approvalId))
  expect(row).toMatchObject({ decision: 'approve', decidedBy: cId })
  expect(row!.editedProposal).not.toBeNull()
  expect(await audits(w.workflowId)).toContain('workflows.decide')
})

test('decide: hai người quyết gần như cùng lúc chỉ một thành công, người kia CONFLICT "Đã có người quyết định"', async () => {
  const w = await mkApproval({ approvers: [cId, eId] })
  rt.length = 0
  const res = await Promise.allSettled([
    c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' }),
    e.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'reject' }),
  ])
  expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  const lost = res.find((r) => r.status === 'rejected') as PromiseRejectedResult
  expect(lost.reason).toMatchObject({ code: 'CONFLICT', message: 'Đã có người quyết định' })
  expect(rtOf('approval')).toHaveLength(1)
  // quyết lần nữa sau khi đã xong
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đã có người quyết định' })
})

test('decide: thẻ hết hạn (chưa kịp đóng) → CONFLICT "Đã hết hạn duyệt", không ghi quyết định; thẻ đã đóng → CONFLICT', async () => {
  const w = await mkApproval({ approvers: [cId], expiresIn: -1000 })
  rt.length = 0
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đã hết hạn duyệt' })
  const [row] = await sys().select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, w.approvalId))
  expect(row!.decision).toBeNull()
  const w2 = await mkApproval({ approvers: [cId] })
  await sys().update(schema.workflowApproval).set({ closedReason: 'cancelled' }).where(eq(schema.workflowApproval.id, w2.approvalId))
  await expect(c.workflows.approvals.decide({ approvalId: w2.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(rt).toEqual([])
})

test('decide: người đã bị gỡ khỏi space (còn tên trong thẻ) → NOT_FOUND, thẻ không bị ghi', async () => {
  const w = await mkApproval({ approvers: [cId] })
  await sys().delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, spaceId), eq(schema.spaceMember.userId, cId)))
  try {
    await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  } finally {
    await sys().insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
  }
  const [row] = await sys().select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, w.approvalId))
  expect(row!.decision).toBeNull()
})

test('decide: runtime chết sau khi ghi → quyết định vẫn được giữ và trả ok (bộ quét sẽ đánh thức bước)', async () => {
  const w = await mkApproval({ approvers: [cId] })
  reply = async () => { throw new Error('runtime chết') }
  try { expect(await c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'reject' })).toEqual({ ok: true }) } finally { reply = async () => ({ ok: true }) }
  const [row] = await sys().select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, w.approvalId))
  expect(row).toMatchObject({ decision: 'reject', decidedBy: cId })
})

// ---------- retry với cấu hình mới (R48) ----------

test('R48: retry useCurrentConfig=true chỉ người chạy (run_as) được; người khác FORBIDDEN, không gọi runtime; retry thường ai trong space cũng được', async () => {
  const run = await mkRun(await mk(a), { runAs: aId, status: 'running' })
  await failed(run.id)
  rt.length = 0
  await expect(c.workflows.runs.retry({ runId: run.id, useCurrentConfig: true })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ người chạy mới chạy lại với cấu hình mới được' })
  expect(rt).toEqual([])
  await c.workflows.runs.retry({ runId: run.id, useCurrentConfig: false })
  await a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true })
  expect(rtOf('retry')).toHaveLength(2)
  // run_as đã null (người chạy rời đi): không ai dùng cấu hình mới
  await sys().update(schema.workflowRun).set({ runAs: null }).where(eq(schema.workflowRun.id, run.id))
  await expect(a.workflows.runs.retry({ runId: run.id, useCurrentConfig: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

// ---------- Hôm nay ----------

test('today.overview: workflowApprovals của người gọi; không gồm thẻ hết hạn, thẻ đóng, thẻ không tên mình hay thẻ ngoài space; thẻ vừa quyết hiện kèm quyết định', async () => {
  const mine = await mkApproval({ approvers: [cId] })
  const both = await mkApproval({ approvers: [cId, eId] })
  const notMine = await mkApproval({ approvers: [eId] })
  const expired = await mkApproval({ approvers: [cId], expiresIn: -1000 })
  const closed = await mkApproval({ approvers: [cId] })
  await sys().update(schema.workflowApproval).set({ closedReason: 'cancelled' }).where(eq(schema.workflowApproval.id, closed.approvalId))
  const ids = async (who: Rpc) => (await who.today.overview()).workflowApprovals.map((x) => x.id)
  const cIds = await ids(c)
  expect(cIds).toEqual(expect.arrayContaining([mine.approvalId, both.approvalId]))
  for (const gone of [notMine, expired, closed]) expect(cIds).not.toContain(gone.approvalId)
  expect(await ids(e)).toEqual(expect.arrayContaining([both.approvalId, notMine.approvalId]))
  expect(await ids(e)).not.toContain(mine.approvalId)
  // ngoài space: thẻ có tên d nhưng d không là thành viên space → không thấy
  const out = await mkApproval({ approvers: [(await d.me.get()).user.id] })
  expect(await ids(d)).not.toContain(out.approvalId)
  expect(await ids(x)).toEqual([])
  const card = (await c.today.overview()).workflowApprovals.find((v) => v.id === mine.approvalId)!
  expect(card).toMatchObject({ workflowId: mine.workflowId, runId: mine.runId, stepName: 'Duyệt giá', proposal: 'Giảm 10% cho An Phát', decision: null, decidedBy: null })
  expect(card.choices.map((x) => x.key)).toEqual(['approve', 'reject'])
  // người khác quyết thì người còn lại thấy thẻ đã quyết (không còn là thẻ mở)
  await e.workflows.approvals.decide({ approvalId: both.approvalId, choice: 'reject' })
  const after = (await c.today.overview()).workflowApprovals.find((v) => v.id === both.approvalId)!
  expect(after).toMatchObject({ decision: 'reject', decidedBy: { id: eId, name: 'Chị Lan' } })
})

test('Task 27: thẻ duyệt workflow còn mở được đếm ở Chờ bạn, không đếm ở Hôm nay; quyết xong hoặc hết hạn thì trừ', async () => {
  const o0 = (await c.today.overview()).badge, n0 = (await c.today.badge()).count, w0 = (await c.waiting.count()).count
  const w = await mkApproval({ approvers: [cId] })
  const notMine = await mkApproval({ approvers: [eId] })
  const expired = await mkApproval({ approvers: [cId], expiresIn: -1000 })
  expect(notMine.approvalId).toBeTruthy(); expect(expired.approvalId).toBeTruthy()
  expect((await c.waiting.count()).count).toBe(w0 + 1)
  expect((await c.today.overview()).badge).toBe(o0)
  expect((await c.today.badge()).count).toBe(n0)
  await c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })
  expect((await c.waiting.count()).count).toBe(w0)
})

test('Task 27 vòng sửa 1: Chờ bạn không đếm thẻ khi bước không còn chờ, người duyệt ngoài space; công ty không có bot vẫn đếm thẻ workflow', async () => {
  const w0 = (await c.waiting.count()).count
  const gone = await mkApproval({ approvers: [cId] })
  await stepStatus(gone.stepRunId, 'cancelled')
  const outsider = await mkApproval({ approvers: [(await d.me.get()).user.id] })
  expect(outsider.approvalId).toBeTruthy()
  expect((await c.waiting.count()).count).toBe(w0)
  expect((await d.waiting.count()).count).toBe(0)
  // công ty của x không có bot sống nào
  const xMe = await x.me.get()
  const xId = xMe.user.id
  await sys().update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.orgId, xMe.org.id))
  const xSpace = (await x.spaces.list()).find((s) => s.isPersonal)!.id
  const wid = (await x.workflows.create({ spaceId: xSpace, name: 'Không bot', graph: manual() })).id
  const run = await mkRun(wid, { runAs: xId, status: 'running' })
  await sys().transaction(async (tx) => {
    const step = await insertStepRun(tx, master(), { run, stepId: APR, input: {} })
    await parkStepRun(tx, master(), { stepRun: step, reason: 'approval', dueAt: new Date(Date.now() + 3600_000) })
    await createApproval(tx, master(), { stepRun: step, workflowId: wid, approvers: [xId], proposal: 'x', choices: [{ key: 'approve', name: 'Duyệt' }], expiresAt: new Date(Date.now() + 3600_000) })
  })
  expect((await x.waiting.count()).count).toBe(1)
  expect((await x.today.badge()).count).toBe(0)
})

// ---------- vòng sửa 1 (M4-M10) ----------

const stepStatus = (stepRunId: string, status: string) => sys().update(schema.workflowStepRun).set({ status, waitReason: null }).where(eq(schema.workflowStepRun.id, stepRunId))

test('M4: thẻ còn mở mà bước không còn chờ → decide CONFLICT "Thẻ duyệt đã đóng" và không hiện ở Hôm nay', async () => {
  const w = await mkApproval({ approvers: [cId] })
  await stepStatus(w.stepRunId, 'cancelled')
  rt.length = 0
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Thẻ duyệt đã đóng' })
  expect(rt).toEqual([])
  expect((await c.today.overview()).workflowApprovals.map((x) => x.id)).not.toContain(w.approvalId)
})

test('T16: runs.get trả retryLeft chỉ cho dòng đang chờ thử lại; dòng khác null', async () => {
  const w = await mkApproval({ approvers: [cId] })
  const get = async () => (await c.workflows.runs.get({ runId: w.runId })).steps.find((x) => x.id === w.stepRunId)!
  expect((await get()).retryLeft).toBeNull()
  await sys().update(schema.workflowStepRun).set({ status: 'waiting', waitReason: 'retry', retryLeft: 2, dueAt: new Date(Date.now() + 60_000) }).where(eq(schema.workflowStepRun.id, w.stepRunId))
  expect((await get()).retryLeft).toBe(2)
  await sys().update(schema.workflowStepRun).set({ status: 'failed', waitReason: null, dueAt: null }).where(eq(schema.workflowStepRun.id, w.stepRunId))
  expect((await get()).retryLeft).toBeNull()
})

test('M9: thẻ đã đóng vì hết hạn → "Đã hết hạn duyệt"', async () => {
  const w = await mkApproval({ approvers: [cId] })
  await sys().update(schema.workflowApproval).set({ closedReason: 'expired' }).where(eq(schema.workflowApproval.id, w.approvalId))
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve' })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Đã hết hạn duyệt' })
})

test('M5: bỏ qua chờ ở bước chờ duyệt chỉ người chạy hoặc người có tên trong thẻ; bước chờ khác thì mọi thành viên', async () => {
  const w = await mkApproval({ approvers: [cId], runAs: eId, mode: 'test' })
  rt.length = 0
  await expect(a.workflows.runs.skipWait({ runId: w.runId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(rt).toEqual([])
  await c.workflows.runs.skipWait({ runId: w.runId })
  await e.workflows.runs.skipWait({ runId: w.runId })
  expect(rtOf('skip')).toHaveLength(2)
  const run = await mkRun(await mk(a), { runAs: eId, status: 'running', mode: 'test' })
  await sys().transaction(async (tx) => {
    const s = await insertStepRun(tx, master(), { run, stepId: LNK, input: {} })
    await parkStepRun(tx, master(), { stepRun: s, reason: 'timer', dueAt: new Date(Date.now() + 3600_000) })
  })
  await a.workflows.runs.skipWait({ runId: run.id })
  expect(rtOf('skip')).toHaveLength(3)
})

test('M6, M7: huỷ lần chạy đã kết thúc không ghi nhật ký; chạy lại lần chạy chưa lỗi → CONFLICT, không gọi runtime', async () => {
  const wid = await mk(a)
  const run = await mkRun(wid, { status: 'running' })
  await sys().update(schema.workflowRun).set({ status: 'succeeded' }).where(eq(schema.workflowRun.id, run.id))
  const before = (await audits(wid)).filter((x) => x === 'workflows.cancel').length
  rt.length = 0
  expect(await a.workflows.runs.cancel({ runId: run.id })).toEqual({ ok: true })
  expect((await audits(wid)).filter((x) => x === 'workflows.cancel').length).toBe(before)
  await expect(a.workflows.runs.retry({ runId: run.id, useCurrentConfig: false })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Chỉ chạy lại được lần chạy đã lỗi' })
  expect(rtOf('retry')).toEqual([])
})

test('M10: một thẻ giải mã hỏng không làm hỏng today.overview', async () => {
  const bad = await mkApproval({ approvers: [cId] })
  const good = await mkApproval({ approvers: [cId] })
  await sys().update(schema.workflowApproval).set({ proposal: 'khong-phai-ban-ma' }).where(eq(schema.workflowApproval.id, bad.approvalId))
  const ids = (await c.today.overview()).workflowApprovals.map((x) => x.id)
  expect(ids).toContain(good.approvalId)
  expect(ids).not.toContain(bad.approvalId)
})

test('start: versionId và requestId đi xuống runtime thành expectVersionId và dedupeKey theo người; bản đã đổi → CONFLICT (data.code STALE)', async () => {
  const id = await mk(a)
  reply = async () => ({ runId: 'run-moi', status: 'running' })
  const requestId = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
  await c.workflows.runs.start({ id, input: {}, versionId: 'v-xem', requestId })
  expect(rtOf('start').at(-1)).toEqual(['start', { workflowId: id, mode: 'real', trigger: 'manual', input: {}, runAs: cId, expectVersionId: 'v-xem', dedupeKey: `manual:${cId}:${requestId}` }])
  reply = async () => { throw new RuntimeError('STALE', 'Workflow vừa có bản mới, xem lại rồi chạy', 409) }
  await expect(c.workflows.runs.start({ id, input: {}, versionId: 'v-cu' })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
})

test('NC25 T14: runs.list có cờ blocked theo mã lỗi LOOP_BLOCKED của bước lỗi cuối, kể cả khi bị giấu nội dung (restricted); không đoán theo chữ', async () => {
  const chId = 'ch-t14b'
  await sys().insert(schema.channel).values({ id: chId, orgId, spaceId, ownerId: aId, kind: 'telegram', name: 'Kênh T14', autoReplyStrangers: true, credential: 'x', externalRef: chId } as never)
  const g = { steps: [S('s_trig0001', 'trigger.channel', 'Tin', { channelId: chId, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }), S('s_send0001', 'send.message', 'Trả lời', { to: 'reply', text: 'ok' })], edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }] } as Graph
  const wid = await mk(a)
  const mkFailed = async (code: string, error: string, runError: string | null) => {
    const run = await mkRun(wid, { runAs: aId, graph: g, trigger: 'channel', input: { channel: { id: chId } }, status: 'running' })
    await sys().transaction(async (tx) => {
      const s1 = await insertStepRun(tx, master(), { run, stepId: 's_trig0001', input: {} })
      await finishStepRun(tx, master(), { stepRun: s1, status: 'failed', errorCode: code, error, now: new Date() })
    })
    await sys().update(schema.workflowRun).set({ status: 'failed', error: runError }).where(eq(schema.workflowRun.id, run.id))
    return run.id
  }
  const loop = await mkFailed('LOOP_BLOCKED', 'Không tạo được lần chạy con: vòng gọi', 'Không tạo được lần chạy con: vòng gọi')
  const other = await mkFailed('CHANNEL_ERROR', 'Bị chặn: chữ giống nhưng không phải chặn', 'Bị chặn: chữ giống nhưng không phải chặn')
  const ok = await mkRun(wid, { runAs: aId })
  const items = (await a.workflows.runs.list({ id: wid })).items
  expect(items.find((r) => r.id === loop)).toMatchObject({ blocked: true })
  expect(items.find((r) => r.id === other)).toMatchObject({ blocked: false })
  expect(items.find((r) => r.id === ok.id)).toMatchObject({ blocked: false })
  // c không nối/trực kênh: nội dung bị giấu nhưng cờ vẫn đúng
  const hid = (await c.workflows.runs.list({ id: wid })).items.find((r) => r.id === loop)!
  expect(hid).toMatchObject({ restricted: true, error: null, blocked: true })
  expect(await c.workflows.runs.get({ runId: loop })).toMatchObject({ restricted: true, error: null, blocked: true })
  expect(await a.workflows.runs.get({ runId: other })).toMatchObject({ blocked: false })
})

test('R59: lần chạy từ tin kênh: người ngoài hộp thư kênh chỉ thấy trạng thái và thời gian; nội dung bị giấu (restricted), người nối/trực thấy đủ', async () => {
  const chId = 'ch-r59'
  await sys().insert(schema.channel).values({ id: chId, orgId, spaceId, ownerId: aId, kind: 'telegram', name: 'Kênh R59', autoReplyStrangers: true, credential: 'x', externalRef: chId } as never)
  const g = { steps: [S('s_trig0001', 'trigger.channel', 'Tin', { channelId: chId, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }), S('s_send0001', 'send.message', 'Trả lời', { to: 'reply', text: 'ok' })], edges: [{ from: 's_trig0001', port: 'next', to: 's_send0001' }] } as Graph
  const wid = await mk(a)
  const run = await mkRun(wid, { runAs: aId, graph: g, trigger: 'channel', input: { text: 'Số thẻ 4111 của khách', channel: { id: chId } }, status: 'running' })
  await sys().transaction(async (tx) => {
    const s1 = await insertStepRun(tx, master(), { run, stepId: 's_trig0001', input: { text: 'bí mật vào' } })
    await finishStepRun(tx, master(), { stepRun: s1, status: 'succeeded', port: 'next', output: { text: 'bí mật ra' }, now: new Date() })
    const s2 = await insertStepRun(tx, master(), { run, stepId: 's_send0001', input: { text: 'bí mật cấu hình' } })
    await finishStepRun(tx, master(), { stepRun: s2, status: 'failed', errorCode: 'CHANNEL_ERROR', error: 'lỗi có chữ bí mật', output: { text: 'bí mật lỗi' }, now: new Date() })
  })
  await sys().update(schema.workflowRun).set({ status: 'failed', error: 'lỗi chạy bí mật' }).where(eq(schema.workflowRun.id, run.id))
  // c là thành viên space nhưng không nối/trực kênh
  const r = await c.workflows.runs.get({ runId: run.id })
  expect(r).toMatchObject({ status: 'failed', restricted: true, input: null, error: null })
  expect(r.steps).toHaveLength(2)
  for (const st of r.steps) expect(st).toMatchObject({ input: null, output: null, error: null, botThreadId: null })
  expect(r.steps[1]).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(JSON.stringify(r)).not.toContain('bí mật')
  const l = (await c.workflows.runs.list({ id: wid })).items.find((x) => x.id === run.id)!
  expect(l).toMatchObject({ status: 'failed', restricted: true, error: null })
  // người nối kênh thấy đủ
  const full = await a.workflows.runs.get({ runId: run.id })
  expect(full).toMatchObject({ restricted: false, error: 'lỗi chạy bí mật', input: { text: 'Số thẻ 4111 của khách', channel: { id: chId } } })
  expect(full.steps[0]).toMatchObject({ input: { text: 'bí mật vào' }, output: { text: 'bí mật ra' } })
  expect((await a.workflows.runs.list({ id: wid })).items.find((x) => x.id === run.id)).toMatchObject({ restricted: false, error: 'lỗi chạy bí mật' })
  // thêm c vào người trực thì thấy
  await sys().insert(schema.channelMember).values({ channelId: chId, userId: cId, orgId, addedBy: aId })
  expect(await c.workflows.runs.get({ runId: run.id })).toMatchObject({ restricted: false, error: 'lỗi chạy bí mật' })
  // lần chạy không từ kênh: không bao giờ restricted
  const plain = await mkRun(wid, { runAs: aId })
  expect(await e.workflows.runs.get({ runId: plain.id })).toMatchObject({ restricted: false })
})

test('W1: test/testStep nhận revision (lệch → CONFLICT STALE trước khi gọi runtime; đúng thì chuyển xuống runtime)', async () => {
  const id = await mk(a, { publish: false })
  const rev = (await a.workflows.get({ id })).draftRevision
  reply = async () => ({ runId: 'run-thu', status: 'running' })
  rt.length = 0
  await expect(a.workflows.runs.test({ id, input: {}, revision: rev + 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  await expect(a.workflows.runs.testStep({ id, stepId: 's_trig0001', revision: rev - 1 })).rejects.toMatchObject({ code: 'CONFLICT', data: { code: 'STALE' } })
  expect(rt).toEqual([])
  await a.workflows.runs.test({ id, input: {}, revision: rev })
  await a.workflows.runs.testStep({ id, stepId: 's_trig0001', revision: rev })
  expect(rtOf('test').at(-1)![1]).toMatchObject({ workflowId: id, revision: rev })
  expect(rtOf('test-step').at(-1)![1]).toMatchObject({ workflowId: id, stepId: 's_trig0001', revision: rev })
})

test('W4: skipWait nhận stepRunId: bước đang chờ khác → CONFLICT, không gọi runtime; đúng thì chuyển xuống runtime kèm stepRunId', async () => {
  const run = await mkRun(await mk(a), { runAs: aId, status: 'running', mode: 'test' })
  const sr = await sys().transaction(async (tx) => {
    const s = await insertStepRun(tx, master(), { run, stepId: LNK, input: {} })
    await parkStepRun(tx, master(), { stepRun: s, reason: 'timer', dueAt: new Date(Date.now() + 3600_000) })
    return s
  })
  rt.length = 0
  await expect(a.workflows.runs.skipWait({ runId: run.id, stepRunId: 'buoc-cu' })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(rt).toEqual([])
  await a.workflows.runs.skipWait({ runId: run.id, stepRunId: sr.id })
  expect(rtOf('skip')).toEqual([['skip', { runId: run.id, stepRunId: sr.id }]])
})

test('M4: start gửi lại cùng mã (runtime báo dup) không ghi nhật ký đôi', async () => {
  const id = await mk(a)
  const requestId = '7f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
  reply = async () => ({ runId: 'run-dup', status: 'running' })
  await a.workflows.runs.start({ id, input: {}, requestId })
  reply = async () => ({ runId: 'run-dup', status: 'running', dup: true })
  expect(await a.workflows.runs.start({ id, input: {}, requestId })).toEqual({ runId: 'run-dup' })
  expect((await audits(id)).filter((x) => x === 'workflows.run')).toHaveLength(1)
  reply = async () => { throw new RuntimeError('CONFLICT', 'Lần trước đã được tạo với dữ liệu khác, xem Lịch sử chạy', 409) }
  await expect(a.workflows.runs.start({ id, input: { khac: 1 }, requestId })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('dữ liệu khác') })
})

// ---------- NC25a Task 9: duyệt cả lô ----------
test('decide thẻ duyệt lô: picked qua RPC (máy chủ kiểm, lưu đã sắp); thiếu/trùng/ngoài khoảng → BAD_REQUEST; rỗng chỉ từ chối; Hôm nay hiện bảng dòng', async () => {
  const rows = [{ values: { ten: 'An Phát' } }, { values: { ten: 'Bình Minh' } }, { values: { ten: 'Cửu Long' } }]
  const w = await mkApproval({ approvers: [cId], items: rows })
  const card = (await c.today.overview()).workflowApprovals.find((v) => v.id === w.approvalId)!
  expect(card.batch).toEqual({ columns: ['Tên'], rows: rows.map((r) => ({ cells: [r.values.ten], writes: [] })), picked: null, allow: ['approve'] })
  for (const picked of [undefined, [], [0, 0], [3], [-1]]) {
    await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve', ...(picked ? { picked } : {}) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
  await expect(c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve', picked: [0], proposal: 'Sửa' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await c.workflows.approvals.decide({ approvalId: w.approvalId, choice: 'approve', picked: [2, 0] })).toEqual({ ok: true })
  const [row] = await sys().select().from(schema.workflowApproval).where(eq(schema.workflowApproval.id, w.approvalId))
  expect(row).toMatchObject({ decision: 'approve', picked: [0, 2] })
  expect(rtOf('approval').at(-1)![1]).toMatchObject({ stepRunId: w.stepRunId, choice: 'approve' })

  const w2 = await mkApproval({ approvers: [cId], items: rows })
  expect(await c.workflows.approvals.decide({ approvalId: w2.approvalId, choice: 'reject', picked: [] })).toEqual({ ok: true })
})

// ---------- NC25a Task 12: lịch sử lần chạy con ----------

const EACH = 's_each0001'
const eachGraph = (): Graph => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Bắt đầu', { fields: [] }), S(EACH, 'flow.each', 'Lặp khách', { list: '{{s_trig0001.ds}}', workflowId: 'wf-con', inputs: {} })],
  edges: [{ from: 's_trig0001', port: 'next', to: EACH }],
}) as Graph
const calleeGraph = (): Graph => ({ steps: [S('s_trig0001', 'trigger.call', 'Được gọi', { fields: [] }), S(BOT, 'bot.task', 'Bot soạn', { botId, prompt: 'x', timeoutMin: 60 })], edges: [{ from: 's_trig0001', port: 'next', to: BOT }] }) as Graph
/** Con `item` của bước EACH, dựng thẳng trong db (không qua runtime). */
async function mkKids(parentRunId: string, n: number, childWorkflowId: string) {
  return sys().transaction(async (tx) => {
    const [parent] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, parentRunId))
    const workflow = await getWorkflow(tx, childWorkflowId)
    return insertChildren(tx, master(), { parent: parent!, stepId: EACH, now: new Date(), children: Array.from({ length: n }, (_, i) => ({ index: i, kind: 'item' as const, input: { index: i }, workflow, versionId: null, graphSnapshot: calleeGraph(), taintSeq: null })) })
  })
}
const setStatus = (ids: string[], status: 'succeeded' | 'failed' | 'running' | 'cancelled', error?: string) =>
  sys().update(schema.workflowRun).set({ status, ...(error ? { error } : {}) }).where(inArray(schema.workflowRun.id, ids))

test('NC25 lịch sử con: cha có childrenSummary theo bước, con mở được từ cha (parent), runs.children theo trang 100 con, lọc trạng thái; danh sách chỉ hiện gốc', async () => {
  const wid = await mk(a)
  const child = await mk(a)
  const run = await mkRun(wid, { graph: eachGraph() })
  const kids = await mkKids(run.id, 100, child)
  await setStatus(kids.slice(0, 60), 'succeeded')
  await setStatus(kids.slice(60, 70), 'failed', 'lỗi phần tử')
  await setStatus(kids.slice(70, 75), 'cancelled')
  await setStatus(kids.slice(75, 90), 'running')
  const p = await c.workflows.runs.get({ runId: run.id })
  expect(p.parent).toBeNull()
  expect(p.childrenSummary).toEqual([{ stepId: EACH, total: 100, ok: 60, failed: 10, running: 25 }])
  const k = await c.workflows.runs.get({ runId: kids[5]! })
  expect(k.parent).toEqual({ runId: run.id, stepId: EACH, index: 5 })
  expect(k.childrenSummary).toEqual([])
  // trang 50, theo thứ tự phần tử, không lặp không mất
  const p1 = await c.workflows.runs.children({ runId: run.id, stepId: EACH, limit: 50 })
  expect(p1.items.map((x) => x.index)).toEqual(Array.from({ length: 50 }, (_, i) => i))
  expect(p1.nextCursor).not.toBeNull()
  const p2 = await c.workflows.runs.children({ runId: run.id, stepId: EACH, limit: 50, cursor: p1.nextCursor! })
  expect(p2.items.map((x) => x.index)).toEqual(Array.from({ length: 50 }, (_, i) => i + 50))
  expect(p2.nextCursor).toBeNull()
  expect(p2.items[10]).toMatchObject({ id: kids[60], index: 60, kind: 'item', status: 'failed', error: 'lỗi phần tử', restricted: false })
  // mặc định 30 dòng một trang
  expect((await c.workflows.runs.children({ runId: run.id, stepId: EACH })).items).toHaveLength(30)
  const failedOnly = await c.workflows.runs.children({ runId: run.id, stepId: EACH, status: ['failed'] })
  expect(failedOnly.items.map((x) => x.index)).toEqual([60, 61, 62, 63, 64, 65, 66, 67, 68, 69])
  await expect(c.workflows.runs.children({ runId: run.id, stepId: EACH, limit: 51 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // ngoài space / ngoài công ty: NOT_FOUND như không có
  await expect(d.workflows.runs.children({ runId: run.id, stepId: EACH })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(x.workflows.runs.get({ runId: kids[0]! })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // lịch sử của workflow con không hiện các lần chạy con
  expect((await c.workflows.runs.list({ id: child })).items).toEqual([])
})

test('NC25 quyền xem con: người bị hạn chế ở gốc (tin kênh) cũng bị ở con và cháu; chi tiết của con không lộ qua tóm tắt của cha', async () => {
  const chId = 'ch-t12'
  await sys().insert(schema.channel).values({ id: chId, orgId, spaceId, ownerId: aId, kind: 'telegram', name: 'Kênh T12', autoReplyStrangers: true, credential: 'x', externalRef: chId } as never)
  const g = { ...eachGraph(), steps: [S('s_trig0001', 'trigger.channel', 'Tin', { channelId: chId, roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }), eachGraph().steps[1]!] } as Graph
  const wid = await mk(a)
  const child = await mk(a)
  const run = await mkRun(wid, { runAs: aId, graph: g, trigger: 'channel', input: { text: 'khách nhắn bí mật' } })
  const [k0, k1] = await mkKids(run.id, 2, child)
  await setStatus([k0!], 'failed', 'lỗi con bí mật')
  await sys().transaction(async (tx) => {
    const [kr] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, k0!))
    const s = await insertStepRun(tx, master(), { run: kr!, stepId: BOT, input: { vao: 'bí mật con vào' } })
    await finishStepRun(tx, master(), { stepRun: s, status: 'failed', errorCode: 'OTHER_ERROR', error: 'bước con bí mật', output: { ra: 'bí mật con ra' }, now: new Date() })
  })
  // cháu: con của con (gốc vẫn là lần chạy từ kênh)
  const grand = await sys().transaction(async (tx) => {
    const [kr] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, k1!))
    return insertChildren(tx, master(), { parent: kr!, stepId: BOT, now: new Date(), children: [{ index: 0, kind: 'call', input: { x: 'bí mật cháu' }, workflow: await getWorkflow(tx, child), versionId: null, graphSnapshot: calleeGraph(), taintSeq: null }] })
  })
  await setStatus(grand, 'failed', 'lỗi cháu bí mật')
  // c không nối/trực kênh: con và cháu đều bị giấu nội dung
  for (const id of [k0!, grand[0]!]) {
    const r = await c.workflows.runs.get({ runId: id })
    expect(r).toMatchObject({ restricted: true, input: null, error: null })
    expect(JSON.stringify(r)).not.toContain('bí mật')
  }
  const list = await c.workflows.runs.children({ runId: run.id, stepId: EACH })
  expect(list.items.map((i) => [i.restricted, i.error])).toEqual([[true, null], [true, null]])
  expect(JSON.stringify(await c.workflows.runs.children({ runId: k1!, stepId: BOT }))).not.toContain('bí mật')
  // người nối kênh thấy đủ ở con
  expect(await a.workflows.runs.get({ runId: k0! })).toMatchObject({ restricted: false, error: 'lỗi con bí mật' })
  expect((await a.workflows.runs.children({ runId: run.id, stepId: EACH })).items[0]).toMatchObject({ restricted: false, error: 'lỗi con bí mật' })
  // chiều ngược: lần chạy gốc không hạn chế, con có bước lỗi chứa chữ riêng: tóm tắt ở cha chỉ là con số, không mang bước hay lỗi của con
  const plain = await mkRun(wid, { runAs: aId, graph: eachGraph() })
  const [p0] = await mkKids(plain.id, 1, child)
  await setStatus([p0!], 'failed', 'lỗi con riêng')
  await sys().transaction(async (tx) => {
    const [kr] = await tx.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, p0!))
    const s = await insertStepRun(tx, master(), { run: kr!, stepId: BOT, input: { vao: 'riêng con vào' } })
    await finishStepRun(tx, master(), { stepRun: s, status: 'failed', errorCode: 'OTHER_ERROR', error: 'bước con riêng', output: {}, now: new Date() })
  })
  const parent = await e.workflows.runs.get({ runId: plain.id })
  expect(parent.childrenSummary).toEqual([{ stepId: EACH, total: 1, ok: 0, failed: 1, running: 0 }])
  expect(Object.keys(parent.childrenSummary[0]!).sort()).toEqual(['failed', 'ok', 'running', 'stepId', 'total'])
  expect(JSON.stringify(parent)).not.toMatch(/riêng con vào|bước con riêng/)
  expect(JSON.stringify(await e.workflows.runs.children({ runId: plain.id, stepId: EACH }))).not.toMatch(/riêng con vào|bước con riêng/)
})

test('NC25 vòng sửa 1: getRunW (không qua schema đầu ra có .default) luôn trả childrenSummary và parent, cả gốc lẫn con', async () => {
  const wid = await mk(a)
  const child = await mk(a)
  const run = await mkRun(wid, { graph: eachGraph() })
  const [k0] = await mkKids(run.id, 1, child)
  const ctx = { deps: api.deps, tenant: { userId: cId, orgId }, user: { id: cId }, orgId }
  const root = await getRunW(ctx, { runId: run.id })
  expect(root).toHaveProperty('parent', null)
  expect(root.childrenSummary).toEqual([{ stepId: EACH, total: 1, ok: 0, failed: 0, running: 1 }])
  const kid = await getRunW(ctx, { runId: k0! })
  expect(kid).toHaveProperty('childrenSummary', [])
  expect(kid.parent).toEqual({ runId: run.id, stepId: EACH, index: 0 })
  const plain = await getRunW(ctx, { runId: (await mkRun(wid)).id })
  expect(plain).toHaveProperty('childrenSummary', [])
  expect(plain).toHaveProperty('parent', null)
})
