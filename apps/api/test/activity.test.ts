import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { applyBotChange, appendMessage, putFile, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let aId: string, orgId: string, spaceId: string, botId: string, threadId: string
const master = () => api.deps.env.masterKey

const addRun = async (id: string, over: Partial<typeof schema.run.$inferInsert> = {}) => {
  await api.deps.systemDb.insert(schema.run).values({ id, orgId, spaceId, threadId, botId, status: 'completed', ...over })
}
const card = (runId: string, kind: string, tool?: string) => api.deps.systemDb.transaction((tx) => appendMessage(tx, master(), {
  threadId, role: 'bot', runId, blocks: [{ type: 'card', card: { kind, id: runId, botId, state: 'waiting', ...(tool ? { tool } : {}), summary: 'nội dung không được lộ' } }],
}))

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  ;[{ id: threadId }] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId, role: 'member' })
})
afterAll(async () => { await api?.close() })

test('activity.list: lượt đang chờ lên đầu, không lặp ở trang sau, lọc và phân trang; chỉ thấy space của mình', async () => {
  const t0 = Date.now() - 3_600_000
  const at = (m: number) => new Date(t0 + m * 60_000)
  await addRun('cu-cho', { status: 'running', createdAt: at(0) })
  await addRun('cu-may', { status: 'running', createdAt: at(1) })
  await addRun('xong1', { createdAt: at(2), toolCount: 3, startedAt: at(2), endedAt: at(3) })
  await addRun('xong2', { createdAt: at(3), skipped: true })
  await addRun('loi', { createdAt: at(4), status: 'failed', error: { message: JSON.stringify({ kind: 'error', message: 'model hết hạn mức' }) } })
  await card('cu-cho', 'tool-approval', 'write_file')
  await card('cu-may', 'need')

  const first = await a.activity.list({ botId, limit: 2 })
  expect(first.items.map((i) => i.runId)).toEqual(['cu-may', 'cu-cho', 'loi', 'xong2'])
  expect(first.items[0]).toMatchObject({ status: 'needs_takeover', waiting: { kind: 'need' } })
  expect(first.items[1]).toMatchObject({ status: 'needs_input', waiting: { kind: 'tool-approval', tool: 'write_file' } })
  expect(JSON.stringify(first)).not.toContain('nội dung không được lộ')
  expect(first.items[2]).toMatchObject({ status: 'failed', error: 'model hết hạn mức' })
  expect(first.items[3]).toMatchObject({ status: 'completed', skipped: true })
  const second = await a.activity.list({ botId, limit: 2, cursor: first.next })
  expect(second.items.map((i) => i.runId)).toEqual(['xong1'])

  expect((await a.activity.list({ botId, status: 'failed' })).items.map((i) => i.runId)).toEqual(['loi'])
  expect((await a.activity.list({ botId, status: 'needs_input' })).items.map((i) => i.runId)).toEqual(['cu-cho'])
  expect((await a.activity.list({ botId, trigger: 'routine' })).items).toEqual([])
  expect((await a.activity.list({ botId, from: new Date(Date.now() + 60_000) })).items).toEqual([])

  // Các lượt trên nằm ở thread chủ bot: thành viên khác không thấy.
  expect((await c.activity.list({ botId })).items).toEqual([])
  await expect(b.activity.list({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.activity.list({ botId, cursor: 'hong' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('activity.list: lượt lỗi cũ lưu JSON lồng vẫn chỉ hiện câu lỗi', async () => {
  await addRun('loi-long', { status: 'failed', error: { message: JSON.stringify({ kind: 'error', error: { message: 'model không tồn tại', code: 'UNKNOWN_MODEL' } }) } })
  const { items } = await a.activity.list({ botId, status: 'failed', limit: 1 })
  expect(items[0]).toMatchObject({ runId: 'loi-long', error: 'model không tồn tại' })
})

test('files.list: chỉ tệp bot gửi, không có ảnh mốc và tệp người tải; tìm theo tên, phân trang', async () => {
  const put = (name: string, createdBy: string | null) => api.deps.systemDb.transaction((tx) => putFile(tx, master(), { botId, name, mime: 'text/plain', data: Buffer.from('x'), createdBy }))
  await put('cong-no-10.xlsx', null); await put('doi-soat.csv', null); await put('man-hinh-1700000000000.jpg', null); await put('nguoi-tai.txt', aId)
  const all = await a.files.list({ botId, limit: 1 })
  expect(all.total).toBe(2)
  expect(all.items).toHaveLength(1)
  const more = await a.files.list({ botId, limit: 1, cursor: all.next })
  expect([...all.items, ...more.items].map((f) => f.name).sort()).toEqual(['cong-no-10.xlsx', 'doi-soat.csv'])
  expect((await a.files.list({ botId, text: 'CONG-NO' })).items.map((f) => f.name)).toEqual(['cong-no-10.xlsx'])
  expect((await a.files.list({ botId, text: '%' })).items).toEqual([])
  await expect(b.files.list({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bots.undo cần quyền control; chuyển cho runtime; NEWER_CHANGE trả lời rõ; thẻ của bot khác thì NOT_FOUND', async () => {
  const m = await card('xong1', 'bot-change')
  await expect(c.bots.undo({ botId, messageId: m.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.bots.undo({ botId, messageId: m.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await a.bots.undo({ botId, messageId: m.id })).toEqual({ ok: true })
  expect(runtimeCalls(api)).toContainEqual(['internal bots/undo', { messageId: m.id, userId: aId }])
  const other = await a.bots.create({ spaceId, name: 'Khác', mascot: 'tron' })
  await expect(a.bots.undo({ botId: other.id, messageId: m.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })

  const rt = api.deps.runtime as { internal: unknown }
  const saved = rt.internal
  rt.internal = async () => ({ ok: false, reason: 'NEWER_CHANGE' })
  expect(await a.bots.undo({ botId, messageId: m.id })).toEqual({ ok: false, reason: 'NEWER_CHANGE' })
  rt.internal = saved
})

test('lịch sử chỉ dẫn: bản do bot khác đổi hiện tên bot đó, bản bot tự đổi hiện tên hiện tại, bot đã xoá không mượn tên', async () => {
  const sys = api.deps.systemDb, master = api.deps.env.masterKey
  const cha = (await a.bots.create({ spaceId, name: 'Trưởng nhóm' })).id
  const con = (await a.bots.create({ spaceId, name: 'Con Lịch Sử' })).id
  const change = (instructions: string, by: string) => sys.transaction((t) => applyBotChange(t, master, { botId: con, changes: { instructions }, by }))
  await change('Của cha', `bot:${cha}`)
  await change('Tự đổi', `bot:${con}`)
  await change('Của bot đã mất', 'bot:khong-con-nua')
  const revs = await a.bots.revisions({ botId: con, field: 'instructions' })
  expect(revs.map((r) => r.by)).toEqual([
    { kind: 'bot', name: 'Bot đã xoá', me: false },
    { kind: 'bot', name: 'Con Lịch Sử', me: false },
    { kind: 'bot', name: 'Trưởng nhóm', me: false },
  ])
})

test('sửa instructions ở màn bot ghi một bản; khôi phục tạo bản mới, cần quyền control', async () => {
  await a.bots.update({ id: botId, patch: { instructions: 'Bản một' } })
  await a.bots.update({ id: botId, patch: { instructions: 'Bản hai', name: 'Kho' } })
  const revs = await a.bots.revisions({ botId, field: 'instructions' })
  expect(revs.map((r) => r.after)).toEqual(['Bản hai', 'Bản một'])
  expect(revs[0]).toMatchObject({ field: 'instructions', before: 'Bản một', by: { kind: 'user', name: 'Minh Anh', me: true } })
  expect((await c.bots.revisions({ botId, field: 'instructions' }))[0]!.by).toMatchObject({ me: false })
  await expect(c.bots.restoreRevision({ botId, revisionId: revs[1]!.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(b.bots.restoreRevision({ botId, revisionId: revs[1]!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await a.bots.restoreRevision({ botId, revisionId: revs[1]!.id })
  expect((await a.bots.list({})).find((x) => x.id === botId)).toMatchObject({ instructions: 'Bản một', name: 'Kho' })
  await a.bots.restoreRevision({ botId, revisionId: revs[1]!.id, side: 'before' })
  expect((await a.bots.list({})).find((x) => x.id === botId)!.instructions).toBe('')
  expect(await a.bots.revisions({ botId, field: 'instructions' })).toHaveLength(4)
  expect(runtimeCalls(api)).toContainEqual(['botUpdated', botId])
})

test('thẻ đổi cài đặt: nội dung sửa được chuyển cho runtime', async () => {
  await a.approvals.answer({ botId, cardId: 'k1', decision: 'once', edited: 'Nội dung đã sửa' })
  expect(runtimeCalls(api)).toContainEqual(['internal approvals/answer', { botId, cardId: 'k1', userId: aId, decision: 'once', edited: 'Nội dung đã sửa' }])
})

test('activity.list: thành viên thường chỉ thấy lượt ở thread của mình và lượt nhóm; quản trị thấy mọi lượt', async () => {
  const cId = (await c.me.get()).user.id
  const { threadId: cThread } = await c.threads.history({ botId })
  expect(cThread).not.toBe(threadId)
  await addRun('cua-a', { userId: aId })
  await addRun('cua-c', { threadId: cThread, userId: cId })
  const ids = async (who: typeof a) => (await who.activity.list({ botId, limit: 100 })).items.map((i) => i.runId)
  // Lượt nhóm: thread nhóm, không gắn người.
  const [{ id: groupThread }] = await api.deps.systemDb.insert(schema.thread).values({ orgId, spaceId, kind: 'group' }).returning()
  await addRun('cua-nhom', { threadId: groupThread })
  const seenByC = await ids(c)
  expect(seenByC).toContain('cua-c')
  expect(seenByC).toContain('cua-nhom')
  expect(seenByC).not.toContain('cua-a')
  // Lượt không gắn người (lịch do bot tạo) ở thread chủ bot không lộ cho thành viên khác.
  expect(seenByC).not.toContain('xong1')
  const seenByA = await ids(a)
  expect(seenByA).toEqual(expect.arrayContaining(['cua-a', 'cua-c', 'cua-nhom', 'xong1']))
})
