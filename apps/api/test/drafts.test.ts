// NC23a: threads.editDraft: sửa/chọn một bản của thẻ drafts, chỉ trong thread của chính người gọi.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, readMessage, schema } from '@aris/db'
import { DRAFT_LIMITS, type DraftsCard } from '@aris/contracts'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, archivedBotId: string, orgId: string, lanId: string
let cardMsg: string, postMsg: string, textMsg: string, archivedMsg: string

const variants = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Bản ${i + 1}`, subject: `Tiêu đề ${i + 1}`, body: `Nội dung ${i + 1}` }))
const card = (o: Partial<DraftsCard> = {}): DraftsCard => ({ kind: 'drafts', id: 'c1', type: 'email', variants: variants(3), chosen: null, edited: {}, ...o })
const post = (threadId: string, blocks: Array<{ type: 'text'; text: string } | { type: 'card'; card: Record<string, unknown> }>) =>
  api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role: 'bot', blocks })).then((m) => m.id)
const cardOf = async (id: string) => {
  const m = await api.deps.systemDb.transaction((tx) => readMessage(tx, api.deps.env.masterKey, id))
  return m!.blocks.flatMap((b) => (b.type === 'card' && b.card.kind === 'drafts' ? [b.card as unknown as DraftsCard] : []))[0]!
}

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  ;[{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  botId = (await minh.bots.create({ spaceId, name: 'Soạn thư' })).id
  archivedBotId = (await minh.bots.create({ spaceId, name: 'Cũ' })).id
  const me = await minh.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
  const th = (await minh.threads.history({ botId })).threadId
  cardMsg = await post(th, [{ type: 'text', text: 'Đây là 3 bản' }, { type: 'card', card: card() as unknown as Record<string, unknown> }])
  postMsg = await post(th, [{ type: 'card', card: card({ type: 'post', variants: variants(2).map(({ subject, ...v }) => v) }) as unknown as Record<string, unknown> }])
  textMsg = await post(th, [{ type: 'text', text: 'Không có thẻ' }])
  const th2 = (await minh.threads.history({ botId: archivedBotId })).threadId
  archivedMsg = await post(th2, [{ type: 'card', card: card() as unknown as Record<string, unknown> }])
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, archivedBotId))
})
afterAll(async () => { await api?.close() })

test('sửa body và tiêu đề lưu vào edited, chưa chọn', async () => {
  const r = await minh.threads.editDraft({ botId, messageId: cardMsg, index: 1, subject: 'Mới', body: 'Đã sửa' })
  expect(r.card).toMatchObject({ chosen: null, edited: { '1': { subject: 'Mới', body: 'Đã sửa' } } })
  expect((await cardOf(cardMsg)).edited['1']).toEqual({ subject: 'Mới', body: 'Đã sửa' })
})

test('sửa tiếp chỉ body: giữ tiêu đề đã sửa', async () => {
  const r = await minh.threads.editDraft({ botId, messageId: cardMsg, index: 1, body: 'Sửa lần hai' })
  expect(r.card.edited['1']).toEqual({ subject: 'Mới', body: 'Sửa lần hai' })
})

test('choose ghi chosen=1, giữ bản sửa; choose lại bản khác đổi chosen', async () => {
  const r = await minh.threads.editDraft({ botId, messageId: cardMsg, index: 1, choose: true })
  expect(r.card.chosen).toBe(1); expect(r.card.edited['1']!.body).toBe('Sửa lần hai')
  expect((await cardOf(cardMsg)).chosen).toBe(1)
})

test('phát thread.message.updated', async () => {
  const th = (await minh.threads.history({ botId })).threadId
  const before = (await api.deps.systemDb.select().from(schema.event).where(eq(schema.event.threadId, th))).length
  await minh.threads.editDraft({ botId, messageId: cardMsg, index: 0, body: 'Bản một sửa' })
  const evs = await api.deps.systemDb.select().from(schema.event).where(eq(schema.event.threadId, th))
  expect(evs.length).toBe(before + 1)
  expect(evs.at(-1)!.type).toBe('thread.message.updated')
})

test('thread người khác: NOT_FOUND và không đổi gì', async () => {
  await expect(lan.threads.editDraft({ botId, messageId: cardMsg, index: 0, choose: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('index ngoài số bản: BAD_REQUEST (4 khi chỉ 3 bản)', async () => {
  await expect(minh.threads.editDraft({ botId, messageId: cardMsg, index: 4, body: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('không có thay đổi nào: BAD_REQUEST', async () => {
  await expect(minh.threads.editDraft({ botId, messageId: cardMsg, index: 0 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.threads.editDraft({ botId, messageId: cardMsg, index: 0, choose: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('body vượt trần hoặc chỉ khoảng trắng: BAD_REQUEST', async () => {
  await expect(minh.threads.editDraft({ botId, messageId: cardMsg, index: 0, body: 'x'.repeat(DRAFT_LIMITS.body + 1) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.threads.editDraft({ botId, messageId: cardMsg, index: 0, body: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

test('chủ bot (xem được thread người khác) sửa tin của Lan: NOT_FOUND, không đổi gì', async () => {
  const lanTh = (await lan.threads.history({ botId })).threadId
  const id = await post(lanTh, [{ type: 'card', card: card({ id: 'c3' }) as unknown as Record<string, unknown> }])
  await expect(minh.threads.editDraft({ botId, messageId: id, index: 0, body: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await cardOf(id)).edited).toEqual({})
})

test('tin không có thẻ drafts, tin không có: NOT_FOUND', async () => {
  await expect(minh.threads.editDraft({ botId, messageId: textMsg, index: 0, body: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.threads.editDraft({ botId, messageId: 'khong-co', index: 0, body: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bài đăng không có tiêu đề: subject bị từ chối', async () => {
  await expect(minh.threads.editDraft({ botId, messageId: postMsg, index: 0, subject: 'x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const r = await minh.threads.editDraft({ botId, messageId: postMsg, index: 0, body: 'Bài sửa' })
  expect(r.card.edited['0']).toEqual({ body: 'Bài sửa' })
})

test('bot lưu trữ: PRECONDITION_FAILED đúng câu', async () => {
  await expect(minh.threads.editDraft({ botId: archivedBotId, messageId: archivedMsg, index: 0, choose: true }))
    .rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
})

test('hai lần sửa đồng thời hai bản khác nhau: cả hai đều còn', async () => {
  const id = await post((await minh.threads.history({ botId })).threadId, [{ type: 'card', card: card({ id: 'c2' }) as unknown as Record<string, unknown> }])
  await Promise.all([0, 2].map((i) => minh.threads.editDraft({ botId, messageId: id, index: i, body: `Sửa ${i}` })))
  expect(Object.keys((await cardOf(id)).edited).sort()).toEqual(['0', '2'])
})
