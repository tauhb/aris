// apps/runtime/test/group-wake.e2e.test.ts
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { advanceParkedRun, appendMessage, settleParked, parkRun, readMessage, recordDecision, schema, wakeTextOfRun } from '@aris/db'
import { groupRoutes } from '../src/bots/group-routes.ts'
import { NEXT_READ, READ_CHARS } from '../src/bots/group-window.ts'
import { Groups } from '../src/bots/groups.ts'
import { groupSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
// Kỳ quét đặt rất dài: hàng phải tự xả, không để quét 60 giây cứu lượt kẹt thành âm tính giả.
beforeAll(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) })
afterAll(async () => { await h.close() })

// wakeUser: ghi tin người và một lượt `waiting` cho từng bot như API làm, rồi gọi rt.groups.wake. Trả seq, runIds.
const textIncludes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)
const asked = (s: string) => h.mock.requests.filter((r) => textIncludes(s)(r))
const NO_NEW = 'Không có tin mới trong nhóm'
const sessionOf = (botId: string) => groupSession(botId, h.threadId)
const setStatus = (id: string, status: string) => h.db.update(schema.run).set({ status }).where(eq(schema.run.id, id))
const readSeqOf = async (botId: string) => (await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, botId)))[0]!.readSeq
/** Groups mới như vừa khởi động, trên supervisor thật của runtime: chống trùng và nối lại kiểm được, không đua với khối khởi động. */
const freshGroups = () => new Groups({ db: h.db, master: h.master, projector: h.rt.projector, supervisor: h.rt.supervisor })
/** Groups trên supervisor giả chỉ ghi lại lời gọi prompt. */
const stubGroups = (prompt: (p: { runId: string; text: string; mode: string; onStart?: () => Promise<unknown> }) => Promise<void>) =>
  new Groups({ db: h.db, master: h.master, projector: h.rt.projector, supervisor: { prompt, cancel: async () => ({ liveSubagents: 0, failedStale: 0 }), memoryChanged: () => {}, whenNoTurn: async () => true, closeSession: async () => true } as never })

test('hai bot chạy song song, mỗi bot đọc tin và trả lời vào nhóm', async () => {
  h.mock.script({ when: textIncludes('hỏi cả hai'), delayMs: 1500, reply: { text: 'TRA-LOI' } })
  const w = await h.wakeUser('hỏi cả hai', ['b1', 'b2'])
  await h.until(async () => (await h.db.select().from(schema.run).where(eq(schema.run.threadId, h.threadId))).filter((r) => w.runIds.includes(r.id) && r.status === 'running').length === 2)
  await Promise.all(w.runIds.map((r) => h.done(r)))
  expect(JSON.stringify(await h.msgs(h.threadId)).match(/TRA-LOI/g)?.length).toBe(2)
})

test('tin mới khi bot đang chạy thì lái đúng lượt của bot đó, bot kia không nhận', async () => {
  h.mock.script({ when: textIncludes('việc dài'), delayMs: 3000, reply: { text: 'XONG-DAI' } })
  // Cả hai bot cùng đang chạy: lái nhầm phiên thì tin rơi sang bot kia.
  const a = await h.wakeUser('việc dài', ['b1', 'b2'])
  await h.until(async () => (await h.statusOf(a.runIds[0]!)) === 'running' && (await h.statusOf(a.runIds[1]!)) === 'running')
  h.mock.script({ when: textIncludes('chen thêm'), reply: { text: 'ĐÃ-THẤY-CHEN' } })
  await h.steerUser('chen thêm', 'b1', a.runIds[0]!)
  await Promise.all(a.runIds.map((r) => h.done(r)))
  const carrying = h.mock.requests.filter((r) => JSON.stringify(r.body.messages).includes('chen thêm'))
  expect(carrying.filter((r) => JSON.stringify(r.body).includes('CHI-DAN-An')).length).toBeGreaterThan(0)
  expect(carrying.filter((r) => JSON.stringify(r.body).includes('CHI-DAN-Binh'))).toEqual([])
})

test('lái vào lượt đang chạy của người khác: lượt đã đỗ cùng phiên còn đỗ, thẻ của nó còn mở', async () => {
  // Lượt A đã đỗ, dựng như projector và gate ghi: thẻ trong nhóm, quyết định `ask` nối lại được, rồi parkRun.
  const a = await h.seedWake('việc của A', ['b1'])
  const runA = a.runIds[0]!
  await h.db.update(schema.groupMember).set({ readSeq: a.seq }).where(eq(schema.groupMember.botId, 'b1'))
  const card = await h.db.transaction((tx) => appendMessage(tx, h.master, { threadId: h.threadId, role: 'bot', runId: runA, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'k', tool: 'shell', state: 'waiting' } }] }))
  await recordDecision(h.db as never, h.master, { spaceId: 's1', botId: 'b1', runId: runA, toolCallId: 'do-a', tool: 'shell', summary: 'việc A', verdict: 'ask', source: 'mode', actionHash: 'xa', resumable: true, cardMessageId: card.id })
  expect(await h.db.transaction((tx) => parkRun(tx, { runId: runA }))).toBe(true)
  h.mock.script({ when: textIncludes('việc của B'), delayMs: 3000, reply: { text: 'XONG-B' } })
  const b = await h.wakeUser('việc của B', ['b1'])
  await h.until(async () => (await h.statusOf(b.runIds[0]!)) === 'running')
  expect(await h.statusOf(runA)).toBe('parked')
  await h.steerUser('B nhắn chen', 'b1', b.runIds[0]!)
  await h.done(b.runIds[0]!)
  expect(h.mock.requests.some((r) => JSON.stringify(r.body.messages).includes('B nhắn chen'))).toBe(true)
  expect(await h.statusOf(runA)).toBe('parked')
  const [open] = await h.db.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, card.id))
  expect(open!.closedAt).toBeNull()
  expect((await h.db.transaction((tx) => readMessage(tx, h.master, card.id)))!.blocks[0]).toMatchObject({ card: { state: 'waiting' } })
  await setStatus(runA, 'cancelled')
})

test('khởi động lại: lượt waiting và queued của người được gửi lại, không mất tin', async () => {
  h.mock.script({ when: textIncludes('trước khi tắt'), reply: { text: 'SAU-KHI-BẬT-LẠI' } })
  const w = await h.seedWake('trước khi tắt', ['b1']) // chỉ ghi DB, không gọi wake, như runtime chết ngay sau khi API ghi
  await h.db.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, w.runIds[0]!))
  const again = await h.restart()
  await h.done(w.runIds[0]!)
  await again.close()
  expect(JSON.stringify(await h.msgs(h.threadId))).toContain('SAU-KHI-BẬT-LẠI')
})

test('Dừng cả nhóm huỷ mọi lượt, Dừng một bot chỉ huỷ bot đó', async () => {
  h.mock.script({ when: textIncludes('dừng tôi'), delayMs: 5000, reply: { text: 'KHÔNG-ĐƯỢC-THẤY' } })
  const w = await h.wakeUser('dừng tôi', ['b1', 'b2'])
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'running' && (await h.statusOf(w.runIds[1]!)) === 'running')
  await h.rt.groups.stop({ threadId: h.threadId, botId: 'b1' })
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'cancelled')
  expect(await h.statusOf(w.runIds[1]!)).toBe('running')
  await h.rt.groups.stop({ threadId: h.threadId })
  await h.until(async () => (await h.statusOf(w.runIds[1]!)) === 'cancelled')
})

test('Dừng nhóm huỷ cả lượt chờ ghi sau lúc API huỷ, kèm sự kiện; Dừng một bot chỉ huỷ lượt chờ của bot đó', async () => {
  // Lượt waiting ghi vào khe giữa lúc API huỷ lượt chờ và lúc runtime dừng phiên, như message_bot của bot đang chạy.
  const one = await h.seedWake('ghi trong khe một bot', ['b1', 'b2'])
  await h.db.update(schema.run).set({ trigger: 'bot_message' }).where(inArray(schema.run.id, one.runIds))
  await h.rt.groups.stop({ threadId: h.threadId, botId: 'b2' })
  expect([await h.statusOf(one.runIds[0]!), await h.statusOf(one.runIds[1]!)]).toEqual(['waiting', 'cancelled'])
  await h.rt.groups.stop({ threadId: h.threadId })
  expect(await h.statusOf(one.runIds[0]!)).toBe('cancelled')
  expect(await h.db.select().from(schema.event).where(and(inArray(schema.event.runId, one.runIds), eq(schema.event.type, 'run.cancelled')))).toHaveLength(2)
})

test('Dừng nhóm đúng lúc thẻ đỗ vừa được duyệt: lượt từng đỗ bị huỷ, lượt của tin gửi sau Dừng được giữ', async () => {
  const old = (await h.seedWake('việc cũ chờ duyệt', ['b2'])).runIds[0]!
  await setStatus(old, 'running')
  const card = await h.db.transaction(async (tx) => {
    const m = await appendMessage(tx, h.master, { threadId: h.threadId, role: 'bot', runId: old, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'shell' } }] })
    const d = await recordDecision(tx, h.master, { spaceId: 's1', botId: 'b2', runId: old, toolCallId: 'dung-do', tool: 'shell', summary: 'việc cũ', verdict: 'ask', source: 'mode', actionHash: 'x', resumable: true, cardMessageId: m.id })
    expect(await parkRun(tx, { runId: old })).toBe(true)
    return d.id
  })
  const sup = h.rt.supervisor, cancel = sup.cancel.bind(sup)
  let next = ''
  const spy = vi.spyOn(sup, 'cancel').mockImplementation(async (...x) => {
    // Người duyệt bấm trước khi runtime kịp đóng thẻ đỗ.
    await h.db.transaction(async (tx) => { await settleParked(tx, { id: card, verdict: 'allow', source: 'user', decidedBy: 'u1' }); expect(await advanceParkedRun(tx, old)).toBe('resume') })
    const r = await cancel(...x)
    next = (await h.seedWake('tin sau Dừng', ['b2'])).runIds[0]!
    return r
  })
  try { await h.rt.groups.stop({ threadId: h.threadId, botId: 'b2' }) } finally { spy.mockRestore() }
  expect([await h.statusOf(old), await h.statusOf(next)]).toEqual(['cancelled', 'waiting'])
  await setStatus(next, 'cancelled')
})

test('lượt bị huỷ lúc còn trong hàng không đẩy read_seq', async () => {
  const before = (await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, 'b2')))[0]!.readSeq
  const w = await h.seedWake('huỷ khi chờ', ['b2'])
  await h.db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, w.runIds[0]!))
  await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b2', runId: w.runIds[0]!, mode: 'new' }] })
  await h.until(async () => h.rt.supervisor.waitingOf(sessionOf('b2')) === 0)
  expect((await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, 'b2')))[0]!.readSeq).toBe(before)
})

test('lượt đã failed trước khi hàng xả (API báo không đánh thức được) thì không prompt nào tới runner', async () => {
  const hub = (h.rt.supervisor as unknown as { o: { hub: { send(scopeId: string, m: { type: string; runId?: string }): boolean } } }).o.hub
  const send = vi.spyOn(hub, 'send')
  try {
    const before = await readSeqOf('b2')
    const w = await h.seedWake('đã báo lỗi', ['b2'])
    // API đánh failed lượt waiting khi lời đánh thức lỗi, nhưng runtime có thể đã nhận (timeout giả).
    await setStatus(w.runIds[0]!, 'failed')
    await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b2', runId: w.runIds[0]!, mode: 'new' }] })
    await h.until(async () => h.rt.supervisor.waitingOf(sessionOf('b2')) === 0)
    await new Promise((ok) => setTimeout(ok, 300))
    expect(send.mock.calls.filter(([, m]) => m.type === 'session.prompt' && m.runId === w.runIds[0])).toEqual([])
    expect(await h.statusOf(w.runIds[0]!)).toBe('failed')
    expect(await readSeqOf('b2')).toBe(before)
  } finally { send.mockRestore() }
})

test('lưu trữ bot: lượt còn trong hàng bị huỷ, không chạy khi hàng xả', async () => {
  h.mock.script({ when: textIncludes('đang bận trước lưu trữ'), delayMs: 5000, reply: { text: 'KHÔNG-ĐƯỢC-THẤY-3' } })
  const busy = await h.wakeUser('đang bận trước lưu trữ', ['b2'])
  await h.until(async () => (await h.statusOf(busy.runIds[0]!)) === 'running')
  const w = await h.wakeUser('bot sắp lưu trữ', ['b2'])
  expect(h.rt.supervisor.waitingOf(sessionOf('b2'))).toBe(1)
  await h.rt.groups.stopBot('b2')
  expect(await h.statusOf(w.runIds[0]!)).toBe('cancelled')
  await h.until(async () => (await h.statusOf(busy.runIds[0]!)) === 'cancelled')
  await h.until(() => h.rt.supervisor.waitingOf(sessionOf('b2')) === 0, 10_000)
  expect(asked('bot sắp lưu trữ')).toEqual([])
})

test('bot rời nhóm còn lượt trong hàng: lượt thành cancelled kèm sự kiện, không phải failed', async () => {
  const w = await h.seedWake('rời khi còn chờ', ['b2'])
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  expect(await h.statusOf(w.runIds[0]!)).toBe('cancelled')
  expect(await h.db.select().from(schema.event).where(and(eq(schema.event.runId, w.runIds[0]!), eq(schema.event.type, 'run.cancelled')))).toHaveLength(1)
})

test('bot rời nhóm: changed dừng phiên nhóm của nó', async () => {
  h.mock.script({ when: textIncludes('sắp rời'), delayMs: 5000, reply: { text: 'KHÔNG-ĐƯỢC-THẤY-2' } })
  const w = await h.wakeUser('sắp rời', ['b2'])
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'running')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'cancelled')
})

test('lượt huỷ trong hàng không giữ lượt mới phía sau: Dừng xong nhắn tiếp bot vẫn trả lời', async () => {
  const session = sessionOf('b1')
  h.mock.script({ when: textIncludes('đang bận lâu'), delayMs: 1500, reply: { text: 'XONG-BẬN' } })
  const busy = await h.wakeUser('đang bận lâu', ['b1'])
  await h.until(async () => (await h.statusOf(busy.runIds[0]!)) === 'running')
  // Hai lượt xếp sau rồi bị huỷ khi còn trong hàng, như API làm lúc bấm Dừng.
  const a = await h.wakeUser('xếp một', ['b1']), b = await h.wakeUser('xếp hai', ['b1'])
  await h.db.update(schema.run).set({ status: 'cancelled' }).where(inArray(schema.run.id, [a.runIds[0]!, b.runIds[0]!]))
  await h.done(busy.runIds[0]!)
  // Hạn ngắn hơn chu kỳ quét 60 giây của supervisor: hàng phải tự xả, không đợi quét cứu.
  await h.until(() => h.rt.supervisor.waitingOf(session) === 0, 10_000)
  h.mock.script({ when: textIncludes('nhắn tiếp'), reply: { text: 'VẪN-TRẢ-LỜI' } })
  const next = await h.wakeUser('nhắn tiếp', ['b1'])
  await h.done(next.runIds[0]!, 10_000)
  expect(JSON.stringify(await h.msgs(h.threadId))).toContain('VẪN-TRẢ-LỜI')
})

test('route nội bộ /internal/groups cần khoá bí mật và gọi đúng hàm', async () => {
  const post = (path: string, body: unknown, secret?: string) => fetch(`${h.rt.internalUrl}/internal/groups/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { 'x-aris-internal': secret } : {}) }, body: JSON.stringify(body) })
  expect((await post('stop', { threadId: h.threadId })).status).toBe(403)
  const stop = await post('stop', { threadId: h.threadId, botId: 'b1' }, 'bi-mat')
  expect(stop.status).toBe(200)
  expect(await stop.json()).toEqual({ liveSubagents: 0, failedStale: 0 })
  expect((await post('changed', { threadId: h.threadId, removed: [] }, 'bi-mat')).status).toBe(200)
  expect((await post('stop-bot', { botId: 'b1' }, 'bi-mat')).status).toBe(200)
  h.mock.script({ when: textIncludes('qua route'), reply: { text: 'ĐÃ-QUA-ROUTE' } })
  const w = await h.seedWake('qua route', ['b1'])
  const wake = await post('wake', { threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId: w.runIds[0], mode: 'new' }] }, 'bi-mat')
  expect(wake.status).toBe(202)
  await h.done(w.runIds[0]!)
})

test('resume và wake cùng một lượt: chỉ gửi một lần, không có tin rác', async () => {
  h.mock.script({ when: textIncludes('đua nối lại'), reply: { text: 'MỘT-LẦN' } })
  const junkBefore = asked(NO_NEW).length
  const g = freshGroups()
  const w = await h.seedWake('đua nối lại', ['b1'])
  await Promise.all([g.resume(), g.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId: w.runIds[0]!, mode: 'new' }] })])
  await h.done(w.runIds[0]!)
  await new Promise((ok) => setTimeout(ok, 800)) // lần gửi thừa là followup, tới model ngay sau lượt đầu
  expect(asked('đua nối lại')).toHaveLength(1)
  expect(asked(NO_NEW).length).toBe(junkBefore)
})

test('resume không hồi sinh lượt bị huỷ giữa lúc chụp danh sách và lúc gửi lại', async () => {
  const a = await h.seedWake('nối một', ['b1']), b = await h.seedWake('nối hai', ['b1'])
  const sent: string[] = []
  // Lượt đầu đang được gửi lại thì người bấm Dừng lượt sau: danh sách đã chụp còn lượt sau.
  const g = stubGroups(async (p) => { sent.push(p.runId); await setStatus(b.runIds[0]!, 'cancelled') })
  await g.resume()
  expect(sent).toEqual([a.runIds[0]])
  expect(await h.statusOf(b.runIds[0]!)).toBe('cancelled')
  await setStatus(a.runIds[0]!, 'cancelled')
})

test('resume không gửi lại lượt từng đỗ: lượt đó do đường nối lại lượt đỗ chạy tiếp', async () => {
  const a = await h.seedWake('nối lượt đỗ', ['b1']), b = await h.seedWake('nối lượt thường', ['b1'])
  const [run] = await h.db.select().from(schema.run).where(eq(schema.run.id, a.runIds[0]!))
  await h.db.insert(schema.approvalDecision).values({ id: `d-${run!.id}`, orgId: run!.orgId, spaceId: run!.spaceId, botId: 'b1', runId: run!.id, toolCallId: 'c', tool: 'shell', summary: 'x', verdict: 'allow', source: 'user', parkedAt: new Date(), decidedAt: new Date() })
  const sent: string[] = []
  await stubGroups(async (p) => { sent.push(p.runId) }).resume()
  expect(sent).toEqual([b.runIds[0]])
  await setStatus(a.runIds[0]!, 'cancelled'); await setStatus(b.runIds[0]!, 'cancelled')
})

test('nối lại lượt queued đã đẩy read_seq: tin cuối vẫn vào prompt, read_seq không lùi', async () => {
  h.mock.script({ when: textIncludes('đã đọc trước khi chết'), reply: { text: 'ĐỌC-LẠI-ĐƯỢC' } })
  const w = await h.seedWake('đã đọc trước khi chết', ['b1'])
  await h.db.update(schema.groupMember).set({ readSeq: w.seq }).where(eq(schema.groupMember.botId, 'b1'))
  await setStatus(w.runIds[0]!, 'queued')
  await freshGroups().resume()
  await h.done(w.runIds[0]!)
  expect(asked('đã đọc trước khi chết')).toHaveLength(1)
  expect(await readSeqOf('b1')).toBe(w.seq)
})

test('nối lại lượt waiting không đọc lại tin cũ: chỉ lượt queued mới có thể đã đẩy read_seq', async () => {
  const w = await h.seedWake('chờ mà đã đọc', ['b1'])
  await h.db.update(schema.groupMember).set({ readSeq: w.seq }).where(eq(schema.groupMember.botId, 'b1'))
  let text: unknown
  // Như drain thật: đổi waiting→queued rồi mới gọi onStart.
  await stubGroups(async (p) => { await setStatus(p.runId, 'queued'); text = await p.onStart?.() }).resume()
  expect(text).toContain(NO_NEW)
  await setStatus(w.runIds[0]!, 'cancelled')
})

test('lái lần sau không có tin mới thì không gửi gì thêm', async () => {
  const w = await h.seedWake('lái một lần', ['b1'])
  const texts: string[] = []
  const g = stubGroups(async (p) => { texts.push(p.text) })
  const steer = { threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId: w.runIds[0]!, mode: 'steer' as const }] }
  await g.wake(steer)
  await g.wake(steer)
  expect(texts).toHaveLength(1)
  expect(texts[0]).toContain('lái một lần')
  await setStatus(w.runIds[0]!, 'cancelled')
})

test('Dừng nhóm của bot đã đổi sang CLI không đụng phiên CLI riêng của bot', async () => {
  const agents = (h.rt.supervisor as unknown as { o: { agents: { cancel(botId: string): Promise<void> } } }).o.agents
  const cancel = vi.spyOn(agents, 'cancel')
  await h.db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, 'b1'))
  try {
    await h.rt.groups.stop({ threadId: h.threadId, botId: 'b1' })
    expect(cancel).not.toHaveBeenCalled()
  } finally {
    cancel.mockRestore()
    await h.db.update(schema.bot).set({ engine: 'dsh' }).where(eq(schema.bot.id, 'b1'))
  }
})

test('route wake: lỗi của wake chạy nền được ghi log, không thành rejection trôi nổi', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const app = groupRoutes({ wake: async () => { throw new Error('hỏng') }, stop: async () => ({ liveSubagents: 0, failedStale: 0 }), stopBot: async () => {}, changed: async () => {} }, { route: async () => {} })
  const res = await app.request('/wake', { method: 'POST', body: JSON.stringify({ threadId: 't', seq: 1, wakes: [] }) })
  expect(res.status).toBe(202)
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[group] wake:', 'hỏng'))
  log.mockRestore()
})

/** Nhật ký chọn bot của một tin, như API ghi: tin này đã gọi các lượt `runIds`. */
const logRoute = async (seq: number, runIds: string[]) => {
  const [m] = await h.db.select().from(schema.message).where(and(eq(schema.message.threadId, h.threadId), eq(schema.message.seq, seq)))
  await h.db.insert(schema.groupRoute).values({ messageId: m!.id, orgId: 'o1', spaceId: 's1', threadId: h.threadId, status: 'decided', stage: 'rule', reason: 'direct', selectedBotIds: ['b2'], runIds })
}

test('GĐ 2: lượt xếp sau vẫn thấy tin đánh thức nó dù lượt trước đã đọc làm ngữ cảnh', async () => {
  const hold = await h.holdQueue('b1', h.threadId)
  const first = await h.wakeUser('việc của người thứ nhất', ['b1'])
  const second = await h.wakeUser('việc của người thứ hai', ['b1'])
  await hold.release()
  await Promise.all([...first.runIds, ...second.runIds].map((r) => h.done(r)))
  const last = h.mock.requests.filter((r) => r.lastRole === 'user').at(-1)!
  expect(last.lastUserText).toContain('việc của người thứ hai')
  expect(last.lastUserText).not.toContain(NO_NEW)
})

test('GĐ 2: nối lại lượt chờ sau khởi động lại mang đủ các tin đã gọi nó, lấy từ group_route', async () => {
  const w = await h.seedWake('tin trước khi tắt máy', ['b2'])
  const more = await h.seedUser('nhắn thêm vào lượt đang chờ')
  await logRoute(w.seq, w.runIds); await logRoute(more.seq, w.runIds)
  await h.db.update(schema.groupMember).set({ readSeq: more.seq }).where(eq(schema.groupMember.botId, 'b2'))
  let text: unknown
  await stubGroups(async (p) => { if (p.runId === w.runIds[0]) { await setStatus(p.runId, 'queued'); text = await p.onStart?.() } }).resume()
  expect(String(text)).toContain('tin trước khi tắt máy')
  expect(String(text)).toContain('nhắn thêm vào lượt đang chờ')
  await setStatus(w.runIds[0]!, 'cancelled')
})

test('GĐ 2: nối lại lượt chờ khi khung vượt trần ký tự: tin gọi ở hai đầu vẫn có mặt', async () => {
  const w = await h.seedWake('tin gọi đầu khung', ['b2'])
  await h.seedUser(`LẤP-ĐẦY ${'x'.repeat(READ_CHARS)}`)
  const more = await h.seedUser('tin gọi cuối khung')
  await logRoute(w.seq, w.runIds); await logRoute(more.seq, w.runIds)
  await h.db.update(schema.groupMember).set({ readSeq: w.seq - 1 }).where(eq(schema.groupMember.botId, 'b2'))
  let text: unknown
  await stubGroups(async (p) => { if (p.runId === w.runIds[0]) { await setStatus(p.runId, 'queued'); text = await p.onStart?.() } }).resume()
  expect(String(text)).toContain('tin gọi đầu khung')
  expect(String(text)).toContain('tin gọi cuối khung')
  await setStatus(w.runIds[0]!, 'cancelled')
})

test('GĐ 2: tiêu đề lượt lấy từ tin đã gọi nó, không lấy tin mới hơn', async () => {
  const m = await h.seedUser('ai lo báo giá')
  await h.seedUser('chuyện khác')
  const runId = 'route-title'
  await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2', status: 'cancelled' })
  await logRoute(m.seq, [runId])
  expect(await h.db.transaction((tx) => wakeTextOfRun(tx, h.master, runId))).toBe('ai lo báo giá')
})

test('GĐ 2: số tin ẩn đúng khi tin gọi nằm ngoài cửa sổ, cả tin đã đọc lẫn chưa đọc', async () => {
  const read = await h.seedUser('tin gọi đã đọc')
  const unread = await h.seedUser('tin gọi chưa đọc')
  for (let i = 0; i < NEXT_READ + 6; i++) await h.seedUser(`đệm ${i}`)
  const runId = 'route-hidden'
  await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2', status: 'cancelled' })
  await logRoute(read.seq, [runId]); await logRoute(unread.seq, [runId])
  await h.db.update(schema.groupMember).set({ readSeq: read.seq }).where(eq(schema.groupMember.botId, 'b2'))
  const text = await h.rt.groups.readInto({ threadId: h.threadId, botId: 'b2', runId, mustWake: true })
  expect(text).toContain('tin gọi đã đọc')
  expect(text).toContain('tin gọi chưa đọc')
  expect(text).toContain('[Có 6 tin cũ hơn chưa hiện.')
})

test('GĐ 2: Dừng lượt còn quyền pass khi bot đang viết: chữ dở không ra nhóm', async () => {
  h.mock.script({ when: textIncludes('dừng giữa câu'), pauseAfterFirstChunkMs: 20_000, reply: { text: 'CHỮ-DỞ '.repeat(20) } })
  const w = await h.seedWake('dừng giữa câu', ['b1'])
  const runId = w.runIds[0]!
  await h.db.update(schema.run).set({ mayPass: true }).where(eq(schema.run.id, runId))
  await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId, mode: 'new' }] })
  await h.until(async () => !!(await h.db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]!.firstResponseAt)
  await h.rt.groups.stop({ threadId: h.threadId, botId: 'b1' })
  await h.until(async () => (await h.statusOf(runId)) === 'cancelled')
  const evs = await h.eventsOf(runId)
  expect(evs.filter((e) => e.type === 'thread.progress')).toEqual([])
  expect((await h.msgs(h.threadId)).filter((m) => m.role === 'bot' && m.runId === runId)).toEqual([])
  expect(evs.some((e) => e.type === 'run.cancelled')).toBe(true)
})

test('GĐ 2: lái lượt còn quyền pass thì báo model phần viết dở chưa hiện trong nhóm', async () => {
  const prompts: Array<{ runId: string; text: string; mode: string }> = []
  const g = stubGroups(async (p) => { prompts.push(p) })
  for (const mayPass of [true, false]) {
    const runId = `lai-pass-${mayPass}`
    await h.db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'running', mayPass })
    const m = await h.seedUser(`nhắn thêm ${mayPass}`)
    await g.wake({ threadId: h.threadId, seq: m.seq, wakes: [{ botId: 'b1', runId, mode: 'steer' }] })
    await setStatus(runId, 'cancelled')
  }
  expect(prompts.map((p) => [p.mode, p.text.includes('nhắn thêm'), p.text.includes('chưa hiện trong nhóm')])).toEqual([['steer', true, true], ['steer', true, false]])
})
