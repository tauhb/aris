import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { addRoutineRun, createDb, createRoutine, newWrappedSpaceKey, openJson, runMigrations, schema, seal, unwrapSpaceKey, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { RoutineTools } from '../src/routines/tools.ts'
import { personSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []
const clock = { now: new Date('2026-11-02T10:00:00Z') }

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const waitRun = (id: string, status: string) => vi.waitFor(async () => expect(await statusOf(id)).toBe(status), { timeout: 30_000, interval: 100 })
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const toolTexts = () => JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const routinesOf = (botId: string) => db.select().from(schema.routine).where(eq(schema.routine.botId, botId))
async function botTexts(threadId = 'th1') {
  const key = unwrapSpaceKey(master, (await db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
  const rows = await db.select().from(schema.message).where(eq(schema.message.threadId, threadId)).orderBy(schema.message.seq)
  return rows.filter((m) => m.role === 'bot').map((m) => openJson<any[]>(key, m.blocks, `message:${m.id}:${m.spaceId}`).map((b) => b.text ?? '').join(''))
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  mock.script({ when: said('đặt lịch'), reply: { toolCall: { name: 'schedule_create', args: { name: 'Tin sáng', instruction: 'Tóm tắt 3 tin mới', trigger: { kind: 'schedule', every: 'day', at: '07:00' } } } } })
  mock.script({ when: said('nhắc tôi'), reply: { toolCall: { name: 'remind_me', args: { inMinutes: 1, text: 'Uống nước nhé' } } } })
  mock.script({ when: said('bỏ qua'), reply: { toolCall: { name: 'routine_skip', args: {} } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Hai', modelProvider: 'c1', modelId: 'mock-a' },
  ])
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' }])
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rtools-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000, testing: { now: () => clock.now } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('schedule_create: thẻ duyệt hiện mô tả lịch; cho phép thì DB có routine của bot với lần chạy tới đúng', async () => {
  await prompt('r1', 'đặt lịch')
  await vi.waitFor(() => expect(cards.some((c) => c.kind === 'tool-approval' && c.tool === 'schedule_create' && c.state === 'waiting')).toBe(true), { timeout: 30_000, interval: 50 })
  const card = cards.find((c) => c.kind === 'tool-approval' && c.tool === 'schedule_create')!
  expect(card.summary).toContain('Mỗi ngày lúc 07:00')
  expect(card.summary).not.toContain('giờ ')
  expect(await routinesOf('b1')).toHaveLength(0)
  await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
  await waitRun('r1', 'completed')
  const [r] = await routinesOf('b1')
  // 07:00 giờ Việt Nam ngày kế tiếp sau 17:00 ngày 02/11.
  expect(r).toMatchObject({ name: 'Tin sáng', enabled: true, createdBy: 'bot:b1', nextRunAt: new Date('2026-11-03T00:00:00Z') })
  expect(toolTexts()).toContain('Mỗi ngày lúc 07:00')
}, 60_000)

test('remind_me: không cần duyệt; tới giờ tin nhắc xuất hiện mà không có lượt model', async () => {
  await prompt('r2', 'nhắc tôi')
  await waitRun('r2', 'completed')
  const rem = (await routinesOf('b1')).find((x) => x.name.startsWith('Nhắc:'))!
  expect(rem.nextRunAt).toEqual(new Date('2026-11-02T10:01:00Z'))
  const calls = mock.requests.length
  clock.now = new Date('2026-11-02T10:01:20Z')
  await rt.scheduler.tick()
  await vi.waitFor(async () => expect(await botTexts()).toContain('⏰ Uống nước nhé'), { timeout: 10_000, interval: 50 })
  const [rr] = await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, rem.id))
  expect(rr).toMatchObject({ status: 'done', trigger: 'reminder', runId: null })
  expect((await routinesOf('b1')).find((x) => x.id === rem.id)!.nextRunAt).toBeNull()
  await new Promise((x) => setTimeout(x, 300))
  expect(mock.requests.length).toBe(calls)
}, 60_000)

test('bot A không sửa, không huỷ được routine của bot B', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const other = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b2', name: 'Của B', instruction: 'việc B', trigger: { kind: 'schedule', every: 'hour' }, createdBy: 'user:u1', now: clock.now }))
  mock.script({ when: said('sửa lịch B'), reply: { toolCall: { name: 'schedule_update', args: { id: other.id, name: 'Bị sửa', enabled: false } } } })
  mock.script({ when: said('huỷ lịch B'), reply: { toolCall: { name: 'schedule_cancel', args: { id: other.id } } } })
  await prompt('r3', 'sửa lịch B'); await waitRun('r3', 'completed')
  await prompt('r4', 'huỷ lịch B'); await waitRun('r4', 'completed')
  const [r] = await routinesOf('b2')
  expect(r).toMatchObject({ name: 'Của B', enabled: true, archivedAt: null })
  expect(toolTexts()).toContain('NOT_FOUND')
  // schedule_list của A không thấy routine của B.
  mock.script({ when: said('xem lịch'), reply: { toolCall: { name: 'schedule_list', args: {} } } })
  await prompt('r5', 'xem lịch'); await waitRun('r5', 'completed')
  // Yêu cầu của r5: lần model nhận kết quả schedule_list (không lấy yêu cầu nhắc "[Aris nhắc]" có thể chen vào sau).
  const listed = JSON.stringify(mock.requests.findLast((r) => r.lastRole === 'tool')!.messages.at(-1)!.content)
  expect(listed).toContain('Tin sáng')
  expect(listed).not.toContain(other.id)
}, 60_000)

test('routine_skip ngoài lượt routine thì báo lỗi', async () => {
  await prompt('r6', 'bỏ qua'); await waitRun('r6', 'completed')
  expect(toolTexts()).toContain('chỉ dùng trong lượt chạy của routine')
}, 30_000)

test('routine_skip: routine luôn đăng thì từ chối, chỉ khi có gì mới thì bỏ đăng', async () => {
  const skip = vi.fn()
  const tools = new RoutineTools({ db, master, skip })
  const call = async (notify: 'always' | 'when_new', runId: string) => {
    const r = await db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b1', name: `Bỏ đăng ${notify}`, instruction: 'Việc', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify, createdBy: 'u1', now: clock.now }))
    await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'routine', status: 'waiting' })
    await db.transaction(async (tx) => {
      const rr = await addRoutineRun(tx, master, { routineId: r.id, scheduledFor: clock.now, trigger: 'schedule', status: 'running' })
      await tx.update(schema.routineRun).set({ runId }).where(eq(schema.routineRun.id, rr!.id))
    })
    return tools.handleCall('space:s1', { type: 'computer.call', callId: runId, botId: 'b1', runId, tool: 'routine.skip', args: {} })
  }
  const always = await call('always', 'skip-always')
  expect(always.ok).toBe(false)
  expect(always.text).toContain('luôn đăng')
  expect(skip).not.toHaveBeenCalled()
  expect((await call('when_new', 'skip-new')).ok).toBe(true)
  expect(skip).toHaveBeenCalledWith('skip-new')
}, 30_000)

test('thẻ duyệt schedule_* mô tả lịch theo múi giờ của chủ bot', async () => {
  await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  await db.insert(schema.userProfile).values({ userId: 'u1', orgId: 'o1', timezone: 'Asia/Tokyo' })
  mock.script({ when: said('đặt giờ Tokyo'), reply: { toolCall: { name: 'schedule_create', args: { name: 'Tin Tokyo', instruction: 'Việc', trigger: { kind: 'schedule', every: 'day', at: '07:00' } } } } })
  await prompt('r7', 'đặt giờ Tokyo')
  const find = () => cards.find((c) => c.kind === 'tool-approval' && c.tool === 'schedule_create' && String(c.summary).startsWith('Tin Tokyo'))
  await vi.waitFor(() => expect(find()).toBeTruthy(), { timeout: 30_000, interval: 50 })
  expect(find()!.summary).toContain('Mỗi ngày lúc 07:00 (giờ Asia/Tokyo)')
  await rt.gate.answer({ cardId: find()!.id, userId: 'u1', decision: 'once' })
  await waitRun('r7', 'completed')
  expect((await routinesOf('b1')).find((x) => x.name === 'Tin Tokyo')).toMatchObject({ timezone: 'Asia/Tokyo' })
}, 60_000)

test('Lan (không phải chủ bot) nhờ bot đặt lịch và lời nhắc trong thread của Lan: routine ghi người là Lan, lời nhắc và lượt lịch vào thread Lan, thread chủ bot không có', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await db.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@x.vn' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' })
  await db.insert(schema.thread).values({ id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' })
  const session = personSession('b1', 'th-lan')
  const promptLan = async (id: string, text: string) => {
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', userId: 'lan' })
    await rt.supervisor.prompt({ botId: session, runId: id, text, mode: 'followup' })
  }
  mock.script({ when: said('Lan nhắc'), reply: { toolCall: { name: 'remind_me', args: { inMinutes: 1, text: 'Gọi bác sĩ' } } } })
  mock.script({ when: said('Lan đặt lịch'), reply: { toolCall: { name: 'schedule_create', args: { name: 'Lịch của Lan', instruction: 'Đếm đơn cho Lan', trigger: { kind: 'schedule', every: 'minutes', minutes: 5 } } } } })
  clock.now = new Date('2026-11-02T12:00:00Z')
  await promptLan('lan1', 'Lan nhắc'); await waitRun('lan1', 'completed')
  await promptLan('lan2', 'Lan đặt lịch'); await waitRun('lan2', 'completed')
  const rem = (await routinesOf('b1')).find((x) => x.name === 'Nhắc: Gọi bác sĩ')!
  const sched = (await routinesOf('b1')).find((x) => x.name === 'Lịch của Lan')!
  expect(rem.userId).toBe('lan')
  expect(sched.userId).toBe('lan')
  const before = await botTexts('th1')
  clock.now = new Date('2026-11-02T12:05:20Z')
  await rt.scheduler.tick()
  // Mốc 12:01, chạy lúc 12:05 nên tin có thêm giờ hẹn.
  await vi.waitFor(async () => expect((await botTexts('th-lan')).some((x) => x.startsWith('⏰ Gọi bác sĩ'))).toBe(true), { timeout: 10_000, interval: 50 })
  const [rr] = await db.select().from(schema.routineRun).where(eq(schema.routineRun.routineId, sched.id))
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, rr!.runId!))
  expect(run).toMatchObject({ threadId: 'th-lan', userId: 'lan' })
  await waitRun(run!.id, 'completed')
  expect(await botTexts('th1')).toEqual(before)
}, 60_000)

test('routine.remind: phiên chủ bot ghi người là chủ bot; phiên nhóm bị từ chối và không ghi lịch nào', async () => {
  const tools = new RoutineTools({ db, master, skip: () => {} })
  const call = (session: string, text: string) => tools.handleCall('space:s1', { type: 'computer.call', callId: text, botId: 'b1', session: session as never, tool: 'routine.remind', args: { inMinutes: 30, text } })
  expect((await call('b1', 'Chủ bot nhắc')).ok).toBe(true)
  expect((await routinesOf('b1')).find((x) => x.name === 'Nhắc: Chủ bot nhắc')!.userId).toBe('u1')
  const group = await call('b1~th1', 'Nhóm nhắc')
  expect(group.ok).toBe(false)
  expect((await routinesOf('b1')).find((x) => x.name === 'Nhắc: Nhóm nhắc')).toBeUndefined()
}, 30_000)

test('A1: routine.list/update/cancel của bot chỉ lộ lịch của người đang chat; chủ bot và quản trị thấy hết', async () => {
  await db.insert(schema.user).values([{ id: 'u-lan', name: 'Lan', email: 'lan2@x.vn' }, { id: 'u-quan', name: 'Quân', email: 'quan@x.vn' }, { id: 'u-qt', name: 'QT', email: 'qt@x.vn' }])
  await db.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u-lan', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'u-quan', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'u-qt', orgId: 'o1', role: 'admin' },
  ])
  await db.insert(schema.thread).values([
    { id: 'a1-th-lan', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u-lan' }, { id: 'a1-th-quan', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u-quan' }, { id: 'a1-th-qt', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'u-qt' },
  ])
  const mk = (name: string, createdBy: string, userId: string | null) => db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b2', name, instruction: `Việc ${name}`, trigger: { kind: 'schedule', every: 'day', at: '07:00' }, createdBy, userId, now: clock.now }))
  const ofOwner = await mk('V-chủ', 'user:u1', null), ofLan = await mk('V-lan', 'user:u-lan', null), forLan = await mk('V-hộ-lan', 'bot:b2', 'u-lan'), ofBot = await mk('V-bot', 'bot:b2', null)
  const tools = new RoutineTools({ db, master, skip: () => {} })
  const call = async (session: string, tool: string, args: Record<string, unknown> = {}) =>
    tools.handleCall('space:s1', { type: 'computer.call', callId: `${session}-${tool}`, botId: 'b2', session: session as never, tool, args })
  const names = async (session: string) => (JSON.parse((await call(session, 'routine.list')).text) as Array<{ name: string }>).map((x) => x.name).filter((n) => n.startsWith('V-')).sort()
  expect(await names('b2+a1-th-lan')).toEqual(['V-hộ-lan', 'V-lan'])
  expect(await names('b2+a1-th-quan')).toEqual([])
  expect(await names('b2')).toHaveLength(4)
  expect(await names('b2+a1-th-qt')).toHaveLength(4)
  // Người không thấy lịch thì update/cancel như không có.
  const upd = await call('b2+a1-th-quan', 'routine.update', { id: ofLan.id, name: 'đổi' })
  expect(upd.ok).toBe(false)
  expect(upd.text).toContain('NOT_FOUND')
  expect((await call('b2+a1-th-quan', 'routine.cancel', { id: ofLan.id })).ok).toBe(false)
  expect((await call('b2+a1-th-lan', 'routine.cancel', { id: ofOwner.id })).ok).toBe(false)
  expect((await call('b2+a1-th-lan', 'routine.update', { id: forLan.id, name: 'V-hộ-lan' })).ok).toBe(true)
  expect((await call('b2', 'routine.update', { id: ofBot.id, name: 'V-bot' })).ok).toBe(true)
  // Không rõ người (không phiên, không lượt): chỉ lịch bot tự đặt và lịch của chủ bot.
  const anon = await tools.handleCall('space:s1', { type: 'computer.call', callId: 'anon', botId: 'b2', tool: 'routine.list', args: {} })
  expect((JSON.parse(anon.text) as Array<{ name: string }>).map((x) => x.name).filter((n) => n.startsWith('V-')).sort()).toEqual(['V-bot', 'V-chủ'])
}, 30_000)

test('không có phiên: người lấy theo thread của lượt (không theo run.userId): lượt không gắn người trong thread Lan chỉ thấy lịch của Lan', async () => {
  const mk = (name: string, userId: string | null) => db.transaction((tx) => createRoutine(tx, master, { spaceId: 's1', botId: 'b1', name, instruction: 'Việc', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, createdBy: `bot:b1`, userId, now: clock.now }))
  await mk('W-lan', 'lan'); await mk('W-chủ', 'u1')
  await db.insert(schema.run).values([
    { id: 'w-khong-nguoi', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', status: 'completed' },
    { id: 'w-sai-nguoi', orgId: 'o1', spaceId: 's1', threadId: 'th-lan', botId: 'b1', userId: 'u1', status: 'completed' },
    { id: 'w-chu', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed' },
  ])
  const tools = new RoutineTools({ db, master, skip: () => {} })
  const names = async (runId: string) => (JSON.parse((await tools.handleCall('space:s1', { type: 'computer.call', callId: runId, botId: 'b1', runId, tool: 'routine.list', args: {} })).text) as Array<{ name: string }>).map((x) => x.name).filter((n) => n.startsWith('W-')).sort()
  expect(await names('w-khong-nguoi')).toEqual(['W-lan'])
  expect(await names('w-sai-nguoi')).toEqual(['W-lan'])
  expect(await names('w-chu')).toEqual(['W-chủ', 'W-lan'])
}, 30_000)
