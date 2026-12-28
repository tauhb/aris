// GĐ 3 đợt 2, tiêu chí 5 và 7: request_approval đi qua khởi động lại; quyền duyệt trước của routine qua runner thật (model giả).
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createRoutine, listRoutinePermits, schema, updateRoutine } from '@aris/db'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness
const RESUMED = 'Hệ thống đã ngắt'
const runs = () => h.db.select().from(schema.run)
const run = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const decisions = (runId: string) => h.db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.runId, runId))
const status = (id: string, want: string) => vi.waitFor(async () => expect((await run(id)).status).toBe(want), { timeout: 30_000, interval: 100 })

beforeEach(async () => { h = await startRestartHarness(); await h.start() }, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

test('request_approval: duyệt khi lượt đã đỗ, mở lại thì bot nhận kết quả và đi tiếp, không có thẻ thứ hai', async () => {
  const ask = { toolCall: { name: 'request_approval', args: { title: 'Chốt giá?', detail: '200 áo, 12 triệu' } } }
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'chốt giá', reply: ask })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESUMED), reply: ask })
  h.mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages.at(-1)).includes('approved'), reply: { text: 'Đã chốt.' } })
  await h.send('prompt', { runId: 'r1', text: 'chốt giá' })
  const card = await h.waitCard('request_approval')
  await h.kill(); await h.start()
  await status('r1', 'parked')
  await h.send('answer', { cardId: card.id, decision: 'once', note: 'ok nhé' })
  await status('r1', 'completed')
  expect(h.cards().filter((c) => c.tool === 'request_approval')).toEqual([])
  const result = JSON.stringify(h.mock.requests.at(-1)!.messages)
  expect(result).toContain('approved')
  expect(result).toContain('ok nhé')
  expect((await decisions('r1')).every((d) => d.verdict === 'allow')).toBe(true)
}, 120_000)

test('routine: bấm "Luôn trong routine này" một lần, lần sau không thẻ; đổi chỉ dẫn thì có thẻ lại', async () => {
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('[Routine "'), reply: { toolCall: { name: 'write_file', args: { path: 'bao-cao.md', content: 'x' } } } })
  h.mock.script({ when: (r) => r.lastRole === 'tool', reply: { text: 'Xong.' } })
  const routine = await h.db.transaction((tx) => createRoutine(tx, h.master, { spaceId: 's1', botId: 'b1', name: 'Báo cáo', instruction: 'Ghi báo cáo', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, notify: 'always', createdBy: 'user:u1', now: new Date() }))
  /** Chạy ngay; trả lượt mới. */
  const fire = async () => {
    const before = new Set((await runs()).map((r) => r.id))
    await h.send('routine', { routineId: routine.id })
    return (await runs()).find((r) => !before.has(r.id))!.id
  }
  const first = await fire()
  const card = await h.waitCard('write_file')
  await h.send('answer', { cardId: card.id, decision: 'routine' })
  await status(first, 'completed')
  expect(await h.db.transaction((tx) => listRoutinePermits(tx, h.master, routine.id))).toHaveLength(1)

  const second = await fire()
  await status(second, 'completed')
  expect((await decisions(second)).map((d) => d.source)).toEqual(['permit'])

  await h.db.transaction((tx) => updateRoutine(tx, h.master, routine.id, { instruction: 'Ghi báo cáo khác' } as never))
  const third = await fire()
  await vi.waitFor(async () => expect((await decisions(third))[0]?.verdict).toBe('ask'), { timeout: 30_000, interval: 100 })
}, 120_000)
