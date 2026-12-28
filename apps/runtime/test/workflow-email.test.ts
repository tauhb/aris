// NC19 Task 12: Gmail của người chạy và bước "Gửi email và chờ trả lời".
import { randomBytes, randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, notifyIn, runMigrations, schema, stepRunsOf, readStepState, waitingStepOf, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { ConnectorError } from '../src/connectors/client.ts'
import { emailTuning } from '../src/workflows/steps/email.ts'
import { createWorkflowGmail, cutBytes, GmailRejected, parseGmailMessage, parseGmailSearch, parseGmailSend, parseGmailThread, pickReplies } from '../src/workflows/gmail.ts'
import type { StepServices, WorkflowGmail } from '../src/workflows/types.ts'
import { createWorkflowMailer } from '../src/workflows/mailer.ts'
import { captureSmtp } from './helpers/smtp.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const T0 = Date.parse('2026-12-01T09:00:00Z')
let clock = new Date(T0)
const min = (n: number) => new Date(T0 + n * 60_000)

type Reply = { from: string; text: string; at: Date }
const g = {
  conn: { connectionId: 'c1', address: 'Minh@X.vn' } as { connectionId: string; address: string } | null,
  sendImpl: async (): Promise<{ threadId: string; messageId: string }> => ({ threadId: 'th1', messageId: 'm1' }),
  repliesImpl: async (): Promise<Reply[]> => [],
  usable: true as boolean,
  sends: [] as Array<Record<string, unknown>>, polls: [] as Array<Record<string, unknown>>,
}
const gmail: WorkflowGmail = {
  connectionOf: async () => g.conn,
  connectionUsable: async () => g.usable,
  send: async (p) => { g.sends.push(p); return g.sendImpl() },
  replies: async (p) => { g.polls.push(p); return g.repliesImpl() },
  search: async () => [], message: async () => null,
}
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32), gmail } as unknown as StepServices
let engine: WorkflowEngine

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const sw = (id: string) => S(id, 'logic.switch', id, { value: 'x', cases: [{ key: 'a', equals: 'x' }] })
const MAIL = 's_mail0001'
const graph = (cfg: Record<string, unknown> = {}) => ({
  steps: [S('s_trig0001', 'trigger.manual', 'Kích hoạt', { fields: [] }), S(MAIL, 'wait.email', 'Hỏi khách', { to: 'khach@y.vn', subject: 'Báo giá', body: 'Anh/chị chốt chưa?', hours: 1, ...cfg }), sw('s_tra00001'), sw('s_hethan01')],
  edges: [edge('s_trig0001', 'next', MAIL), edge(MAIL, 'replied', 's_tra00001'), edge(MAIL, 'expired', 's_hethan01')],
}) as Graph

let n = 0
async function go(mode: 'real' | 'test' = 'real', runAs = 'u2') {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  const gr = graph()
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Email', draft: gr, createdBy: 'u1', status: 'on', runAs })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: gr, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  g.sends.length = 0; g.polls.length = 0
  return (await engine.start({ workflowId: id, mode, trigger: 'manual', input: {}, tainted: false, runAs })).runId
}
async function view(runId: string) {
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, runId)).orderBy(asc(schema.workflowStepRun.seq))
  const mail = steps.findLast((s) => s.stepId === MAIL)!
  const out = (await db.transaction(async (tx) => (await stepRunsOf(tx, master, run!)).findLast((x) => x.stepId === MAIL)?.outputData)) as Record<string, unknown> | null | undefined
  const state = await db.transaction((tx) => readStepState<Record<string, unknown>>(tx, master, mail))
  return { run: run!, mail, out, state, ran: steps.map((s) => s.stepId) }
}
const waiting = (runId: string) => db.transaction((tx) => waitingStepOf(tx, runId, 'email'))
const due = async (runId: string) => engine.wake((await waiting(runId))!.id, { kind: 'due' })

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }, { id: 'u3', name: 'Hoa', email: 'hoa@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  engine = new WorkflowEngine({ db, master, svc, now: () => clock, callTimeoutMs: 300 })
})
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

const reset = () => {
  clock = new Date(T0)
  g.conn = { connectionId: 'c1', address: 'Minh@X.vn' }
  g.usable = true
  g.sendImpl = async () => ({ threadId: 'th1', messageId: 'm1' }); g.repliesImpl = async () => []
}

test('chưa nối Gmail → lỗi GOOGLE_NOT_CONNECTED, không gửi', async () => {
  reset(); g.conn = null
  const r = await view(await go())
  expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
  expect(r.run.status).toBe('failed'); expect(g.sends).toHaveLength(0)
})

test('người chạy null hoặc không còn trong space → GOOGLE_NOT_CONNECTED, không dùng kết nối người khác', async () => {
  reset()
  const r = await view(await go('real', 'u3'))
  expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
  expect(g.sends).toHaveLength(0)
  const id = `w${++n}`
  const gr = graph()
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Email', draft: gr, createdBy: 'u1', status: 'on', runAs: 'u2' })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: gr, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  const run = await engine.start({ workflowId: id, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: null as never })
  expect((await view(run.runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
})

test('gửi rồi chờ: lần hỏi 1 chưa có thư → +5 phút; lần 2 có thư → co_tra_loi {from,text,at}; run bị nhiễm', async () => {
  reset()
  const runId = await go()
  let r = await view(runId)
  expect(r.mail).toMatchObject({ status: 'waiting', waitReason: 'email' }); expect(r.state).toMatchObject({ phase: 'send' }); expect(g.sends).toHaveLength(0)
  await due(runId)
  expect(g.sends).toEqual([{ connectionId: 'c1', to: 'khach@y.vn', subject: 'Báo giá', body: 'Anh/chị chốt chưa?' }])
  r = await view(runId)
  expect(r.mail).toMatchObject({ status: 'waiting', waitReason: 'email' }); expect(r.mail.dueAt!.getTime()).toBe(min(5).getTime())
  expect(r.state).toMatchObject({ phase: 'wait', threadId: 'th1', messageId: 'm1', self: 'Minh@X.vn', connectionId: 'c1' })
  expect(new Date(r.state!.deadline as string).getTime()).toBe(min(60).getTime())
  expect(r.run.tainted).toBe(false)
  // chưa tới hạn hỏi: bỏ qua
  clock = min(2); await due(runId); expect(g.polls).toHaveLength(0)
  clock = min(5); await due(runId) // đúng +5 phút
  expect(g.polls).toHaveLength(1); expect(g.polls[0]).toMatchObject({ connectionId: 'c1', threadId: 'th1', messageId: 'm1', self: 'Minh@X.vn', after: new Date('2026-12-01T09:00:00Z') })
  r = await view(runId); expect(r.mail.status).toBe('waiting'); expect(r.mail.dueAt!.getTime()).toBe(min(10).getTime())
  g.repliesImpl = async () => [{ from: 'Khách <khach@y.vn>', text: 'Chốt nhé', at: min(1) }, { from: 'khach@y.vn', text: 'thứ hai', at: min(2) }]
  clock = min(10); await due(runId)
  r = await view(runId)
  expect(r.ran).toContain('s_tra00001'); expect(r.ran).not.toContain('s_hethan01')
  expect(r.out).toEqual({ from: 'Khách <khach@y.vn>', text: 'Chốt nhé', at: min(1).toISOString() })
  expect(r.run.tainted).toBe(true)
})

test('quá hạn → het_han', async () => {
  reset()
  const runId = await go(); await due(runId)
  clock = min(30); await due(runId)
  expect((await view(runId)).mail.status).toBe('waiting')
  clock = min(61); await due(runId)
  const r = await view(runId)
  expect(r.ran).toContain('s_hethan01'); expect(r.ran).not.toContain('s_tra00001')
  expect(r.out).toEqual({ from: null, text: null, at: null })
})

test('lỗi mạng khi hỏi → hẹn lại; lần hỏi cuối (đã hết hạn) mà vẫn lỗi → lỗi bước, không báo het_han', async () => {
  reset()
  const runId = await go(); await due(runId)
  g.repliesImpl = async () => { throw new ConnectorError('NETWORK') }
  clock = min(5); await due(runId)
  let r = await view(runId)
  expect(r.mail.status).toBe('waiting'); expect(r.mail.dueAt!.getTime()).toBe(min(10).getTime()); expect(r.state).toMatchObject({ phase: 'wait', threadId: 'th1' })
  clock = min(120); await due(runId)
  r = await view(runId); expect(r.ran).not.toContain('s_hethan01'); expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' })
})

test('NEEDS_REAUTH khi hỏi → lỗi GOOGLE_NOT_CONNECTED', async () => {
  reset()
  const runId = await go(); await due(runId)
  g.repliesImpl = async () => { throw new ConnectorError('NEEDS_REAUTH') }
  clock = min(5); await due(runId)
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
})

test('gửi: NEEDS_REAUTH → GOOGLE_NOT_CONNECTED; GmailRejected → OTHER_ERROR; MCP_ERROR/lỗi mạng/lỗi lạ (không rõ đã gửi chưa) → INTERRUPTED', async () => {
  for (const [err, code] of [[new ConnectorError('NEEDS_REAUTH'), 'GOOGLE_NOT_CONNECTED'], [new GmailRejected('Gmail từ chối'), 'OTHER_ERROR'], [new ConnectorError('MCP_ERROR', 'giao thức'), 'INTERRUPTED'], [new ConnectorError('NETWORK'), 'INTERRUPTED'], [new Error('hỏng'), 'INTERRUPTED']] as const) {
    reset(); g.sendImpl = async () => { throw err }
    const runId = await go(); await due(runId)
    const r = await view(runId)
    expect(r.mail, code).toMatchObject({ status: 'failed', errorCode: code })
    expect(g.sends).toHaveLength(1)
  }
})

test('gửi quá hạn gọi (kết quả không rõ) → lần đánh thức kế báo INTERRUPTED, không gửi lại', async () => {
  reset(); g.sendImpl = () => new Promise(() => {})
  const runId = await go(); await due(runId)
  let r = await view(runId)
  expect(r.mail.status).toBe('waiting'); expect(r.state).toMatchObject({ phase: 'send', sending: true }); expect(r.state!.threadId).toBeUndefined()
  // engine mới (khởi động lại giữa chừng) thấy sending mà chưa có threadId
  const fresh = new WorkflowEngine({ db, master, svc, now: () => clock })
  clock = min(6); await fresh.wake((await waiting(runId))!.id, { kind: 'due' })
  r = await view(runId)
  expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' }); expect(r.mail.error).toMatch(/chạy lại sẽ gửi lại/); expect(g.sends).toHaveLength(1)
})

test('Chạy lại sau lỗi khi chờ: đã có threadId thì không gửi lại, vào pha chờ với hạn mới, giữ mốc gửi và mã thư', async () => {
  reset()
  const runId = await go(); await due(runId)
  const before = await view(runId)
  g.repliesImpl = async () => { throw new ConnectorError('NEEDS_REAUTH') }
  clock = min(5); await due(runId)
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
  g.repliesImpl = async () => []
  clock = min(20); await engine.retry(runId, { useCurrentConfig: false })
  const r = await view(runId)
  expect(g.sends).toHaveLength(1)
  expect(r.mail).toMatchObject({ status: 'waiting', attempt: 2 })
  expect(r.state).toMatchObject({ phase: 'wait', threadId: 'th1', messageId: 'm1', sentAt: before.state!.sentAt })
  expect(new Date(r.state!.deadline as string).getTime()).toBe(min(80).getTime())
  await due(runId)
  expect(g.polls.at(-1)).toMatchObject({ threadId: 'th1', after: new Date(before.state!.sentAt as string) })
})

test('Chạy lại sau INTERRUPTED khi gửi (không rõ đã gửi chưa): người bấm Chạy lại thì gửi lại', async () => {
  reset(); g.sendImpl = () => new Promise(() => {})
  const runId = await go(); await due(runId)
  clock = min(6); await due(runId)
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  g.sendImpl = async () => ({ threadId: 'th2', messageId: 'm2' })
  await engine.retry(runId, { useCurrentConfig: false })
  expect((await view(runId)).state).toMatchObject({ phase: 'send' })
  await due(runId)
  expect(g.sends).toHaveLength(2)
  expect((await view(runId)).state).toMatchObject({ phase: 'wait', threadId: 'th2' })
})

test('Chạy lại nhiều lần: attempt ở giữa lỗi trước handler (chưa nối) không làm mất threadId của lần đã gửi; sends luôn là 1', async () => {
  reset()
  const runId = await go(); await due(runId)
  g.repliesImpl = async () => { throw new ConnectorError('NEEDS_REAUTH') }
  clock = min(5); await due(runId)
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', attempt: 1 })
  g.conn = null; g.usable = false
  await engine.retry(runId, { useCurrentConfig: false })
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', attempt: 2, errorCode: 'GOOGLE_NOT_CONNECTED' })
  g.conn = { connectionId: 'c1', address: 'Minh@X.vn' }; g.usable = true; g.repliesImpl = async () => []
  await engine.retry(runId, { useCurrentConfig: false })
  const r = await view(runId)
  expect(r.mail).toMatchObject({ status: 'waiting', attempt: 3 }); expect(r.state).toMatchObject({ phase: 'wait', threadId: 'th1', messageId: 'm1' })
  expect(g.sends).toHaveLength(1)
})

test('get_thread treo quá hạn riêng: hàm áp vẫn chạy: chưa hết hạn thì hẹn lại, quá deadline thì OTHER_ERROR', async () => {
  reset(); emailTuning.pollTimeoutMs = 50
  try {
    const runId = await go(); await due(runId)
    g.repliesImpl = () => new Promise(() => {})
    clock = min(5); await due(runId)
    let r = await view(runId)
    expect(r.mail).toMatchObject({ status: 'waiting' }); expect(r.mail.dueAt!.getTime()).toBe(min(10).getTime())
    clock = min(61); await due(runId)
    r = await view(runId)
    expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' }); expect(r.ran).not.toContain('s_hethan01')
  } finally { emailTuning.pollTimeoutMs = 60_000 }
})

const dropMember = () => db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
const addMember = () => db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })

test('người chạy bị gỡ khỏi space giữa run và gửi → GOOGLE_NOT_CONNECTED, không gửi', async () => {
  reset()
  const runId = await go()
  await dropMember()
  try { await due(runId) } finally { await addMember() }
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' }); expect(g.sends).toHaveLength(0)
})

test('người chạy bị gỡ giữa lúc chờ → không hỏi Gmail nữa, GOOGLE_NOT_CONNECTED; kết nối không còn dùng được cũng vậy', async () => {
  reset()
  let runId = await go(); await due(runId)
  await dropMember()
  try { clock = min(5); await due(runId) } finally { await addMember() }
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' }); expect(g.polls).toHaveLength(0)
  reset(); runId = await go(); await due(runId)
  g.usable = false; clock = min(5); await due(runId)
  expect((await view(runId)).mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' }); expect(g.polls).toHaveLength(0)
})

test('mất quyền trong lúc đang hỏi: nội dung thư không được lưu, run không bị nhiễm', async () => {
  reset()
  const runId = await go(); await due(runId)
  g.repliesImpl = async () => { await dropMember(); return [{ from: 'k@y.vn', text: 'bí mật', at: min(1) }] }
  try { clock = min(5); await due(runId) } finally { await addMember() }
  const r = await view(runId)
  expect(r.mail).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' }); expect(r.run.tainted).toBe(false); expect(r.out ?? null).toBeNull()
})

test('chạy thử: bỏ qua chờ → het_han, không gửi thư', async () => {
  reset()
  const runId = await go('test')
  await engine.skipWait(runId)
  const r = await view(runId)
  expect(r.ran).toContain('s_hethan01'); expect(g.sends).toHaveLength(0)
})

test('pickReplies: bỏ thư từ chính mình (không phân biệt hoa thường, dạng "Tên <a@b>"), bỏ thư cũ, chịu đồng hồ lệch', () => {
  const after = new Date('2026-12-01T09:00:00Z')
  const m = (from: string, at: string, text = 't') => ({ id: from + at, from, text, at: new Date(at) })
  const got = pickReplies([
    m('Minh <MINH@x.vn>', '2026-12-01T09:00:00Z'), m('minh@X.VN', '2026-12-01T09:20:00Z'),
    m('Cũ <khach@y.vn>', '2026-11-30T09:00:00Z'), m('Khách <Khach@y.vn>', '2026-12-01T08:57:00Z', 'lệch giờ'), m('Khách <khach@y.vn>', '2026-12-01T09:10:00Z', 'ok'),
  ], { after, self: 'Minh@X.vn' })
  expect(got.map((x) => x.text)).toEqual(['lệch giờ', 'ok'])
  expect(got[0]).toEqual({ from: 'Khách <Khach@y.vn>', text: 'lệch giờ', at: new Date('2026-12-01T08:57:00Z') })
})

test('pickReplies: loại chính thư đã gửi (messageId), thư không có from, thư báo lỗi tự động; sắp theo ngày', () => {
  const m = (id: string, from: string, at: string) => ({ id, from, text: id, at: new Date(at) })
  const got = pickReplies([
    m('sent', 'khac@x.vn', '2026-12-01T09:00:00Z'), m('b', 'K <k@y.vn>', '2026-12-01T09:30:00Z'), m('nofrom', '  ', '2026-12-01T09:31:00Z'),
    m('bounce', 'Mail Delivery <MAILER-DAEMON@googlemail.com>', '2026-12-01T09:05:00Z'), m('pm', 'postmaster@y.vn', '2026-12-01T09:06:00Z'), m('a', 'k@y.vn', '2026-12-01T09:10:00Z'),
  ], { after: new Date('2026-12-01T09:00:00Z'), self: 'minh@x.vn', messageId: 'sent' })
  expect(got.map((x) => x.text)).toEqual(['a', 'b'])
})

test('cắt theo byte: không cắt đôi ký tự; parseGmailThread giới hạn text 32 KB và from 320 byte', () => {
  expect(cutBytes('ababab', 4)).toBe('abab'); expect(cutBytes('ếế', 4)).toBe('ế') // mỗi ế 3 byte
  const big = parseGmailThread({ content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'x', sender: 'ế'.repeat(500), plaintextBody: 'ế'.repeat(20_000), date: '2026-12-01T09:00:00Z' }] }) }] })
  expect(Buffer.byteLength(big[0]!.text)).toBeLessThanOrEqual(32 * 1024); expect(Buffer.byteLength(big[0]!.from)).toBeLessThanOrEqual(320)
})

test('parseGmailSend / parseGmailThread đọc hai dạng mẫu và từ chối kết quả lạ', () => {
  const mcp = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })
  expect(parseGmailSend(mcp({ id: 'm1', threadId: 'th1' }))).toEqual({ threadId: 'th1', messageId: 'm1' })
  expect(parseGmailSend(mcp({ message_id: 'm2', thread_id: 'th2' }))).toEqual({ threadId: 'th2', messageId: 'm2' })
  expect(() => parseGmailSend(mcp({ ok: true }))).toThrow()
  expect(() => parseGmailSend({ content: [{ type: 'text', text: 'không phải json' }] })).toThrow()
  // dạng 1: trường phẳng
  const a = parseGmailThread(mcp({ messages: [
    { id: 'a', from: 'Khách <k@y.vn>', date: '2026-12-01T09:05:00Z', snippet: 'Chốt nhé' },
    { id: 'b', from: { name: 'Minh', email: 'm@x.vn' }, internalDate: String(Date.parse('2026-12-01T09:06:00Z')), body: 'Cảm ơn' },
  ] }))
  expect(a).toEqual([
    { id: 'a', from: 'Khách <k@y.vn>', text: 'Chốt nhé', at: new Date('2026-12-01T09:05:00Z') },
    { id: 'b', from: 'Minh <m@x.vn>', text: 'Cảm ơn', at: new Date('2026-12-01T09:06:00Z') },
  ])
  // dạng Google: sender, plaintextBody
  expect(parseGmailThread(mcp({ messages: [{ id: 'g', sender: 'Khách <k@y.vn>', date: '2026-12-01T09:05:00Z', plaintextBody: 'Đầy đủ', snippet: 'tóm' }] })))
    .toEqual([{ id: 'g', from: 'Khách <k@y.vn>', text: 'Đầy đủ', at: new Date('2026-12-01T09:05:00Z') }])
  // dạng 2: payload.headers (API Gmail), thân base64url
  const body = Buffer.from('Xin chào, đồng ý', 'utf8').toString('base64url')
  const b = parseGmailThread(mcp({ thread: { id: 'th', messages: [
    { id: 'c', snippet: 'tóm tắt', payload: { headers: [{ name: 'From', value: 'K <k@y.vn>' }, { name: 'Date', value: 'Tue, 01 Dec 2026 09:07:00 +0000' }], mimeType: 'text/plain', body: { data: body } } },
    { id: 'd', snippet: 'chỉ snippet', payload: { headers: [{ name: 'from', value: 'k@y.vn' }, { name: 'date', value: 'Tue, 01 Dec 2026 09:08:00 +0000' }], parts: [{ mimeType: 'text/html', body: { data: body } }] } },
  ] } }))
  expect(b[0]).toEqual({ id: 'c', from: 'K <k@y.vn>', text: 'Xin chào, đồng ý', at: new Date('2026-12-01T09:07:00Z') })
  expect(b[1]).toMatchObject({ id: 'd', from: 'k@y.vn', text: 'chỉ snippet' })
  expect(() => parseGmailThread({ content: [{ type: 'text', text: '{"x":1}' }] })).toThrow()
})

test('connectionOf: chỉ kết nối Gmail cá nhân, ok, chưa disabled, không shared, nguồn chưa lưu trữ, đúng người đúng công ty', async () => {
  const real = createWorkflowGmail({ db, master, net: {} as never })
  const mk = async (id: string, userId: string, o: { kind?: string; status?: 'ok' | 'needs_reauth'; shared?: boolean; disabled?: boolean; archived?: boolean; label?: string } = {}) => {
    await db.insert(schema.connector).values({ id: `cr-${id}`, orgId: 'o1', kind: (o.kind ?? 'google_gmail') as never, label: 'Gmail', createdBy: 'u1', archivedAt: o.archived ? new Date() : null })
    await db.insert(schema.connection).values({ id: `cn-${id}`, orgId: 'o1', connectorId: `cr-${id}`, userId, accountLabel: o.label ?? `${id}@gmail.com`, status: o.status ?? 'ok', shared: o.shared ?? false, disabledAt: o.disabled ? new Date() : null })
  }
  expect(await real.connectionOf(db, { orgId: 'o1', userId: 'u1' })).toBeNull()
  await mk('cal', 'u1', { kind: 'google_calendar' }); await mk('re', 'u1', { status: 'needs_reauth' }); await mk('sh', 'u1', { shared: true })
  await mk('dis', 'u1', { disabled: true }); await mk('arc', 'u1', { archived: true }); await mk('other', 'u3')
  expect(await real.connectionOf(db, { orgId: 'o1', userId: 'u1' })).toBeNull()
  expect(await real.connectionOf(db, { orgId: 'o2', userId: 'u3' })).toBeNull()
  await mk('good', 'u1')
  expect(await real.connectionOf(db, { orgId: 'o1', userId: 'u1' })).toEqual({ connectionId: 'cn-good', address: 'good@gmail.com' })
  expect(await db.transaction((tx) => real.connectionOf(tx, { orgId: 'o1', userId: 'u3' }))).toEqual({ connectionId: 'cn-other', address: 'other@gmail.com' })
})

test('send/replies theo schema: mặc định dạng Google (to mảng, threadId); toolsCache chọn dạng khác (to chuỗi, thread_id)', async () => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = []
  const reply = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })
  const client = { callTool: async (c: { name: string; arguments: Record<string, unknown> }) => { calls.push(c); return c.name === 'send_message' ? reply({ id: 'm1', threadId: 'th1' }) : reply({ messages: [
    { id: 'm1', sender: 'Minh <minh@x.vn>', date: '2026-12-01T09:00:00Z', plaintextBody: 'gốc' }, { id: 'm2', sender: 'Khách <k@y.vn>', date: '2026-12-01T09:05:00Z', plaintextBody: 'ok nhé' }] }) } }
  const gm = createWorkflowGmail({ db, master, net: {} as never, use: (async (_d: unknown, _m: unknown, _n: unknown, _id: string, fn: (c: unknown) => unknown) => fn(client)) as never })
  const mkConn = async (id: string, tools: Array<{ name: string; inputSchema: unknown }> | null) => {
    await db.insert(schema.connector).values({ id: `sr-${id}`, orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
    await db.insert(schema.connection).values({ id: `sc-${id}`, orgId: 'o1', connectorId: `sr-${id}`, userId: 'u1', accountLabel: 'minh@x.vn', toolsCache: tools ? { tools: tools.map((x) => ({ ...x, kind: 'write' as const })), fetchedAt: new Date().toISOString() } : null })
    return `sc-${id}`
  }
  const def = await mkConn('def', null)
  expect(await gm.send({ connectionId: def, to: 'a@y.vn, b@y.vn', subject: 'S', body: 'B' })).toEqual({ threadId: 'th1', messageId: 'm1' })
  expect(calls[0]).toEqual({ name: 'send_message', arguments: { to: ['a@y.vn', 'b@y.vn'], subject: 'S', body: 'B' } })
  const r = await gm.replies({ connectionId: def, threadId: 'th1', messageId: 'm1', after: new Date('2026-12-01T09:00:00Z'), self: 'minh@x.vn' })
  expect(calls[1]).toEqual({ name: 'get_thread', arguments: { threadId: 'th1' } })
  expect(r).toEqual([{ from: 'Khách <k@y.vn>', text: 'ok nhé', at: new Date('2026-12-01T09:05:00Z') }])
  const alt = await mkConn('alt', [{ name: 'send_message', inputSchema: { properties: { to: { type: 'string' } } } }, { name: 'get_thread', inputSchema: { properties: { thread_id: { type: 'string' } } } }])
  await gm.send({ connectionId: alt, to: 'a@y.vn', subject: 'S', body: 'B' }); await gm.replies({ connectionId: alt, threadId: 'th1', messageId: 'm1', after: new Date(), self: 'minh@x.vn' })
  expect(calls[2]!.arguments.to).toBe('a@y.vn'); expect(calls[3]!.arguments).toEqual({ thread_id: 'th1' })
  const gaj = await mkConn('goog', [{ name: 'send_message', inputSchema: { properties: { to: { type: 'array' } } } }, { name: 'get_thread', inputSchema: { properties: { threadId: { type: 'string' } } } }])
  await gm.send({ connectionId: gaj, to: 'a@y.vn', subject: 'S', body: 'B' }); await gm.replies({ connectionId: gaj, threadId: 'th1', messageId: 'm1', after: new Date(), self: 'minh@x.vn' })
  expect(calls[4]!.arguments.to).toEqual(['a@y.vn']); expect(calls[5]!.arguments).toEqual({ threadId: 'th1' })
  // isError của máy chủ → GmailRejected
  client.callTool = async () => ({ isError: true, content: [{ type: 'text', text: 'Invalid recipient' }] })
  await expect(gm.send({ connectionId: def, to: 'x', subject: 'S', body: 'B' })).rejects.toBeInstanceOf(GmailRejected)
  // self không phải email: lấy từ thư đã gửi; không có thì SELF_UNKNOWN
  client.callTool = async () => reply({ messages: [{ id: 'm1', sender: 'Minh <minh@x.vn>', date: '2026-12-01T09:00:00Z', plaintextBody: 'gốc' }, { id: 'm3', sender: 'minh@x.vn', date: '2026-12-01T09:06:00Z', plaintextBody: 'tôi tự viết thêm' }, { id: 'm2', sender: 'k@y.vn', date: '2026-12-01T09:05:00Z', plaintextBody: 'ok' }] })
  const p = { connectionId: def, threadId: 'th1', after: new Date('2026-12-01T09:00:00Z'), self: 'Gmail' }
  expect((await gm.replies({ ...p, messageId: 'm1' })).map((x) => x.text)).toEqual(['ok'])
  await expect(gm.replies({ ...p, messageId: 'zzz' })).rejects.toMatchObject({ code: 'SELF_UNKNOWN' })
})

// ---------- NC25b Task 8: thư do workflow gửi, tìm và đọc thư cho Email tới ----------
const sentRows = (runId: string) => db.select().from(schema.workflowMailSent).where(eq(schema.workflowMailSent.runId, runId))

test('NC25b: Gửi email và chờ trả lời ghi thư đã gửi (mã thư, luồng, hộp thư) để Email tới bỏ luồng đó', async () => {
  reset()
  // Mã thư riêng: các test trước cũng gửi m1 từ c1, mà ghi lại cùng mã thư thì giữ bản đầu.
  g.sendImpl = async () => ({ threadId: 'th-ghi', messageId: 'm-ghi' })
  const runId = await go(); await due(runId)
  expect(await sentRows(runId)).toEqual([expect.objectContaining({ orgId: 'o1', spaceId: 's1', connectionId: 'c1', messageId: 'm-ghi', threadId: 'th-ghi', runId, kind: 'wait' })])
})

test('NC25b: Gửi tin email qua Gmail của người chạy ghi thư đã gửi; gửi qua email hệ thống thì ghi Message-ID do Aris đặt', async () => {
  reset()
  const SEND = 's_send0001'
  const gr = { steps: [S('s_trig0001', 'trigger.manual', 'Kích hoạt', { fields: [] }), S(SEND, 'send.message', 'Gửi', { to: 'email', address: 'khach@y.vn', subject: 'Chào', text: 'Nội dung' })], edges: [edge('s_trig0001', 'next', SEND)] } as Graph
  const mkRun = async () => {
    const id = `ws${++n}`
    await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Gửi', draft: gr, createdBy: 'u1', status: 'on', runAs: 'u2' })
    await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: gr, publishedBy: 'u1' })
    await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
    return (await engine.start({ workflowId: id, mode: 'real', trigger: 'manual', input: {}, tainted: false, runAs: 'u2' })).runId
  }
  g.sendImpl = async () => ({ threadId: 'th9', messageId: 'm9' })
  const r1 = await mkRun()
  expect((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r1)))[0]!.status).toBe('succeeded')
  expect(await sentRows(r1)).toEqual([expect.objectContaining({ connectionId: 'c1', messageId: 'm9', threadId: 'th9', kind: 'send' })])
  const mails: unknown[] = []
  ;(svc as unknown as { mailer: unknown }).mailer = { send: async (m: object, o?: object) => { mails.push({ ...m, ...o }) } }
  g.conn = null
  const r2 = await mkRun()
  expect(mails).toHaveLength(1)
  const mid = (mails[0] as { messageId?: string }).messageId
  expect(mid).toMatch(/^<wf-[0-9a-f-]+@aris\.workflow>$/)
  expect(await sentRows(r2)).toEqual([expect.objectContaining({ connectionId: 'mailer', messageId: mid, threadId: mid, kind: 'send' })])
  // Đường thật: mailer của runtime (createWorkflowMailer, nodemailer) với SMTP giả; Message-ID ghi lại chính là header của thư đã gửi.
  const smtp = await captureSmtp()
  try {
    ;(svc as unknown as { mailer: unknown }).mailer = createWorkflowMailer({ smtpUrl: smtp.url, from: 'aris@aris.test' })
    const r3 = await mkRun()
    expect((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r3)))[0]!.status).toBe('succeeded')
    const [row] = await sentRows(r3)
    expect(row!.messageId).toMatch(/^<wf-[0-9a-f-]+@aris\.workflow>$/)
    expect(smtp.got).toHaveLength(1)
    expect(smtp.got[0]!.match(/^Message-ID: *(.+)$/mi)?.[1]?.trim()).toBe(row!.messageId)
  } finally { await smtp.close() }
})

const mcpText = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] })

test('NC25b parseGmailSearch: mảng, {messages}, {threads} có messages, rỗng; dạng lạ thì ném', () => {
  const d = '2026-12-01T09:05:00Z'
  // Có cả hai: lấy giờ máy chủ nhận, không tin header Date của người gửi.
  expect(parseGmailSearch(mcpText({ messages: [{ id: 'a', threadId: 'ta', internalDate: String(Date.parse(d)), date: '2020-01-01T00:00:00Z' }] }))[0]!.at).toEqual(new Date(d))
  expect(parseGmailSearch(mcpText({ messages: [{ id: 'a', threadId: 'ta', internalDate: String(Date.parse(d)) }, { message_id: 'b', thread_id: 'tb', date: d }] })))
    .toEqual([{ id: 'a', threadId: 'ta', at: new Date(d) }, { id: 'b', threadId: 'tb', at: new Date(d) }])
  expect(parseGmailSearch(mcpText({ threads: [{ id: 't1', messages: [{ id: 'm1', date: d }, { id: 'm2', date: d }] }, { id: 't2', threadId: 't2' }] })))
    .toEqual([{ id: 'm1', threadId: 't1', at: new Date(d) }, { id: 'm2', threadId: 't1', at: new Date(d) }, { id: 't2', threadId: 't2', at: new Date(NaN) }])
  expect(parseGmailSearch(mcpText([{ id: 'x' }, { id: 'x' }]))).toHaveLength(1)
  expect(parseGmailSearch(mcpText({ resultSizeEstimate: 0 }))).toEqual([])
  expect(parseGmailSearch(mcpText({}))).toEqual([])
  expect(() => parseGmailSearch(mcpText({ ok: true }))).toThrow()
  expect(() => parseGmailSearch({ content: [{ type: 'text', text: 'không phải json' }] })).toThrow()
})

test('NC25b parseGmailMessage: dạng phẳng và dạng API; tiêu đề, tệp đính kèm, thư tự động theo người gửi và header; chữ cắt 32 KB đúng UTF-8', () => {
  const flat = parseGmailMessage(mcpText({ message: { id: 'm1', sender: 'Khách <k@y.vn>', subject: 'Hoá đơn', plaintextBody: 'Nội dung', date: '2026-12-01T09:05:00Z', attachments: [{ filename: 'hd.pdf' }, { name: 'anh.png' }, 'ghi-chu.txt'] } }))
  expect(flat).toEqual({ from: 'Khách <k@y.vn>', subject: 'Hoá đơn', text: 'Nội dung', at: new Date('2026-12-01T09:05:00Z'), attachments: ['hd.pdf', 'anh.png', 'ghi-chu.txt'], auto: false })
  const body = Buffer.from('Xin chào', 'utf8').toString('base64url')
  const api = parseGmailMessage(mcpText({ id: 'm2', payload: { headers: [{ name: 'From', value: 'K <k@y.vn>' }, { name: 'Subject', value: 'Đơn hàng' }, { name: 'Date', value: 'Tue, 01 Dec 2026 09:07:00 +0000' }, { name: 'Auto-Submitted', value: 'auto-replied' }],
    parts: [{ mimeType: 'text/plain', body: { data: body } }, { mimeType: 'application/pdf', filename: 'don.pdf', body: { attachmentId: 'x' } }] } }))
  expect(api).toEqual({ from: 'K <k@y.vn>', subject: 'Đơn hàng', text: 'Xin chào', at: new Date('2026-12-01T09:07:00Z'), attachments: ['don.pdf'], auto: true })
  const m = (extra: Record<string, unknown>) => parseGmailMessage(mcpText({ id: 'x', from: 'a@b.vn', subject: 's', text: 't', ...extra }))
  expect(m({ headers: { 'Auto-Submitted': 'no' } }).auto).toBe(false)
  expect(m({ headers: { 'X-Autoreply': 'yes' } }).auto).toBe(true)
  expect(m({ headers: [{ name: 'Precedence', value: 'bulk' }] }).auto).toBe(true)
  expect(m({ headers: { 'X-Auto-Response-Suppress': 'All' } }).auto).toBe(true)
  expect(m({ headers: [{ name: 'Content-Type', value: 'multipart/report; report-type=delivery-status' }] }).auto).toBe(true)
  expect(m({ from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' }).auto).toBe(true)
  const big = m({ text: 'ế'.repeat(20_000) }).text
  expect(Buffer.byteLength(big)).toBeLessThanOrEqual(32 * 1024); expect(big).toBe('ế'.repeat(Math.floor(32 * 1024 / 3)))
  expect(() => parseGmailMessage(mcpText({ ok: true }))).toThrow()
  // Nhãn (labelIds hay labels, chuỗi hay {name}), Message-ID, In-Reply-To và References.
  const h = m({ labelIds: ['INBOX', 'Label_7'], labels: [{ name: 'Kế toán' }], headers: [{ name: 'Message-ID', value: ' <k1@y.vn> ' }, { name: 'In-Reply-To', value: '<wf-1@aris.workflow>' }, { name: 'References', value: '<a@x> <wf-1@aris.workflow>' }] })
  expect(h.labels).toEqual(['INBOX', 'Label_7', 'Kế toán'])
  expect(h.rfcId).toBe('<k1@y.vn>')
  expect(h.refs).toEqual(['<wf-1@aris.workflow>', '<a@x>'])
  expect(m({}).labels).toBeUndefined() // máy chủ không trả nhãn
})

test('NC25b search/message: chọn công cụ theo toolsCache (thứ tự ưu tiên), tên tham số theo schema; chưa có bản lưu thì hỏi tools/list; không có công cụ → NO_TOOL', async () => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = []
  let listed = 0
  const d0 = Date.parse('2026-12-01T09:00:00Z')
  const client = {
    listTools: async () => { listed++; return { tools: [{ name: 'search_threads', inputSchema: { properties: { query: {} } } }, { name: 'get_message', inputSchema: { properties: { messageId: {} } } }] } },
    callTool: async (c: { name: string; arguments: Record<string, unknown> }) => {
      calls.push(c)
      if (c.name.startsWith('search') || c.name.startsWith('list')) return mcpText({ messages: [{ id: 'cu', threadId: 'tc', internalDate: String(d0 - 60_000) }, { id: 'moi', threadId: 'tm', internalDate: String(d0 + 60_000) }, { id: 'khong-ngay', threadId: 'tk' }] })
      if (c.arguments.message_id === 'mat' || c.arguments.messageId === 'mat') return { isError: true, structuredContent: { status: 404 }, content: [{ type: 'text', text: 'Not found' }] }
      return mcpText({ id: 'moi', from: 'k@y.vn', subject: 'S', text: 'T', date: '2026-12-01T09:01:00Z' })
    },
  }
  const gm = createWorkflowGmail({ db, master, net: {} as never, use: (async (_d: unknown, _m: unknown, _n: unknown, _id: string, fn: (c: unknown) => unknown) => fn(client)) as never })
  const mkConn = async (id: string, tools: Array<{ name: string; inputSchema: unknown }> | null) => {
    await db.insert(schema.connector).values({ id: `mr-${id}`, orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
    await db.insert(schema.connection).values({ id: `mc-${id}`, orgId: 'o1', connectorId: `mr-${id}`, userId: 'u1', accountLabel: 'minh@x.vn', toolsCache: tools ? { tools: tools.map((x) => ({ ...x, kind: 'read' as const })), fetchedAt: new Date().toISOString() } : null })
    return `mc-${id}`
  }
  const after = new Date(d0)
  // Ưu tiên tìm theo thư (list_messages) hơn theo luồng (search_threads); tham số q và max_results theo schema.
  const a = await mkConn('a', [{ name: 'search_threads', inputSchema: { properties: { query: {} } } }, { name: 'list_messages', inputSchema: { properties: { q: {}, max_results: {} } } }, { name: 'read_message', inputSchema: { properties: { message_id: {} } } }])
  const found = await gm.search({ connectionId: a, query: 'from:"k" after:1', after, limit: 100 })
  expect(calls.at(-1)).toEqual({ name: 'list_messages', arguments: { q: 'from:"k" after:1', max_results: 100 } })
  expect(found.map((f) => f.id)).toEqual(['moi', 'khong-ngay']) // thư cũ hơn mốc bị lọc, thư không có ngày giữ lại
  expect(await gm.message({ connectionId: a, id: 'moi' })).toMatchObject({ from: 'k@y.vn', subject: 'S', text: 'T', auto: false })
  expect(calls.at(-1)).toEqual({ name: 'read_message', arguments: { message_id: 'moi' } })
  expect(await gm.message({ connectionId: a, id: 'mat' })).toBeNull() // máy chủ báo không có thư (404)
  // Chưa có bản lưu: hỏi tools/list, dùng dạng mặc định (query, không có tham số số kết quả).
  const b = await mkConn('b', null)
  await gm.search({ connectionId: b, query: 'q', after, limit: 100 })
  expect(listed).toBe(1); expect(calls.at(-1)).toEqual({ name: 'search_threads', arguments: { query: 'q' } })
  await gm.message({ connectionId: b, id: 'moi' }); expect(calls.at(-1)).toEqual({ name: 'get_message', arguments: { messageId: 'moi' } })
  // Bản lưu cũ thiếu công cụ: hỏi lại tools/list một lần rồi mới kết luận.
  const c = await mkConn('c', [{ name: 'send_message', inputSchema: {} }])
  listed = 0
  await gm.search({ connectionId: c, query: 'q', after, limit: 1 })
  expect(listed).toBe(1); expect(calls.at(-1)!.name).toBe('search_threads')
  // Hỏi lại vẫn không có công cụ tìm/đọc thư: NO_TOOL.
  const bare = { listTools: async () => { listed++; return { tools: [{ name: 'send_message', inputSchema: {} }] } }, callTool: client.callTool }
  const gm2 = createWorkflowGmail({ db, master, net: {} as never, use: (async (_d: unknown, _m: unknown, _n: unknown, _id: string, fn: (c: unknown) => unknown) => fn(bare)) as never })
  const d = await mkConn('d', [{ name: 'send_message', inputSchema: {} }])
  listed = 0
  await expect(gm2.search({ connectionId: d, query: 'q', after, limit: 1 })).rejects.toMatchObject({ code: 'NO_TOOL' })
  await expect(gm2.message({ connectionId: d, id: 'x' })).rejects.toMatchObject({ code: 'NO_TOOL' })
  expect(listed).toBe(2)
})
