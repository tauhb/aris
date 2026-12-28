// GĐ 6E3 (sửa sau review bảo mật): thread phòng kind 'room' và chủ phòng tự nhận.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, ensureRoomThread, joinRoom, leaveRoom, newWrappedSpaceKey, privateSessionKey, roomOwnerInvitesOf, runMigrations, schema, sealChannelCredential, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
// Lan: chủ space, chủ bot, người nối kênh Slack. Minh, Thảo: thành viên đã gắn tài khoản Slack.
const lan = { userId: 'lan', orgId: 'o1' }, minh = { userId: 'minh', orgId: 'o1' }, thao = { userId: 'thao', orgId: 'o1' }
const as = <T>(who: typeof lan, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, who, fn)
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const R = schema.channelRoom, TH = schema.thread
let rid = ''
const room = async () => (await sys.select().from(R).where(eq(R.id, rid)))[0]!
const slack = (id: string, bot: string) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: id, defaultBotId: bot, autoReplyStrangers: false, audience: 'member',
  credential: sealChannelCredential(master, id, { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: `T1:U-${id}` })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['lan', 'minh', 'thao'].map((id) => ({ id, name: id, email: `${id}@anphat.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values(['lan', 'minh', 'thao'].map((u, i) => ({ id: `m${i}`, organizationId: 'o1', userId: u, role: 'member' })))
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.spaceMember).values(['lan', 'minh', 'thao'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'lan' ? 'owner' : 'member' })))
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' }])
  await sys.insert(schema.channel).values([slack('sl', 'b1'), slack('sl2', 'b2')])
  await sys.insert(schema.channelMemberLink).values([
    { channelId: 'sl', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' }, { channelId: 'sl', externalUserId: 'U-thao', userId: 'thao', orgId: 'o1', email: 'thao@anphat.vn' },
    { channelId: 'sl2', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' },
  ])
  await sys.insert(schema.channelThread).values([
    { id: 'ts', orgId: 'o1', channelId: 'sl', kind: 'group', externalId: 'C1', title: '#kinh-doanh', botId: 'b1', state: 'bot' },
    { id: 'ts2', orgId: 'o1', channelId: 'sl2', kind: 'group', externalId: 'C1', title: '#kinh-doanh', botId: 'b2', state: 'bot' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('bật Phòng chọn người khác: chưa nhận, chưa có thread phòng; chủ phòng thấy lời mời', async () => {
  const j = await sys.transaction((tx) => joinRoom(tx, { threadId: 'ts', audience: 'member', ownerId: 'minh', ownerAccepted: false }))
  rid = j!.roomId
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'ts2', audience: 'member' }))
  expect((await room()).ownerAcceptedAt).toBeNull()
  expect(await sys.transaction((tx) => ensureRoomThread(tx, rid))).toBeNull()
  expect(await as(minh, (tx) => roomOwnerInvitesOf(tx, minh))).toEqual([{ roomId: rid, title: '#kinh-doanh', channelId: 'sl' }])
  expect(await as(thao, (tx) => roomOwnerInvitesOf(tx, thao))).toEqual([])
})

test('owner_accepted_at: aris_app không tự đặt (không có quyền cột); người khác không nhận thay', async () => {
  await failsWith(as(minh, (tx) => tx.update(R).set({ ownerAcceptedAt: new Date() }).where(eq(R.id, rid))), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(R).set({ ownerAcceptedAt: new Date() }).where(eq(R.id, rid))), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(R).set({ arisThreadId: null }).where(eq(R.id, rid))), /permission denied/)
  expect((await room()).ownerAcceptedAt).toBeNull()
  await failsWith(sys.insert(R).values({ id: 'r-x', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:CX', audience: 'member', title: 'x', ownerAcceptedAt: new Date() }), /channel_room_accepted_chk/)
  expect((await room()).ownerId).toBe('minh')
})

test('chưa nhận: người nối không bật được "Mọi tin" (trigger)', async () => {
  await failsWith(as(lan, (tx) => tx.update(R).set({ listen: 'all' }).where(eq(R.id, rid))), /Chủ phòng chưa nhận/)
})

test('chủ phòng chưa nhận không sửa được cài đặt phòng (aris_room_edit_ids); người nối vẫn sửa được', async () => {
  expect(await as(minh, (tx) => tx.update(R).set({ digestHours: 1 }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([])
  expect(await as(minh, (tx) => tx.update(R).set({ primaryChannelId: 'sl2' }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([])
  expect((await as(minh, (tx) => tx.execute<{ ok: boolean }>(sql`select exists (select 1 from aris_room_edit_ids() x where x = ${rid}) as ok`))).rows[0]!.ok).toBe(false)
  expect(await room()).toMatchObject({ digestHours: 6, primaryChannelId: 'sl' })
  expect(await as(lan, (tx) => tx.update(R).set({ digestHours: 6 }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([{ id: rid }])
})

test('nhận (systemDb sau khi API kiểm): tạo thread phòng kind room của chủ phòng với bot chính; gọi lại dùng lại', async () => {
  await sys.update(R).set({ ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  const th = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  expect(th).toMatchObject({ kind: 'room', roomId: rid, botId: 'b1', userId: 'minh', spaceId: 's1' })
  expect((await room()).arisThreadId).toBe(th!.id)
  expect((await sys.transaction((tx) => ensureRoomThread(tx, rid)))!.id).toBe(th!.id)
  // Thread riêng của Minh với b1 (kind bot) là thread khác.
  expect(privateSessionKey(th!, { id: 'b1', ownerId: 'minh' })).toBe(`b1+${th!.id}`)
  expect(privateSessionKey({ id: 'x', userId: 'minh', kind: 'bot' }, { id: 'b1', ownerId: 'minh' })).toBe('b1')
  expect(await as(lan, (tx) => tx.update(R).set({ listen: 'all' }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([{ id: rid }])
  // Đã nhận: chủ phòng sửa được cài đặt phòng.
  expect(await as(minh, (tx) => tx.update(R).set({ digestHours: 6 }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([{ id: rid }])
})

test('RLS thread phòng: chỉ chủ phòng đọc; chủ bot / quản trị space, người khác không đọc thread, tin, lượt', async () => {
  const id = (await room()).arisThreadId!
  await sys.transaction((tx) => appendMessage(tx, master, { threadId: id, role: 'user', blocks: [{ type: 'text', text: 'tin nhóm' }], authorId: 'minh' }))
  await sys.insert(schema.run).values({ id: 'run-room', orgId: 'o1', spaceId: 's1', threadId: id, botId: 'b1', userId: 'minh', trigger: 'room' })
  const sees = async (who: typeof lan) => [
    (await as(who, (tx) => tx.select({ id: TH.id }).from(TH).where(eq(TH.id, id)))).length,
    (await as(who, (tx) => tx.select({ id: schema.message.id }).from(schema.message).where(eq(schema.message.threadId, id)))).length,
    (await as(who, (tx) => tx.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.threadId, id)))).length,
  ]
  expect(await sees(minh)).toEqual([1, 1, 1])
  expect(await sees(lan)).toEqual([0, 0, 0])
  expect(await sees(thao)).toEqual([0, 0, 0])
  // Chủ phòng ghi tin vào thread phòng được (lượt phòng chạy bằng RLS của chủ phòng: next_seq của thread).
  await as(minh, (tx) => appendMessage(tx, master, { threadId: id, role: 'user', blocks: [{ type: 'text', text: 'x' }], authorId: 'minh' }))
})

test('aris_app không tạo, xoá, đổi thread phòng; không biến thread riêng thành thread phòng', async () => {
  const id = (await room()).arisThreadId!
  await failsWith(as(minh, (tx) => tx.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh', kind: 'room', roomId: rid })), /row-level security|permission denied/)
  await failsWith(as(minh, (tx) => tx.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'minh', kind: 'room' })), /row-level security|permission denied|thread_room_chk/)
  expect(await as(minh, (tx) => tx.delete(TH).where(eq(TH.id, id)).returning({ id: TH.id }))).toEqual([])
  await failsWith(as(minh, (tx) => tx.update(TH).set({ kind: 'bot' }).where(eq(TH.id, id))), /permission denied/)
  await failsWith(as(minh, (tx) => tx.update(TH).set({ roomId: null }).where(eq(TH.id, id))), /permission denied/)
  const [own] = await as(minh, (tx) => tx.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh', kind: 'bot' }).returning())
  await failsWith(as(minh, (tx) => tx.update(TH).set({ roomId: rid }).where(eq(TH.id, own!.id))), /permission denied/)
  await failsWith(as(minh, (tx) => tx.update(TH).set({ kind: 'room' }).where(eq(TH.id, own!.id))), /permission denied/)
  // Ràng buộc: thread phòng phải có người và bot; room_id chỉ ở thread phòng.
  await failsWith(sys.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'room' }), /thread_room_chk/)
  await failsWith(sys.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'thao', kind: 'bot', roomId: rid }), /thread_room_chk/)
  // Một thread phòng đang dùng mỗi (phòng, bot).
  await failsWith(sys.insert(TH).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'thao', kind: 'room', roomId: rid }), /thread_room_uidx/)
})

test('đổi chủ phòng sang người khác: chưa nhận, thôi thread phòng; nhận xong → thread mới; chủ cũ còn đọc lịch sử của mình, chủ mới không đọc thread cũ', async () => {
  const old = (await room()).arisThreadId!
  expect(await as(lan, (tx) => tx.update(R).set({ ownerId: 'thao' }).where(eq(R.id, rid)).returning({ id: R.id }))).toEqual([{ id: rid }])
  expect(await room()).toMatchObject({ ownerId: 'thao', ownerAcceptedAt: null, arisThreadId: null })
  expect(await sys.transaction((tx) => ensureRoomThread(tx, rid))).toBeNull()
  await sys.update(R).set({ ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  const th = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  expect(th).toMatchObject({ kind: 'room', userId: 'thao', roomId: rid })
  expect(th!.id).not.toBe(old)
  expect((await sys.select({ roomId: TH.roomId }).from(TH).where(eq(TH.id, old)))[0]!.roomId).toBeNull()
  expect(await as(minh, (tx) => tx.select({ id: TH.id }).from(TH).where(eq(TH.id, old)))).toEqual([{ id: old }])
  expect(await as(thao, (tx) => tx.select({ id: TH.id }).from(TH).where(eq(TH.id, old)))).toEqual([])
})

test('người nối chọn chính mình qua aris_app: coi như đã nhận', async () => {
  await sys.insert(schema.channelMemberLink).values({ channelId: 'sl', externalUserId: 'U-lan', userId: 'lan', orgId: 'o1', email: 'lan@anphat.vn' })
  await as(lan, (tx) => tx.update(R).set({ ownerId: 'lan' }).where(eq(R.id, rid)))
  expect((await room()).ownerAcceptedAt).not.toBeNull()
  const th = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  // Chủ phòng là chủ bot: khoá phiên vẫn dạng `<bot>+<thread>`.
  expect(privateSessionKey(th!, { id: 'b1', ownerId: 'lan' })).toBe(`b1+${th!.id}`)
})

test('đổi bot chính: thread phòng mới với bot mới, chủ phòng giữ đã nhận; systemDb đổi chủ phòng không đặt accepted → chưa nhận; bỏ chủ phòng → chưa nhận', async () => {
  await sys.update(R).set({ ownerId: 'minh', ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  const a = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  await sys.update(R).set({ primaryChannelId: 'sl2' }).where(eq(R.id, rid))
  expect((await room()).ownerAcceptedAt).not.toBeNull()
  const b = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  expect(b).toMatchObject({ botId: 'b2', userId: 'minh', kind: 'room' })
  expect(b!.id).not.toBe(a!.id)
  await sys.update(R).set({ ownerId: 'thao' }).where(eq(R.id, rid))
  expect((await room()).ownerAcceptedAt).toBeNull()
  await sys.update(R).set({ primaryChannelId: 'sl', ownerId: 'minh', ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  expect((await room()).ownerAcceptedAt).not.toBeNull()
  await sys.transaction((tx) => leaveRoom(tx, { threadId: 'ts' }))
  // Bot chính sang sl2, Minh có gắn ở sl2 nên giữ chủ phòng và đã nhận; thread phòng thôi dùng.
  expect(await room()).toMatchObject({ ownerId: 'minh', primaryChannelId: 'sl2', arisThreadId: null })
  expect((await room()).ownerAcceptedAt).not.toBeNull()
  await sys.update(R).set({ ownerId: null }).where(eq(R.id, rid))
  expect((await room()).ownerAcceptedAt).toBeNull()
})

test('6B: thread phòng theo từng bot — bot được chuyển có thread phòng riêng của chủ phòng; thôi dùng chỉ thread của đúng bot, đổi chủ phòng thì thôi cả', async () => {
  await sys.transaction((tx) => joinRoom(tx, { threadId: 'ts', audience: 'member' }))
  await sys.update(R).set({ primaryChannelId: 'sl', ownerId: 'minh', ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  const a = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  expect(a).toMatchObject({ botId: 'b1', userId: 'minh', kind: 'room', roomId: rid })
  const b = await sys.transaction((tx) => ensureRoomThread(tx, rid, 'b2'))
  expect(b).toMatchObject({ botId: 'b2', userId: 'minh', kind: 'room', roomId: rid })
  // aris_thread_id vẫn là thread bot chính; gọi lại bot chính không cắt thread của b2.
  expect((await room()).arisThreadId).toBe(a!.id)
  expect((await sys.transaction((tx) => ensureRoomThread(tx, rid)))!.id).toBe(a!.id)
  expect((await sys.transaction((tx) => ensureRoomThread(tx, rid, 'b2')))!.id).toBe(b!.id)
  // Bot không ở phòng: null.
  await sys.insert(schema.bot).values({ id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Hà' })
  expect(await sys.transaction((tx) => ensureRoomThread(tx, rid, 'b3'))).toBeNull()
  // Đổi chủ phòng: lần kế (bất kỳ bot nào) thôi mọi thread phòng của chủ cũ.
  await sys.update(R).set({ ownerId: 'thao', ownerAcceptedAt: new Date() }).where(eq(R.id, rid))
  const c = await sys.transaction((tx) => ensureRoomThread(tx, rid))
  expect(c).toMatchObject({ botId: 'b1', userId: 'thao' })
  const left = await sys.select({ id: TH.id, roomId: TH.roomId }).from(TH).where(eq(TH.kind, 'room'))
  expect(left.filter((x) => x.roomId === rid).map((x) => x.id)).toEqual([c!.id])
})
