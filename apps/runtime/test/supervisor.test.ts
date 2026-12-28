import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import type { ChunkedFile } from '../src/computers/file-transfer.ts'
import { HandError } from '../src/computers/hub.ts'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, putFile, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { Supervisor } from '../src/supervisor.ts'
import { groupSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway({ chunkDelayMs: 40 })
  mock.script({ when: (r) => r.lastUserText === 'rất dài', reply: { text: 'y'.repeat(2000) } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: mock.url, apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')), gatewayUrl: mock.url, internalSecret: 's', idleMs: 2_000, turnTimeoutMs: 3_000, sweepMs: 500 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

const runStatus = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status

test('lượt chạy quá turnTimeoutMs bị huỷ và đánh dấu failed', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r1', text: 'rất dài', mode: 'followup' })
  const t0 = Date.now()
  while (Date.now() - t0 < 15_000 && (await runStatus('r1')) !== 'failed') await new Promise((x) => setTimeout(x, 300))
  expect(await runStatus('r1')).toBe('failed')
})

test('sweep đánh lỗi lượt quá giờ thì báo onRunFailed (thẻ chạy thử chuyển "Chạy thử lỗi") dù runner không trả lời', async () => {
  const failed: string[] = [], told: string[] = []
  const sup = new Supervisor({
    db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1,
    hub: { send: () => true } as never,
    projector: { runningLongerThan: async () => [{ id: 'rx', botId: 'b1', session: privateSession('b1') }], failRun: async (id: string) => { failed.push(id) }, markCancelRequested: () => {}, overdueSubagents: () => [] } as never,
    onRunFailed: async (id) => { told.push(id) },
  })
  await sup.sweep()
  expect(failed).toEqual(['rx'])
  expect(told).toEqual(['rx'])
})

test('sweep đánh lỗi lượt trước khi huỷ: turn/end aborted của chính lần huỷ không đổi được lỗi thành huỷ, lượt chờ không bị huỷ oan', async () => {
  const order: string[] = []
  const sup = new Supervisor({
    db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1,
    hub: { send: (_s: string, m: { type: string }) => { order.push(m.type); return true } } as never,
    projector: { runningLongerThan: async () => [{ id: 'rx', botId: 'b1', session: privateSession('b1') }], failRun: async () => { order.push('failRun') }, markCancelRequested: () => {}, overdueSubagents: () => [] } as never,
    onRunFailed: async () => { order.push('onRunFailed') },
  })
  await sup.sweep()
  expect(order).toEqual(['failRun', 'session.cancel', 'onRunFailed'])
})

test('tin gửi ngay sau lượt bị huỷ vì quá giờ vẫn chạy, không bị huỷ oan theo', async () => {
  await db.insert(schema.run).values({ id: 'r-qua-gio', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-qua-gio', text: 'rất dài', mode: 'followup' })
  // Thăm dày: bắt đúng lúc lượt vừa bị đánh lỗi, trước khi sweep kịp gửi lệnh huỷ xuống runner.
  const t0 = Date.now()
  while (Date.now() - t0 < 15_000 && (await runStatus('r-qua-gio')) !== 'failed') await new Promise((x) => setTimeout(x, 5))
  expect(await runStatus('r-qua-gio')).toBe('failed')
  await db.insert(schema.run).values({ id: 'r-ngay-sau', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-ngay-sau', text: 'xin chào', mode: 'followup' })
  await vi.waitFor(async () => expect(await runStatus('r-ngay-sau')).toBe('completed'), { timeout: 15_000, interval: 50 })
})

test('lệnh huỷ quá giờ đến chậm: tin mới chờ lệnh huỷ xong rồi mới xuống runner, không bị huỷ theo', async () => {
  const real = rt.supervisor.cancel.bind(rt.supervisor)
  const spy = vi.spyOn(rt.supervisor, 'cancel').mockImplementation(async (...a) => { await new Promise((x) => setTimeout(x, 800)); return real(...a) })
  try {
    await db.insert(schema.run).values({ id: 'r-qua-gio-2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
    await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-qua-gio-2', text: 'rất dài', mode: 'followup' })
    const t0 = Date.now()
    while (Date.now() - t0 < 15_000 && (await runStatus('r-qua-gio-2')) !== 'failed') await new Promise((x) => setTimeout(x, 5))
    await db.insert(schema.run).values({ id: 'r-ngay-sau-2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
    await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-ngay-sau-2', text: 'xin chào', mode: 'followup' })
    await vi.waitFor(async () => expect(await runStatus('r-ngay-sau-2')).toBe('completed'), { timeout: 15_000, interval: 50 })
  } finally { spy.mockRestore() }
})

test('đánh lỗi lượt quá giờ kéo theo một lượt xếp hàng cho chính phiên đó: sweep không tự khoá chết, lượt đó chạy sau lệnh huỷ', async () => {
  await db.insert(schema.run).values({ id: 'r-noi', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' })
  const order: string[] = []
  const sup: Supervisor = new Supervisor({
    db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1,
    hub: { send: (_s: string, m: { type: string }) => { order.push(m.type); return true } } as never,
    projector: { runningLongerThan: async () => [{ id: 'rx', botId: 'b1', session: privateSession('b1') }], markCancelRequested: () => {}, overdueSubagents: () => [],
      failRun: async (id: string) => { if (id === 'rx') await sup.prompt({ botId: privateSession('b1'), runId: 'r-noi', text: 'kết quả việc giao', mode: 'queue', onStart: async () => { order.push('chạy r-noi'); throw new Error('đủ rồi') } }) } } as never,
  })
  const done = await Promise.race([sup.sweep().then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 5_000))])
  await db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, 'r-noi'))
  expect(done).toBe(true)
  expect(order).toEqual(['session.cancel', 'chạy r-noi'])
})

test('runner rảnh quá idleMs thì tự tắt và xoá dòng runner', async () => {
  await db.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r2', text: 'xin chào', mode: 'followup' })
  await vi.waitFor(async () => expect(await runStatus('r2')).toBe('completed'), { timeout: 15_000, interval: 100 })
  const pid = rt.supervisor.runnerOf('s1')?.pid
  expect(pid).toBeTypeOf('number')
  const t0 = Date.now()
  while (Date.now() - t0 < 15_000 && rt.supervisor.runnerOf('s1')) await new Promise((x) => setTimeout(x, 50))
  // Hết coi là còn runner thì tiến trình đã dừng và hàng runner đã xoá, không chờ thêm.
  expect(rt.supervisor.runnerOf('s1')).toBeUndefined()
  expect(await db.select().from(schema.runner)).toEqual([])
  expect(() => process.kill(pid!, 0)).toThrow()
})

test('sweep: lượt quá giờ đang có thẻ chờ người không bị huỷ; hết thẻ thì có lại đủ thời gian; không có thẻ thì huỷ ngay', async () => {
  const failed: string[] = []
  const rows = [{ id: 'r-cho', botId: 'b1', session: privateSession('b1'), spaceId: 's1' }, { id: 'r-khong', botId: 'b1', session: privateSession('b1'), spaceId: 's1' }]
  const sup = new Supervisor({
    db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1000,
    hub: { send: () => true } as never,
    projector: { runningLongerThan: async () => rows.filter((r) => !failed.includes(r.id)), failRun: async (id: string) => { failed.push(id) }, markCancelRequested: () => {}, overdueSubagents: () => [] } as never,
  })
  // Lượt ở trạng thái khác running để bộ quét của runtime thật trong file này không đụng tới.
  await db.insert(schema.run).values([{ id: 'r-cho', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' }, { id: 'r-khong', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' }])
  const post = (state: string) => db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'bot', runId: 'r-cho', blocks: [{ type: 'card', card: { kind: 'tool-approval', state, tool: 'shell', summary: 'x' } }] }))
  const m = await post('waiting')
  const t0 = Date.now()
  await sup.sweep(t0)
  expect(failed).toEqual(['r-khong'])
  await sup.sweep(t0 + 60_000)
  expect(failed).toEqual(['r-khong'])
  await db.delete(schema.message).where(eq(schema.message.id, m.id))
  // Người vừa trả lời: lượt chạy tiếp, chưa tính là quá giờ ngay.
  await sup.sweep(t0 + 60_500)
  expect(failed).toEqual(['r-khong'])
  await sup.sweep(t0 + 61_100)
  expect(failed).toEqual(['r-khong', 'r-cho'])
})

test('sweep: con của phiên nhóm đang chờ thẻ của bot thật không bị huỷ (thẻ gắn với bot, không với phiên); hết thẻ thì huỷ kèm khoá phiên', async () => {
  const cancelled: string[] = [], failed: string[] = []
  const key = groupSession('b1', 'th-nhom-x')
  let live = true
  const sup = new Supervisor({
    db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1000,
    hub: { send: (_s: string, m: { type: string; botId?: string }) => { if (m.type === 'subagent.cancel') cancelled.push(String(m.botId)); return true } } as never,
    projector: { runningLongerThan: async () => [], overdueSubagents: () => [{ childId: 'c-nhom', botId: key, spaceId: 's1', runId: 'r-con-cho' }], failSubagent: async (id: string) => { failed.push(id) }, markCancelRequested: () => {} } as never,
    // Chỉ biết bot thật b1 đang có thẻ chờ, như gate.hasWaitingOf(botId).
    hasLiveCards: (botId: string) => live && botId === 'b1',
  })
  await db.insert(schema.run).values({ id: 'r-con-cho', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'bot', runId: 'r-con-cho', blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'shell', summary: 'x' } }] }))
  const t0 = Date.now()
  await sup.sweep(t0)
  expect(cancelled).toEqual([])
  expect(failed).toEqual([])
  live = false
  await sup.sweep(t0 + 10_000)
  expect(cancelled).toEqual([key])
  expect(failed).toEqual(['c-nhom'])
})

test('touch: tin hỏi ngang làm mới lastActive của runner, scope lạ thì bỏ qua', () => {
  const sup = new Supervisor({ db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1000, projector: {} as never } as never)
  const live = { lastActive: 1 }
  ;(sup as unknown as { live: Map<string, unknown> }).live.set('sc1', live)
  sup.touch('sc-la')
  expect(live.lastActive).toBe(1)
  sup.touch('sc1')
  expect(Date.now() - live.lastActive).toBeLessThan(1000)
})

test('bridge nhận hai session.ensure chồng nhau cho một phiên (lời đầu quá giờ chờ, runtime gửi lại): phiên vẫn dùng được', async () => {
  await db.insert(schema.bot).values({ id: 'b-dup', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Trùng', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th-dup', orgId: 'o1', spaceId: 's1', botId: 'b-dup' })
  await db.insert(schema.run).values({ id: 'r-dup', orgId: 'o1', spaceId: 's1', threadId: 'th-dup', botId: 'b-dup' })
  // Hai lời ensure đua nhau: tuỳ lời nào mở được mà phiên sống hay hỏng, nên kiểm thẳng câu trả lời của bridge thay vì chỉ kết quả lượt.
  const hub = (rt.supervisor as unknown as { o: { hub: { send(scope: string, m: { type: string }): boolean; waitFor(scope: string, f: (m: Record<string, unknown>) => boolean, ms: number): Promise<unknown> } } }).o.hub
  const real = hub.send.bind(hub)
  const spy = vi.spyOn(hub, 'send').mockImplementation((scope, m) => { if (m.type === 'session.ensure') real(scope, m); return real(scope, m) })
  const answers: string[] = []
  const both = hub.waitFor('space:s1', (m) => { if (m.botId === 'b-dup' && (m.type === 'ensured' || m.type === 'error')) answers.push(String(m.type)); return answers.length === 2 }, 20_000)
  try {
    await rt.supervisor.prompt({ botId: privateSession('b-dup'), runId: 'r-dup', text: 'xin chào', mode: 'followup' })
    await both
  } finally { spy.mockRestore() }
  expect(answers).toEqual(['ensured', 'ensured'])
  await vi.waitFor(async () => expect(await runStatus('r-dup')).toBe('completed'), { timeout: 10_000, interval: 50 })
})

test('đổi cấu hình bot đúng lúc phiên đang mở: phiên nhận cấu hình mới, không chạy tiếp bằng bản đọc trước đó', async () => {
  await db.insert(schema.bot).values({ id: 'b-cfg', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Đổi', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th-cfg', orgId: 'o1', spaceId: 's1', botId: 'b-cfg' })
  await db.insert(schema.run).values({ id: 'r-cfg', orgId: 'o1', spaceId: 's1', threadId: 'th-cfg', botId: 'b-cfg' })
  const hub = (rt.supervisor as unknown as { o: { hub: { send(scope: string, m: { type: string; botId?: string }): boolean } } }).o.hub
  const real = hub.send.bind(hub)
  // Người bật "Quản lý bot con" sau khi runtime đã đọc dòng bot, trước khi phiên mở xong.
  const spy = vi.spyOn(hub, 'send').mockImplementation((scope, m) => {
    if (m.type !== 'session.ensure' || m.botId !== 'b-cfg') return real(scope, m)
    void db.update(schema.bot).set({ fleetEnabled: true }).where(eq(schema.bot.id, 'b-cfg')).then(() => rt.supervisor.botUpdated('b-cfg')).then(() => real(scope, m))
    return true
  })
  try {
    await rt.supervisor.prompt({ botId: privateSession('b-cfg'), runId: 'r-cfg', text: 'cấu hình mới', mode: 'followup' })
  } finally { spy.mockRestore() }
  await vi.waitFor(async () => expect(await runStatus('r-cfg')).toBe('completed'), { timeout: 10_000, interval: 50 })
  expect(mock.requests.find((r) => r.lastUserText === 'cấu hình mới')!.toolNames).toContain('create_group')
})

test.each([
  ['chết', () => { process.kill(rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL') }],
  ['bị tắt', () => { void rt.supervisor.restartRunners('o1') }],
])('runner %s khi tin mở vòng kế tiếp của lượt đã xong còn chờ trong hàng: lượt không bị mở lại rồi treo ở running', async (_name, lose) => {
  const id = `r-late-${randomBytes(4).toString('hex')}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text: 'xin chào', mode: 'followup' })
  await vi.waitFor(async () => expect(await runStatus(id)).toBe('completed'), { timeout: 10_000, interval: 50 })
  // Hàng của phiên đang bận đúng lúc runner mở vòng goal kế tiếp trong cùng lượt rồi mất.
  const queues = (rt.projector as unknown as { queues: Map<string, Promise<void>> }).queues
  const hub = (rt.supervisor as unknown as { o: { hub: { conns: Map<string, object>; onMessage(scope: string, m: object, conn: object): void } } }).o.hub
  let go!: () => void
  const busy = new Promise<void>((ok) => { go = ok })
  queues.set('b1', (queues.get('b1') ?? Promise.resolve()).then(() => busy))
  hub.onMessage('space:s1', { type: 'event.durable', eventType: 'turn/start', botId: 'b1', runId: id }, hub.conns.get('space:s1')!)
  lose()
  await vi.waitFor(() => expect(rt.supervisor.runnerOf('s1')).toBeUndefined(), { timeout: 15_000, interval: 20 })
  await new Promise((x) => setTimeout(x, 200))
  go()
  await rt.projector.idle(privateSession('b1'))
  expect(await runStatus(id)).toBe('completed')
}, 30_000)

test('chụp lượt đang chạy khi runner chết: chờ lần ghi trạng thái đang dở, kẻo sót lượt vừa mở lại', async () => {
  const id = 'r-mark'
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'completed', title: 'x' })
  const mark = rt.projector.handle({ type: 'event.durable', eventType: 'turn/start', botId: 'b1', runId: id } as never)
  const marking = (rt.projector as unknown as { marking: Set<Promise<void>> }).marking
  await vi.waitFor(() => expect(marking.size).toBe(1), { timeout: 2_000, interval: 0 })
  expect(await rt.projector.activeRunIds('s1')).toContain(id)
  await mark
  expect(marking.size).toBe(0)
  await rt.projector.failRun(id, 'xong test')
})

test('lượt vừa bị đánh lỗi giữa lúc ghi sang running: không bị ghi đè lại thành running', async () => {
  const id = 'r-overwrite'
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'queued', parkReason: 'budget', title: 'x' })
  const spy = vi.spyOn(rt.projector as unknown as { closeBudgetCards(...a: unknown[]): Promise<void> }, 'closeBudgetCards')
    .mockImplementationOnce(async () => { await db.update(schema.run).set({ status: 'failed' }).where(eq(schema.run.id, id)) })
  try { await rt.projector.handle({ type: 'event.durable', eventType: 'turn/start', botId: 'b1', runId: id } as never) } finally { spy.mockRestore() }
  expect(await runStatus(id)).toBe('failed')
})

test('tin đặt mục tiêu của runner đã mất tới muộn: thẻ ở "đã dừng", không quay mãi', async () => {
  await rt.projector.handle({ type: 'goal', phase: 'start', goalId: 'g-late', objective: 'muộn', round: 0, maxRounds: 5, state: 'running', botId: 'b1' } as never, () => true)
  expect(rt.projector.hasRunningGoalInSpace('s1')).toBe(false)
})

test('stop() của runner đã chết vì tín hiệu (SIGKILL, OOM) trả về ngay, không chờ sự kiện exit đã qua', async () => {
  await db.insert(schema.run).values({ id: 'r-sig', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-sig', text: 'xin chào', mode: 'followup' })
  await vi.waitFor(async () => expect(await runStatus('r-sig')).toBe('completed'), { timeout: 15_000, interval: 50 })
  const { proc } = (rt.supervisor as unknown as { live: Map<string, { proc: { pid: number; stop(): Promise<void> } }> }).live.get('space:s1')!
  process.kill(proc.pid, 'SIGKILL')
  await vi.waitFor(() => expect(rt.supervisor.runnerOf('s1')).toBeUndefined(), { timeout: 15_000, interval: 20 })
  const done = await Promise.race([proc.stop().then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 5_000))])
  expect(done, 'stop() không trả về').toBe(true)
})

test('saveUploads: ghi lỗi hoặc tệp đã xoá thì có dòng báo trong lời nhắn, không nuốt im', async () => {
  const meta = await db.transaction((tx) => putFile(tx, master, { botId: 'b1', name: 'bao cao.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: 'u1' }))
  const sup = new Supervisor({ db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1, hub: {} as never, projector: {} as never, writeToMachine: async () => { throw new HandError('MACHINE_OFFLINE', 'Máy đang tắt') } })
  const up = await (sup as unknown as { saveUploads(botId: string, files: Array<{ id: string; name: string }>): Promise<{ paths: string[]; failed: string[] }> }).saveUploads('b1', [{ id: meta.id, name: meta.name }, { id: 'khong-co', name: 'mat.pdf' }])
  expect(up.paths).toEqual([])
  expect(up.failed).toEqual(['[Tệp bao cao.txt chưa lưu được vào máy: Máy đang tắt]', '[Tệp mat.pdf chưa lưu được vào máy: tệp đã bị xoá]'])
})

test('saveUploads: lỗi thô của DB không vào lời nhắn; bấm Dừng giữa lúc chép thì tín hiệu huỷ tới máy', async () => {
  const meta = await db.transaction((tx) => putFile(tx, master, { botId: 'b1', name: 'a.txt', mime: 'text/plain', data: Buffer.from('x'), createdBy: 'u1' }))
  type Save = { saveUploads(botId: string, files: Array<{ id: string; name: string }>, write?: undefined, stopped?: () => Promise<boolean>): Promise<{ paths: string[]; failed: string[] }> }
  const make = (writeToMachine: (b: string, rel: string, f: ChunkedFile, signal?: AbortSignal) => Promise<void>) =>
    new Supervisor({ db, master, dataDir: '', gatewayUrl: '', idleMs: 60_000, turnTimeoutMs: 1, hub: {} as never, projector: {} as never, writeToMachine }) as unknown as Save
  const raw = await make(async () => { throw new Error('duplicate key value violates unique constraint "x"') }).saveUploads('b1', [{ id: meta.id, name: meta.name }])
  expect(raw.failed).toEqual(['[Tệp a.txt chưa lưu được vào máy: lỗi khi chép tệp, thử lại sau]'])
  let seen: AbortSignal | undefined
  const stopped = await make(async (_b, _rel, f, signal) => { seen = signal; for await (const _ of f.chunks) { /* chép */ } }).saveUploads('b1', [{ id: meta.id, name: meta.name }], undefined, async () => true)
  expect([stopped.paths, seen?.aborted]).toEqual([[], true])
})
