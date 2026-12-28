import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, schema, wakeTextOfRun } from '@aris/db'
import { BotMessages } from '../src/bots/messages.ts'
import type { PromptInput } from '../src/supervisor.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
// b3 cùng space mà không ở trong nhóm: đổi tên bot khác không được báo nó.
beforeAll(async () => { h = await startGroupHarness({ sweepMs: 3_600_000, extraBots: [['b3', 'Cam']] }) })
afterAll(async () => { await h.close() })

const textIncludes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)

test('run.started của lượt nhóm mang botId của bot chạy', async () => {
  h.mock.script({ when: textIncludes('chào'), reply: { text: 'Chào anh.' } })
  const w = await h.wakeUser('chào', ['b1'])
  await h.done(w.runIds[0]!)
  expect((await h.eventsOf(w.runIds[0]!)).find((e) => e.type === 'run.started')).toMatchObject({ botId: 'b1' })
})

test('lượt nhóm do tin người đánh thức có tiêu đề từ tin đó, cả lượt không mang run_id của tin', async () => {
  h.mock.script({ when: textIncludes('Tổng hợp doanh thu'), reply: { text: 'Đây ạ.' } })
  // Tin người gắn run_id của lượt đầu (b1); lượt của b2 chỉ có tiêu đề nếu đọc được tin đã đánh thức nó.
  const w = await h.wakeUser('Tổng hợp doanh thu tháng 10. Gửi trước 5 giờ.', ['b1', 'b2'])
  await Promise.all(w.runIds.map((r) => h.done(r)))
  expect(await h.runTitle(w.runIds[0]!)).toBe('Tổng hợp doanh thu tháng 10.')
  expect(await h.runTitle(w.runIds[1]!)).toBe('Tổng hợp doanh thu tháng 10.')
})

test('Dừng lượt giao trước khi bot nhận bắt đầu: bot nhận không chạy', async () => {
  // An giao cho Binh, nhưng lượt của An bị Dừng sau khi lời giao đã ghi và trước khi lượt của Binh vào runner.
  const gate = await h.holdQueue('b2', h.threadId)
  h.mock.script({ when: textIncludes('nhờ Binh'), reply: { toolCall: { name: 'message_bot', args: { to: 'Binh', text: 'Đếm đơn hôm nay' } } } })
  // Sau lời gọi tool, lượt của An còn chạy một lúc: Dừng rơi vào lúc lượt giao còn sống.
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('nhờ Binh đếm đơn'), delayMs: 8000, reply: { text: 'Đã giao.' } })
  const w = await h.wakeUser('nhờ Binh đếm đơn', ['b1'])
  await h.untilAsked('b2', h.threadId)
  await h.cancelRun(w.runIds[0]!)
  expect(await h.statusOf(w.runIds[0]!)).toBe('cancelled')
  await gate.release()
  await h.until(async () => (await h.runsOf('b2', h.threadId)).filter((r) => r.trigger === 'bot_message').every((r) => ['cancelled', 'completed', 'failed'].includes(r.status)))
  const binh = (await h.runsOf('b2', h.threadId)).filter((r) => r.trigger === 'bot_message')
  expect(binh.map((r) => r.status)).toEqual(['cancelled'])
  expect(h.mock.requests.filter((r) => r.lastUserText?.includes('Đếm đơn hôm nay'))).toHaveLength(0)
})

test('tin đánh thức ưu tiên tin cùng transaction với lượt, dù có tin seq lớn hơn mà created_at sớm hơn', async () => {
  const user = (text: string) => ({ threadId: h.threadId, role: 'user' as const, blocks: [{ type: 'text' as const, text }], authorId: 'u1' })
  const runId = await h.db.transaction(async (tx) => {
    const [r] = await tx.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b2', status: 'completed' }).returning({ id: schema.run.id })
    await appendMessage(tx, h.master, { ...user('TIN-CÙNG-LƯỢT'), runId: 'khác' })
    return r!.id
  })
  // Như một transaction bắt đầu sớm hơn mà ghi sau: seq lớn hơn, created_at trước lượt.
  const late = await h.db.transaction((tx) => appendMessage(tx, h.master, user('TIN-GHI-MUỘN')))
  await h.db.update(schema.message).set({ createdAt: sql`(select ${schema.run.createdAt} from ${schema.run} where ${schema.run.id} = ${runId}) - interval '1 second'` }).where(eq(schema.message.id, late.id))
  expect(await h.db.transaction((tx) => wakeTextOfRun(tx, h.master, runId))).toBe('TIN-CÙNG-LƯỢT')
})

test('lượt nhận đã rời waiting/queued khi lượt giao bị Dừng: đánh lỗi, không gửi prompt rỗng', async () => {
  const prompts: PromptInput[] = []
  const failed: string[] = []
  const projector = { onFinish() {}, postSystem: async () => '', postBotText: async () => {}, failRun: async (id: string) => { failed.push(id) }, hasLiveSubagents: () => false, isCancelRequested: () => false }
  const bm = new BotMessages({ db: h.db, master: h.master, projector: projector as never, supervisor: { prompt: async (p: PromptInput) => { prompts.push(p) } } as never, groups: h.rt.groups, redact: async () => (t: string) => t })
  const [from] = await h.db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: h.threadId, botId: 'b1', status: 'running' }).returning()
  await bm.send('b1', from!.id, { to: 'Binh', text: 'việc của lượt đã dừng' }, `b1~${h.threadId}` as never)
  await h.until(() => prompts.length === 1)
  await h.db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, from!.id))
  // Lượt nhận đã chạy (runAlive vẫn đúng) nên đường huỷ lượt chờ không chạm được nó.
  await h.db.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, prompts[0]!.runId))
  expect(await prompts[0]!.onStart!()).toBe('')
  expect(failed).toEqual([prompts[0]!.runId])
})

test('đổi tên một bot báo memory đổi cho mọi thành viên nhóm', async () => {
  const hub = h.captureHub('memory.changed')
  try {
    await h.renameBot('b1', 'An Anh')
    await h.rt.supervisor.botUpdated('b1')
    expect(hub.sent().map((m) => m.botId).sort()).toEqual(['b1', 'b2'])
  } finally {
    hub.restore()
    await h.renameBot('b1', 'An')
  }
})
