// NC19 Task 16: ChannelEventDispatcher đọc workflow_event, start workflow (bền: đánh dấu trong giao dịch tạo lần chạy), trần 60 lần/giờ.
import { randomBytes, randomUUID } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, getWorkflow, notifyIn, insertRun, insertWorkflowEvent, newWrappedSpaceKey, runMigrations, schema, WorkflowError, type Db } from '@aris/db'
import type { Graph } from '@aris/contracts/workflows'
import { ChannelEventDispatcher } from '../src/workflows/channel-events.ts'
import { WorkflowEngine } from '../src/workflows/engine.ts'
import type { StepServices } from '../src/workflows/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const clock = { now: new Date('2026-12-02T10:00:00Z') }
const starts: any[] = []
/** Engine giả: tạo workflow_run thật (để đếm trần theo DB) rồi chạy onCreate trong cùng giao dịch, như engine thật. */
let startImpl: (p: any) => Promise<void> = async () => {}
const engine = {
  start: async (p: any) => {
    starts.push(p)
    await startImpl(p)
    const out = await db.transaction(async (tx) => {
      const w = await getWorkflow(tx, p.workflowId)
      const run = await insertRun(tx, master, { workflow: w, versionId: w.currentVersionId, graphSnapshot: null, mode: p.mode, trigger: p.trigger, input: p.input, tainted: p.tainted, runAs: p.runAs, status: 'running' })
      await tx.update(schema.workflowRun).set({ createdAt: clock.now }).where(eq(schema.workflowRun.id, run.id))
      await p.onCreate?.(tx)
      return { runId: run.id, status: 'running' as const }
    })
    return out
  },
}
const dispatcher = () => new ChannelEventDispatcher({ db, master, engine: engine as never, now: () => clock.now })

const S = (id: string, kind: string, name: string, config: unknown) => ({ id, kind, name, config, pos: { x: 0, y: 0 } })
let n = 0
async function wf(o: { status?: string; runAs?: string | null; config?: Record<string, unknown>; graph?: Graph } = {}) {
  const id = `wf${++n}-${randomUUID().slice(0, 6)}`
  const g = o.graph ?? { steps: [S('s_trig0001', 'trigger.channel', 'Tin kênh', { channelId: 'c1', roomId: null, match: { mode: 'any', value: '' }, guestsOnly: true, ...o.config })], edges: [] } as unknown as Graph
  await db.insert(schema.workflow).values({ id, orgId: 'o1', spaceId: 's1', name: `Quy trình ${n}`, draft: g, createdBy: 'u1', status: (o.status ?? 'on') as 'on', runAs: o.runAs === undefined ? 'u1' : o.runAs })
  await db.insert(schema.workflowVersion).values({ id: `v-${id}`, orgId: 'o1', spaceId: 's1', workflowId: id, version: 1, graph: g, publishedBy: 'u1' })
  await db.update(schema.workflow).set({ currentVersionId: `v-${id}` }).where(eq(schema.workflow.id, id))
  return id
}
const payload = (i: number) => ({ channel: { id: 'c1', name: 'Shop', kind: 'telegram' }, conversation: { threadId: `th${i}` }, from: { externalId: 'u', name: 'Khách' }, text: `tin ${i}`, at: clock.now.toISOString() })
const emit = async (workflowId: string, i: number, p: unknown = payload(i)) => { await db.transaction((tx) => insertWorkflowEvent(tx, master, { orgId: 'o1', spaceId: 's1', workflowId, payload: p })) }
const events = (workflowId: string) => db.select().from(schema.workflowEvent).where(eq(schema.workflowEvent.workflowId, workflowId)).orderBy(schema.workflowEvent.id)
const left = async (workflowId: string) => (await db.select().from(schema.workflowEvent).where(and(eq(schema.workflowEvent.workflowId, workflowId), isNull(schema.workflowEvent.dispatchedAt)))).length

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['u1'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'c1', autoReplyStrangers: true, credential: 'x', externalRef: 'c1' } as never)
})
beforeEach(() => { starts.length = 0; startImpl = async () => {}; clock.now = new Date('2026-12-02T10:00:00Z') })
afterAll(async () => { vi.restoreAllMocks(); await end?.(); await t?.drop() })

test('tick: start với trigger channel, tainted, runAs; input giữ channel.id và conversation.threadId; sự kiện được đánh dấu trong giao dịch tạo lần chạy', async () => {
  const id = await wf()
  await emit(id, 1)
  expect(await dispatcher().tick()).toBe(1)
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ workflowId: id, mode: 'real', trigger: 'channel', tainted: true, runAs: 'u1', input: payload(1) })
  expect(await left(id)).toBe(0)
  expect((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, id)))).toHaveLength(1)
  expect(await dispatcher().tick()).toBe(0) // không chạy lại
})

test('C1: người chạy không còn nối/trực kênh thì sự kiện bị bỏ, không start, báo người chạy một lần mỗi giờ; có lại quyền thì chạy', async () => {
  await db.insert(schema.user).values({ id: 'u9', name: 'u9', email: 'u9@x.vn' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u9', orgId: 'o1', role: 'member' })
  const id = await wf({ runAs: 'u9' })
  await emit(id, 11); await emit(id, 12)
  expect(await dispatcher().tick()).toBe(0)
  expect(starts).toHaveLength(0)
  expect(await left(id)).toBe(0)
  const notes = await db.select().from(schema.notification).where(eq(schema.notification.userId, 'u9'))
  expect(notes).toHaveLength(1)
  expect(notes[0]!.body).toContain('không còn là người nối hoặc trực kênh')
  await db.insert(schema.channelMember).values({ channelId: 'c1', userId: 'u9', orgId: 'o1', addedBy: 'u1' })
  await emit(id, 13)
  expect(await dispatcher().tick()).toBe(1)
  // người chạy rời space (còn trong channel_member) cũng bị chặn
  await db.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u9'))
  await emit(id, 14)
  expect(await dispatcher().tick()).toBe(0)
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u9', orgId: 'o1', role: 'member' })
  await db.delete(schema.channelMember).where(eq(schema.channelMember.userId, 'u9'))
})

test('bền: start lỗi tạm thì sự kiện còn nguyên, vòng sau chạy lại; không lần chạy thì không đánh dấu', async () => {
  const id = await wf()
  await emit(id, 2)
  startImpl = async () => { throw new Error('mạng đứt') }
  await dispatcher().tick()
  expect(await left(id)).toBe(1)
  startImpl = async () => {}
  await dispatcher().tick()
  expect(await left(id)).toBe(0)
  expect((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, id)))).toHaveLength(1)
})

test('không chạy đôi: hai bộ đọc cùng lúc, sự kiện chỉ tạo một lần chạy', async () => {
  const id = await wf()
  await emit(id, 3)
  startImpl = async () => { await new Promise((r) => setTimeout(r, 60)) } // cả hai cùng đã claim trước khi bên nào tạo lần chạy
  await Promise.all([dispatcher().tick(), dispatcher().tick()])
  expect((await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, id)))).toHaveLength(1)
  expect(await left(id)).toBe(0)
})

test('workflow tắt, lưu trữ, mất người chạy: bỏ sự kiện (đánh dấu), không start', async () => {
  const off = await wf({ status: 'off' }), noRun = await wf({ runAs: null })
  const arch = await wf(); await db.update(schema.workflow).set({ archivedAt: clock.now }).where(eq(schema.workflow.id, arch))
  for (const id of [off, noRun, arch]) await emit(id, 4)
  await dispatcher().tick()
  expect(starts).toHaveLength(0)
  for (const id of [off, noRun, arch]) expect(await left(id)).toBe(0)
})

test('start ném WorkflowError (vd. LIMIT của engine): bỏ sự kiện, không lặp mãi', async () => {
  const id = await wf()
  await emit(id, 5)
  startImpl = async () => { throw new WorkflowError('LIMIT', 'đủ 200 lần') }
  await dispatcher().tick()
  expect(await left(id)).toBe(0)
})

test('trần 60 lần/giờ theo workflow, kể cả claim cả loạt trong một tick: 60 chạy, còn lại bỏ, thông báo đúng một lần', async () => {
  const id = await wf()
  for (let i = 0; i < 70; i++) await emit(id, 100 + i)
  await dispatcher().tick()
  expect(starts).toHaveLength(60)
  expect(await left(id)).toBe(0)
  const notes = async () => (await db.select().from(schema.notification).where(eq(schema.notification.type, 'workflow.failing'))).filter((x) => x.link === `/app/workflow/${id}`)
  const first = await notes()
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ userId: 'u1' })
  expect(first[0]!.body).toContain('Quá 60 lần/giờ')
  expect(first[0]!.title).toContain('Quy trình')
  // Trong cùng giờ, tin vượt trần tiếp theo vẫn bị bỏ nhưng không báo thêm.
  for (let i = 0; i < 3; i++) await emit(id, 200 + i)
  await dispatcher().tick()
  expect(starts).toHaveLength(60)
  expect(await notes()).toHaveLength(1)
  // Sang giờ sau thì chạy lại được.
  clock.now = new Date(clock.now.getTime() + 61 * 60_000)
  await emit(id, 300)
  await dispatcher().tick()
  expect(starts).toHaveLength(61)
})

test('start/stop: bộ hẹn giờ chạy tick và stop chờ vòng đang dở', async () => {
  const id = await wf()
  await emit(id, 9)
  const d = dispatcher()
  d.start(20)
  for (let i = 0; i < 100 && (await left(id)) > 0; i++) await new Promise((r) => setTimeout(r, 20))
  await d.stop()
  expect(await left(id)).toBe(0)
  expect(starts).toHaveLength(1)
})

const notesOf = async (id: string) => (await db.select().from(schema.notification).where(eq(schema.notification.type, 'workflow.failing'))).filter((x) => x.link === `/app/workflow/${id}`)

test('I5: chạy lại bộ lọc theo đồ của phiên bản hiện hành: đổi từ khoá, đổi kênh hoặc bỏ trigger.channel thì sự kiện cũ bị bỏ', async () => {
  const kw = await wf({ config: { match: { mode: 'keywords', value: 'đổi size' } } })
  await emit(kw, 1, { ...payload(1), text: 'cho hỏi giá' })
  await emit(kw, 2, { ...payload(2), text: 'em muốn DOI SIZE' })
  await emit(kw, 3, { ...payload(3), channel: { id: 'c9', name: 'Khác', kind: 'telegram' }, text: 'đổi size' })
  const none = await wf({ graph: { steps: [S('s_trig0001', 'trigger.manual', 'Tay', { fields: [] })], edges: [] } as unknown as Graph })
  await emit(none, 4)
  const room = await wf({ config: { roomId: 'R1' } })
  await emit(room, 5, { ...payload(5), conversation: { threadId: 'th5', roomId: 'R2' } })
  await emit(room, 6, { ...payload(6), conversation: { threadId: 'th6', roomId: 'R1' } })
  await dispatcher().tick()
  expect(starts.map((x) => [x.workflowId, x.input.text])).toEqual([[kw, 'em muốn DOI SIZE'], [room, 'tin 6']])
  for (const id of [kw, none, room]) expect(await left(id)).toBe(0)
})

test('I6: một tick lặp tới khi lô < 100 (180 sự kiện của 3 workflow), và workflow vượt trần bị bỏ hàng loạt không chặn workflow khác', async () => {
  const [a, b, c] = [await wf(), await wf(), await wf()]
  for (let i = 0; i < 60; i++) { await emit(a, 1000 + i); await emit(b, 2000 + i); await emit(c, 3000 + i) }
  expect(await dispatcher().tick()).toBe(180)
  for (const id of [a, b, c]) expect(await left(id)).toBe(0)
})

test('I6: công bằng: workflow ồ ạt (150 sự kiện) bị cắt ở trần và bỏ hàng loạt, workflow có một sự kiện đến sau vẫn chạy trong cùng tick', async () => {
  const flood = await wf(), small = await wf()
  for (let i = 0; i < 150; i++) await emit(flood, 4000 + i)
  await emit(small, 5000)
  await dispatcher().tick()
  expect(starts.filter((x) => x.workflowId === flood)).toHaveLength(60)
  expect(starts.filter((x) => x.workflowId === small)).toHaveLength(1)
  expect(await left(flood)).toBe(0)
  expect(await notesOf(flood)).toHaveLength(1)
})

test('M1: lỗi tạm không bỏ sau 3 lần; bỏ theo tuổi sự kiện > 1 giờ và báo (một lần mỗi giờ)', async () => {
  const id = await wf()
  await emit(id, 6000)
  startImpl = async () => { throw new Error('mạng đứt') }
  const d = dispatcher()
  for (let i = 0; i < 5; i++) await d.tick()
  expect(await left(id)).toBe(1)
  expect(await notesOf(id)).toHaveLength(0)
  clock.now = new Date(Date.now() + 2 * 3600_000)
  await d.tick()
  expect(await left(id)).toBe(0)
  const notes = await notesOf(id)
  expect(notes).toHaveLength(1)
  expect(notes[0]!.body).toContain('1 giờ')
})

test('M1: LIMIT của engine (200/giờ) bỏ sự kiện và báo một lần mỗi giờ; lỗi INVALID bỏ im lặng', async () => {
  const id = await wf()
  await emit(id, 7000); await emit(id, 7001)
  startImpl = async () => { throw new WorkflowError('LIMIT', 'đủ 200 lần') }
  await dispatcher().tick()
  expect(await left(id)).toBe(0)
  expect(await notesOf(id)).toHaveLength(1)
  const quiet = await wf()
  await emit(quiet, 7002)
  startImpl = async () => { throw new WorkflowError('INVALID', 'Quy trình chưa hợp lệ') }
  await dispatcher().tick()
  expect(await left(quiet)).toBe(0)
  expect(await notesOf(quiet)).toHaveLength(0)
})

test('M8: ghép với WorkflowEngine thật: sự kiện kênh tạo lần chạy thật (trigger channel, tainted, input có channel.id và threadId) và được đánh dấu', async () => {
  const svc = { notify: notifyIn, publicUrl: 'https://aris.test', linkSecret: randomBytes(32) } as unknown as StepServices
  const real = new WorkflowEngine({ db, master, svc, now: () => clock.now })
  await db.update(schema.workflowRun).set({ status: 'succeeded' }).where(eq(schema.workflowRun.status, 'running')) // lần chạy giả của test trước đã chiếm hạn mức 20 running/space
  const id = await wf()
  await emit(id, 8000)
  const disp = new ChannelEventDispatcher({ db, master, engine: real, now: () => clock.now })
  expect(await disp.tick()).toBe(1)
  await real.idle()
  const [run] = await db.select().from(schema.workflowRun).where(eq(schema.workflowRun.workflowId, id))
  expect(run).toMatchObject({ trigger: 'channel', tainted: true, mode: 'real', runAs: 'u1' })
  expect(await left(id)).toBe(0)
  expect(run!.status).toBe('succeeded') // đồ chỉ có kích hoạt: chạy xong ngay
  expect(run!.error).toBeNull()
})

test('N1: sự kiện quá 1 giờ bị bỏ và báo một lần/giờ NGAY, không gọi start kể cả engine khoẻ', async () => {
  const id = await wf()
  await emit(id, 9100); await emit(id, 9101)
  clock.now = new Date(Date.now() + 2 * 3600_000)
  await dispatcher().tick()
  expect(starts).toHaveLength(0)
  expect(await left(id)).toBe(0)
  expect(await notesOf(id)).toHaveLength(1)
})

test('N2: ≥100 sự kiện kẹt của workflow A không chặn B trong cùng tick; A chỉ bị thử một lần mỗi tick', async () => {
  const a = await wf(), b = await wf()
  for (let i = 0; i < 120; i++) await emit(a, 9200 + i)
  await emit(b, 9400)
  startImpl = async (p) => { if (p.workflowId === a) throw new Error('A kẹt') }
  const d = dispatcher()
  await d.tick()
  expect(starts.filter((x) => x.workflowId === a)).toHaveLength(1)
  expect(starts.filter((x) => x.workflowId === b)).toHaveLength(1)
  expect(await left(b)).toBe(0)
  expect(await left(a)).toBe(120)
  await d.tick()
  expect(starts.filter((x) => x.workflowId === a)).toHaveLength(2) // tick sau thử lại, vẫn một lần
})
