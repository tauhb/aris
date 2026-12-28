import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { schema } from '@aris/db'
import { groupSession } from '../src/session-key.ts'
import { sessionsRoots } from '../src/session-dirs.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

// Mỗi test một harness: test gỡ bot khỏi nhóm, không để trạng thái nhóm rò sang test sau.
let h: Awaited<ReturnType<typeof startGroupHarness>>
beforeEach(async () => { h = await startGroupHarness({ sweepMs: 3_600_000 }) })
afterEach(async () => { await h.close() })

const textIncludes = (s: string) => (r: { lastRole?: string; lastUserText?: string }) => r.lastRole === 'user' && !!r.lastUserText?.includes(s)

/** Cả hai bot trả lời một tin trong nhóm, để mỗi cặp (bot, nhóm) có thư mục session trên đĩa. */
async function bothSpeak() {
  h.mock.script({ when: textIncludes('xin chào'), reply: { text: 'Chào.' } })
  const w = await h.wakeUser('xin chào', ['b1', 'b2'])
  await Promise.all(w.runIds.map((r) => h.done(r)))
  await h.until(() => h.groupDirs('b1', h.threadId).length > 0 && h.groupDirs('b2', h.threadId).length > 0)
}

test('hai phiên cùng space mở lần đầu cùng lúc dùng chung một runner', async () => {
  // Hai runner thì runner đầu mồ côi giữ phiên: closeSession không thấy nó và thư mục bị xoá dưới chân agent còn sống.
  const start = vi.spyOn(h.rt.supervisor as unknown as { startRunner: (...a: unknown[]) => Promise<unknown> }, 'startRunner')
  await bothSpeak()
  expect(start).toHaveBeenCalledTimes(1)
})

test('bot rời nhóm: phiên dừng rồi thư mục session của cặp đó bị xoá', async () => {
  await bothSpeak()
  await h.removeMember(h.threadId, 'b2')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
  expect(h.groupDirs('b1', h.threadId).length).toBeGreaterThan(0)
})

test('khởi động lại: thư mục của cặp đã rời bị quét, cặp còn sống giữ nguyên', async () => {
  await bothSpeak()
  const b1Before = h.groupDirs('b1', h.threadId)
  // Chỉ ghi DB, không báo runtime: như runtime chết trước khi kịp dọn.
  await h.removeMember(h.threadId, 'b2')
  expect(h.groupDirs('b2', h.threadId).length).toBeGreaterThan(0)
  const again = await h.restart({ sameDir: true })
  try {
    await h.until(() => h.groupDirs('b2', h.threadId).length === 0)
    expect(h.groupDirs('b1', h.threadId)).toEqual(b1Before)
  } finally { await again.close() }
})

test('bot rời rồi được thêm lại: phiên cũ đã đóng hẳn, lượt mới mở session mới và chạy xong', async () => {
  await bothSpeak()
  await h.removeMember(h.threadId, 'b2')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
  // Thêm lại như updateGroup: xoá removed_at, giữ segment.
  await h.db.update(schema.groupMember).set({ removedAt: null }).where(eq(schema.groupMember.botId, 'b2'))
  h.mock.script({ when: textIncludes('quay lại'), reply: { text: 'ĐÃ-QUAY-LẠI' } })
  const w = await h.wakeUser('quay lại', ['b2'])
  await h.done(w.runIds[0]!)
  expect(JSON.stringify(await h.msgs(h.threadId))).toContain('ĐÃ-QUAY-LẠI')
  await h.until(() => h.groupDirs('b2', h.threadId).length > 0)
})

test('bot rời nhóm giữa lượt: lượt thành cancelled rồi thư mục mới bị xoá', async () => {
  await bothSpeak()
  h.mock.script({ when: textIncludes('đang dở'), delayMs: 5000, reply: { text: 'KHÔNG-TỚI' } })
  const w = await h.wakeUser('đang dở', ['b2'])
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'running')
  await h.removeMember(h.threadId, 'b2')
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  await h.until(async () => (await h.statusOf(w.runIds[0]!)) === 'cancelled')
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
})

test('bot được thêm lại trước khi kịp xoá: thư mục giữ nguyên', async () => {
  await bothSpeak()
  const before = h.groupDirs('b2', h.threadId)
  // changed báo b2 rời nhưng hàng thành viên vẫn còn (đã thêm lại): không xoá session đang sống.
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b2'] })
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual(before)
})

test('lưu trữ nhóm: API gửi mọi thành viên trong removed, thư mục của mọi cặp bị xoá', async () => {
  await bothSpeak()
  await h.db.update(schema.botGroup).set({ archivedAt: new Date() }).where(eq(schema.botGroup.threadId, h.threadId))
  // Như groups.archive của API: archiveGroup trả mọi thành viên chưa rời.
  await h.rt.groups.changed({ threadId: h.threadId, removed: ['b1', 'b2'] })
  await h.rt.groups.dropping
  expect(h.groupDirs('b1', h.threadId)).toEqual([])
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
})

test('phiên nhóm xoay session: giữ segment hiện tại và ngay trước, xoá cũ hơn', async () => {
  await bothSpeak()
  const [root] = sessionsRoots(h.dataDir)
  // Segment cũ của b1 như sau vài lần nén. Segment 1 là session thật vừa chạy.
  for (const seg of [2, 3]) { mkdirSync(join(root!, `bot-b1~007E${h.threadId}~0023${seg}`)); writeFileSync(join(root!, `bot-b1~007E${h.threadId}~0023${seg}`, 'f'), 'x') }
  const b2Before = h.groupDirs('b2', h.threadId)
  await h.rt.projector.handle({ type: 'rotated', botId: groupSession('b1', h.threadId), segment: 4 })
  expect(h.groupDirs('b1', h.threadId).sort()).toEqual([`bot-b1~007E${h.threadId}~00233`])
  expect(h.groupDirs('b2', h.threadId)).toEqual(b2Before)
})

test('lưu trữ bot: stopBot dừng rồi xoá thư mục session nhóm của bot đó, bot khác giữ nguyên', async () => {
  await bothSpeak()
  const b1Before = h.groupDirs('b1', h.threadId)
  // Như bots.remove của API: bot lưu trữ trước, rồi mới gọi stop-bot. Hàng thành viên vẫn còn.
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b2'))
  await h.rt.groups.stopBot('b2')
  await h.rt.groups.dropping
  expect(h.groupDirs('b2', h.threadId)).toEqual([])
  expect(h.groupDirs('b1', h.threadId)).toEqual(b1Before)
})

test('khởi động lại: thư mục session nhóm của bot đã lưu trữ bị quét', async () => {
  await bothSpeak()
  const b1Before = h.groupDirs('b1', h.threadId)
  // Chỉ ghi DB, không báo runtime: như runtime chết trước khi kịp dọn.
  await h.db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'b2'))
  const again = await h.restart({ sameDir: true })
  try {
    await h.until(() => h.groupDirs('b2', h.threadId).length === 0)
    expect(h.groupDirs('b1', h.threadId)).toEqual(b1Before)
  } finally { await again.close() }
})
