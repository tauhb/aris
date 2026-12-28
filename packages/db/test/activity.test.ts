import { eq, sql } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  appendMessage, botsWaiting, createDb, firstSentence, listActivity, newWrappedSpaceKey, runMigrations, schema, setRunTitle, updateMessageBlocks, waitingCardsOfThread, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const at = (min: number) => new Date(Date.UTC(2026, 10, 3, 8, min))

async function addRun(id: string, min: number, o: { status?: string; trigger?: string; title?: string; botId?: string; toolCount?: number; hadToolError?: boolean; startedAt?: Date; endedAt?: Date } = {}) {
  const botId = o.botId ?? 'b1'
  await sys.insert(schema.run).values({
    id, orgId: 'o1', spaceId: 's1', threadId: botId === 'b1' ? 'th1' : 'th2', botId, status: o.status ?? 'completed', trigger: o.trigger ?? 'user', createdAt: at(min),
    toolCount: o.toolCount ?? 0, hadToolError: o.hadToolError ?? false, startedAt: o.startedAt ?? null, endedAt: o.endedAt ?? null,
  })
  if (o.title) await sys.transaction((tx) => setRunTitle(tx, master, { runId: id, title: o.title! }))
}
const card = (runId: string, kind: string, extra: Record<string, unknown> = {}, threadId = 'th1') => sys.transaction((tx) => appendMessage(tx, master, {
  threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind, id: `c-${runId}`, state: 'waiting', since: at(0).toISOString(), ...extra } }],
}))
const list = (f: Partial<Parameters<typeof listActivity>[2]> = {}) => withTenant(app, u1, (tx) => listActivity(tx, master, { botId: 'b1', limit: 50, ...f }))
const ids = (r: { items: Array<{ runId: string }> }) => r.items.map((x) => x.runId)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' }, { id: 's2', orgId: 'o2', name: 'Khác', ownerId: 'u2' }, { id: 's3', orgId: 'o1', name: 'Phòng khác', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o2', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o1', role: 'owner' },
  ])
  await sys.insert(schema.spaceKey).values(['s1', 's2', 's3'].map((id, i) => ({ spaceId: id, orgId: i === 1 ? 'o2' : 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na' },
    { id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Rảnh' },
  ])
  await sys.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' }])
  await sys.insert(schema.routine).values({ id: 'ro1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Tin sáng', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' })

  await addRun('r-done', 1, { title: 'Tóm tắt báo cáo tháng', toolCount: 3, hadToolError: true, startedAt: at(1), endedAt: new Date(at(1).getTime() + 5000) })
  await addRun('r-fail', 2, { status: 'failed', title: 'Gửi email cho Minh' })
  await addRun('r-cancel', 3, { status: 'cancelled', title: 'Báo giá khách' })
  await addRun('r-queued', 4, { status: 'queued' })
  await addRun('r-wait', 5, { status: 'waiting', trigger: 'routine' })
  await addRun('r-run', 6, { status: 'running' })
  await addRun('r-tool', 7, { status: 'running' }); await card('r-tool', 'tool-approval', { tool: 'write' })
  await addRun('r-ask', 8, { status: 'running' }); await card('r-ask', 'ask', { question: 'Chọn gì?' })
  await addRun('r-secret', 9, { status: 'running' }); await card('r-secret', 'secret-request')
  await addRun('r-appr', 10, { status: 'running' }); await card('r-appr', 'approval')
  await addRun('r-need', 11, { status: 'running' }); await card('r-need', 'need')
  await addRun('r-old-card', 12, { status: 'completed' }); await card('r-old-card', 'ask')
  await addRun('r-hook', 13, { trigger: 'routine', title: 'Tin sáng' })
  await sys.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: 'ro1', runId: 'r-hook', scheduledFor: at(13), trigger: 'webhook', status: 'done' })
  await addRun('r-other-bot', 14, { botId: 'b2', status: 'running' }); await card('r-other-bot', 'ask', {}, 'th2')
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('lọc theo nguồn bot_message', async () => {
  await addRun('r-bm', 15, { trigger: 'bot_message', botId: 'b2', title: 'Việc từ bot khác' })
  const page = await list({ botId: 'b2', trigger: 'bot_message', limit: 10 })
  expect(ids(page)).toEqual(['r-bm'])
  expect(page.items[0]!.source).toBe('bot_message')
})

test('tiêu đề lưu dạng mã hoá, đọc lại đúng; thời lượng và số tool theo lượt', async () => {
  const [row] = await sys.select().from(schema.run).where(eq(schema.run.id, 'r-done'))
  expect(row!.title).not.toContain('báo cáo')
  const r = await list({ status: 'completed' })
  const x = r.items.find((i) => i.runId === 'r-done')!
  expect(x).toMatchObject({ title: 'Tóm tắt báo cáo tháng', status: 'completed', toolCount: 3, hadToolError: true, durationMs: 5000 })
})

test('lọc theo trạng thái; thẻ đang chờ thành needs_input hoặc needs_takeover', async () => {
  expect(ids(await list({ status: 'needs_input' })).sort()).toEqual(['r-appr', 'r-ask', 'r-secret', 'r-tool'])
  expect(ids(await list({ status: 'needs_takeover' }))).toEqual(['r-need'])
  expect(ids(await list({ status: 'running' }))).toEqual(['r-run'])
  // 'waiting' của routine chưa tới lượt là đang xếp hàng.
  expect(ids(await list({ status: 'queued' }))).toEqual(['r-wait', 'r-queued'])
  expect(ids(await list({ status: 'failed' }))).toEqual(['r-fail'])
  expect(ids(await list({ status: 'cancelled' }))).toEqual(['r-cancel'])
  // Lượt đã xong không còn cần người dù thẻ cũ còn ghi 'waiting'.
  expect(ids(await list({ status: 'completed' }))).toEqual(['r-hook', 'r-old-card', 'r-done'])
  const all = await list()
  expect(all.items.find((i) => i.runId === 'r-tool')?.status).toBe('needs_input')
  expect(all.items.find((i) => i.runId === 'r-need')?.status).toBe('needs_takeover')
  expect(all.items.find((i) => i.runId === 'r-wait')?.status).toBe('queued')
})

test('thẻ đã trả lời thì lượt quay về đang chạy', async () => {
  await addRun('r-later', 15, { status: 'running' })
  const m = await card('r-later', 'ask')
  expect((await list({ status: 'needs_input' })).items.some((i) => i.runId === 'r-later')).toBe(true)
  await sys.transaction((tx) => updateMessageBlocks(tx, master, { messageId: m.id, blocks: [{ type: 'card', card: { kind: 'ask', state: 'answered' } }] }))
  expect((await list({ status: 'running' })).items.map((i) => i.runId)).toContain('r-later')
  expect((await list({ status: 'needs_input' })).items.some((i) => i.runId === 'r-later')).toBe(false)
  await sys.delete(schema.run).where(eq(schema.run.id, 'r-later'))
})

test('lọc theo nguồn: chat, routine và nguồn cụ thể của routine', async () => {
  const user = await list({ trigger: 'user' })
  expect(ids(user)).toContain('r-done'); expect(ids(user)).not.toContain('r-hook')
  expect(ids(await list({ trigger: 'routine' }))).toEqual(['r-hook', 'r-wait'])
  expect(ids(await list({ trigger: 'webhook' }))).toEqual(['r-hook'])
  expect(ids(await list({ trigger: 'github' }))).toEqual([])
  const all = await list()
  expect(all.items.find((i) => i.runId === 'r-hook')).toMatchObject({ source: 'webhook', routineId: 'ro1' })
  expect(all.items.find((i) => i.runId === 'r-done')).toMatchObject({ source: 'user', routineId: null })
  expect(all.items.find((i) => i.runId === 'r-wait')?.source).toBe('routine')
})

test('lọc theo ngày, tính cả hai đầu', async () => {
  expect(ids(await list({ from: at(2), to: at(3) }))).toEqual(['r-cancel', 'r-fail'])
})

test('tìm chữ trong tiêu đề đã giải mã, không phân biệt hoa thường; kết hợp được với lọc khác', async () => {
  expect(ids(await list({ text: 'BÁO' }))).toEqual(['r-cancel', 'r-done'])
  expect(ids(await list({ text: 'báo', status: 'cancelled' }))).toEqual(['r-cancel'])
  expect(ids(await list({ text: 'không có đâu' }))).toEqual([])
})

test('tìm chữ có phân trang', async () => {
  const p1 = await list({ text: 'báo', limit: 1 })
  expect(ids(p1)).toEqual(['r-cancel']); expect(p1.next).toBeTruthy()
  const p2 = await list({ text: 'báo', limit: 1, cursor: p1.next })
  expect(ids(p2)).toEqual(['r-done']); expect(p2.next).toBeUndefined()
})

test('cursor ổn định: không sót, không lặp kể cả trùng giờ và phần micro giây', async () => {
  const bot = 'b3'
  await sys.insert(schema.thread).values({ id: 'th3', orgId: 'o1', spaceId: 's1', botId: bot })
  const same = '2026-11-03 09:00:00.123456+00'
  // Trùng tới mili giây, khác micro giây, và trùng hẳn.
  for (const [id, ts] of [['a', same], ['b', same], ['c', '2026-11-03 09:00:00.123789+00'], ['d', '2026-11-03 09:00:00.123100+00'], ['e', same]] as const) {
    await sys.execute(sql.raw(`insert into run (id, org_id, space_id, thread_id, bot_id, status, created_at) values ('${id}', 'o1', 's1', 'th3', '${bot}', 'completed', '${ts}')`))
  }
  const seen: string[] = []
  let cursor: string | undefined
  for (let i = 0; i < 6; i++) {
    const r = await list({ botId: bot, limit: 2, cursor })
    seen.push(...ids(r))
    cursor = r.next
    if (!cursor) break
  }
  expect(seen).toEqual(['c', 'e', 'b', 'a', 'd'])
  await expect(list({ botId: bot, cursor: 'rác' })).rejects.toThrow(/cursor/)
})

test('dòng có link tới tin đầu tiên của lượt', async () => {
  await addRun('r-link', 16, {})
  const m1 = await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', runId: 'r-link', blocks: [{ type: 'text', text: 'câu hỏi' }] }))
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'bot', runId: 'r-link', blocks: [{ type: 'text', text: 'đáp' }] }))
  const x = (await list()).items.find((i) => i.runId === 'r-link')!
  expect(x).toMatchObject({ messageId: m1.id, messageSeq: m1.seq })
  expect((await list()).items.find((i) => i.runId === 'r-fail')).toMatchObject({ messageId: null, messageSeq: null })
  await sys.delete(schema.message).where(eq(schema.message.runId, 'r-link'))
  await sys.delete(schema.run).where(eq(schema.run.id, 'r-link'))
})

test('RLS: người ở space khác, kể cả cùng tổ chức, không đọc được hoạt động của bot', async () => {
  expect((await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => listActivity(tx, master, { botId: 'b1', limit: 10 }))).items).toEqual([])
  expect((await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => listActivity(tx, master, { botId: 'b1', limit: 10 }))).items).toEqual([])
  expect(await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => botsWaiting(tx, master, ['s1']))).toEqual([])
})

test('botsWaiting: mỗi bot một dòng là thẻ chờ lâu nhất, không có nội dung thẻ', async () => {
  const rows = await withTenant(app, u1, (tx) => botsWaiting(tx, master, ['s1']))
  expect(rows.map((r) => r.botId).sort()).toEqual(['b1', 'b2'])
  const b1 = rows.find((r) => r.botId === 'b1')!
  expect(b1).toMatchObject({ runId: 'r-tool', kind: 'tool-approval', tool: 'write' })
  expect(JSON.stringify(rows)).not.toContain('Chọn gì?')
  expect(await withTenant(app, u1, (tx) => botsWaiting(tx, master, []))).toEqual([])
})

test('lỗi 3: thẻ chờ của lượt đã xong vẫn tính (lượt của cha xong, con đang chờ duyệt); thẻ đã trả lời thì không', async () => {
  await sys.insert(schema.bot).values({ id: 'b4', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Con chờ' })
  await sys.insert(schema.thread).values({ id: 'th4', orgId: 'o1', spaceId: 's1', botId: 'b4' })
  await sys.insert(schema.run).values({ id: 'r-cha-xong', orgId: 'o1', spaceId: 's1', threadId: 'th4', botId: 'b4', status: 'completed', trigger: 'user', createdAt: at(20) })
  const m = await card('r-cha-xong', 'tool-approval', { tool: 'write_file' }, 'th4')
  const of = async () => (await withTenant(app, u1, (tx) => botsWaiting(tx, master, ['s1']))).find((r) => r.botId === 'b4')
  expect(await of()).toMatchObject({ runId: 'r-cha-xong', messageId: m.id, kind: 'tool-approval', tool: 'write_file' })
  await sys.transaction((tx) => updateMessageBlocks(tx, master, { messageId: m.id, blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'x', state: 'allowed' } }] }))
  expect(await of()).toBeUndefined()
})

test('botsWaiting: bot đã lưu trữ không tính', async () => {
  await sys.update(schema.bot).set({ archivedAt: at(0) }).where(eq(schema.bot.id, 'b2'))
  const rows = await withTenant(app, u1, (tx) => botsWaiting(tx, master, ['s1']))
  expect(rows.map((r) => r.botId)).toEqual(['b1'])
  await sys.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, 'b2'))
})

test('theo người: botsWaiting chỉ thread riêng của người đó; listActivity lượt của người đó và lượt không gắn người', async () => {
  await sys.insert(schema.bot).values({ id: 'b5', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Kho' })
  await sys.insert(schema.thread).values([
    { id: 'th5-u1', orgId: 'o1', spaceId: 's1', botId: 'b5', userId: 'u1' }, { id: 'th5-u2', orgId: 'o1', spaceId: 's1', botId: 'b5', userId: 'u2' },
  ])
  const r = (id: string, threadId: string, userId: string | null, min: number) => ({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b5', userId, status: 'running', createdAt: at(min) })
  await sys.insert(schema.run).values([r('r5-u1', 'th5-u1', 'u1', 30), r('r5-u2', 'th5-u2', 'u2', 31), r('r5-none', 'th5-u1', null, 32)])
  await card('r5-u1', 'ask', {}, 'th5-u1')
  const mine = (userId?: string) => sys.transaction(async (tx) => (await botsWaiting(tx, master, ['s1'], userId)).filter((w) => w.botId === 'b5').map((w) => w.runId))
  expect(await mine('u1')).toEqual(['r5-u1'])
  expect(await mine('u2')).toEqual([])
  expect(await mine()).toEqual(['r5-u1'])
  const runs = (userId?: string) => sys.transaction(async (tx) => ids(await listActivity(tx, master, { botId: 'b5', limit: 10, userId })).sort())
  // Lượt không gắn người nằm ở thread chủ bot: chỉ chủ bot thấy, không lộ cho người khác.
  expect(await runs('u2')).toEqual(['r5-u2'])
  expect(await runs('u1')).toEqual(['r5-none', 'r5-u1'])
  expect(await runs()).toEqual(['r5-none', 'r5-u1', 'r5-u2'])
})

test('theo người: listActivity tính theo thread của lượt; thread cũ chưa gắn người là của chủ bot; lượt nhóm ai cũng thấy', async () => {
  await sys.insert(schema.bot).values({ id: 'b6', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Kho 6' })
  await sys.insert(schema.thread).values([
    { id: 'th6-cu', orgId: 'o1', spaceId: 's1', botId: 'b6', userId: null }, { id: 'th6-u2', orgId: 'o1', spaceId: 's1', botId: 'b6', userId: 'u2' },
    { id: 'th6-nhom', orgId: 'o1', spaceId: 's1', kind: 'group' },
  ])
  const r = (id: string, threadId: string, userId: string | null, min: number) => ({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b6', userId, status: 'completed', createdAt: at(min) })
  // r6-lich: lịch do bot tạo (không người) ở thread cũ của chủ bot; r6-u2-o-chu: người gửi lần ra u2 nhưng lượt chạy ở thread chủ bot.
  await sys.insert(schema.run).values([r('r6-lich', 'th6-cu', null, 40), r('r6-u2', 'th6-u2', 'u2', 41), r('r6-nhom', 'th6-nhom', null, 42), r('r6-u2-o-chu', 'th6-cu', 'u2', 43)])
  const runs = (userId?: string) => sys.transaction(async (tx) => ids(await listActivity(tx, master, { botId: 'b6', limit: 10, userId })).sort())
  expect(await runs('u2')).toEqual(['r6-nhom', 'r6-u2'])
  expect(await runs('u1')).toEqual(['r6-lich', 'r6-nhom', 'r6-u2-o-chu'])
  expect(await runs()).toEqual(['r6-lich', 'r6-nhom', 'r6-u2', 'r6-u2-o-chu'])
})

test('firstSentence: câu đầu, tối đa 120 ký tự, không cắt đôi ký tự', () => {
  expect(firstSentence('Xin chào. Câu thứ hai.')).toBe('Xin chào.')
  expect(firstSentence('\n\n  Dòng một\nDòng hai')).toBe('Dòng một')
  expect(firstSentence('Phiên bản 1.2 mới có gì? Đọc đi')).toBe('Phiên bản 1.2 mới có gì?')
  expect(firstSentence('   ')).toBeNull()
  const long = '😀'.repeat(130)
  expect(Array.from(firstSentence(long)!)).toHaveLength(120)
  expect(firstSentence(long)!.endsWith('😀')).toBe(true)
})

test('tuỳ chọn thông báo mỗi người mỗi bot, mặc định all', async () => {
  await sys.insert(schema.botUserState).values({ userId: 'u1', botId: 'b1', orgId: 'o1', spaceId: 's1' })
  const [row] = await sys.select().from(schema.botUserState).where(eq(schema.botUserState.botId, 'b1'))
  expect(row!.notify).toBe('all')
})

test('endReason của lượt đi cùng mục hoạt động (dừng vì chạm trần)', async () => {
  await sys.update(schema.run).set({ endReason: 'budget_exceeded' }).where(eq(schema.run.id, 'r-fail'))
  const items = (await list()).items
  expect(items.find((x) => x.runId === 'r-fail')?.endReason).toBe('budget_exceeded')
  expect(items.find((x) => x.runId === 'r-done')?.endReason).toBeNull()
  await sys.update(schema.run).set({ endReason: null }).where(eq(schema.run.id, 'r-fail'))
})

test('lượt parked (đỗ chờ duyệt) hiện là needs_input trong hoạt động và vẫn là thẻ chờ của thread, không là hàng chờ hay đã xong', async () => {
  await addRun('r-parked', 30, { status: 'parked' }); await card('r-parked', 'tool-approval', { tool: 'shell', parked: true })
  expect(ids(await list({ status: 'needs_input' }))).toContain('r-parked')
  expect(ids(await list({ status: 'queued' }))).not.toContain('r-parked')
  expect(ids(await list({ status: 'completed' }))).not.toContain('r-parked')
  expect((await list()).items.find((i) => i.runId === 'r-parked')?.status).toBe('needs_input')
  // botsWaiting chỉ lấy thẻ cũ nhất của mỗi thread, nên xem thẳng danh sách thẻ mà nó dựa vào.
  const rows = await withTenant(app, u1, (tx) => waitingCardsOfThread(tx, master, 's1', 'th1'))
  expect(rows.map((r) => r.runId)).toContain('r-parked')
})

test('GĐ 4: hoạt động lọc theo người gồm lượt ở thread việc nền của chính họ, không của người khác', async () => {
  await sys.insert(schema.thread).values([{ id: 'th-work', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'work' }, { id: 'th-work2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'work' }])
  for (const [id, threadId] of [['r-work', 'th-work'], ['r-work2', 'th-work2']] as const) await sys.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', status: 'completed', trigger: 'work', createdAt: at(40) })
  const got = ids(await list({ userId: 'u1' }))
  expect(got).toContain('r-work')
  expect(got).not.toContain('r-work2')
})
