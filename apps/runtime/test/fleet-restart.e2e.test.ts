// Khởi động lại runtime khi lượt đang chạy có thẻ chờ: runner cũ không còn, lời chờ thẻ trong bộ nhớ cũng mất.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { addBotMessage, appendMessage, botsWaiting, listMessages, schema, seal, unwrapSpaceKey } from '@aris/db'
import { startRuntime } from '../src/index.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'
import { RunnerHub } from '../src/hub.ts'
import { BotMessages } from '../src/bots/messages.ts'
import { Projector } from '../src/projector.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
let again: Awaited<ReturnType<typeof startRuntime>>
const cardsOf = async (threadId = 'th1') => (await h.db.transaction((tx) => listMessages(tx, h.master, { threadId, limit: 50 }))).flatMap((m) => m.blocks).flatMap((b) => (b.type === 'card' ? [b.card] : []))
const waitingBots = () => h.db.transaction((tx) => botsWaiting(tx, h.master, ['s1']))

beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', modelProvider: 'c1', modelId: 'mock-a' })
  await h.db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
})
afterAll(async () => { await again?.close(); await h?.close() })

test('dựng lại runtime khi thẻ đang chờ: lượt thành lỗi, thẻ đóng, lượt bot giao tiếp theo chạy được, botsWaiting rỗng', async () => {
  // Lượt thật đang chờ thẻ duyệt.
  h.mock.script({ when: h.said('đổi tên đi'), reply: { toolCall: { name: 'update_bot_settings', args: { name: 'Tên Mới' } } } })
  const from = h.cards.length
  await h.prompt('r-cho', 'đổi tên đi')
  await h.waitingCard('update_bot_settings', from)
  await h.runIs('r-cho', 'running')
  // Thêm thẻ hỏi của cùng lượt, và một việc do bot khác giao đang xếp hàng sau lượt đó.
  const ask = { kind: 'ask', id: 'hoi-1', botId: 'b1', question: 'Chọn gì?', options: [], multiple: false, allowText: true, state: 'waiting', since: new Date().toISOString() }
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'bot', runId: 'r-cho', blocks: [{ type: 'card', card: ask }] }))
  await h.db.insert(schema.run).values([
    { id: 'r-giao', orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2', status: 'completed' },
    { id: 'r-nhan', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting', trigger: 'bot_message', quiet: true },
  ])
  await h.db.transaction((tx) => addBotMessage(tx, h.master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b2', toBotId: 'b1', fromRunId: 'r-giao', toRunId: 'r-nhan', text: 'việc sau khởi động', at: new Date() }))
  h.mock.script({ when: (r) => r.lastUserText.includes('việc sau khởi động'), reply: { text: 'XONG_VIEC_GIAO' } })
  expect((await waitingBots()).map((w) => w.botId)).toEqual(['b1'])

  // Thẻ duyệt nối lại được thì lượt đỗ (parking.e2e.test.ts). Ở đây giữ đường cũ: thẻ không nối lại được (như thẻ của subagent) thì lượt lỗi và thẻ đóng.
  await h.db.update(schema.approvalDecision).set({ resumable: false }).where(eq(schema.approvalDecision.runId, 'r-cho'))
  // Runtime chết: runner mất, bộ nhớ của runtime cũ không còn liên quan. Runtime mới mở trên cùng DB.
  await h.rt.supervisor.stopAll()
  again = await startRuntime({ db: h.db, master: h.master, dataDir: mkdtempSync(join(tmpdir(), 'aris-restart-')), gatewayUrl: h.mock.url, internalSecret: 's', routineTickMs: 3_600_000, turnTimeoutMs: 1_000 })

  await h.runIs('r-cho', 'failed')
  expect((await h.runOf('r-cho'))?.error).toMatchObject({ message: expect.stringContaining('khởi động lại') })
  await h.until(async () => (await waitingBots()).length === 0, 10_000)
  const cards = await cardsOf()
  expect(cards.find((c) => c.kind === 'tool-approval' && c.tool === 'update_bot_settings')).toMatchObject({ state: 'cancelled', cancelReason: 'restart' })
  expect(cards.find((c) => c.id === 'hoi-1')).toMatchObject({ state: 'stale' })
  // Lượt lỗi không còn chặn hàng.
  await h.runIs('r-nhan', 'completed')
  // Kết quả ghi ngay sau khi lượt đổi trạng thái, không cùng lúc.
  await h.until(async () => (await h.db.select().from(schema.botMessage).where(eq(schema.botMessage.toRunId, 'r-nhan')))[0]?.resultStatus === 'completed')
  // Bấm thẻ cũ trên runtime mới: không còn gì để trả lời, và không kẹt lượt.
  await expect(again.human.answer({ cardId: 'hoi-1', userId: 'u1', answer: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
}, 120_000)

test('sweep: thẻ waiting không còn ai chờ được thì không miễn quá giờ; lượt lỗi và thẻ đóng', async () => {
  await h.db.insert(schema.run).values({ id: 'r-treo', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', startedAt: new Date(Date.now() - 60_000) })
  const card = { kind: 'ask', id: 'hoi-treo', botId: 'b1', question: 'Treo?', options: [], multiple: false, allowText: true, state: 'waiting', since: new Date().toISOString() }
  await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: 'th1', role: 'bot', runId: 'r-treo', blocks: [{ type: 'card', card }] }))
  await again.supervisor.sweep()
  expect((await h.runOf('r-treo'))?.status).toBe('failed')
  expect((await cardsOf()).find((c) => c.id === 'hoi-treo')).toMatchObject({ state: 'stale' })
  expect(await waitingBots()).toEqual([])
}, 60_000)

test('sweep: thẻ còn người chờ được thật (gate còn trong bộ nhớ) thì vẫn giữ lượt, kể cả quá giờ', async () => {
  h.mock.script({ when: h.said('đổi tên lần hai'), reply: { toolCall: { name: 'update_bot_settings', args: { name: 'Tên Hai' } } } })
  await h.db.insert(schema.run).values({ id: 'r-song', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await again.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-song', text: 'đổi tên lần hai', mode: 'followup' })
  await h.until(async () => (await waitingBots()).length === 1)
  await h.runIs('r-song', 'running')
  await new Promise((r) => setTimeout(r, 1_200))
  await again.supervisor.sweep()
  expect((await h.runOf('r-song'))?.status).toBe('running')
  const [w] = await waitingBots()
  const card = (await cardsOf()).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  expect(w?.tool).toBe('update_bot_settings')
  await again.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
  await h.runIs('r-song', 'completed')
}, 60_000)

/** Bộ riêng cho mỗi bài: tắt runtime của harness rồi tự mở runtime kế trên cùng DB. */
async function restartWorld() {
  const x = await startSubagentHarness()
  const boot = () => startRuntime({ db: x.db, master: x.master, dataDir: mkdtempSync(join(tmpdir(), 'aris-restart-')), gatewayUrl: x.mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  return { ...x, boot }
}

test('khởi động lại lúc bot nhận việc đang chạy: lượt nhận kết quả chỉ gửi một lần', async () => {
  const x = await restartWorld()
  await x.rt.close()
  await x.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', modelProvider: 'c1', modelId: 'mock-a' })
  await x.db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  await x.db.insert(schema.run).values([
    { id: 'r-giao', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'completed', endedAt: new Date() },
    { id: 'r-nhan', orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2', trigger: 'bot_message', status: 'running', startedAt: new Date() },
  ])
  await x.db.transaction((tx) => addBotMessage(tx, x.master, { orgId: 'o1', spaceId: 's1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', fromRunId: 'r-giao', toRunId: 'r-nhan', text: 'việc đang dở' }))
  const send = vi.spyOn(RunnerHub.prototype, 'send')
  const next = await x.boot()
  try {
    await next.started
    const replies = async () => (await x.db.select().from(schema.run).where(eq(schema.run.botId, 'b1'))).filter((r) => r.trigger === 'bot_message')
    await x.until(async () => (await replies())[0]?.status === 'completed')
    const [reply] = await replies()
    expect(send.mock.calls.filter(([, m]) => (m as { type: string; runId?: string }).type === 'session.prompt' && (m as { runId?: string }).runId === reply!.id)).toHaveLength(1)
  } finally { send.mockRestore(); await next.close(); await x.close() }
}, 120_000)

test('tắt êm lúc routine đang mở runner: khởi động lại thì routine không kẹt queued, phiên vẫn nhận lượt', async () => {
  const x = await restartWorld()
  const key = unwrapSpaceKey(x.master, (await x.db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
  await x.db.insert(schema.routine).values({ id: 'rt1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'R', instruction: seal(key, 'việc theo lịch', 'routine:rt1:s1'), trigger: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1', nextRunAt: new Date(Date.now() - 1000) })
  const runs = () => x.db.select().from(schema.run).where(eq(schema.run.botId, 'b1'))
  const tick = x.rt.scheduler.tick()
  await vi.waitFor(async () => expect((await runs())[0]?.status).toBe('queued'), { timeout: 20_000, interval: 5 })
  await x.rt.close(); await tick
  const next = await x.boot()
  try {
    await next.started
    await x.db.insert(schema.run).values({ id: 'r-sau', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' })
    await next.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-sau', text: 'việc sau', mode: 'queue' })
    await x.until(async () => (await runs()).every((r) => r.status !== 'queued' && r.status !== 'waiting' && r.status !== 'running'))
  } finally { await next.close(); await x.close() }
}, 120_000)

/** Runtime chết đột ngột đúng lúc lượt đã rời hàng (`queued`) mà chưa tới runner: dựng trạng thái đó trong DB, mở runtime mới, gửi thêm một lượt của phiên. */
async function crashWhileQueued(leave: (x: Awaited<ReturnType<typeof restartWorld>>) => Promise<string>) {
  const x = await restartWorld()
  await x.rt.close()
  const runId = await leave(x)
  await x.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, runId))
  const send = vi.spyOn(RunnerHub.prototype, 'send')
  const next = await x.boot()
  try {
    await next.started
    await x.db.insert(schema.run).values({ id: 'r-sau', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'waiting' })
    void next.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-sau', text: 'việc sau', mode: 'queue' })
    await x.runIs(runId, 'completed')
    await x.runIs('r-sau', 'completed')
    const sentTo = (id: string) => send.mock.calls.filter(([, m]) => (m as { type: string }).type === 'session.prompt' && (m as { runId?: string }).runId === id)
    expect(sentTo(runId)).toHaveLength(1)
    expect(sentTo('r-sau')).toHaveLength(1)
  } finally { send.mockRestore(); await next.close(); await x.close() }
}

test('runtime chết lúc lượt routine đang chờ gửi: chạy lại một lần, lượt sau chạy bình thường', async () => {
  await crashWhileQueued(async (x) => {
    const key = unwrapSpaceKey(x.master, (await x.db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
    await x.db.insert(schema.routine).values({ id: 'rt1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'R', instruction: seal(key, 'việc theo lịch', 'routine:rt1:s1'), trigger: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1', nextRunAt: new Date(Date.now() + 3_600_000) })
    await x.db.insert(schema.run).values({ id: 'r-lich', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', trigger: 'routine', status: 'waiting' })
    await x.db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: 'rt1', runId: 'r-lich', scheduledFor: new Date(), status: 'running', trigger: 'schedule' })
    return 'r-lich'
  })
}, 120_000)

test('runtime chết lúc lượt nhắc đang chờ gửi: chạy lại một lần, lượt sau chạy bình thường', async () => {
  await crashWhileQueued(async (x) => {
    await x.db.insert(schema.run).values({ id: 'r-goc', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1', status: 'completed', endedAt: new Date() })
    // Hàng trong bộ nhớ của tiến trình cũ mất theo nó: supervisor nhận mà không gửi.
    const dead = new BotMessages({ db: x.db, master: x.master, projector: new Projector(x.db, x.master), groups: { readInto: async () => '', cancelPendingRun: async () => true, gone: async () => null }, supervisor: { prompt: async () => {} }, redact: async () => (t) => t })
    return (await dead.nudge('r-goc', '[Aris nhắc] Hãy nói rõ phần nào chưa xong.'))!
  })
}, 120_000)
