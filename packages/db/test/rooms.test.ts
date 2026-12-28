import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, joinRoom, leaveRoom, markRoomContactAutomated, newWrappedSpaceKey, roomBots, roomExternalId, runMigrations, schema, sealChannelCredential, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>
const tg = (id: string, space: string, bot: string, ref: string) => ({ id, orgId: 'o1', spaceId: space, ownerId: 'lan', kind: 'telegram', name: id, defaultBotId: bot, autoReplyStrangers: true,
  credential: sealChannelCredential(master, id, { kind: 'telegram', token: `1:${id}`, webhookSecret: 's' }), externalRef: ref })
const group = (id: string, channelId: string, botId: string | null, state = 'pending_group') => ({ id, orgId: 'o1', channelId, kind: 'group', externalId: '-100777', title: 'Khách sỉ An Phát', botId, state })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' }, { id: 's2', orgId: 'o1', name: 'Kỹ thuật', ownerId: 'lan' }])
  await sys.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' }, { id: 'b3', orgId: 'o1', spaceId: 's2', ownerId: 'lan', name: 'Hà' }])
  await sys.insert(schema.channel).values([tg('c1', 's1', 'b1', '@tin_anphat_bot'), tg('c2', 's1', 'b2', '@mai_anphat_bot'), tg('c3', 's2', 'b3', '@ha_khac_bot')])
})
afterAll(async () => { await end(); await t.drop() })

test('roomExternalId: Slack ghép team, nền tảng khác giữ mã nhóm', () => {
  expect(roomExternalId({ kind: 'slack', externalRef: 'T1:U-bot' }, 'C1')).toBe('T1:C1')
  expect(roomExternalId({ kind: 'telegram', externalRef: '@x' }, '-100777')).toBe('-100777')
  expect(roomExternalId({ kind: 'lark', externalRef: 'cli_a' }, 'oc_1')).toBe('oc_1')
})

test('duyệt nhóm đầu: tạo phòng, bot chính = kênh đó; bot thứ hai cùng space vào phòng sẵn có, không đổi bot chính; space khác không ghép', async () => {
  await sys.insert(schema.channelThread).values([group('g2', 'c2', 'b2', 'bot'), group('g1', 'c1', 'b1', 'bot'), group('g3', 'c3', 'b3', 'bot')])
  const a = await sys.transaction((tx) => joinRoom(tx, { threadId: 'g2', audience: 'guest' }))
  expect(a).toMatchObject({ created: true })
  const b = await sys.transaction((tx) => joinRoom(tx, { threadId: 'g1', audience: 'guest' }))
  expect(b).toEqual({ roomId: a!.roomId, created: false })
  expect(await sys.transaction((tx) => joinRoom(tx, { threadId: 'g3', audience: 'guest' }))).toBeNull()
  const [r] = await sys.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, a!.roomId))
  expect(r).toMatchObject({ primaryChannelId: 'c2', platform: 'telegram', externalId: '-100777', title: 'Khách sỉ An Phát', listen: 'mention', autoPolicy: 'ignore', digestHours: 6 })
  expect((await roomBots(sys, a!.roomId)).map((x) => x.channel.id)).toEqual(['c2', 'c1'])
  expect((await sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, 'g3')))[0]!.roomId).toBeNull()
})

test('rời phòng: bot chính rời → bot vào sớm nhất còn lại làm bot chính; không còn bot → phòng xoá, hội thoại giữ', async () => {
  const [{ roomId }] = (await sys.select({ roomId: schema.channelThread.roomId }).from(schema.channelThread).where(eq(schema.channelThread.id, 'g2'))) as [{ roomId: string }]
  expect(await sys.transaction((tx) => leaveRoom(tx, { threadId: 'g2' }))).toEqual({ roomId, deleted: false, primaryChannelId: 'c1', ownerCleared: false })
  expect(await sys.transaction((tx) => leaveRoom(tx, { threadId: 'g1' }))).toEqual({ roomId, deleted: true, primaryChannelId: null, ownerCleared: false })
  expect(await sys.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId))).toEqual([])
  expect((await sys.select().from(schema.channelThread).where(eq(schema.channelThread.id, 'g1')))).toHaveLength(1)
})

test('không ghép: hội thoại riêng, kênh không có nhóm, nhóm chưa duyệt', async () => {
  await sys.insert(schema.channelThread).values({ ...group('g4', 'c1', null), externalId: '-100888' })
  expect(await sys.transaction((tx) => joinRoom(tx, { threadId: 'g4', audience: 'guest' }))).toBeNull()
})

test('markRoomContactAutomated: đánh dấu mọi dòng cùng mã người ở các kênh trong phòng; kênh ngoài phòng giữ nguyên; bỏ đánh dấu xoá nhãn', async () => {
  await sys.insert(schema.channelThread).values([{ ...group('h1', 'c1', 'b1', 'bot'), externalId: '-100999' }, { ...group('h2', 'c2', 'b2', 'bot'), externalId: '-100999' }])
  const r = await sys.transaction((tx) => joinRoom(tx, { threadId: 'h1', audience: 'guest' }))
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'h2', audience: 'guest' }))
  await sys.insert(schema.channelContact).values([
    { id: 'a1', orgId: 'o1', channelId: 'c1', externalId: '777', displayName: 'Bot CRM', automated: 'platform' },
    { id: 'a2', orgId: 'o1', channelId: 'c2', externalId: '777', displayName: 'Bot CRM' },
    { id: 'a3', orgId: 'o1', channelId: 'c3', externalId: '777', displayName: 'Bot CRM' },
    { id: 'a4', orgId: 'o1', channelId: 'c1', externalId: '778', displayName: 'Chị Hạnh' },
  ])
  const auto = async () => Object.fromEntries((await sys.select({ id: schema.channelContact.id, a: schema.channelContact.automated }).from(schema.channelContact)).map((x) => [x.id, x.a]))
  expect(await markRoomContactAutomated(sys, { roomId: r!.roomId, externalId: '777', automated: true })).toBe(2)
  expect(await auto()).toMatchObject({ a1: 'manual', a2: 'manual', a3: null, a4: null })
  expect(await markRoomContactAutomated(sys, { roomId: r!.roomId, externalId: '777', automated: false })).toBe(2)
  expect(await auto()).toMatchObject({ a1: null, a2: null, a3: null, a4: null })
})

test('rời phòng Thành viên: bot chính mới mà chủ phòng chưa gắn tài khoản → bỏ chủ phòng, thread phòng, Mọi tin; đã gắn thì giữ', async () => {
  await sys.insert(schema.user).values({ id: 'minh', name: 'Minh', email: 'minh@anphat.vn' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'member' })
  const sl = (id: string) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: id, defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(master, id, { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: `T1:U-${id}` })
  await sys.insert(schema.channel).values([sl('sa'), sl('sb')])
  await sys.insert(schema.channelMemberLink).values({ channelId: 'sa', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' })
  await sys.insert(schema.thread).values({ id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'bot', userId: 'minh' })
  await sys.insert(schema.channelThread).values([{ ...group('ta', 'sa', 'b1', 'bot'), externalId: 'C1' }, { ...group('tb', 'sb', 'b1', 'bot'), externalId: 'C1' }])
  const r = await sys.transaction((tx) => joinRoom(tx, { threadId: 'ta', audience: 'member', ownerId: 'minh' }))
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'tb', audience: 'member' }))
  const R = schema.channelRoom
  const room = async () => (await sys.select({ owner: R.ownerId, th: R.arisThreadId, listen: R.listen, p: R.primaryChannelId, ext: R.externalId }).from(R).where(eq(R.id, r!.roomId)))[0]
  await sys.update(R).set({ listen: 'all', arisThreadId: 'th-room' }).where(eq(R.id, r!.roomId))
  expect(await room()).toEqual({ owner: 'minh', th: 'th-room', listen: 'all', p: 'sa', ext: 'T1:C1' })
  expect(await sys.transaction((tx) => leaveRoom(tx, { threadId: 'ta' }))).toEqual({ roomId: r!.roomId, deleted: false, primaryChannelId: 'sb', ownerCleared: true })
  expect(await room()).toMatchObject({ owner: null, th: null, listen: 'mention', p: 'sb' })
  // Minh gắn cả hai kênh: bot chính sb rời, sa thay → giữ chủ phòng.
  await sys.insert(schema.channelMemberLink).values({ channelId: 'sb', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' })
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'ta', audience: 'member' }))
  await sys.update(R).set({ ownerId: 'minh', listen: 'all', arisThreadId: 'th-room' }).where(eq(R.id, r!.roomId))
  expect(await sys.transaction((tx) => leaveRoom(tx, { threadId: 'tb' }))).toEqual({ roomId: r!.roomId, deleted: false, primaryChannelId: 'sa', ownerCleared: false })
  // Bot chính đổi: thread phòng thôi dùng (trigger, GĐ 6E3 thread phòng riêng), lượt sau API tạo thread mới.
  expect(await room()).toMatchObject({ owner: 'minh', th: null, listen: 'all', p: 'sa' })
})

test('review cuối: leaveRoom khoá phòng trước hội thoại (cùng thứ tự ingest) — chạy đồng thời với giao dịch giữ phòng rồi khoá hội thoại không deadlock', async () => {
  await sys.insert(schema.channelThread).values([{ ...group('lk2', 'c2', 'b2', 'bot'), externalId: '-100555' }, { ...group('lk1', 'c1', 'b1', 'bot'), externalId: '-100555' }])
  const r = await sys.transaction((tx) => joinRoom(tx, { threadId: 'lk2', audience: 'guest' }))
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'lk1', audience: 'guest' }))
  let locked!: () => void, release!: () => void
  const roomLocked = new Promise<void>((res) => { locked = res })
  const gate = new Promise<void>((res) => { release = res })
  const ingestLike = sys.transaction(async (tx) => {
    await tx.select({ id: schema.channelRoom.id }).from(schema.channelRoom).where(eq(schema.channelRoom.id, r!.roomId)).for('update')
    locked(); await gate
    await tx.select({ id: schema.channelThread.id }).from(schema.channelThread).where(eq(schema.channelThread.id, 'lk1')).for('update')
  })
  await roomLocked
  const leaving = sys.transaction((tx) => leaveRoom(tx, { threadId: 'lk1' }))
  await new Promise((res) => setTimeout(res, 300))
  release()
  await ingestLike
  expect(await leaving).toEqual({ roomId: r!.roomId, deleted: false, primaryChannelId: 'c2', ownerCleared: false })
})
