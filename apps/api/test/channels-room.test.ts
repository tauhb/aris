import { and, eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { schema, sealChannelCredential } from '@aris/db'
import { ChannelsError } from '../src/channels/client.ts'
import { setupChannels } from './channels-setup.ts'

const G = '-100777'
async function setup() {
  const s = await setupChannels()
  await s.seedChannel('c1')                                     // Telegram @shop_anphat_bot, bot Tín
  await s.lan.channels.addStaff({ channelId: 'c1', userId: s.minhId })
  const maiId = (await s.lan.bots.create({ spaceId: s.spaceId, name: 'Mai', mascot: 'tron' })).id
  await s.api.deps.systemDb.insert(schema.channel).values({ id: 'c2', orgId: s.orgId, spaceId: s.spaceId, ownerId: s.lanId, kind: 'telegram', name: 'Mai An Phát', defaultBotId: maiId, autoReplyStrangers: true,
    credential: sealChannelCredential(s.api.deps.env.masterKey, 'c2', { kind: 'telegram', token: '7000000002:AAE-bi-mat-khac', webhookSecret: 'w2' }), externalRef: '@mai_anphat_bot' })
  const db = s.api.deps.systemDb
  await db.insert(schema.channelThread).values([
    { id: 'gm', orgId: s.orgId, channelId: 'c2', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', state: 'pending_group', lastMessageAt: new Date(), createdAt: new Date('2026-11-01T00:00:00Z') },
    { id: 'gt', orgId: s.orgId, channelId: 'c1', kind: 'group', externalId: G, title: 'Khách sỉ An Phát', state: 'pending_group', lastMessageAt: new Date(), createdAt: new Date('2026-11-02T00:00:00Z') },
  ])
  return { ...s, maiId, db }
}

test('duyệt nhóm: bot đầu tạo phòng; bot sau hiện "Vào phòng sẵn có" tới khi duyệt; sau khi duyệt hộp thư chỉ một dòng phòng (dòng bot chính)', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId })
  const pend = await s.lan.channels.thread({ threadId: 'gt' })
  expect(pend.joinRoom).toEqual({ title: 'Khách sỉ An Phát' })
  let list = await s.lan.channels.inbox({ filter: 'all' })
  expect(list.items.filter((i) => i.title === 'Khách sỉ An Phát').map((i) => [i.id, i.state])).toEqual(expect.arrayContaining([['gm', 'bot'], ['gt', 'pending_group']]))
  await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  list = await s.lan.channels.inbox({ filter: 'all' })
  const rows = list.items.filter((i) => i.title === 'Khách sỉ An Phát')
  expect(rows.map((i) => i.id)).toEqual(['gm'])
  expect(rows[0]!.roomId).toBeTruthy()
  expect(list.counts.all).toBe(list.items.length)
  // Minh chỉ trực c1: vẫn một dòng (bot chính Mai thấy được qua phòng).
  expect((await s.minh.channels.inbox({ filter: 'all' })).items.filter((i) => i.title === 'Khách sỉ An Phát').map((i) => i.id)).toEqual(['gm'])
})

test('chi tiết phòng: tin của cả hai hội thoại, bot từng tin, ghi chú hệ thống; khối Phòng có bot chính; người cùng space không trực không thấy', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  const [{ roomId }] = (await s.db.select({ roomId: schema.channelThread.roomId }).from(schema.channelThread).where(eq(schema.channelThread.id, 'gm'))) as [{ roomId: string }]
  await s.db.insert(schema.channelMessage).values([
    { id: 'x1', orgId: s.orgId, channelId: 'c2', threadId: 'gm', direction: 'out', sender: 'bot', roomId, createdAt: new Date(Date.now() - 3000) },
    { id: 'x2', orgId: s.orgId, channelId: 'c1', threadId: 'gt', direction: 'out', sender: 'bot', roomId, createdAt: new Date(Date.now() - 2000) },
    { id: 'x3', orgId: s.orgId, channelId: 'c2', threadId: 'gm', direction: 'out', sender: 'system', roomId, createdAt: new Date(Date.now() - 1000) },
  ])
  const t = await s.lan.channels.thread({ threadId: 'gm' })
  expect(t.messages.map((m) => [m.id, m.sender, m.bot?.name ?? null])).toEqual([['x1', 'bot', 'Mai'], ['x2', 'bot', 'Tín'], ['x3', 'system', null]])
  expect(t.room).toMatchObject({ title: 'Khách sỉ An Phát', listen: 'mention', autoPolicy: 'ignore', digestHours: 6, canEdit: true, privacyHint: false,
    bots: [{ channelId: 'c2', primary: true, bot: { name: 'Mai' } }, { channelId: 'c1', primary: false, bot: { name: 'Tín' } }] })
  await expect(s.thao.channels.thread({ threadId: 'gm' })).rejects.toThrow('Không có hội thoại này')
  // Minh chỉ trực c1 vẫn mở được dòng phòng (hội thoại của c2) và thấy đủ tin phòng.
  const tm = await s.minh.channels.thread({ threadId: 'gm' })
  expect(tm.messages.map((m) => m.id)).toEqual(['x1', 'x2', 'x3'])
  expect(tm.room!.canEdit).toBe(true)
})

test('sửa phòng: "Mọi tin" (dòng nhắc privacy Telegram), hướng dẫn mã hoá, gom 3 giờ, đổi bot chính; người trực một kênh trong phòng sửa được; người ngoài không', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  const roomId = (await s.lan.channels.thread({ threadId: 'gm' })).room!.id
  const r = await s.minh.channels.roomUpdate({ roomId, patch: { listen: 'all', instructions: 'Chỉ báo giá sỉ', autoPolicy: 'digest', digestHours: 3, primaryChannelId: 'c1' } })
  expect(r).toMatchObject({ listen: 'all', instructions: 'Chỉ báo giá sỉ', autoPolicy: 'digest', digestHours: 3, privacyHint: true })
  expect(r.bots.find((b) => b.primary)!.channelId).toBe('c1')
  const [raw] = await s.db.select({ i: schema.channelRoom.instructions }).from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId))
  expect(raw!.i).not.toContain('Chỉ báo giá sỉ')
  await expect(s.thao.channels.roomUpdate({ roomId, patch: { listen: 'mention' } })).rejects.toThrow('Không có phòng này')
  await expect(s.minh.channels.roomUpdate({ roomId, patch: { primaryChannelId: 'c-khac' } })).rejects.toThrow('Bot chính phải là bot trong phòng')
  // Phòng khách không có chủ phòng.
  await expect(s.lan.channels.roomUpdate({ roomId, patch: { ownerId: s.minhId } })).rejects.toThrow('Phòng khách không có chủ phòng')
})

test('đánh dấu tự động áp mọi kênh trong phòng; tiếp quản và trả cho bot áp cả phòng', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  await s.db.insert(schema.channelContact).values([{ id: 'k2', orgId: s.orgId, channelId: 'c2', externalId: '777', displayName: 'Bot đơn hàng' }, { id: 'k1', orgId: s.orgId, channelId: 'c1', externalId: '777', displayName: 'Bot đơn hàng' }])
  const roomId = (await s.lan.channels.thread({ threadId: 'gm' })).room!.id
  // Chưa có tin trong phòng: không nhận.
  await expect(s.minh.channels.markAutomated({ threadId: 'gm', contactId: 'k2', automated: true })).rejects.toThrow('Không có khách này')
  await s.db.insert(schema.channelMessage).values({ id: 'y1', orgId: s.orgId, channelId: 'c2', threadId: 'gm', direction: 'in', sender: 'contact', contactId: 'k2', roomId })
  await s.minh.channels.markAutomated({ threadId: 'gm', contactId: 'k2', automated: true })
  expect((await s.db.select({ a: schema.channelContact.automated }).from(schema.channelContact).where(eq(schema.channelContact.externalId, '777'))).map((x) => x.a)).toEqual(['manual', 'manual'])
  expect((await s.lan.channels.thread({ threadId: 'gm' })).room!.automated).toEqual([expect.objectContaining({ name: 'Bot đơn hàng', source: 'manual' })])
  await s.minh.channels.markAutomated({ threadId: 'gm', contactId: 'k2', automated: false })
  expect((await s.db.select({ a: schema.channelContact.automated }).from(schema.channelContact).where(eq(schema.channelContact.externalId, '777'))).map((x) => x.a)).toEqual([null, null])
  await s.lan.channels.takeover({ threadId: 'gm' })
  expect((await s.db.select({ st: schema.channelThread.state }).from(schema.channelThread).where(and(eq(schema.channelThread.externalId, G)))).map((x) => x.st)).toEqual(['human', 'human'])
  await s.lan.channels.release({ threadId: 'gm' })
  expect((await s.db.select({ st: schema.channelThread.state }).from(schema.channelThread).where(eq(schema.channelThread.externalId, G))).map((x) => x.st)).toEqual(['bot', 'bot'])
  // Chặn thành viên áp mọi kênh trong phòng (Minh không trực c2 vẫn chặn được dòng liên hệ ở c2).
  await s.minh.channels.block({ threadId: 'gm', contactId: 'k2' })
  expect((await s.db.select({ st: schema.channelContact.state }).from(schema.channelContact).where(eq(schema.channelContact.externalId, '777'))).map((x) => x.st)).toEqual(['blocked', 'blocked'])
  // Khách chỉ nhắn riêng với c2 (có cờ tự động của nền tảng): không đánh dấu được qua phòng, không hiện trong khối Phòng.
  await s.db.insert(schema.channelContact).values({ id: 'kp', orgId: s.orgId, channelId: 'c2', externalId: '999', displayName: 'Khách riêng c2', automated: 'platform' })
  await s.db.insert(schema.channelThread).values({ id: 'dp', orgId: s.orgId, channelId: 'c2', kind: 'direct', externalId: '999', contactId: 'kp', state: 'bot', lastMessageAt: new Date() })
  await s.db.insert(schema.channelMessage).values({ id: 'dp1', orgId: s.orgId, channelId: 'c2', threadId: 'dp', direction: 'in', sender: 'contact', contactId: 'kp' })
  await expect(s.minh.channels.markAutomated({ threadId: 'gm', contactId: 'kp', automated: false })).rejects.toThrow('Không có khách này')
  expect((await s.lan.channels.thread({ threadId: 'gm' })).room!.automated.map((a) => a.name)).not.toContain('Khách riêng c2')
  expect((await s.db.select({ a: schema.channelContact.automated }).from(schema.channelContact).where(eq(schema.channelContact.id, 'kp')))[0]!.a).toBe('platform')
})

test('quyền theo kênh khi thấy hội thoại qua phòng: từ chối/đổi bot/cho tiếp bị chặn; gửi ở dòng phòng đi qua kênh mình trực; phụ trách áp cả phòng; lọc kênh giữ dòng phòng', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  // Minh làm chủ một bot cùng space: vẫn không đổi được bot của hội thoại c2.
  const minhBot = (await s.minh.bots.create({ spaceId: s.spaceId, name: 'Bot Minh', mascot: 'lam' })).id
  s.ch.calls.length = 0
  await expect(s.minh.channels.rejectGroup({ threadId: 'gm' })).rejects.toThrow('Không có kênh này')
  await expect(s.lan.channels.rejectGroup({ threadId: 'gm' })).rejects.toThrow('Chỉ từ chối được nhóm đang chờ duyệt')
  expect(s.ch.calls.filter((c) => c[0] === 'leave')).toEqual([])
  await expect(s.minh.channels.setBot({ threadId: 'gm', botId: minhBot })).rejects.toThrow('Không có kênh này')
  await expect(s.minh.channels.overrideToday({ threadId: 'gm' })).rejects.toThrow('Không có kênh này')
  expect((await s.db.select({ b: schema.channelThread.botId }).from(schema.channelThread).where(eq(schema.channelThread.id, 'gm')))[0]!.b).toBe(s.maiId)
  // Gửi ở dòng phòng gm (kênh c2): tin đi qua gt (c1, kênh Minh trực), có room_id; cả phòng sang người trực.
  await s.minh.channels.send({ threadId: 'gm', text: 'Chào cả nhóm' })
  const [sent] = await s.db.select({ ch: schema.channelMessage.channelId, th: schema.channelMessage.threadId, room: schema.channelMessage.roomId }).from(schema.channelMessage).where(eq(schema.channelMessage.staffId, s.minhId))
  const roomId = (await s.lan.channels.thread({ threadId: 'gm' })).room!.id
  expect(sent).toEqual({ ch: 'c1', th: 'gt', room: roomId })
  expect((await s.db.select({ st: schema.channelThread.state }).from(schema.channelThread).where(eq(schema.channelThread.externalId, G))).map((x) => x.st)).toEqual(['human', 'human'])
  // Lan trực cả hai kênh: ưu tiên kênh bot chính (c2).
  await s.lan.channels.send({ threadId: 'gt', text: 'Lan đây' })
  expect((await s.db.select({ ch: schema.channelMessage.channelId }).from(schema.channelMessage).where(eq(schema.channelMessage.staffId, s.lanId)))[0]!.ch).toBe('c2')
  // Phụ trách áp cả phòng.
  await s.minh.channels.assign({ threadId: 'gm', userId: s.minhId })
  expect((await s.db.select({ a: schema.channelThread.assigneeId }).from(schema.channelThread).where(eq(schema.channelThread.externalId, G))).map((x) => x.a)).toEqual([s.minhId, s.minhId])
  await expect(s.minh.channels.assign({ threadId: 'gm', userId: s.thaoId })).rejects.toThrow('Người này không trực kênh')
  // Lọc theo kênh c1: dòng phòng hiện qua hội thoại của c1.
  expect((await s.minh.channels.inbox({ filter: 'all', channelId: 'c1' })).items.map((i) => [i.id, i.roomId])).toEqual([['gt', roomId]])
  const lc = await s.lan.channels.inbox({ filter: 'all', channelId: 'c1' })
  expect(lc.items.map((i) => i.id)).toEqual(['gt'])
  expect(lc.counts.all).toBe(1)
})

test('review cuối N1: tệp "Cho khách" ở dòng phòng lấy theo hội thoại gửi (như gửi tin) — Minh trực c1 thấy tệp của Tín, không phải của bot chính Mai', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  const up = async (botId: string, name: string) => {
    const fd = new FormData(); fd.set('botId', botId); fd.set('folder', 'guest-docs'); fd.set('file', new File(['x'], name, { type: 'application/pdf' }))
    const r = await s.api.request('/api/files', { method: 'POST', headers: { cookie: s.lanCookie, origin: 'http://localhost:3100' }, body: fd })
    expect(r.status).toBe(201)
    return (await r.json()) as { id: string }
  }
  const tin = await up(s.botId, 'bao-gia-tin.pdf')
  await up(s.maiId, 'bao-gia-mai.pdf')
  expect((await s.minh.channels.customerFiles({ threadId: 'gm' })).map((f) => f.name)).toEqual(['bao-gia-tin.pdf'])
  expect((await s.lan.channels.customerFiles({ threadId: 'gt' })).map((f) => f.name)).toEqual(['bao-gia-mai.pdf'])
  // Tệp chọn được thì gửi được (cùng hội thoại gửi).
  await s.minh.channels.send({ threadId: 'gm', fileId: tin.id })
  // N2: nháp do Mai (c2) soạn trong phòng: Minh (chỉ trực c1) thấy nháp nhưng draftMine=false; Lan trực c2 thì true.
  const roomId = (await s.lan.channels.thread({ threadId: 'gm' })).room!.id
  await s.db.insert(schema.channelMessage).values({ id: 'nhap-mai', orgId: s.orgId, channelId: 'c2', threadId: 'gm', direction: 'out', sender: 'bot', draft: true, roomId })
  expect((await s.minh.channels.thread({ threadId: 'gm' })).messages.find((m) => m.id === 'nhap-mai')?.draftMine).toBe(false)
  expect((await s.lan.channels.thread({ threadId: 'gm' })).messages.find((m) => m.id === 'nhap-mai')?.draftMine).toBe(true)
})

test('nhóm Thành viên: danh sách nhóm; chỉ người nối bật Phòng, chủ phòng phải đã gắn tài khoản; chỉ người nối bật "Mọi tin" → bot nhắn câu báo; chủ phòng không đổi chủ', async () => {
  const s = await setup()
  await s.seedChannel('sl1', 'slack', { audience: 'member' })
  await s.db.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' })
  await s.db.insert(schema.channelThread).values([{ id: 'kd', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' },
    { id: 'kt', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kt', title: '#ky-thuat', botId: s.botId, state: 'bot' }])
  expect((await s.lan.channels.memberGroups({ channelId: 'sl1' })).map((g) => [g.title, g.room])).toEqual([['#kinh-doanh', null], ['#ky-thuat', null]])
  await expect(s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: true, ownerId: s.thaoId })).rejects.toThrow('Chủ phòng phải là thành viên đã gắn tài khoản')
  await expect(s.minh.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: true, ownerId: s.minhId })).rejects.toThrow('Chỉ người nối kênh bật được Phòng')
  const g = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: true, ownerId: s.minhId })
  expect(g.room).toMatchObject({ audience: 'member', owner: { id: s.minhId }, listen: 'mention', ownerAccepted: false })
  // Chủ phòng chưa tự nhận: người nối chưa bật được "Mọi tin". Minh nhận → thread phòng riêng.
  await expect(s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { listen: 'all' } })).rejects.toThrow('Chủ phòng chưa nhận')
  await s.minh.channels.acceptRoomOwner({ roomId: g.room!.id })
  // Chủ phòng Minh không bật được "Mọi tin" (chỉ người nối); vẫn sửa được hướng dẫn phòng.
  await expect(s.minh.channels.roomUpdate({ roomId: g.room!.id, patch: { listen: 'all' } })).rejects.toThrow('Chỉ người nối kênh bật được "Mọi tin"')
  await s.minh.channels.roomUpdate({ roomId: g.room!.id, patch: { instructions: 'Báo doanh số cuối ngày' } })
  // Máy chủ kênh lỗi: câu báo không gửi được thì chưa bật "Mọi tin".
  const realListenOn = s.ch.roomListenOn
  s.ch.roomListenOn = async () => { throw new ChannelsError('UNAVAILABLE', 'Máy chủ kênh chưa chạy, thử lại sau') }
  await expect(s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { listen: 'all' } })).rejects.toThrow('Không gửi được câu báo vào nhóm, chưa bật Mọi tin')
  expect((await s.db.select({ l: schema.channelRoom.listen }).from(schema.channelRoom).where(eq(schema.channelRoom.id, g.room!.id)))[0]!.l).toBe('mention')
  s.ch.roomListenOn = realListenOn
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { listen: 'all' } })
  expect(s.ch.calls).toContainEqual(['roomListenOn', { roomId: g.room!.id }])
  await expect(s.minh.channels.roomUpdate({ roomId: g.room!.id, patch: { ownerId: s.lanId } })).rejects.toThrow('Chỉ người nối kênh đổi được chủ phòng')
  // Bỏ chủ phòng: "Mọi tin" về "Chỉ khi được nhắc".
  expect(await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { ownerId: null } })).toMatchObject({ owner: null, listen: 'mention' })
  const off = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: false })
  expect(off.room).toBeNull()
})

test('nhóm Thành viên: tắt Phòng ở bot chính mà chủ phòng chưa gắn ở bot chính mới → bỏ chủ phòng, "Mọi tin" về mention, báo người nối (apps/channels)', async () => {
  const s = await setup()
  await s.seedChannel('sl1', 'slack', { audience: 'member' }); await s.seedChannel('sl2', 'slack', { audience: 'member' })
  await s.db.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' })
  await s.db.insert(schema.channelThread).values([{ id: 'k1', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' },
    { id: 'k2', orgId: s.orgId, channelId: 'sl2', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' }])
  const g = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'k1', enabled: true, ownerId: s.minhId })
  await s.lan.channels.setRoom({ channelId: 'sl2', threadId: 'k2', enabled: true, ownerId: s.minhId })
  await s.minh.channels.acceptRoomOwner({ roomId: g.room!.id })
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { listen: 'all' } })
  await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'k1', enabled: false })
  const [r] = await s.db.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, g.room!.id))
  expect(r).toMatchObject({ primaryChannelId: 'sl2', ownerId: null, listen: 'mention' })
  expect(s.ch.calls).toContainEqual(['roomOwnerCleared', { roomId: g.room!.id }])
})

test('nhóm Thành viên: rời chính sách Gom hay tắt Phòng thì xoá chữ tin tự động còn giữ tạm', async () => {
  const s = await setup()
  await s.seedChannel('sl1', 'slack', { audience: 'member' })
  await s.db.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' })
  await s.db.insert(schema.channelThread).values({ id: 'kd', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' })
  const g = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: true, ownerId: s.minhId })
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { autoPolicy: 'digest' } })
  const M = schema.channelMessage
  const kept = (id: string) => ({ id, orgId: s.orgId, channelId: 'sl1', threadId: 'kd', direction: 'in', sender: 'contact', text: 'v1:sealed', roomId: g.room!.id, externalMsgId: id })
  await s.db.insert(M).values([kept('d1')])
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { digestHours: 12 } })
  expect((await s.db.select().from(M).where(eq(M.id, 'd1')))[0]!.text).toBe('v1:sealed')
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { autoPolicy: 'ignore' } })
  expect((await s.db.select().from(M).where(eq(M.id, 'd1')))[0]).toMatchObject({ text: null, seenByBot: true })
  await s.lan.channels.roomUpdate({ roomId: g.room!.id, patch: { autoPolicy: 'digest' } })
  await s.db.insert(M).values([kept('d2')])
  await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: false })
  expect((await s.db.select().from(M).where(eq(M.id, 'd2')))[0]).toMatchObject({ text: null, seenByBot: true })
})

test('cho tiếp hôm nay ở hội thoại có phòng: áp mọi hội thoại của phòng (limit_override_day, "limited" → "bot"); trạng thái khác giữ', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  const T = schema.channelThread
  await s.db.update(T).set({ state: 'limited' }).where(eq(T.externalId, G))
  await s.lan.channels.overrideToday({ threadId: 'gt' })
  const rows = await s.db.select({ id: T.id, st: T.state, day: T.limitOverrideDay }).from(T).where(eq(T.externalId, G)).orderBy(T.id)
  expect(rows.map((r) => r.st)).toEqual(['bot', 'bot'])
  expect(rows[0]!.day).toBeTruthy()
  expect(rows[0]!.day).toBe(rows[1]!.day)
  // Phòng đang người trực: cho tiếp không đưa về bot.
  await s.db.update(T).set({ state: 'human', limitOverrideDay: null }).where(eq(T.externalId, G))
  await s.lan.channels.overrideToday({ threadId: 'gm' })
  expect((await s.db.select({ st: T.state, day: T.limitOverrideDay }).from(T).where(eq(T.externalId, G))).map((r) => [r.st, !!r.day])).toEqual([['human', true], ['human', true]])
})

test('6E3 chủ phòng tự nhận: lời mời, nhận tạo thread phòng riêng, từ chối báo người nối; chỉ chính chủ phòng; chọn chính mình = đã nhận; đổi chủ phòng xoá đã nhận', async () => {
  const s = await setup()
  await s.seedChannel('sl1', 'slack', { audience: 'member' })
  await s.db.insert(schema.channelMemberLink).values([{ channelId: 'sl1', externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' },
    { channelId: 'sl1', externalUserId: 'U-lan', userId: s.lanId, orgId: s.orgId, email: 'lan@anphat.vn' }, { channelId: 'sl1', externalUserId: 'U-thao', userId: s.thaoId, orgId: s.orgId, email: 'thao@anphat.vn' }])
  await s.db.insert(schema.channelThread).values([{ id: 'kd', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: s.botId, state: 'bot' },
    { id: 'kt', orgId: s.orgId, channelId: 'sl1', kind: 'group', externalId: 'C-kt', title: '#ky-thuat', botId: s.botId, state: 'bot' }])
  const g = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kd', enabled: true, ownerId: s.minhId })
  const roomId = g.room!.id
  expect((await s.lan.channels.memberGroups({ channelId: 'sl1' })).find((x) => x.threadId === 'kd')!.room).toMatchObject({ owner: { id: s.minhId }, ownerAccepted: false })
  expect(await s.minh.channels.roomOwnerInvites()).toEqual([{ roomId, title: '#kinh-doanh', channelId: 'sl1', channelName: expect.any(String) }])
  expect(await s.thao.channels.roomOwnerInvites()).toEqual([])
  // Chủ phòng chưa nhận: không sửa được cài đặt phòng (aris_room_edit_ids).
  const seen = (await s.minh.channels.memberGroups({ channelId: 'sl1' }).catch(() => [])).find((x) => x.threadId === 'kd')?.room
  if (seen) expect(seen.canEdit).toBe(false)
  await expect(s.minh.channels.roomUpdate({ roomId, patch: { instructions: 'Trả lời ngắn' } })).rejects.toThrow('Bạn không sửa được phòng này')
  // Người khác (kể cả người nối) không nhận / từ chối thay.
  await expect(s.lan.channels.acceptRoomOwner({ roomId })).rejects.toThrow('Không có phòng này')
  await expect(s.thao.channels.declineRoomOwner({ roomId })).rejects.toThrow('Không có phòng này')
  // Minh gỡ gắn tài khoản ở kênh bot chính: không nhận được.
  await s.db.delete(schema.channelMemberLink).where(and(eq(schema.channelMemberLink.channelId, 'sl1'), eq(schema.channelMemberLink.userId, s.minhId)))
  await expect(s.minh.channels.acceptRoomOwner({ roomId })).rejects.toThrow('Chủ phòng phải là thành viên đã gắn tài khoản')
  await s.db.insert(schema.channelMemberLink).values({ channelId: 'sl1', externalUserId: 'U-minh', userId: s.minhId, orgId: s.orgId, email: 'minh@anphat.vn' })
  expect(await s.minh.channels.acceptRoomOwner({ roomId })).toEqual({ ok: true })
  const [r] = await s.db.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId))
  expect(r!.ownerAcceptedAt).not.toBeNull()
  const [th] = await s.db.select().from(schema.thread).where(eq(schema.thread.id, r!.arisThreadId!))
  expect(th).toMatchObject({ kind: 'room', roomId, userId: s.minhId, botId: s.botId })
  expect(await s.minh.channels.roomOwnerInvites()).toEqual([])
  expect((await s.lan.channels.memberGroups({ channelId: 'sl1' })).find((x) => x.threadId === 'kd')!.room!.ownerAccepted).toBe(true)
  // Đã nhận: chủ phòng sửa được cài đặt phòng.
  expect(await s.minh.channels.roomUpdate({ roomId, patch: { digestHours: 3 } })).toMatchObject({ digestHours: 3, canEdit: true })
  // Patch ghi lại đúng chủ phòng hiện tại (đã nhận) kèm "Mọi tin": không báo nhầm "Chủ phòng chưa nhận".
  expect(await s.lan.channels.roomUpdate({ roomId, patch: { ownerId: s.minhId, listen: 'all' } })).toMatchObject({ listen: 'all', ownerAccepted: true })
  // Bật "Mọi tin" được sau khi nhận. Người nối đổi chủ phòng sang Thảo: chưa nhận, "Mọi tin" không bật lại được tới khi Thảo nhận.
  await s.lan.channels.roomUpdate({ roomId, patch: { listen: 'all' } })
  expect(await s.lan.channels.roomUpdate({ roomId, patch: { ownerId: s.thaoId } })).toMatchObject({ owner: { id: s.thaoId }, ownerAccepted: false })
  expect((await s.db.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId)))[0]).toMatchObject({ ownerAcceptedAt: null, arisThreadId: null })
  await s.lan.channels.roomUpdate({ roomId, patch: { listen: 'mention' } })
  await expect(s.lan.channels.roomUpdate({ roomId, patch: { listen: 'all' } })).rejects.toThrow('Chủ phòng chưa nhận')
  // Thảo từ chối: ô chủ phòng trống, "Mọi tin" về "Chỉ khi được nhắc", báo người nối (kiểu room_owner_declined).
  expect(await s.thao.channels.declineRoomOwner({ roomId })).toEqual({ ok: true })
  expect((await s.db.select().from(schema.channelRoom).where(eq(schema.channelRoom.id, roomId)))[0]).toMatchObject({ ownerId: null, ownerAcceptedAt: null, listen: 'mention' })
  expect(s.ch.calls).toContainEqual(['roomOwnerCleared', { roomId, declined: true }])
  // Người nối chọn chính mình (đổi chủ phòng, hay bật Phòng): coi như đã nhận.
  expect(await s.lan.channels.roomUpdate({ roomId, patch: { ownerId: s.lanId } })).toMatchObject({ owner: { id: s.lanId }, ownerAccepted: true })
  expect(await s.lan.channels.roomUpdate({ roomId, patch: { ownerId: s.minhId, listen: 'all' } }).catch((e: Error) => e.message)).toBe('Chủ phòng chưa nhận')
  const self = await s.lan.channels.setRoom({ channelId: 'sl1', threadId: 'kt', enabled: true, ownerId: s.lanId })
  expect(self.room).toMatchObject({ owner: { id: s.lanId }, ownerAccepted: true })
  await s.lan.channels.roomUpdate({ roomId: self.room!.id, patch: { listen: 'all' } })
})

test('thẻ chuyển người nằm ở bot khác bot chính: dòng phòng vẫn hiện và lọc theo lý do; tiếp quản, trả cho bot ở dòng phòng thì đánh dấu, đóng thẻ', async () => {
  const s = await setup()
  await s.lan.channels.approveGroup({ threadId: 'gm', botId: s.maiId }); await s.lan.channels.approveGroup({ threadId: 'gt', botId: s.botId })
  await s.db.insert(schema.channelHandoff).values({ id: 'ho1', orgId: s.orgId, channelId: 'c1', threadId: 'gt', reason: 'after_hours', source: 'system' })
  await s.db.update(schema.channelThread).set({ state: 'needs_human' }).where(eq(schema.channelThread.externalId, G))
  expect((await s.lan.channels.inbox({ filter: 'all', reason: 'after_hours' })).items.map((i) => [i.id, i.reason])).toEqual([['gm', 'after_hours']])
  expect((await s.lan.channels.thread({ threadId: 'gm' })).handoff).toMatchObject({ reason: 'after_hours', afterHours: true })
  const card = async () => (await s.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.id, 'ho1')))[0]!
  await s.lan.channels.takeover({ threadId: 'gm' })
  expect((await card()).answeredAt).not.toBeNull()
  await s.lan.channels.release({ threadId: 'gm' })
  expect((await card()).closedAt).not.toBeNull()
})
