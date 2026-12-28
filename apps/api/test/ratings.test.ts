// NC20: API chấm câu trả lời, thống kê đánh giá, nhãn Cần xem, câu thử từ đánh giá.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, ensureBotThread, schema } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'
import { rateInThread } from '../src/ratings.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, a: Rpc, c: Rpc, out: Rpc
let aId: string, cId: string, orgId: string, spaceId: string, botId: string
const master = () => api.deps.env.masterKey
const sys = () => api.deps.systemDb
const text = (t: string) => [{ type: 'text' as const, text: t }]

/** Dựng cặp tin (người hỏi, bot trả lời) trong thread riêng của `userId` với bot. */
async function seedPair(userId: string, q: string, answer: string) {
  return sys().transaction(async (tx) => {
    const th = await ensureBotThread(tx, { botId, userId })
    await appendMessage(tx, master(), { threadId: th.id, role: 'user', blocks: text(q), authorId: userId })
    const bm = await appendMessage(tx, master(), { threadId: th.id, role: 'bot', blocks: text(answer) })
    return { threadId: th.id, botMsg: bm.id }
  })
}

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  out = rpcClient(api, await api.signUp('x@khac.vn', 'Người Khác'))
  const me = await a.me.get(); aId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await seedCredential(api, { id: 'c1', orgId, ownerId: aId, models: ['mock-a'] })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  cId = (await c.me.get()).user.id
  await sys().insert(schema.spaceMember).values({ spaceId, userId: cId, orgId, role: 'member' })
}, 60_000)
afterAll(async () => { await api?.close() })

test('threads.rate: chấm, đổi, gỡ; history trả rating của người xem', async () => {
  const { botMsg } = await seedPair(aId, 'Tồn kho hôm nay?', 'Còn 12 thùng.')
  expect(await a.threads.rate({ botId, messageId: botMsg, value: 1 })).toEqual({ rating: { value: 1, comment: null } })
  expect(await a.threads.rate({ botId, messageId: botMsg, value: -1, comment: 'Sai số' })).toEqual({ rating: { value: -1, comment: 'Sai số' } })
  const h = await a.threads.history({ botId })
  expect(h.messages.find((m) => m.id === botMsg)!.rating).toEqual({ value: -1, comment: 'Sai số' })
  expect(h.messages.filter((m) => m.role === 'user').every((m) => m.rating === null)).toBe(true)
  expect(await a.threads.rate({ botId, messageId: botMsg, value: null })).toEqual({ rating: null })
  expect((await a.threads.history({ botId })).messages.find((m) => m.id === botMsg)!.rating).toBeNull()
})

test('threads.rate: nhận xét quá 2000 ký tự bị từ chối ở hợp đồng', async () => {
  const { botMsg } = await seedPair(aId, 'Hỏi dài', 'Đáp dài')
  await expect(a.threads.rate({ botId, messageId: botMsg, value: -1, comment: 'x'.repeat(2001) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await a.threads.rate({ botId, messageId: botMsg, value: -1, comment: 'x'.repeat(2000) })).rating?.value).toBe(-1)
})

test('threads.rate: tin user BAD_REQUEST; tin thread khác NOT_FOUND; người ngoài space NOT_FOUND', async () => {
  const { botMsg } = await seedPair(aId, 'Hỏi', 'Đáp')
  const th = await a.threads.history({ botId })
  const userMsg = th.messages.find((m) => m.role === 'user')!
  await expect(a.threads.rate({ botId, messageId: userMsg.id, value: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Tin của thread người khác (c) không chấm được qua thread của a.
  const other = await seedPair(cId, 'Hỏi c', 'Đáp c')
  await expect(a.threads.rate({ botId, messageId: other.botMsg, value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  // Thread test: tin của nó không thuộc thread của người chấm.
  const d = await a.bots.draft.create({ botId })
  const tm = await sys().transaction((tx) => appendMessage(tx, master(), { threadId: d.testThreadId, role: 'bot', blocks: text('thử') }))
  await expect(a.threads.rate({ botId, messageId: tm.id, value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(out.threads.rate({ botId, messageId: botMsg, value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('threads.rate: quản trị xem thread người khác thì chấm được cho riêng mình', async () => {
  const p = await seedPair(cId, 'Hỏi c2', 'Đáp c2')
  expect(await a.threads.rate({ botId, userId: cId, messageId: p.botMsg, value: 1 })).toEqual({ rating: { value: 1, comment: null } })
  // c không thấy đánh giá của a.
  expect((await c.threads.history({ botId })).messages.find((m) => m.id === p.botMsg)!.rating).toBeNull()
  expect((await a.threads.history({ botId, userId: cId })).messages.find((m) => m.id === p.botMsg)!.rating).toEqual({ value: 1, comment: null })
  // Thành viên thường không xem được thread người khác nên cũng không chấm.
  await expect(c.threads.rate({ botId, userId: aId, messageId: p.botMsg, value: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('groups.rate: mỗi thành viên một đánh giá riêng', async () => {
  const mk = async (name: string) => {
    const id = (await a.bots.create({ spaceId, name })).id
    await a.bots.update({ id, patch: { modelProvider: 'c1', modelId: 'mock-a' } })
    return id
  }
  const b1 = await mk('An'); const b2 = await mk('Bình')
  const g = await a.groups.create({ spaceId, name: 'Đội', botIds: [b1, b2] })
  const [run] = await sys().insert(schema.run).values({ orgId, spaceId, threadId: g.threadId, botId: b1, status: 'completed' }).returning()
  const bm = await sys().transaction((tx) => appendMessage(tx, master(), { threadId: g.threadId, role: 'bot', runId: run!.id, blocks: text('Trả lời nhóm') }))
  expect(await a.groups.rate({ id: g.id, messageId: bm.id, value: 1 })).toEqual({ rating: { value: 1, comment: null } })
  expect(await c.groups.rate({ id: g.id, messageId: bm.id, value: -1, comment: 'Dài dòng' })).toEqual({ rating: { value: -1, comment: 'Dài dòng' } })
  expect((await a.groups.history({ id: g.id })).messages.find((m) => m.id === bm.id)!.rating).toEqual({ value: 1, comment: null })
  expect((await c.groups.history({ id: g.id })).messages.find((m) => m.id === bm.id)!.rating).toEqual({ value: -1, comment: 'Dài dòng' })
  await expect(out.groups.rate({ id: g.id, messageId: bm.id, value: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bots.ratings.list: chủ bot thấy nhận xét; thành viên thường FORBIDDEN; con trỏ sai BAD_REQUEST', async () => {
  const p = await seedPair(cId, 'Câu hỏi riêng', 'Đáp án chê')
  await c.threads.rate({ botId, messageId: p.botMsg, value: -1, comment: 'Nhận xét kín' })
  const l = await a.bots.ratings.list({ botId, filter: { days: 30, value: -1, withComment: true } })
  const row = l.rows.find((r) => r.comment === 'Nhận xét kín')!
  expect(row).toMatchObject({ botId, value: -1, answer: 'Đáp án chê', surface: 'web', rater: { kind: 'user', name: 'Bảo' } })
  const s = await a.bots.ratings.summary({ botId, days: 30 })
  expect(s.down).toBeGreaterThanOrEqual(1)
  await expect(c.bots.ratings.list({ botId, filter: { days: 30 } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.bots.ratings.summary({ botId, days: 30 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(out.bots.ratings.list({ botId, filter: { days: 30 } })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.bots.ratings.list({ botId, filter: { days: 30 }, cursor: 'khong-phai-ngay|x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.ratings.list({ botId, filter: { days: 30 }, cursor: 'khongcotro' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.ratings.list({ botId, filter: { days: 30 }, cursor: '1|x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('bots.list: needsReview chỉ với bot canManage; clear thì tắt', async () => {
  const mine = (await a.bots.list({})).find((b) => b.id === botId)!
  expect(mine.canManage).toBe(true)
  expect(mine.needsReview!.down).toBeGreaterThanOrEqual(1)
  expect(mine.needsReview!.since).toBeInstanceOf(Date)
  expect(mine.needsReview!.version === null || Number.isInteger(mine.needsReview!.version)).toBe(true)
  expect((await c.bots.list({})).find((b) => b.id === botId)).toMatchObject({ canManage: false, needsReview: null })
  await expect(c.bots.ratings.clear({ botId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await a.bots.ratings.clear({ botId })).toEqual({ ok: true })
  expect((await a.bots.list({})).find((b) => b.id === botId)!.needsReview).toBeNull()
})

test('admin.ratings.summary/list: admin xem cả org; member FORBIDDEN', async () => {
  const s = await a.admin.ratings.summary({ days: 30 })
  expect(s.total).toBeGreaterThanOrEqual(1)
  expect(s.byBot.some((b) => b.botId === botId)).toBe(true)
  const l = await a.admin.ratings.list({ filter: { days: 30 } })
  expect(l.rows.length).toBeGreaterThanOrEqual(1)
  await expect(c.admin.ratings.summary({ days: 30 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(c.admin.ratings.list({ filter: { days: 30 } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Người ngoài tổ chức không thấy đánh giá của org này.
  const o = await out.admin.ratings.list({ filter: { days: 30 } })
  expect(o.rows.some((r) => r.botId === botId)).toBe(false)
})

test('prefill + tests.create ratingId: source feedback; 👍 BAD_REQUEST; trùng BAD_REQUEST', async () => {
  const dn = await seedPair(aId, 'Giá nhập kho?', 'Giá 10 đồng.')
  await a.threads.rate({ botId, messageId: dn.botMsg, value: -1, comment: 'Thiếu đơn vị' })
  const up = await seedPair(aId, 'Câu tốt', 'Đáp tốt')
  await a.threads.rate({ botId, messageId: up.botMsg, value: 1 })
  const rows = (await a.bots.ratings.list({ botId, filter: { days: 30 } })).rows
  const downRow = rows.find((r) => r.comment === 'Thiếu đơn vị')!
  const upRow = rows.find((r) => r.answer === 'Đáp tốt')!
  const pf = await a.bots.ratings.prefill({ botId, ratingId: downRow.id })
  expect(pf.message).toBe('Giá nhập kho?')
  expect(pf.rubric).toContain('Thiếu đơn vị')
  expect(pf.testCaseId).toBeNull()
  await expect(c.bots.ratings.prefill({ botId, ratingId: downRow.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(a.bots.ratings.prefill({ botId, ratingId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const input = { message: pf.message, mustInclude: [], mustExclude: [], rubric: pf.rubric }
  const made = await a.bots.tests.create({ botId, input, ratingId: downRow.id })
  expect(made.source).toBe('feedback')
  expect((await a.bots.ratings.prefill({ botId, ratingId: downRow.id })).testCaseId).toBe(made.id)
  await expect(a.bots.tests.create({ botId, input, ratingId: downRow.id })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Đánh giá này đã ở bộ câu thử' })
  await expect(a.bots.tests.create({ botId, input, ratingId: upRow.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Đánh giá của bot khác: BAD_REQUEST (không lộ có tồn tại).
  const other = (await a.bots.create({ spaceId, name: 'Bot Hai' })).id
  await expect(a.bots.tests.create({ botId: other, input, ratingId: downRow.id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(a.bots.ratings.prefill({ botId: other, ratingId: downRow.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('rateInThread: luồng mật, thử, API bị từ chối trước khi đọc tin', async () => {
  for (const kind of ['sealed', 'test', 'api']) {
    await expect(rateInThread({} as never, {} as never, { id: 't', kind }, { messageId: 'm', value: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
})
