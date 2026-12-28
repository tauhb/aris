// GĐ 1 Task 14: hộp "Chờ bạn" (spec §9): thẻ mở giao cho mình, từ mọi bot và mọi nhóm.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, ensureBotThread, readMessage, schema, updateMessageBlocks } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, m: ReturnType<typeof rpcClient>
let aId: string, mId: string, spaceId: string, botId: string, orgId: string
let privateThread: string, groupThread: string, roomThread: string, testThread: string
const sys = () => api.deps.systemDb
const master = () => api.deps.env.masterKey

const post = async (threadId: string, card: Record<string, unknown>) =>
  (await sys().transaction((tx) => appendMessage(tx, master(), { threadId, role: 'bot', blocks: [{ type: 'card', card: { botId, state: 'waiting', ...card } }] }))).id
const close = (messageId: string, patch: Record<string, unknown>) => sys().transaction(async (tx) => {
  const msg = (await readMessage(tx, master(), messageId))!
  await updateMessageBlocks(tx, master(), { messageId, blocks: msg.blocks.map((b) => (b.type === 'card' ? { type: 'card', card: { ...b.card, ...patch } } : b)) })
})
const setExpiry = (messageId: string, hours: number) => sys().update(schema.waitingCard).set({ expiresAt: new Date(Date.now() + hours * 3_600_000) }).where(eq(schema.waitingCard.messageId, messageId))

let privateCard: string, groupCard: string, roomCard: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); orgId = me.org.id; aId = me.user.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: aId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  const other = (await a.bots.create({ spaceId, name: 'Lan' })).id
  await a.members.invite({ email: 'm@anphat.vn', role: 'member' })
  m = rpcClient(api, await api.signUp('m@anphat.vn', 'Thảo'))
  mId = (await m.me.get()).user.id
  await a.spaces.addMembers({ spaceId, userIds: [mId], role: 'member' })
  privateThread = (await sys().transaction((tx) => ensureBotThread(tx, { botId, userId: aId }))).id
  groupThread = (await a.groups.create({ spaceId, name: 'Đội bán hàng', botIds: [botId, other] })).threadId
  const thread = async (kind: 'room' | 'test') => (await sys().insert(schema.thread).values({ id: `th-${kind}`, orgId, spaceId, kind, botId, userId: aId }).returning({ id: schema.thread.id }))[0]!.id
  roomThread = await thread('room'); testThread = await thread('test')

  privateCard = await post(privateThread, { kind: 'ask', id: 'c1', question: 'Gửi báo giá cho ai?' })
  groupCard = await post(groupThread, { kind: 'connect', id: 'c2', onlyUserId: aId })
  roomCard = await post(roomThread, { kind: 'secret-request', id: 'c3' })
  await post(testThread, { kind: 'ask', id: 'c4', question: 'thử' })
  await setExpiry(privateCard, 20); await setExpiry(groupCard, 2); await setExpiry(roomCard, 9)
})
afterAll(async () => { await api?.close() })

const ids = async (c = a) => (await c.waiting.list({})).cards.map((x) => x.messageId)

describe('waiting RPC', () => {
  it('thẻ chat riêng, nhóm, phòng; hạn gần nhất trước; thread thử không hiện', async () => {
    const r = await a.waiting.list({})
    expect(r.cards.map((x) => x.messageId)).toEqual([groupCard, roomCard, privateCard])
    expect(r.cards.map((x) => x.place)).toEqual([
      { kind: 'group', name: 'Đội bán hàng', link: expect.stringMatching(/^\/app\/g\//) },
      { kind: 'room', name: 'Kế toán', link: null },
      { kind: 'private', name: '', link: `/app/${botId}` },
    ])
    expect(r.cards[0]).toMatchObject({ botName: 'Tín', kind: 'connect', late: false, parked: false })
    expect(new Date(r.cards[0]!.expiresAt!).getTime()).toBeGreaterThan(Date.now())
    expect(r.focus).toBeNull()
  })

  it('người khác không thấy; count khớp list và khớp trang Hôm nay', async () => {
    expect(await ids(m)).toEqual([])
    expect(await m.waiting.count()).toEqual({ count: 0 })
    expect(await a.waiting.count()).toEqual({ count: 3 })
    expect((await a.today.overview()).cards.map((c) => c.messageId)).toEqual([groupCard, roomCard, privateCard])
  })

  it('thẻ đỗ có nhãn parked', async () => {
    const [run] = await sys().insert(schema.run).values({ orgId, spaceId, threadId: privateThread, botId, status: 'parked', parkedSince: new Date() }).returning({ id: schema.run.id })
    await sys().update(schema.waitingCard).set({ runId: run!.id }).where(eq(schema.waitingCard.messageId, privateCard))
    expect((await a.waiting.list({})).cards.find((x) => x.messageId === privateCard)!.parked).toBe(true)
  })

  it('thẻ quá hạn mà chưa bị bộ quét đóng thì ẩn', async () => {
    await setExpiry(roomCard, -1)
    expect(await ids()).toEqual([groupCard, privateCard])
  })

  it('thẻ đã đóng thì mất; ?card= nói ai đã xử lý', async () => {
    await close(groupCard, { state: 'connected', decidedBy: aId })
    expect(await ids()).toEqual([privateCard])
    expect(await a.waiting.count()).toEqual({ count: 1 })
    expect((await a.waiting.list({ card: groupCard })).focus).toEqual({ by: 'Minh Anh' })
    expect((await a.waiting.list({ card: privateCard })).focus).toBeNull()
    expect((await m.waiting.list({ card: privateCard })).focus).toEqual({ by: null })
  })

  it('câu hỏi bot đã thôi chờ nằm cuối, không có hạn', async () => {
    const late = await post(privateThread, { kind: 'ask', id: 'c5', question: 'Chốt ngày nào?' })
    await close(late, { state: 'timeout' })
    const r = await a.waiting.list({})
    expect(r.cards.map((x) => [x.messageId, x.late, x.expiresAt === null])).toEqual([[privateCard, false, false], [late, true, true]])
    expect(await a.waiting.count()).toEqual({ count: 2 })
  })

  it('bí mật trong chat riêng của thành viên: chủ bot nhận, thấy chat của ai và mở đúng cuộc chat đó', async () => {
    const theirs = (await sys().transaction((tx) => ensureBotThread(tx, { botId, userId: mId }))).id
    const card = await post(theirs, { kind: 'secret-request', id: 'c7' })
    expect(await ids(m)).toEqual([])
    expect((await a.waiting.list({})).cards.find((x) => x.messageId === card)!.place).toEqual({ kind: 'private', name: 'Thảo', link: `/app/${botId}?xem=${mId}` })
    await close(card, { state: 'declined' })
  })

  it('người rời space không còn thấy thẻ', async () => {
    const card = await post(groupThread, { kind: 'connect', id: 'c6', onlyUserId: mId })
    expect(await ids(m)).toEqual([card])
    await a.spaces.removeMember({ spaceId, userId: mId })
    expect(await ids(m)).toEqual([])
    expect(await m.waiting.count()).toEqual({ count: 0 })
  })
  it('bot đổi chủ: thẻ đang chờ ở nhóm sang chủ mới và báo cho họ; thẻ ở chat riêng của chủ cũ ở lại', async () => {
    const card = await post(groupThread, { kind: 'secret-request', id: 'c8' })
    const mine = await post(privateThread, { kind: 'ask', id: 'c9', question: 'Riêng của chủ cũ?' })
    expect(await ids()).toEqual(expect.arrayContaining([card, mine]))
    await a.admin.bots.transfer({ botId, newOwnerId: mId })
    expect(await ids(m)).toContain(card)
    expect(await ids(m)).not.toContain(mine)
    expect(await ids()).not.toContain(card)
    expect(await ids()).toContain(mine)
    const notes = (await sys().select().from(schema.notification)).filter((n) => n.link === `/app/waiting?card=${card}`)
    expect(notes.map((n) => [n.userId, n.resolvedAt === null]).sort()).toEqual([[aId, false], [mId, true]].sort())
  })
})
