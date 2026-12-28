// NC19 Task 14: bước "Gửi tin" (member, channel, reply, email).
import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { channelSpaceKey, createDb, newWrappedSpaceKey, notifyIn, openChannelText, runMigrations, schema, sealChannelCredential, stepRunsOf, readStepState, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import { ConnectorError } from '../src/connectors/client.ts'
import { GmailRejected } from '../src/workflows/gmail.ts'
import { createServer, type Server } from 'node:net'
import { MailerRejected } from '../src/workflows/steps/send.ts'
import { createWorkflowMailer } from '../src/workflows/mailer.ts'
import type { StepServices, WorkflowGmail } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const g = {
  conn: null as { connectionId: string; address: string } | null,
  gmailSend: async (): Promise<{ threadId: string; messageId: string }> => ({ threadId: 'th', messageId: 'm' }),
  mailerSend: async (): Promise<void> => {},
  gmailSends: [] as Array<Record<string, unknown>>, mails: [] as Array<Record<string, unknown>>, connectionOfCalls: [] as string[],
}
const gmail: WorkflowGmail = {
  connectionOf: async (_d, p) => { g.connectionOfCalls.push(p.userId); return g.conn },
  connectionUsable: async () => true,
  send: async (p) => { g.gmailSends.push(p); return g.gmailSend() },
  replies: async () => [],
  search: async () => [], message: async () => null,
}
const mailer = { send: async (m: Record<string, unknown>) => { g.mails.push(m); return g.mailerSend() } }
const origMailerSend = mailer.send
const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32), gmail, mailer } as unknown as StepServices
let engine: WorkflowEngine

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
const edge = (from: string, port: string, to: string) => ({ from, port, to })
const TRIG = 's_trig0001', SEND = 's_send0001'
const manualGraph = (cfg: unknown) => ({ steps: [S(TRIG, 'trigger.manual', 'Kích hoạt', { fields: [] }), S(SEND, 'send.message', 'Gửi', cfg)], edges: [edge(TRIG, 'next', SEND)] }) as Graph
const channelGraph = (cfg: unknown) => ({
  steps: [S(TRIG, 'trigger.channel', 'Tin kênh', { channelId: 'c1', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true }), S(SEND, 'send.message', 'Gửi', cfg)],
  edges: [edge(TRIG, 'next', SEND)],
}) as Graph

let n = 0
async function go(cfg: unknown, o: { runAs?: string | null; channelTrigger?: boolean; input?: unknown; mode?: 'real' | 'test'; trigger?: 'manual' | 'channel' | 'webhook' } = {}) {
  const id = `w${++n}-${randomUUID().slice(0, 6)}`
  const gr = o.channelTrigger ? channelGraph(cfg) : manualGraph(cfg)
  const runAs = o.runAs === undefined ? 'u1' : o.runAs
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: 'Gửi tin', draft: gr, createdBy: 'u1', status: 'on', runAs })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: gr, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  g.gmailSends.length = 0; g.mails.length = 0; g.connectionOfCalls.length = 0
  const r = await engine.start({ workflowId: id, mode: o.mode ?? 'real', trigger: o.trigger ?? (o.channelTrigger ? 'channel' : 'manual'), input: o.input ?? {}, tainted: false, runAs: runAs as string })
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.id, r.runId))
  const steps = await db.select().from(schema.workflowStepRun).where(eq(schema.workflowStepRun.runId, r.runId)).orderBy(asc(schema.workflowStepRun.seq))
  const sr = steps.find((s) => s.stepId === SEND)!
  const out = await db.transaction(async (tx) => (await stepRunsOf(tx, master, run!)).find((x) => x.stepId === SEND)?.outputData)
  return { run: run!, sr, out, stepRunId: sr.id }
}
const outbox = () => db.select().from(schema.channelOutbox)
const msgsOf = (threadId: string) => db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, threadId))
const reset = () => { g.conn = null; g.gmailSend = async () => ({ threadId: 'th', messageId: 'm' }); g.mailerSend = async () => {} }
const ch = (id: string, spaceId: string, status = 'connected') => ({ id, orgId: 'o1', spaceId, ownerId: 'u1', kind: 'telegram', name: id, autoReplyStrangers: true, status, credential: sealChannelCredential(master, id, { kind: 'telegram', token: id, webhookSecret: id }) })

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'lan@x.vn' }, { id: 'u2', name: 'Minh', email: 'minh@x.vn' }, { id: 'u3', name: 'Hoa', email: 'hoa@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 's2', ownerId: 'u1' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }, { spaceId: 's2', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.channel).values([ch('c1', 's1'), ch('c2', 's1'), ch('cx', 's2'), ch('cd', 's1', 'disconnected'), { ...ch('ca', 's1'), approveBeforeSend: true }, { ...ch('cm', 's1'), approveBeforeSend: true, audience: 'member' }])
  await db.insert(schema.channelContact).values({ id: 'kb', orgId: 'o1', channelId: 'c1', externalId: '8', displayName: 'Khách chặn', state: 'blocked' })
  await db.insert(schema.channelThread).values([
    { id: 't1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '1' }, { id: 't2', orgId: 'o1', channelId: 'c2', kind: 'direct', externalId: '2' },
    { id: 'tx', orgId: 'o1', channelId: 'cx', kind: 'direct', externalId: '3' }, { id: 'td', orgId: 'o1', channelId: 'cd', kind: 'direct', externalId: '4' },
    { id: 'tm', orgId: 'o1', channelId: 'cm', kind: 'direct', externalId: '11' },
    { id: 'ta', orgId: 'o1', channelId: 'ca', kind: 'direct', externalId: '5' },
    { id: 'tp', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: '-7', state: 'pending_group' },
    { id: 'tb', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '8', contactId: 'kb' },
    { id: 'th', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '9', state: 'human' },
    { id: 'tn', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '10', state: 'needs_human' },
  ])
  engine = new WorkflowEngine({ db, master, svc, callTimeoutMs: 2000 })
})
afterAll(async () => { fake?.close(); vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('member: thông báo workflow.message tới 2 thành viên, bỏ người ngoài space, body cắt 500, dedupeKey theo bước', async () => {
  reset()
  const long = 'x'.repeat(700)
  const r = await go({ to: 'member', userIds: ['u1', 'u2', 'u3'], text: long })
  expect(r.sr).toMatchObject({ status: 'succeeded' }); expect(r.out).toEqual({ sent: true })
  const ns = await db.select().from(schema.notification).where(eq(schema.notification.type, 'workflow.message'))
  expect(ns.map((x) => x.userId).sort()).toEqual(['u1', 'u2'])
  expect(ns[0]!.body).toHaveLength(500)
  expect(ns[0]!.dedupeKey).toBe(`workflow-msg:${r.stepRunId}`)
})

test('member: không còn ai trong space → OTHER_ERROR "Không còn người nhận"', async () => {
  reset()
  const r = await go({ to: 'member', userIds: ['u3'], text: 'hi' })
  expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR', error: 'Không còn người nhận' })
})

test('channel: tạo channel_message mã hoá (out/bot) và một dòng channel_outbox', async () => {
  reset()
  const before = (await outbox()).length
  const r = await go({ to: 'channel', channelId: 'c1', threadId: 't1', text: 'Chào chị Hạnh' })
  expect(r.sr.status).toBe('succeeded'); expect(r.out).toEqual({ sent: true })
  const ms = (await msgsOf('t1')).filter((m) => m.direction === 'out')
  expect(ms).toHaveLength(1)
  expect(ms[0]).toMatchObject({ sender: 'bot', channelId: 'c1', orgId: 'o1' })
  expect(ms[0]!.text).not.toContain('Chào')
  expect(openChannelText(await channelSpaceKey(db, master, 's1'), ms[0]!.id, ms[0]!.text!)).toBe('Chào chị Hạnh')
  const ob = await outbox()
  expect(ob).toHaveLength(before + 1)
  expect(ob.filter((o) => o.messageId === ms[0]!.id)).toHaveLength(1)
})

test('channel: kênh space khác, cuộc trò chuyện của kênh khác, kênh ngắt kết nối → CHANNEL_ERROR, không ghi gì', async () => {
  reset()
  const before = (await outbox()).length
  for (const cfg of [{ channelId: 'cx', threadId: 'tx' }, { channelId: 'c1', threadId: 't2' }, { channelId: 'cd', threadId: 'td' }, { channelId: 'zzz', threadId: 't1' }]) {
    const r = await go({ to: 'channel', ...cfg, text: 'hi' })
    expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
    expect(r.sr.error).toMatch(/^Không gửi được vào kênh: /)
  }
  expect(await outbox()).toHaveLength(before)
  expect(await msgsOf('tx')).toHaveLength(0); expect(await msgsOf('td')).toHaveLength(0)
})

test('reply: kích hoạt khác kênh → CHANNEL_ERROR "Chỉ trả lời được khi workflow kích hoạt từ tin kênh"', async () => {
  reset()
  const r = await go({ to: 'reply', text: 'ok' }, { input: { channel: { id: 'c1' }, conversation: { threadId: 't1' } } })
  expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(r.sr.error).toContain('Chỉ trả lời được khi workflow kích hoạt từ tin kênh')
})

test('reply: kích hoạt kênh trả lời đúng cuộc trò chuyện; input trỏ sang kênh/space khác thì CHANNEL_ERROR', async () => {
  reset()
  const t0 = (await msgsOf('t1')).length
  const ok = await go({ to: 'reply', text: 'Dạ em nhận rồi' }, { channelTrigger: true, input: { channel: { id: 'c1', name: 'c1', kind: 'telegram' }, conversation: { threadId: 't1' } } })
  expect(ok.sr.status).toBe('succeeded')
  const ms = await msgsOf('t1')
  expect(ms).toHaveLength(t0 + 1)
  const bad = await go({ to: 'reply', text: 'x' }, { channelTrigger: true, input: { channel: { id: 'cx' }, conversation: { threadId: 'tx' } } })
  expect(bad.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  const bad2 = await go({ to: 'reply', text: 'x' }, { channelTrigger: true, input: { channel: { id: 'c1' }, conversation: { threadId: 't2' } } })
  expect(bad2.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  const none = await go({ to: 'reply', text: 'x' }, { channelTrigger: true, input: {} })
  expect(none.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(await msgsOf('tx')).toHaveLength(0)
})

test('email: có Gmail của người chạy thì gửi bằng Gmail, mailer không dùng', async () => {
  reset(); g.conn = { connectionId: 'c1', address: 'lan@x.vn' }
  const r = await go({ to: 'email', address: 'khach@y.vn', subject: 'Báo giá', text: 'Nội dung' })
  expect(r.sr.status).toBe('succeeded'); expect(r.out).toEqual({ sent: true })
  expect(g.gmailSends).toEqual([{ connectionId: 'c1', to: 'khach@y.vn', subject: 'Báo giá', body: 'Nội dung' }])
  expect(g.mails).toHaveLength(0)
})

test('email: không có Gmail thì dùng mailer hệ thống', async () => {
  reset()
  const r = await go({ to: 'email', address: 'khach@y.vn', subject: 'Báo giá', text: 'Nội dung' })
  expect(r.sr.status).toBe('succeeded')
  expect(g.mails).toEqual([{ to: 'khach@y.vn', subject: 'Báo giá', text: 'Nội dung' }]); expect(g.gmailSends).toHaveLength(0)
})

test('email: người chạy không còn trong space (hoặc null) không dùng Gmail của ai, rơi về mailer', async () => {
  reset(); g.conn = { connectionId: 'cx', address: 'ai@x.vn' }
  const r = await go({ to: 'email', address: 'k@y.vn', subject: 's', text: 't' }, { runAs: 'u3' })
  expect(r.sr.status).toBe('succeeded')
  expect(g.connectionOfCalls).toEqual([]); expect(g.gmailSends).toHaveLength(0); expect(g.mails).toHaveLength(1)
})

test('email: địa chỉ sai dạng → CHANNEL_ERROR, không gửi', async () => {
  reset()
  const r = await go({ to: 'email', address: 'a@b.vn\nBcc: x@y.vn', subject: 's', text: 't' })
  expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(r.sr.error).not.toContain('vào kênh')
  expect(g.mails).toHaveLength(0)
})

test('email: lỗi Gmail → GmailRejected = CHANNEL_ERROR; NEEDS_REAUTH = GOOGLE_NOT_CONNECTED; lỗi không chắc = INTERRUPTED, đúng một lần gửi', async () => {
  reset(); g.conn = { connectionId: 'c1', address: 'lan@x.vn' }
  const cfg = { to: 'email', address: 'k@y.vn', subject: 's', text: 't' }
  g.gmailSend = async () => { throw new GmailRejected('Gmail từ chối: hết hạn mức') }
  const gr = await go(cfg)
  expect(gr.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR', error: 'Gmail từ chối: hết hạn mức' })
  g.gmailSend = async () => { throw new ConnectorError('NEEDS_REAUTH', 'cần nối lại') }
  expect((await go(cfg)).sr).toMatchObject({ status: 'failed', errorCode: 'GOOGLE_NOT_CONNECTED' })
  g.gmailSend = async () => { throw new Error('socket hang up') }
  const r = await go(cfg)
  expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  expect(g.gmailSends).toHaveLength(1)
})

test('email: Gmail 429 theo mã HTTP của ConnectorError (chưa qua chuyển hướng) → thử lại; đã qua chuyển hướng → INTERRUPTED', async () => {
  reset(); g.conn = { connectionId: 'c1', address: 'lan@x.vn' }
  const cfg = { to: 'email', address: 'k@y.vn', subject: 's', text: 't' }
  g.gmailSend = async () => { throw Object.assign(new ConnectorError('MCP_ERROR', 'HTTP 429'), { status: 429 }) }
  expect((await go(cfg)).sr).toMatchObject({ status: 'waiting', waitReason: 'retry' })
  g.gmailSend = async () => { throw Object.assign(new ConnectorError('MCP_ERROR', 'HTTP 429'), { status: 429, passed: true }) }
  expect((await go(cfg)).sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
})

test('email: mailer từ chối rõ (MailerRejected, SMTP 5xx) = CHANNEL_ERROR; lỗi mạng = INTERRUPTED, không gửi lại', async () => {
  reset()
  const cfg = { to: 'email', address: 'k@y.vn', subject: 's', text: 't' }
  g.mailerSend = async () => { throw new MailerRejected('Chưa cấu hình gửi thư') }
  expect((await go(cfg)).sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  g.mailerSend = async () => { throw Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 }) }
  expect((await go(cfg)).sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  g.mailerSend = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }
  const r = await go(cfg)
  expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  expect(g.mails).toHaveLength(1)
})

test('email: state.sending ghi trước khi gọi (tiến trình chết giữa chừng thì bước running thành INTERRUPTED, không gửi lại)', async () => {
  reset()
  let seen: unknown = null
  g.mailerSend = async () => {
    const [sr] = await db.select().from(schema.workflowStepRun).where(and(eq(schema.workflowStepRun.stepId, SEND), eq(schema.workflowStepRun.status, 'running')))
    seen = sr ? await db.transaction((tx) => readStepState(tx, master, sr)) : null
  }
  await go({ to: 'email', address: 'k@y.vn', subject: 's', text: 't' })
  expect(seen).toEqual({ sending: true, via: 'mailer' })
})

test('I2: hội thoại nhóm chưa duyệt (pending_group) và khách bị chặn → CHANNEL_ERROR lời rõ; human/needs_human vẫn gửi được', async () => {
  reset()
  const before = (await outbox()).length
  const p = await go({ to: 'channel', channelId: 'c1', threadId: 'tp', text: 'hi' })
  expect(p.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' }); expect(p.sr.error).toContain('chưa được duyệt')
  const b = await go({ to: 'channel', channelId: 'c1', threadId: 'tb', text: 'hi' })
  expect(b.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' }); expect(b.sr.error).toContain('chặn')
  const rp = await go({ to: 'reply', text: 'hi' }, { channelTrigger: true, input: { channel: { id: 'c1' }, conversation: { threadId: 'tb' } } })
  expect(rp.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(await outbox()).toHaveLength(before)
  for (const th of ['th', 'tn']) expect((await go({ to: 'channel', channelId: 'c1', threadId: th, text: 'hi' })).sr.status).toBe('succeeded')
})

test('R33: kênh approveBeforeSend → tin draft, không vào outbox, output {sent:false, draft:true}; cả channel và reply', async () => {
  reset()
  const before = (await outbox()).length
  const a = await go({ to: 'channel', channelId: 'ca', threadId: 'ta', text: 'Chờ duyệt nhé' })
  expect(a.sr.status).toBe('succeeded'); expect(a.out).toEqual({ sent: false, draft: true })
  const b = await go({ to: 'reply', text: 'Trả lời nháp' }, { channelTrigger: true, input: { channel: { id: 'ca' }, conversation: { threadId: 'ta' } } })
  expect(b.out).toEqual({ sent: false, draft: true })
  const ms = await msgsOf('ta')
  expect(ms).toHaveLength(2); expect(ms.every((m) => m.draft && m.direction === 'out' && m.sender === 'bot')).toBe(true)
  expect(await outbox()).toHaveLength(before)
})

test('M1: lần chạy thật có đồ kích hoạt kênh nhưng trigger không phải channel → CHANNEL_ERROR; chạy thử xét theo đồ', async () => {
  reset()
  const input = { channel: { id: 'c1' }, conversation: { threadId: 't1' } }
  // trigger 'webhook' (không phải channel): chạy tay đã bị chặn từ engine nếu bản xuất bản không có kích hoạt thủ công.
  const real = await go({ to: 'reply', text: 'x' }, { channelTrigger: true, trigger: 'webhook', input })
  expect(real.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  const test1 = await go({ to: 'reply', text: 'x' }, { channelTrigger: true, trigger: 'manual', mode: 'test', input })
  expect(test1.sr.status).toBe('succeeded')
  const test2 = await go({ to: 'reply', text: 'x' }, { channelTrigger: false, mode: 'test', input })
  expect(test2.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
})

test('C1: người chạy phải nối hoặc trực kênh lúc chạy (kể cả chạy thử và trả lời): thành viên thường bị CHANNEL_ERROR, không ghi gì; thêm vào channel_member thì được', async () => {
  reset()
  const before = (await msgsOf('t1')).length
  const cfg = { to: 'channel', channelId: 'c1', threadId: 't1', text: 'trộm kênh' }
  for (const o of [{ runAs: 'u2' }, { runAs: 'u2', mode: 'test' as const }]) {
    const r = await go(cfg, o)
    expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
    expect(r.sr.error).toContain('không phải người nối hoặc trực kênh')
  }
  const rp = await go({ to: 'reply', text: 'x' }, { runAs: 'u2', channelTrigger: true, input: { channel: { id: 'c1' }, conversation: { threadId: 't1' } } })
  expect(rp.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  expect(await msgsOf('t1')).toHaveLength(before)
  await db.insert(schema.channelMember).values({ channelId: 'c1', userId: 'u2', orgId: 'o1', addedBy: 'u1' })
  expect((await go(cfg, { runAs: 'u2' })).sr.status).toBe('succeeded')
  await db.delete(schema.channelMember).where(eq(schema.channelMember.userId, 'u2'))
  // người chạy đã rời space của kênh (u3 chỉ ở s2): cũng bị chặn dù là chủ kênh khác
  await db.insert(schema.channelMember).values({ channelId: 'c1', userId: 'u3', orgId: 'o1', addedBy: 'u1' })
  expect((await go(cfg, { runAs: 'u3' })).sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' })
  await db.delete(schema.channelMember).where(eq(schema.channelMember.userId, 'u3'))
})

test('M6: text toàn khoảng trắng sau giải biến → OTHER_ERROR, không ghi gì', async () => {
  reset()
  const before = (await outbox()).length
  for (const cfg of [{ to: 'channel', channelId: 'c1', threadId: 't1', text: '  \n ' }, { to: 'member', userIds: ['u1'], text: ' ' }, { to: 'email', address: 'k@y.vn', subject: 's', text: ' ' }, { to: 'reply', text: ' ' }]) {
    const r = await go(cfg, { channelTrigger: cfg.to === 'reply', input: { channel: { id: 'c1' }, conversation: { threadId: 't1' } } })
    expect(r.sr).toMatchObject({ status: 'failed', errorCode: 'OTHER_ERROR' }); expect(r.sr.error).toContain('trống')
  }
  expect(await outbox()).toHaveLength(before); expect(g.mails).toHaveLength(0)
})

type Fake = 'drop_after_data' | 'reject_rcpt' | 'ok'
let fake: Server | null = null
const fakeSmtp = async (mode: Fake) => {
  const srv = createServer((sock) => {
    sock.write('220 hi\r\n'); let data = false
    sock.on('data', (b) => {
      const t = b.toString()
      for (const l of t.split('\r\n')) {
        if (/^EHLO/i.test(l)) sock.write('250-x\r\n250 8BITMIME\r\n')
        else if (/^MAIL/.test(l)) sock.write('250 ok\r\n')
        else if (/^RCPT/.test(l)) sock.write(mode === 'reject_rcpt' ? '550 5.1.1 secret-host.internal no such user\r\n' : '250 ok\r\n')
        else if (/^DATA/.test(l)) { sock.write('354 go\r\n'); data = true } else if (/^QUIT/.test(l)) sock.end('221 bye\r\n')
      }
      if (data && t.includes('\r\n.\r\n')) { if (mode === 'drop_after_data') sock.destroy(); else sock.write('250 queued\r\n') }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  fake = srv
  return (srv.address() as { port: number }).port
}
const useSmtp = (port: number) => { const m = createWorkflowMailer({ smtpUrl: `smtp://127.0.0.1:${port}`, from: 'a@b.vn' }); g.mailerSend = async () => {}; svc.mailer.send = (x) => m.send(x) }

test('I3: SMTP thật (nodemailer): cổng đóng = CHANNEL_ERROR chờ thử lại; 5xx = CHANNEL_ERROR không lộ lời gốc; ngắt sau DATA = INTERRUPTED; gửi được = xong', async () => {
  reset()
  const cfg = { to: 'email', address: 'k@y.vn', subject: 's', text: 't' }
  const closed = await fakeSmtp('ok'); await new Promise((r) => fake!.close(r))
  useSmtp(closed)
  const a = await go(cfg)
  // chưa kết nối được = chắc chắn chưa gửi: bước chờ thử lại (NC24), lời lỗi không lộ máy chủ
  expect(a.sr).toMatchObject({ status: 'waiting', waitReason: 'retry', errorCode: 'CHANNEL_ERROR' }); expect(a.sr.error).not.toContain('127.0.0.1')
  useSmtp(await fakeSmtp('reject_rcpt'))
  const b = await go(cfg)
  expect(b.sr).toMatchObject({ status: 'failed', errorCode: 'CHANNEL_ERROR' }); expect(b.sr.error).toContain('550'); expect(b.sr.error).not.toContain('secret-host')
  await new Promise((r) => fake!.close(r))
  useSmtp(await fakeSmtp('drop_after_data'))
  const c = await go(cfg)
  expect(c.sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
  await new Promise((r) => fake!.close(r))
  useSmtp(await fakeSmtp('ok'))
  expect((await go(cfg)).sr.status).toBe('succeeded')
  await new Promise((r) => fake!.close(r))
  svc.mailer.send = origMailerSend as never
})

test('I3: DNS không phân giải (EDNS) = CHANNEL_ERROR chờ thử lại; lỗi giả code ECONNREFUSED/command CONN không đủ chắc = INTERRUPTED', async () => {
  reset()
  const cfg = { to: 'email', address: 'k@y.vn', subject: 's', text: 't' }
  g.mailerSend = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND h 10.0.0.5'), { code: 'EDNS', syscall: 'getaddrinfo' }) }
  const a = await go(cfg)
  expect(a.sr).toMatchObject({ status: 'waiting', waitReason: 'retry', errorCode: 'CHANNEL_ERROR' }); expect(a.sr.error).not.toContain('10.0.0.5')
  g.mailerSend = async () => { throw Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNECTION', command: 'CONN' }) }
  expect((await go(cfg)).sr).toMatchObject({ status: 'failed', errorCode: 'INTERRUPTED' })
})

test('kênh Thành viên (audience member) có approveBeforeSend vẫn gửi thật, không draft', async () => {
  reset()
  const before = (await outbox()).length
  const r = await go({ to: 'channel', channelId: 'cm', threadId: 'tm', text: 'Tin cho thành viên' })
  expect(r.out).toEqual({ sent: true })
  const ms = await msgsOf('tm')
  expect(ms).toHaveLength(1); expect(ms[0]!.draft).toBe(false)
  expect(await outbox()).toHaveLength(before + 1)
})
