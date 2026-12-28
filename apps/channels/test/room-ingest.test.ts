import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { joinRoom, schema, sealChannelCredential } from '@aris/db'
import { exitRoom } from '../src/rooms/ingest.ts'
import { roomMsgKey, roomOutKey } from '../src/rooms/keys.ts'
import { ingest } from '../src/ingest.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
let roomId = ''
const G = '-100777'
const T = schema.channelThread, M = schema.channelMessage, R = schema.channelRoom
type P = { id: string; from?: string; name?: string; text: string; self?: boolean; mentions?: string[]; replyTo?: string; automated?: boolean; handle?: string }
const msg = (channelId: string, p: P) => ingest(h.d, channelId, { type: 'message', message: {
  thread: { kind: 'group', externalId: G, title: 'Khách sỉ An Phát' },
  from: { externalId: p.from ?? '901', name: p.name ?? 'Anh Quân', ...(p.automated ? { automated: true } : {}), ...(p.handle ? { handle: p.handle } : {}) },
  externalId: p.id, text: p.text, mentionsBot: !!p.self, at: h.now(), ...(p.mentions ? { mentions: p.mentions } : {}), ...(p.replyTo ? { replyTo: p.replyTo } : {}) } })
const row = async (id: string) => (await h.db.select().from(M).where(and(eq(M.roomId, roomId), eq(M.externalMsgId, id))))
const thread = async (channelId: string) => (await h.db.select().from(T).where(and(eq(T.channelId, channelId), eq(T.externalId, G))))[0]!
const room = async () => (await h.db.select().from(R).where(eq(R.id, roomId)))[0]!

beforeAll(async () => {
  h = await startHarness()
  // Mai (c2, @mai_anphat_bot) duyệt trước → bot chính; Tín (c1, @shop_anphat_bot của harness) vào sau.
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' })
  await h.db.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Mai An Phát', defaultBotId: 'b2', autoReplyStrangers: true,
    credential: sealChannelCredential(h.master, 'c2', { kind: 'telegram', token: '7000000002:AAE-gia-test-token-khong-dung-that-0002', webhookSecret: 's2' }), externalRef: '@mai_anphat_bot' })
  await h.db.insert(T).values([
    { id: 'gm', orgId: 'o1', channelId: 'c2', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', botId: 'b2', state: 'bot' },
    { id: 'gt', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', botId: 'b1', state: 'bot' },
  ])
  roomId = (await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gm', audience: 'guest' })))!.roomId
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'gt', audience: 'guest' }))
})
afterAll(async () => { await h.close() })

test('một tin tới qua hai tài khoản: lưu một lần; nhắc Tín → đích Tín, hẹn lượt hội thoại của Tín; tài khoản tới sau: duplicate', async () => {
  expect(await msg('c2', { id: '55', text: '@shop_anphat_bot máy lỗi', mentions: ['@shop_anphat_bot'] })).toBe('scheduled')
  expect(await msg('c1', { id: '55', text: '@shop_anphat_bot máy lỗi', mentions: ['@shop_anphat_bot'], self: true })).toBe('duplicate')
  const rows = await row('55')
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ targetChannelId: 'c1', mentionsBot: true, threadId: 'gm' })
  expect((await thread('c1')).turnDueAt).not.toBeNull()
  expect((await thread('c2')).turnDueAt).toBeNull()
})

test('không nhắc ai: "Chỉ khi được nhắc" chỉ lưu làm ngữ cảnh; "Mọi tin" → bot chính; Tín được nhắc qua tài khoản của mình tới sau thì giành tin', async () => {
  await h.db.update(T).set({ turnDueAt: null }).where(eq(T.roomId, roomId))
  expect(await msg('c2', { id: '56', text: 'mọi người ơi' })).toBe('ignored')
  expect((await row('56'))[0]).toMatchObject({ targetChannelId: null })
  await h.db.update(R).set({ listen: 'all' }).where(eq(R.id, roomId))
  expect(await msg('c2', { id: '57', text: 'có ai không' })).toBe('scheduled')
  expect((await row('57'))[0]).toMatchObject({ targetChannelId: 'c2', mentionsBot: false })
  // Lark: tài khoản tới trước không biết tin nhắc ai; Tín tới sau báo được nhắc chính mình.
  expect(await msg('c1', { id: '57', text: 'có ai không', self: true })).toBe('scheduled')
  expect((await row('57'))[0]).toMatchObject({ targetChannelId: 'c1', mentionsBot: true })
  await h.db.update(R).set({ listen: 'mention' }).where(eq(R.id, roomId))
})

test('trả lời tin của Tín → Tín; nhắc hai bot → bot được nhắc trước', async () => {
  expect(await msg('c2', { id: '58', text: 'còn hàng?', replyTo: '@shop_anphat_bot' })).toBe('scheduled')
  expect((await row('58'))[0]!.targetChannelId).toBe('c1')
  expect(await msg('c2', { id: '59', text: '@mai_anphat_bot @shop_anphat_bot giá?', mentions: ['@mai_anphat_bot', '@shop_anphat_bot'], self: true })).toBe('scheduled')
  expect((await row('59'))[0]!.targetChannelId).toBe('c2')
})

test('tin của bot aris cùng phòng: không lưu, không lượt', async () => {
  expect(await msg('c2', { id: '60', from: '7000000001', name: 'Tín', text: 'Dạ em xem', handle: '@shop_anphat_bot', automated: true })).toBe('room_own')
  expect(await row('60')).toEqual([])
})

test('người gửi tự động: Bỏ qua không lưu; Gom lưu và hẹn digest_due_at một lần; Trả lời từng tin → bot chính dù "Chỉ khi được nhắc"; Coi như người → như tin người', async () => {
  expect(await msg('c2', { id: '61', from: '777', name: 'Bot đơn hàng', text: 'Đơn #12 đã giao', automated: true })).toBe('auto_ignored')
  expect(await row('61')).toEqual([])
  await h.db.update(R).set({ autoPolicy: 'digest', digestHours: 6 }).where(eq(R.id, roomId))
  expect(await msg('c2', { id: '62', from: '777', name: 'Bot đơn hàng', text: 'Đơn #13 đã giao', automated: true })).toBe('digest')
  const due = (await room()).digestDueAt!
  expect(due.getTime()).toBe(h.now().getTime() + 6 * 3_600_000)
  h.advance(60_000)
  expect(await msg('c1', { id: '63', from: '777', name: 'Bot đơn hàng', text: 'Đơn #14 đã giao', automated: true })).toBe('digest')
  expect((await room()).digestDueAt!.getTime()).toBe(due.getTime())
  expect((await row('62'))[0]).toMatchObject({ targetChannelId: null })
  await h.db.update(R).set({ autoPolicy: 'always' }).where(eq(R.id, roomId))
  expect(await msg('c2', { id: '64', from: '777', name: 'Bot đơn hàng', text: 'Đơn #15 lỗi', automated: true })).toBe('scheduled')
  expect((await row('64'))[0]!.targetChannelId).toBe('c2')
  await h.db.update(R).set({ autoPolicy: 'human' }).where(eq(R.id, roomId))
  expect(await msg('c2', { id: '65', from: '777', name: 'Bot đơn hàng', text: 'Đơn #16', automated: true })).toBe('ignored')
  await h.db.update(R).set({ autoPolicy: 'ignore' }).where(eq(R.id, roomId))
})

test('đánh dấu tay ở một kênh áp cả phòng; chặn ở một kênh áp cả phòng (lưu, không lượt)', async () => {
  await h.db.update(schema.channelContact).set({ automated: 'manual' }).where(and(eq(schema.channelContact.channelId, 'c2'), eq(schema.channelContact.externalId, '901')))
  expect(await msg('c1', { id: '66', text: '@shop_anphat_bot hỏi', mentions: ['@shop_anphat_bot'], self: true })).toBe('auto_ignored')
  // Đánh dấu đã được ghi lên liên hệ c1 (vòng 1, I1): bỏ đánh dấu như markRoomContactAutomated — mọi kênh của phòng.
  expect((await h.db.select().from(schema.channelContact).where(and(eq(schema.channelContact.channelId, 'c1'), eq(schema.channelContact.externalId, '901'))))[0]!.automated).toBe('manual')
  await h.db.update(schema.channelContact).set({ automated: null }).where(eq(schema.channelContact.externalId, '901'))
  await h.db.update(schema.channelContact).set({ state: 'blocked' }).where(and(eq(schema.channelContact.channelId, 'c2'), eq(schema.channelContact.externalId, '901')))
  expect(await msg('c1', { id: '67', text: '@shop_anphat_bot hỏi', mentions: ['@shop_anphat_bot'], self: true })).toBe('blocked')
  expect((await row('67'))[0]).toMatchObject({ targetChannelId: null, seenByBot: true })
  await h.db.update(schema.channelContact).set({ state: 'allowed' }).where(eq(schema.channelContact.externalId, '901'))
})

test('tiếp quản ở phòng: bot được nhắc im; tin người đặt pass_count về 0', async () => {
  await h.db.update(R).set({ passCount: 2 }).where(eq(R.id, roomId))
  await h.db.update(T).set({ state: 'human', humanUntil: new Date(h.now().getTime() + 600_000) }).where(eq(T.roomId, roomId))
  expect(await msg('c2', { id: '68', text: '@shop_anphat_bot ơi', mentions: ['@shop_anphat_bot'] })).toBe('human')
  expect((await room()).passCount).toBe(0)
  await h.db.update(T).set({ state: 'bot', humanUntil: null }).where(eq(T.roomId, roomId))
})

test('Zalo cá nhân: hai tài khoản cùng nhóm — tin của tài khoản aris kia là bot cùng phòng; tin nhắc tài khoản kia qua hai tài khoản lưu một lần', async () => {
  await h.db.insert(schema.channel).values({ id: 'z2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_personal', name: 'An Phát 2', defaultBotId: 'b2', autoReplyStrangers: false,
    credential: sealChannelCredential(h.master, 'z2', { kind: 'zalo_personal', uid: '900002', cookie: [], imei: 'i', userAgent: 'u' }), externalRef: '900002' })
  await h.db.insert(T).values([{ id: 'zg1', orgId: 'o1', channelId: 'z1', kind: 'group', externalId: 'zg-1', title: 'Đại lý Zalo', botId: 'b1', state: 'bot' },
    { id: 'zg2', orgId: 'o1', channelId: 'z2', kind: 'group', externalId: 'zg-1', title: 'Đại lý Zalo', botId: 'b2', state: 'bot' }])
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'zg1', audience: 'guest' })); await h.db.transaction((tx) => joinRoom(tx, { threadId: 'zg2', audience: 'guest' }))
  const z1uid = (await h.db.select({ r: schema.channel.externalRef }).from(schema.channel).where(eq(schema.channel.id, 'z1')))[0]!.r!
  const z = (channelId: string, from: string, id: string, mentions?: string[]) => ingest(h.d, channelId, { type: 'message', message: { thread: { kind: 'group', externalId: 'zg-1', title: 'Đại lý Zalo' },
    from: { externalId: from, name: 'Chị Hạnh' }, externalId: id, text: 'chào', mentionsBot: false, at: h.now(), ...(mentions ? { mentions } : {}) } })
  expect(await z('z2', z1uid, 'zm1')).toBe('room_own')
  expect(await z('z1', '5551', 'zm2', ['900002'])).toBe('scheduled')
  expect(await z('z2', '5551', 'zm2', ['900002'])).toBe('duplicate')
  expect((await h.db.select().from(T).where(eq(T.id, 'zg2')))[0]!.turnDueAt).not.toBeNull()
})

test('bot chính rời nhóm → Tín làm bot chính, hội thoại của Mai rời phòng', async () => {
  expect(await ingest(h.d, 'c2', { type: 'left_group', thread: { kind: 'group', externalId: G } })).toBe('left')
  expect((await room()).primaryChannelId).toBe('c1')
  expect((await thread('c2')).roomId).toBeNull()
})

test('mã chống trùng: Telegram nhóm thường dùng tgb:<from>:<giây>:<sha256 16>; siêu nhóm và nền tảng khác dùng mã tin', () => {
  const at = new Date('2026-11-11T03:00:00Z')
  const base = { from: { externalId: '901', name: 'Anh Quân' }, at, text: 'abc', externalId: '12' }
  // sha256("abc") = ba7816bf8f01cfea…; sha256("") = e3b0c44298fc1c14…
  expect(roomMsgKey({ kind: 'telegram' }, { ...base, thread: { kind: 'group', externalId: '-4555' } })).toBe(`tgb:901:${at.getTime() / 1000}:ba7816bf8f01cfea`)
  expect(roomMsgKey({ kind: 'telegram' }, { ...base, text: '', thread: { kind: 'group', externalId: '-4555' } })).toBe(`tgb:901:${at.getTime() / 1000}:e3b0c44298fc1c14`)
  expect(roomMsgKey({ kind: 'telegram' }, { ...base, thread: { kind: 'group', externalId: '-100777' } })).toBe('12')
  expect(roomMsgKey({ kind: 'zalo_personal' }, { ...base, thread: { kind: 'group', externalId: '4555' } })).toBe('12')
  expect(roomOutKey({ kind: 'telegram' }, '-4555', '99')).toBeNull()
  expect(roomOutKey({ kind: 'telegram' }, '-100777', '99')).toBe('99')
  expect(roomOutKey({ kind: 'slack' }, 'C1', null)).toBeNull()
})

test('Telegram nhóm thường: cùng tin tới hai bot với message_id khác nhau vẫn lưu một lần', async () => {
  const G2 = '-4555'
  await h.db.insert(T).values([
    { id: 'bm', orgId: 'o1', channelId: 'c2', kind: 'group', externalId: G2, title: 'Nhóm thường', botId: 'b2', state: 'bot' },
    { id: 'bt', orgId: 'o1', channelId: 'c1', kind: 'group', externalId: G2, title: 'Nhóm thường', botId: 'b1', state: 'bot' },
  ])
  const rid = (await h.db.transaction((tx) => joinRoom(tx, { threadId: 'bm', audience: 'guest' })))!.roomId
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'bt', audience: 'guest' }))
  const g = (channelId: string, id: string, self: boolean) => ingest(h.d, channelId, { type: 'message', message: { thread: { kind: 'group', externalId: G2, title: 'Nhóm thường' },
    from: { externalId: '902', name: 'Chị Lan' }, externalId: id, text: '@shop_anphat_bot giá sỉ?', mentionsBot: self, at: h.now(), mentions: ['@shop_anphat_bot'] } })
  expect(await g('c2', '10', false)).toBe('scheduled')
  expect(await g('c1', '33', true)).toBe('duplicate')
  const rows = await h.db.select().from(M).where(eq(M.roomId, rid))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.externalMsgId).toMatch(/^tgb:902:\d+:[0-9a-f]{16}$/)
  expect(rows[0]).toMatchObject({ targetChannelId: 'c1', externalId: '10' })
  // Chữ khác (tin khác cùng giây) → mã khác → lưu riêng.
  expect(await ingest(h.d, 'c2', { type: 'message', message: { thread: { kind: 'group', externalId: G2 }, from: { externalId: '902', name: 'Chị Lan' }, externalId: '11', text: 'thêm 2 thùng', mentionsBot: false, at: h.now() } })).toBe('ignored')
  expect(await h.db.select().from(M).where(eq(M.roomId, rid))).toHaveLength(2)
})

test('rời phòng Thành viên: đổi bot chính mà chủ phòng không gắn ở kênh mới → ownerCleared; có gắn → giữ chủ phòng', async () => {
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'owner' }).onConflictDoNothing()
  const slack = (id: string, u: string) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: id, defaultBotId: 'b1', autoReplyStrangers: false, audience: 'member',
    credential: sealChannelCredential(h.master, id, { kind: 'slack', botToken: 'xoxb-gia', appToken: 'xapp-gia' }), externalRef: `T1:${u}` })
  await h.db.insert(schema.channel).values([slack('s3', 'U3'), slack('s4', 'U4'), slack('s5', 'U5'), slack('s6', 'U6')])
  await h.db.insert(T).values([
    { id: 'm3', orgId: 'o1', channelId: 's3', kind: 'group', externalId: 'CX', title: 'kinh-doanh', botId: 'b1', state: 'bot' },
    { id: 'm4', orgId: 'o1', channelId: 's4', kind: 'group', externalId: 'CX', title: 'kinh-doanh', botId: 'b1', state: 'bot' },
    { id: 'm5', orgId: 'o1', channelId: 's5', kind: 'group', externalId: 'CY', title: 'ke-toan', botId: 'b1', state: 'bot' },
    { id: 'm6', orgId: 'o1', channelId: 's6', kind: 'group', externalId: 'CY', title: 'ke-toan', botId: 'b1', state: 'bot' },
  ])
  const r1 = (await h.db.transaction((tx) => joinRoom(tx, { threadId: 'm3', audience: 'member', ownerId: 'lan' })))!.roomId
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'm4', audience: 'member' }))
  const left = await h.db.transaction((tx) => exitRoom(tx, 'm3'))
  expect(left).toMatchObject({ roomId: r1, deleted: false, primaryChannelId: 's4', ownerCleared: true })
  expect((await h.db.select().from(R).where(eq(R.id, r1)))[0]).toMatchObject({ ownerId: null, listen: 'mention' })

  const r2 = (await h.db.transaction((tx) => joinRoom(tx, { threadId: 'm5', audience: 'member', ownerId: 'lan' })))!.roomId
  await h.db.transaction((tx) => joinRoom(tx, { threadId: 'm6', audience: 'member' }))
  await h.db.insert(schema.channelMemberLink).values({ channelId: 's6', externalUserId: 'U-lan', userId: 'lan', orgId: 'o1', email: 'lan@anphat.vn' })
  expect(await h.db.transaction((tx) => exitRoom(tx, 'm5'))).toMatchObject({ roomId: r2, primaryChannelId: 's6', ownerCleared: false })
  expect((await h.db.select().from(R).where(eq(R.id, r2)))[0]!.ownerId).toBe('lan')
})

test('hàng đợi: tin bot gửi ra trong phòng ghi external_msg_id (siêu nhóm); Telegram nhóm thường không ghi', async () => {
  const c1 = (await h.db.select().from(schema.channel).where(eq(schema.channel.id, 'c1')))[0]!
  const { insertMessage, enqueue } = await import('../src/store.ts')
  const ids = await h.db.transaction(async (tx) => {
    const rid = (await tx.select({ r: T.roomId }).from(T).where(eq(T.id, 'gt')))[0]!.r!
    const bid = (await tx.select({ r: T.roomId }).from(T).where(eq(T.id, 'bt')))[0]!.r!
    const a = (await insertMessage(tx, h.master, { ch: c1, threadId: 'gt', direction: 'out', sender: 'bot', text: 'Dạ còn hàng', at: h.now(), roomId: rid, seenByBot: true }))!
    const b = (await insertMessage(tx, h.master, { ch: c1, threadId: 'bt', direction: 'out', sender: 'bot', text: 'Dạ giá sỉ', at: h.now(), roomId: bid, seenByBot: true }))!
    await enqueue(tx, c1, a, h.now()); await enqueue(tx, c1, b, h.now())
    return [a, b] as const
  })
  while (await h.outbox.tick()) { /* gửi hết */ }
  const [a] = await h.db.select().from(M).where(eq(M.id, ids[0]))
  const [b] = await h.db.select().from(M).where(eq(M.id, ids[1]))
  expect(a!.externalId).not.toBeNull()
  expect(a!.externalMsgId).toBe(a!.externalId)
  expect(b!.externalId).not.toBeNull()
  expect(b!.externalMsgId).toBeNull()
})
