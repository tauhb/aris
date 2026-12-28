// Việc do bot giao mà bot nhận có subagent, chạy trên dsh thật: kết quả về bot giao đúng ở mọi thứ tự sự kiện dsh sinh ra.
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest'
import { asksOfRun, schema } from '@aris/db'
import type { RecordedRequest } from '@aris/testkit'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
const TURN_MS = 4000
const has = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(text)
const askOf = async (fromRunId: string) => (await h.db.transaction((tx) => asksOfRun(tx, h.master, fromRunId)))[0]!

beforeAll(async () => {
  h = await startSubagentHarness({ turnTimeoutMs: TURN_MS, sweepMs: 200 })
  await h.db.insert(schema.bot).values({ id: 'b0', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Giao', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  await h.db.insert(schema.thread).values({ id: 'th0', orgId: 'o1', spaceId: 's1', botId: 'b0' })
})
afterEach(async () => { await h.quiet() }, 130_000)
afterAll(async () => { await h?.close() })

/** Giao việc từ bot Giao sang Aris; Aris gọi subagent khi nhận được. Lượt gửi kết thúc ngay. */
async function giao(tag: string, o: { childMs: number; parentMs: number; firstMs?: number }) {
  const task = `việc con ${tag}`, from = `tu-${tag}`
  h.mock.script({ when: h.childAsked(task), reply: { text: `con ${tag} xong` }, delayMs: o.childMs })
  h.mock.script({ when: h.once(has(`giao ${tag}`)), reply: { toolCall: { name: 'subagent', args: { description: task, prompt: task } } }, delayMs: o.firstMs ?? 0 })
  h.mock.script({ when: h.once((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes(`giao ${tag}`)), reply: { text: `Em đang chờ con ${tag}` }, delayMs: o.parentMs })
  h.mock.script({ when: h.once((r) => r.lastRole === 'user' && r.lastUserText.includes('finished') && JSON.stringify(r.messages).includes(`giao ${tag}`)), reply: { text: `Câu chốt ${tag}` } })
  await h.db.insert(schema.run).values({ id: from, orgId: 'o1', spaceId: 's1', threadId: 'th0', botId: 'b0' })
  await h.rt.botMessages.send('b0', from, { to: 'Aris', text: `giao ${tag}` })
  await h.rt.projector.handle({ type: 'event.durable', botId: 'b0', runId: from, eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  const childId = await h.childOf(task)
  return { from, childId, toRunId: (await askOf(from)).toRunId! }
}
const cardState = (childId: string) => h.cards.filter((c) => c.childId === childId).at(-1)?.state

test('lỗi 4: con xong khi lượt cha chưa kết thúc: dsh đọc thông báo ngay trong lượt, bot giao nhận câu chốt', async () => {
  const { from } = await giao('som', { childMs: 0, parentMs: 1500 })
  await h.until(async () => !!(await askOf(from)).finishedAt)
  expect(await askOf(from)).toMatchObject({ resultStatus: 'completed', result: expect.stringContaining('Câu chốt som') })
}, 60_000)

test('lỗi 4: lượt cha kết thúc trước rồi con mới xong, lượt mở lại: bot giao nhận câu chốt', async () => {
  const { from, toRunId } = await giao('muon', { childMs: 2500, parentMs: 0 })
  await h.runIs(toRunId, 'completed')
  expect((await askOf(from)).finishedAt).toBeNull()
  await h.until(async () => !!(await askOf(from)).finishedAt)
  expect((await askOf(from)).result).toContain('Câu chốt muon')
}, 60_000)

test('lỗi 1: bấm Dừng bot nhận việc lúc con đang chạy: bot giao nhận kết quả báo dừng', async () => {
  const { from, toRunId } = await giao('dung', { childMs: 3000, parentMs: 3000 })
  await h.runIs(toRunId, 'running')
  await h.rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await h.runIs(toRunId, 'cancelled')
  await h.until(async () => !!(await askOf(from)).finishedAt)
  expect(await askOf(from)).toMatchObject({ resultStatus: 'cancelled', result: expect.stringContaining('Lượt bị dừng') })
}, 60_000)

test('lỗi 1: bot nhận việc quá giờ lúc con còn chạy: bot giao nhận lỗi trước khi con xong', async () => {
  // Con bắt đầu muộn hơn cha nên chưa tới giờ của con khi cha quá giờ: con chưa bị quét, chỉ riêng lượt cha bị đánh lỗi.
  const { from, toRunId, childId } = await giao('gio', { firstMs: TURN_MS * 0.6, childMs: 3 * TURN_MS, parentMs: 2 * TURN_MS })
  await h.runIs(toRunId, 'failed')
  await h.until(async () => !!(await askOf(from)).finishedAt, 1200)
  expect(cardState(childId)).toBe('running')
  expect(await askOf(from)).toMatchObject({ resultStatus: 'failed', result: expect.stringContaining('Lượt bị lỗi') })
}, 60_000)
