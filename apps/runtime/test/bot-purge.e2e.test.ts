import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { privateSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeEach(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) })
afterEach(async () => { await h.close() })

const textIncludes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)

async function speakBoth() {
  h.mock.script({ when: textIncludes('chào'), reply: { text: 'Chào.' } })
  await h.done(await h.priv('b1', 'chào riêng'))
  const w = await h.wakeUser('chào nhóm', ['b1', 'b2'])
  await Promise.all(w.runIds.map((r) => h.done(r)))
  await h.until(() => h.privateDirs('b1').length > 0 && h.groupDirs('b1', h.threadId).length > 0)
}

test('xoá hẳn: phiên riêng và phiên nhóm dừng, thư mục của bot bị xoá, bot khác còn', async () => {
  await speakBoth()
  // Như router bots.remove: lưu trữ trước (bot hết là thành viên đang dùng của nhóm), rồi mới gọi runtime dọn.
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
  const out = await h.rt.purgeBot('b1')
  await h.rt.groups.dropping
  expect(out.removed).toBeGreaterThan(0)
  expect(h.privateDirs('b1')).toEqual([])
  expect(h.groupDirs('b1', h.threadId)).toEqual([])
  expect(h.groupDirs('b2', h.threadId).length).toBeGreaterThan(0)
})

test('xoá hẳn giữa lượt: lượt đang chạy và lượt trong hàng bị huỷ, không có tin muộn, runtime vẫn chạy sau khi API xoá dữ liệu', async () => {
  await speakBoth()
  h.mock.script({ when: textIncludes('đang dở'), delayMs: 5000, reply: { text: 'KHÔNG-TỚI' } })
  const long = await h.priv('b1', 'đang dở')
  await h.until(async () => (await h.statusOf(long)) === 'running')
  // Lượt routine nằm trong hàng của supervisor vì phiên đang bận.
  await h.db.insert(schema.run).values({ id: 'q1', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', status: 'waiting' })
  await h.rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'q1', text: 'trong hàng', mode: 'queue' })
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
  const t0 = Date.now()
  const out = await h.rt.purgeBot('b1')
  expect(Date.now() - t0).toBeLessThan(30_000)
  expect(out.stopped).toBe(true)
  expect(await h.statusOf(long)).toBe('cancelled')
  expect(await h.statusOf('q1')).toBe('cancelled')
  expect(h.privateDirs('b1')).toEqual([])
  await h.rt.groups.dropping
  expect(h.groupDirs('b1', h.threadId)).toEqual([])
  // Quá hạn trả lời của model giả: không có câu trả lời muộn nào được ghi, lượt trong hàng không bao giờ tới model.
  await new Promise((r) => setTimeout(r, 5500))
  expect(JSON.stringify(await h.msgs('th-b1'))).not.toContain('KHÔNG-TỚI')
  expect(h.mock.requests.some((r) => r.lastUserText.includes('trong hàng'))).toBe(false)
  // Như API sau bước runtime: xoá chat riêng (lượt, sự kiện theo FK). Runtime không sập, bot khác vẫn chạy.
  await h.db.delete(schema.thread).where(eq(schema.thread.id, 'th-b1'))
  await h.rt.supervisor.settled(privateSession('b1'))
  await h.done(await h.priv('b2', 'chào lần nữa'))
})

test('lưu trữ: thư mục nhóm được dọn nhưng bot vẫn là thành viên', async () => {
  await speakBoth()
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b2'))
  await h.rt.groups.stopBot('b2')
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
  const [m] = await h.db.select().from(schema.groupMember).where(eq(schema.groupMember.botId, 'b2'))
  expect(m?.removedAt).toBeNull()
})

test('khởi động lại: session riêng của bot đã xoá được quét', async () => {
  await speakBoth()
  await h.done(await h.priv('b2', 'chào riêng b2'))
  await h.until(() => h.privateDirs('b2').length > 0)
  await h.db.update(schema.bot).set({ deletedAt: new Date(), archivedAt: new Date() }).where(eq(schema.bot.id, 'b1'))
  const again = await h.restart({ sameDir: true })
  try {
    await h.until(() => h.privateDirs('b1').length === 0)
    expect(h.privateDirs('b2').length).toBeGreaterThan(0)
    expect(h.groupDirs('b2', h.threadId).length).toBeGreaterThan(0)
  } finally { await again.close() }
})
