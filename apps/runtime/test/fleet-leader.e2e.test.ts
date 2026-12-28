// Bài Trưởng nhóm trên mock: bật fleet, giao việc lớn; bot tạo hai con qua thẻ, giao việc, nhận đủ kết quả trong một lượt, trả lời tổng hợp.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { botsWaiting, listMessages, schema } from '@aris/db'
import { startSubagentHarness } from './helpers/subagent-harness.ts'

let h: Awaited<ReturnType<typeof startSubagentHarness>>
beforeAll(async () => {
  h = await startSubagentHarness()
  await h.db.update(schema.bot).set({ fleetEnabled: true, name: 'Trưởng nhóm', approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
})
afterAll(async () => { await h?.quiet().catch(() => {}); await h?.close() })

test('Trưởng nhóm: hai thẻ tạo bot, hai việc giao, một lượt kết quả, câu tổng hợp cuối', async () => {
  const big = (r: { lastUserText: string }) => r.lastUserText === 'việc lớn'
  const toolsDone = (r: { messages: Array<{ role: string }> }) => r.messages.filter((m) => m.role === 'tool').length
  const steps = [
    { name: 'spawn_bot', args: { name: 'Lan', description: 'nghiên cứu', instructions: 'Bạn là Lan' } },
    { name: 'spawn_bot', args: { name: 'Tín', description: 'viết', instructions: 'Bạn là Tín' } },
    { name: 'message_bot', args: { to: 'Lan', text: 'làm phần A' } },
    { name: 'message_bot', args: { to: 'Tín', text: 'làm phần B' } },
  ]
  h.mock.script({ when: (r) => r.lastUserText.includes('làm phần A'), reply: { text: 'KET_QUA_LAN' } })
  h.mock.script({ when: (r) => r.lastUserText.includes('làm phần B'), reply: { text: 'KET_QUA_TIN' } })
  h.mock.script({ when: (r) => r.lastUserText.startsWith('[Kết quả các việc'), reply: { text: 'TONG_HOP_CUOI' } })
  for (const [i, call] of steps.entries()) h.mock.script({ when: (r) => big(r) && toolsDone(r) === i, reply: { toolCall: call } })
  h.mock.script({ when: (r) => big(r) && toolsDone(r) === steps.length, reply: { text: 'Đã giao, chờ kết quả' } })

  await h.prompt('dan', 'việc lớn')
  // Mỗi lần tạo có thẻ, kể cả ở Không hỏi; thẻ ghi đúng con định tạo.
  for (const name of ['Lan', 'Tín']) {
    const cardOf = () => h.cards.find((c) => c.tool === 'spawn_bot' && c.state === 'waiting' && JSON.parse(c.summary).name === name)
    await h.until(() => !!cardOf())
    await expect(h.rt.gate.answer({ cardId: cardOf()!.id, userId: 'u1', decision: 'always' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
    await h.rt.gate.answer({ cardId: cardOf()!.id, userId: 'u1', decision: 'once' })
  }

  const parentRuns = () => h.db.select().from(schema.run).where(eq(schema.run.botId, 'b1'))
  await h.until(async () => { const r = await parentRuns(); return r.length === 2 && r.every((x) => x.status === 'completed') }, 60_000)

  // Hai con đúng định nghĩa.
  const kids = await h.db.select().from(schema.bot).where(eq(schema.bot.createdByBotId, 'b1'))
  expect(kids.map((k) => k.name).sort()).toEqual(['Lan', 'Tín'])
  for (const k of kids) expect(k).toMatchObject({ approvalMode: 'risky', computerKind: 'team', fleetEnabled: false, spaceId: 's1', ownerId: 'u1' })

  // Mỗi con một lượt do bot giao, xong; cha đúng một lượt kết quả chứa đủ hai kết quả.
  const runs = await h.db.select().from(schema.run)
  for (const k of kids) expect(runs.filter((r) => r.botId === k.id).map((r) => [r.trigger, r.status])).toEqual([['bot_message', 'completed']])
  expect((await parentRuns()).map((r) => r.trigger).sort()).toEqual(['bot_message', 'user'])
  const finals = h.mock.requests.filter((r) => r.lastUserText.startsWith('[Kết quả các việc'))
  expect(finals.length).toBeGreaterThan(0)
  expect(finals[0]!.lastUserText).toContain('KET_QUA_LAN')
  expect(finals[0]!.lastUserText).toContain('KET_QUA_TIN')
  expect(finals[0]!.lastUserText).not.toContain('Còn chờ')

  // Bot con không có tool quản lý.
  const childAsks = h.mock.requests.filter((r) => r.lastUserText.includes('giao việc cho bạn'))
  expect(childAsks.length).toBe(2)
  for (const r of childAsks) expect(r.toolNames).not.toContain('spawn_bot')

  // Luồng cha: hai dòng "Đã tạo" ghi tên cha, khối phối hợp, câu tổng hợp là tin cuối. Không còn ai chờ người.
  const msgs = await h.db.transaction((tx) => listMessages(tx, h.master, { threadId: 'th1', limit: 50 }))
  const cards = msgs.flatMap((m) => m.blocks).flatMap((b) => (b.type === 'card' ? [b.card] : []))
  expect(cards.filter((c) => c.kind === 'bot-spawned').map((c) => [c.name, c.byName])).toEqual([['Lan', 'Trưởng nhóm'], ['Tín', 'Trưởng nhóm']])
  expect(cards.filter((c) => c.kind === 'bot-team')).toHaveLength(1)
  const texts = msgs.flatMap((m) => m.blocks).flatMap((b) => (b.type === 'text' ? [b.text] : []))
  expect(texts.at(-1)).toBe('TONG_HOP_CUOI')
  expect(await h.db.transaction((tx) => botsWaiting(tx, h.master, ['s1']))).toEqual([])
}, 200_000)
