import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { ingest } from '../src/ingest.ts'
import { type Harness, startHarness } from './harness.ts'

/**
 * NC5 (E3): kênh gửi lại webhook (tin vào trùng). Cùng thread.externalId và externalId của sự kiện hai lần:
 * lần hai trả 'duplicate', chỉ một dòng channel_message direction 'in', chỉ một hẹn lượt (turn_due_at / turn_first_at không đổi).
 * ingest không phụ thuộc kind kênh, nên dựng thêm kênh Slack, Lark, Zalo Bot cùng không gian, bot mặc định b1.
 */
let h: Harness
const KINDS = ['telegram', 'slack', 'lark', 'zalo_bot'] as const
const chId = (k: string) => (k === 'telegram' ? 'c1' : `dup-${k}`)
beforeAll(async () => {
  h = await startHarness()
  for (const k of KINDS) {
    if (k === 'telegram') continue
    await h.db.insert(schema.channel).values({ id: chId(k), orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: k, name: `Kênh ${k}`, defaultBotId: 'b1', autoReplyStrangers: true, credential: 'x' })
  }
})
afterAll(async () => { await h.close() })

for (const kind of KINDS) {
  test(`${kind}: webhook gửi lại cùng mã tin, một tin và một lượt`, async () => {
    const channelId = chId(kind)
    const ev = (at: Date) => ({ type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: `u-${kind}` }, from: { externalId: `u-${kind}`, name: 'Chị Hạnh' }, externalId: `m-${kind}-1`, text: 'Cho chị hỏi giá', mentionsBot: true, at } })
    expect(await ingest(h.d, channelId, ev(h.now()))).toBe('scheduled')
    const [t1] = await h.db.select().from(schema.channelThread).where(and(eq(schema.channelThread.channelId, channelId), eq(schema.channelThread.externalId, `u-${kind}`)))
    expect(t1!.turnDueAt).not.toBeNull()
    // Kênh gửi lại sau 2 giây (cùng mã tin, giờ nhận khác).
    h.advance(2000)
    expect(await ingest(h.d, channelId, ev(h.now()))).toBe('duplicate')
    const [t2] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.id, t1!.id))
    expect(t2!.turnDueAt!.getTime()).toBe(t1!.turnDueAt!.getTime())
    expect(t2!.turnFirstAt!.getTime()).toBe(t1!.turnFirstAt!.getTime())
    const m = schema.channelMessage
    const rows = await h.db.select({ id: m.id }).from(m).where(and(eq(m.threadId, t1!.id), eq(m.direction, 'in')))
    expect(rows).toHaveLength(1)
    // Cả hội thoại chỉ có một hội thoại và một lượt chờ.
    const threads = await h.db.select({ id: schema.channelThread.id }).from(schema.channelThread).where(eq(schema.channelThread.channelId, channelId))
    expect(threads).toHaveLength(1)
  })
}
