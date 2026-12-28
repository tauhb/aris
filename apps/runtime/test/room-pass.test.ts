// GĐ 6E3 Task 6B: chuyển lượt ở phòng Thành viên — chỉ trong lượt 'room' của thread phòng, trần ROOM.maxPasses, chưa nhận → bot kia không trả lời được.
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { ROOM, ROOM_PASS_BLOCKED } from '@aris/contracts/channels'
import { channelSpaceKey, createDb, newWrappedSpaceKey, openChannelText, runMigrations, schema, sealChannelCredential, type Db } from '@aris/db'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { PASS_CAP_TEXT, passNoteKey, RoomPass } from '../src/room-pass.ts'
import { asSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rp: RoomPass
const slack = (id: string, bot: string, user: string) => ({ id, orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'slack', name: id, defaultBotId: bot, autoReplyStrangers: false, audience: 'member',
  credential: sealChannelCredential(master, id, { kind: 'slack', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }), externalRef: `T1:${user}` })
const ROOM_S = asSession('b1+th-room'), PRIVATE_S = asSession('b1+th-minh')
const R = schema.channelRoom, M = schema.channelMessage
let runN = 0
/** Một lượt 'room' mới ở thread phòng (mỗi lượt chuyển được một lần). */
async function roomRun(threadId = 'th-room', trigger = 'room'): Promise<string> {
  const id = `run-${++runN}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'minh', status: 'running', trigger, tainted: true, approvalFloor: 'ask' })
  return id
}
let noteN = 0
/** Mặc định mỗi lần một ghi chú khác hẳn (không trùng ≥ 90%); test trùng truyền `note` riêng. */
const NOTES = ['khách hỏi doanh số tháng', 'xem giúp tồn kho kho Hà Nội', 'soạn báo giá cho công ty Bình Minh', 'đối soát công nợ quý ba', 'lên lịch họp giao ban sáng mai', 'kiểm tra hoá đơn chưa thanh toán', 'gửi bảng lương tháng mười', 'rà soát hợp đồng nhà cung cấp', 'đặt vé máy bay đi Đà Nẵng thứ sáu', 'tổng hợp phản hồi khách hàng tuần qua', 'cập nhật bảng giá sản phẩm mới', 'chuẩn bị tài liệu đào tạo nhân viên mới', 'hoàn tiền đơn hàng bị huỷ hôm qua', 'so sánh chi phí quảng cáo hai kênh', 'dọn danh sách liên hệ trùng lặp', 'soạn thư cảm ơn đối tác lâu năm']
const call = (runId: string, session: SessionKey = ROOM_S, bot = 'Mai', scope = 'space:s1', note = NOTES[noteN++ % NOTES.length]!) => rp.handleCall(scope, { callId: 1, runId, session, args: { bot, note } })
const notes = () => db.select().from(M).where(and(eq(M.roomId, 'rm'), eq(M.sender, 'system')))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' }])
  await db.insert(schema.channel).values([slack('sa', 'b1', 'U-tin'), slack('sb', 'b2', 'U-mai')])
  await db.insert(schema.channelMemberLink).values([{ channelId: 'sa', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' }, { channelId: 'sb', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' }])
  await db.insert(R).values({ id: 'rm', orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: 'T1:C-kd', audience: 'member', title: '#kinh-doanh', primaryChannelId: 'sa', ownerId: 'minh', ownerAcceptedAt: new Date() })
  await db.insert(schema.channelThread).values([
    { id: 'ga', orgId: 'o1', channelId: 'sa', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: 'b1', state: 'bot', roomId: 'rm' },
    { id: 'gb', orgId: 'o1', channelId: 'sb', kind: 'group', externalId: 'C-kd', title: '#kinh-doanh', botId: 'b2', state: 'bot', roomId: 'rm' },
  ])
  await db.insert(schema.thread).values([
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh', kind: 'bot' },
    { id: 'th-room', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh', kind: 'room', roomId: 'rm' },
  ])
  rp = new RoomPass({ db, master })
})
afterAll(async () => { await end(); await t.drop() })

test('tool chỉ có ở phiên thread phòng có từ hai bot; không bao giờ ở phiên chat riêng của chủ phòng', async () => {
  expect(await rp.namesFor(ROOM_S)).toEqual(['Mai'])
  expect(await rp.namesFor(PRIVATE_S)).toEqual([])
  expect(await rp.namesFor(asSession('b1'))).toEqual([])
})

test('ngoài lượt phòng của thread phòng: từ chối; bot lạ: NOT_FOUND', async () => {
  // Phiên chat riêng của chủ phòng (kể cả lượt có trigger 'room' ở đó): từ chối.
  expect((await call(await roomRun('th-minh', 'user'), PRIVATE_S)).text).toContain('[DENIED]')
  expect((await call(await roomRun('th-minh'), PRIVATE_S)).text).toContain('[DENIED]')
  // Phiên thread phòng nhưng lượt không phải 'room' / không thuộc thread này: từ chối.
  expect((await call(await roomRun('th-room', 'user'))).text).toContain('[DENIED]')
  expect((await call(await roomRun('th-minh'))).text).toContain('[DENIED]')
  expect((await call(await roomRun(), ROOM_S, 'Hà')).text).toContain('[NOT_FOUND]')
  expect(await notes()).toEqual([])
})

test('trần: 3 lần chuyển liên tiếp đều ghi ghi chú có đích (tạo lượt), lần thứ 4 bị chặn, không ghi chú; một lần mỗi lượt', async () => {
  noteN = 0
  const runs: string[] = []
  for (let i = 1; i <= ROOM.maxPasses; i++) {
    const id = await roomRun(); runs.push(id)
    expect((await call(id)).text).toContain('Đã chuyển cho Mai')
  }
  expect((await call(runs[0]!)).text).toContain('Mỗi lượt chỉ chuyển một lần')
  const rows = await notes()
  expect(rows.map((n) => [n.direction, n.targetChannelId, n.seenByBot, n.threadId, n.channelId])).toEqual(Array(ROOM.maxPasses).fill(['out', 'sb', false, 'ga', 'sa']))
  expect(rows.map((n) => n.externalMsgId).sort()).toEqual(runs.map(passNoteKey).sort())
  const key = await channelSpaceKey(db, master, 's1')
  expect(openChannelText(key, rows[0]!.id, rows[0]!.text!)).toBe('Tín chuyển cho Mai: khách hỏi doanh số tháng')
  expect((await call(await roomRun())).text).toBe(PASS_CAP_TEXT)
  expect(await notes()).toHaveLength(ROOM.maxPasses)
  // Nhóm Thành viên không sang "Cần người": hội thoại giữ "bot"; tin người kế tiếp đặt pass_count = 0.
  expect((await db.select({ s: schema.channelThread.state }).from(schema.channelThread).where(eq(schema.channelThread.roomId, 'rm'))).map((x) => x.s)).toEqual(['bot', 'bot'])
  await db.update(R).set({ passCount: 0 }).where(eq(R.id, 'rm'))
})

test('bot kia không trả lời được → ROOM_PASS_BLOCKED, không ghi chú: chủ phòng chưa nhận, chưa gắn tài khoản ở kênh bot kia, hội thoại bot kia bị tiếp quản', async () => {
  const before = (await notes()).length
  await db.update(R).set({ ownerAcceptedAt: null }).where(eq(R.id, 'rm'))
  expect((await call(await roomRun())).text).toBe(ROOM_PASS_BLOCKED)
  await db.update(R).set({ ownerAcceptedAt: new Date() }).where(eq(R.id, 'rm'))
  await db.delete(schema.channelMemberLink).where(and(eq(schema.channelMemberLink.channelId, 'sb'), eq(schema.channelMemberLink.userId, 'minh')))
  expect((await call(await roomRun())).text).toBe(ROOM_PASS_BLOCKED)
  await db.insert(schema.channelMemberLink).values({ channelId: 'sb', externalUserId: 'U-minh', userId: 'minh', orgId: 'o1', email: 'minh@anphat.vn' })
  await db.update(schema.channelThread).set({ state: 'human' }).where(eq(schema.channelThread.id, 'gb'))
  expect((await call(await roomRun())).text).toBe(ROOM_PASS_BLOCKED)
  await db.update(schema.channelThread).set({ state: 'bot' }).where(eq(schema.channelThread.id, 'gb'))
  expect(await notes()).toHaveLength(before)
  expect((await call(await roomRun())).text).toContain('Đã chuyển cho Mai')
})

test('6B review: runner space khác hoặc lượt đã xong không chuyển được', async () => {
  const before = (await notes()).length
  const r1 = await roomRun()
  expect((await call(r1, ROOM_S, 'Mai', 'space:s-khac')).ok).toBe(false)
  const r2 = await roomRun()
  await db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, r2))
  expect((await call(r2)).ok).toBe(false)
  expect((await notes()).length).toBe(before)
})

test('NC5: ghi chú trùng ≥ 90% sau một lần chuyển (chưa có tin người xen giữa) tính như chạm trần: không lượt mới, không ghi chú thứ hai', async () => {
  await db.delete(M).where(eq(M.roomId, 'rm')); await db.update(R).set({ passCount: 0 }).where(eq(R.id, 'rm'))
  const r1 = await roomRun()
  expect((await call(r1, ROOM_S, 'Mai', 'space:s1', 'Anh Bình xem giúp báo cáo tuần')).text).toContain('Đã chuyển cho Mai')
  const r2 = await roomRun()
  expect((await call(r2, ROOM_S, 'Mai', 'space:s1', 'anh bình xem giúp báo cáo tuần')).text).toBe(PASS_CAP_TEXT)
  expect((await notes()).map((n) => n.externalMsgId)).toEqual([passNoteKey(r1)])
})

test('NC5: cùng ghi chú sau khi có tin người xen giữa không bị chặn (tạo lượt mới); ghi chú khác hẳn cũng không bị chặn', async () => {
  const before = (await notes()).length
  // Tin người của phòng (vào, có room_id) đặt pass_count = 0 như apps/channels.
  await new Promise((r) => setTimeout(r, 20))
  await db.insert(M).values({ id: 'h1', orgId: 'o1', channelId: 'sa', threadId: 'ga', direction: 'in', sender: 'contact', roomId: 'rm', externalMsgId: 'slack:h1', seenByBot: true })
  await db.update(R).set({ passCount: 0 }).where(eq(R.id, 'rm'))
  await new Promise((r) => setTimeout(r, 20))
  const r3 = await roomRun()
  expect((await call(r3, ROOM_S, 'Mai', 'space:s1', 'Anh Bình xem giúp báo cáo tuần')).text).toContain('Đã chuyển cho Mai')
  expect((await notes()).length).toBe(before + 1)
  const r4 = await roomRun()
  expect((await call(r4, ROOM_S, 'Mai', 'space:s1', 'đối soát công nợ khách hàng quý ba')).text).toContain('Đã chuyển cho Mai')
  expect((await notes()).length).toBe(before + 2)
})
