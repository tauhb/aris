import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeAll(async () => { h = await startGroupHarness() })
afterAll(async () => { await h.close() })

const includes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)
const ENDED = ['completed', 'failed', 'cancelled']
/** Mọi lượt trong thread nhóm đã kết thúc: lượt còn chạy nền trên mock sẽ bị runtime khởi động lại ở test sau gửi lại. */
const allEnded = () => h.until(async () => (await h.db.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.threadId, h.threadId))).every((r) => ENDED.includes(r.s)))
/** Lượt dựng tay không có runner nào kết thúc nó: đóng lại như lượt thật đã xong, để resume không coi là lượt người còn chờ. */
const closeSeeded = (id: string) => h.db.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, id))

test('chuyển lượt: bot nhận trả lời trong nhóm, có thẻ handoff, bot chuyển không bị đánh thức lại', async () => {
  h.mock.script({ when: includes('chuyển đi'), reply: { toolCall: { name: 'handoff_to_bot', args: { to: 'Binh', text: 'phần này của bạn' } } } })
  h.mock.script({ when: includes('phần này của bạn'), reply: { text: 'BINH-NHẬN-RỒI' } })
  const w = await h.wakeUser('chuyển đi', ['b1'])
  await h.until(async () => JSON.stringify(await h.msgs(h.threadId)).includes('BINH-NHẬN-RỒI'))
  await h.done(w.runIds[0]!)
  await allEnded()
  const cards = (await h.msgs(h.threadId)).flatMap((m) => m.blocks).filter((b) => b.type === 'card').map((b) => (b as { card: Record<string, unknown> }).card)
  expect(cards.some((c) => c.kind === 'handoff' && c.toBotId === 'b2')).toBe(true)
  const runs = await h.db.select().from(schema.run).where(eq(schema.run.threadId, h.threadId))
  expect(runs.filter((r) => r.botId === 'b1').length).toBe(1)
  const [row] = runs.filter((r) => r.botId === 'b2' && r.trigger === 'bot_message')
  expect(row?.quiet).toBe(false)
})

test('gọi ngoài nhóm thì báo lỗi', async () => {
  const [r] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1' }).returning()
  const res = await h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'x', botId: 'b1', session: 'b1' as never, runId: r!.id, tool: 'bot.handoff', args: { to: 'Binh', text: 'x' } } as never)
  expect(res.ok).toBe(false)
  expect(res.text).toContain('chỉ dùng trong nhóm')
})

test('lượt chuyển từ lượt nhiễm mang nhiễm và sàn hỏi duyệt sang lượt nhận', async () => {
  const [r] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', tainted: true, taintSource: 'web-chuyen', approvalFloor: 'ask' }).returning()
  const res = await h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: 'taint', botId: 'b1', session: `b1~${h.threadId}` as never, runId: r!.id, tool: 'bot.handoff', args: { to: 'Binh', text: 'việc từ lượt nhiễm' } } as never)
  expect(res.ok).toBe(true)
  const [m] = await h.db.select({ toRunId: schema.botMessage.toRunId, kind: schema.botMessage.kind }).from(schema.botMessage).where(eq(schema.botMessage.fromRunId, r!.id))
  expect(m?.kind).toBe('handoff')
  const [to] = await h.db.select().from(schema.run).where(eq(schema.run.id, m!.toRunId!))
  expect(to).toMatchObject({ botId: 'b2', threadId: h.threadId, tainted: true, taintSource: 'web-chuyen', approvalFloor: 'ask', quiet: false })
  await closeSeeded(r!.id)
  await allEnded()
})

test('tính vào trần gửi của lượt và chuỗi', async () => {
  // Luật tần suất cặp (NC5) đếm xuyên test: đẩy lời giao cũ của b1-b2 về 1 giờ trước để 8 lần gửi ở đây chỉ chạm trần của lượt.
  await h.db.update(schema.botMessage).set({ createdAt: new Date(Date.now() - 3_600_000) })
  const [r] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1' }).returning()
  const call = (i: number, tool = 'bot.handoff') => h.rt.botMessages.handleCall('space:s1', { type: 'computer.call', callId: `h${i}`, botId: 'b1', session: `b1~${h.threadId}` as never, runId: r!.id, tool, args: { to: 'Binh', text: `lần ${i}` } } as never)
  // Chuyển lượt và giao việc dùng chung một trần: 4 lần chuyển rồi 4 lần giao là đủ 8.
  for (let i = 0; i < 4; i++) expect((await call(i)).ok).toBe(true)
  for (let i = 4; i < 8; i++) expect((await call(i, 'bot.message')).ok).toBe(true)
  const kinds = await h.db.select({ kind: schema.botMessage.kind }).from(schema.botMessage).where(eq(schema.botMessage.fromRunId, r!.id))
  expect(kinds.filter((k) => k.kind === 'handoff').length).toBe(4)
  expect((await call(9)).text).toContain('[TOO_MANY]')
  expect((await call(10, 'bot.message')).text).toContain('[TOO_MANY]')
  await closeSeeded(r!.id)
  await allEnded()
})

test('khởi động lại: lượt chuyển còn chờ được gửi lại, không bị đánh lỗi', async () => {
  h.mock.script({ when: includes('sau khi bật lại nhé'), reply: { text: 'NỐI-LẠI-ĐƯỢC' } })
  const runId = await h.seedHandoff('b1', 'b2', 'sau khi bật lại nhé')
  const again = await h.restart()
  await h.done(runId)
  await again.close()
  expect(JSON.stringify(await h.msgs(h.threadId))).toContain('NỐI-LẠI-ĐƯỢC')
})
