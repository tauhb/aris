import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { handleGroupPassCall } from '../src/bots/group-pass.ts'
import { Groups } from '../src/bots/groups.ts'
import { groupSession, privateSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) })
afterAll(async () => { await h.close() })

const includes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)
const toolSaid = (s: string) => (r: { lastRole?: string; messages: unknown[] }) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-1)).includes(s)
const start = async (text: string, mayPass: boolean) => {
  const w = await h.seedWake(text, ['b1'])
  const runId = w.runIds[0]!
  await h.db.update(schema.run).set({ mayPass }).where(eq(schema.run.id, runId))
  await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId, mode: 'new' }] })
  await h.done(runId)
  return (await h.db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]!
}
const botTexts = async (runId: string) => (await h.msgs(h.threadId)).filter((m) => m.role === 'bot' && m.runId === runId)
const session = () => groupSession('b1', h.threadId)
/** Lượt dựng sẵn đang chạy và được pass; không có trong runner. */
const liveRun = async (id: string) => {
  await h.db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'running', mayPass: true })
  return { id, end: () => h.db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, id)) }
}
const pass = (runId: string, projector: Parameters<typeof handleGroupPassCall>[0]['projector'] = h.rt.projector, key: string = session()) =>
  handleGroupPassCall({ db: h.db, projector }, 'space:s1', { callId: 'c', botId: 'b1', session: key as never, runId })

test('được pass: nhóm không thấy tin nào, lượt ghi skipped', async () => {
  h.mock.script({ when: includes('chuyện của hai người'), reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: toolSaid('passed'), reply: { text: 'Tôi đã im lặng.' } })
  const r = await start('chuyện của hai người', true)
  expect(r).toMatchObject({ status: 'completed', skipped: true })
  expect(h.mock.requests.some(toolSaid('passed'))).toBe(true)
  expect(await botTexts(r.id)).toEqual([])
  expect((await h.eventsOf(r.id)).filter((e) => e.type === 'thread.progress')).toEqual([])
  expect(h.mock.requests.find(includes('chuyện của hai người'))!.lastUserText).toContain('gọi `pass`')
})

test('gọi đích danh: pass bị từ chối, bot vẫn trả lời', async () => {
  h.mock.script({ when: includes('hỏi đích danh'), reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: toolSaid('DENIED'), reply: { text: 'Dạ, câu trả lời đây.' } })
  const r = await start('hỏi đích danh', false)
  expect(r).toMatchObject({ status: 'completed', skipped: false })
  expect(await botTexts(r.id)).toHaveLength(1)
  expect(h.mock.requests.find(includes('hỏi đích danh'))!.lastUserText).not.toContain('gọi `pass`')
})

test('ngoài nhóm, đã mở thẻ hay đã đăng tin thì không pass được', async () => {
  const card = await liveRun('pass-card'), said = await liveRun('pass-said')
  expect(await pass(card.id, h.rt.projector, privateSession('b1'))).toMatchObject({ ok: false, text: expect.stringContaining('chỉ dùng trong nhóm') })
  await h.rt.projector.postCard(session(), card.id, { kind: 'tool-approval', id: 'x', state: 'waiting' })
  expect(await pass(card.id)).toMatchObject({ ok: false, text: expect.stringContaining('một thẻ') })
  await h.rt.projector.postText(session(), said.id, 'Đang xem giúp anh.')
  expect(await pass(said.id)).toMatchObject({ ok: false, text: expect.stringContaining('đã đăng tin') })
  await card.end(); await said.end()
})

test('tin lái vào giữa lúc xét pass, cờ còn bật: pass bị từ chối, câu trả lời vẫn đăng', async () => {
  const r = await liveRun('pass-race')
  const p = h.rt.projector
  // Tin lái tới sau khi hàm đã bắt đầu, trước khi nó skip.
  const res = await pass(r.id, { unskipCount: (id) => p.unskipCount(id), passRun: (id, n) => p.passRun(id, n), idle: async () => { p.unskipRun(r.id) } })
  expect(res).toMatchObject({ ok: false, text: expect.stringContaining('DENIED') })
  await p.handle({ type: 'event.durable', botId: session(), runId: r.id, eventType: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Dạ, em trả lời đây.' }], source: { model: 'm' } } } })
  expect(await botTexts(r.id)).toHaveLength(1)
  await r.end()
})

test('pass lọt vào lúc tin lái còn đang được chuẩn bị gửi: câu trả lời cho tin đó vẫn đăng', async () => {
  const r = await liveRun('pass-while-sending')
  const g = new Groups({ db: h.db, master: h.master, projector: h.rt.projector, supervisor: { prompt: async () => { expect(await pass(r.id)).toMatchObject({ ok: true }) } } as never })
  const m = await h.seedUser('nhắn thêm lúc bot vừa pass')
  await g.wake({ threadId: h.threadId, seq: m.seq, wakes: [{ botId: 'b1', runId: r.id, mode: 'steer' }] })
  await h.rt.projector.handle({ type: 'event.durable', botId: session(), runId: r.id, eventType: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Dạ, em trả lời đây.' }], source: { model: 'm' } } } })
  expect(await botTexts(r.id)).toHaveLength(1)
  await r.end()
})

/** Đánh thức lượt mà chưa chờ xong; trả khi model đã nhận lời gọi khớp `until`. */
const begin = async (text: string, o: { mayPass?: boolean; until: (r: (typeof h.mock.requests)[number]) => boolean }) => {
  const w = await h.seedWake(text, ['b1'])
  const runId = w.runIds[0]!
  await h.db.update(schema.run).set({ mayPass: o.mayPass ?? true }).where(eq(schema.run.id, runId))
  await h.rt.groups.wake({ threadId: h.threadId, seq: w.seq, wakes: [{ botId: 'b1', runId, mode: 'new' }] })
  await h.until(() => h.mock.requests.some(o.until))
  return runId
}
const rowOf = async (runId: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]!
const textsOf = async (runId: string) => (await botTexts(runId)).map((m) => (m.blocks[0] as { text?: string }).text)
const systemTexts = async (runId: string) => (await h.msgs(h.threadId)).filter((m) => m.role === 'system' && m.runId === runId).map((m) => (m.blocks[0] as { text?: string }).text)
/** Bước ngay sau `pass` của lượt có câu hỏi `s`. */
const afterPass = (s: string) => (r: { lastRole?: string; lastUserText?: string; messages: unknown[] }) => toolSaid('passed')(r) && !!r.lastUserText?.includes(s)

test('nhắn thêm lúc model đang nghĩ: lời gọi pass của bước chưa thấy tin mới bị từ chối, câu trả lời vẫn đăng', async () => {
  h.mock.script({ when: includes('nghĩ rồi pass'), delayMs: 3000, reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: includes('thêm ý một'), reply: { text: 'Trả lời ý một.' } })
  const runId = await begin('nghĩ rồi pass', { until: includes('nghĩ rồi pass') })
  await h.steerUser('thêm ý một', 'b1', runId)
  await h.done(runId)
  expect(await textsOf(runId)).toEqual(['Trả lời ý một.'])
  expect(await rowOf(runId)).toMatchObject({ skipped: false })
  expect(JSON.stringify(h.mock.requests.find(includes('thêm ý một'))!.messages)).toContain('Có tin mới vừa tới.')
})

test('nhắn thêm lúc model đang nghĩ: đã đọc tin mới rồi thì pass được', async () => {
  h.mock.script({ when: includes('nghĩ rồi pass lần hai'), delayMs: 3000, reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: includes('thêm ý hai'), reply: { toolCall: { name: 'pass', args: {} } } })
  const runId = await begin('nghĩ rồi pass lần hai', { until: includes('nghĩ rồi pass lần hai') })
  await h.steerUser('thêm ý hai', 'b1', runId)
  await h.done(runId)
  expect(await botTexts(runId)).toEqual([])
  expect(await rowOf(runId)).toMatchObject({ skipped: true })
})

test('nhắn thêm lúc model đang nghĩ rồi viết "[im lặng]": bỏ chữ, câu trả lời cho tin mới vẫn đăng', async () => {
  h.mock.script({ when: includes('nghĩ rồi im'), delayMs: 3000, reply: { text: '[im lặng]' } })
  h.mock.script({ when: includes('thêm ý ba'), reply: { text: 'Trả lời ý ba.' } })
  const runId = await begin('nghĩ rồi im', { until: includes('nghĩ rồi im') })
  await h.steerUser('thêm ý ba', 'b1', runId)
  await h.done(runId)
  expect(await textsOf(runId)).toEqual(['Trả lời ý ba.'])
  expect(await rowOf(runId)).toMatchObject({ skipped: false })
})

test('nhắn thêm lúc bước sau pass chưa ra chữ: bước đó bị cắt, chỉ câu trả lời ra nhóm', async () => {
  h.mock.script({ when: afterPass('pass rồi nghĩ'), delayMs: 3000, reply: { text: 'Tôi đã im lặng rồi.' } })
  h.mock.script({ when: includes('pass rồi nghĩ'), reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: includes('thêm ý bốn'), reply: { text: 'Trả lời ý bốn.' } })
  const runId = await begin('pass rồi nghĩ', { until: afterPass('pass rồi nghĩ') })
  await h.steerUser('thêm ý bốn', 'b1', runId)
  await h.done(runId)
  expect(await textsOf(runId)).toEqual(['Trả lời ý bốn.'])
  expect(JSON.stringify(await h.eventsOf(runId))).not.toContain('Tôi đã im')
  expect(await rowOf(runId)).toMatchObject({ skipped: false })
})

test('nhắn thêm lúc lời gọi pass chưa trả kết quả: không cắt, bước kế tiếp trả lời', async () => {
  h.mock.script({ when: includes('pass đang xét'), reply: { toolCall: { name: 'pass', args: {} } } })
  h.mock.script({ when: includes('thêm ý năm'), reply: { text: 'Trả lời ý năm.' } })
  let release!: () => void, entered = false
  const gate = new Promise<void>((r) => { release = r })
  const spy = vi.spyOn(h.rt.projector, 'idle').mockImplementationOnce(async () => { entered = true; await gate })
  try {
    const runId = await begin('pass đang xét', { until: includes('pass đang xét') })
    await h.until(() => entered)
    await h.steerUser('thêm ý năm', 'b1', runId)
    release()
    await h.done(runId)
    expect(await textsOf(runId)).toEqual(['Trả lời ý năm.'])
    const req = JSON.stringify(h.mock.requests.find(includes('thêm ý năm'))!.messages)
    expect(req).toContain('Vừa có người nhắn tiếp cho bạn')
    expect(h.mock.requests.find(includes('thêm ý năm'))!.lastUserText).not.toContain('đã dừng giữa chừng')
  } finally { release(); spy.mockRestore() }
})

test('gọi đích danh mà bot chỉ viết "[im lặng]": nhóm được báo là chưa có câu trả lời', async () => {
  h.mock.script({ when: includes('đích danh mà im'), reply: { text: '[im lặng]' } })
  const r = await start('đích danh mà im', false)
  expect(r).toMatchObject({ status: 'completed', skipped: false })
  expect(await botTexts(r.id)).toEqual([])
  expect(await systemTexts(r.id)).toEqual(['Bot chưa có câu trả lời. Bạn nhắn lại rõ hơn nhé.'])
})
