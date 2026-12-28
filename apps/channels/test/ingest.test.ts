import { and, eq } from 'drizzle-orm'
import { afterAll, beforeEach, beforeAll, expect, test } from 'vitest'
import { CATCHUP, HANDOFF_REPLY } from '@aris/contracts/channels'
import { schema } from '@aris/db'
import { ingest } from '../src/ingest.ts'
import { MEMBER_RESTORED } from '../src/member/ingest.ts'
import { type Harness, startHarness } from './harness.ts'

let h: Harness
beforeAll(async () => { h = await startHarness() })
afterAll(async () => { await h.close() })
beforeEach(async () => { await h.db.update(schema.channel).set({ autoReplyStrangers: true, approveBeforeSend: false }).where(eq(schema.channel.id, 'c1')) })

test('tin trùng mã bị bỏ, chỉ lưu một lần', async () => {
  expect(await h.dm('600', 'Chị Hạnh', 'Cho chị hỏi giá', 'x1')).toBe('scheduled')
  expect(await h.dm('600', 'Chị Hạnh', 'Cho chị hỏi giá', 'x1')).toBe('duplicate')
  expect((await h.texts((await h.thread('600')).id)).filter((m) => m.sender === 'contact')).toHaveLength(1)
})

test('người lạ, kênh tắt "Tự trả lời người lạ": vào Ai đang nhắn tới, báo người trực, không hẹn lượt', async () => {
  await h.db.update(schema.channel).set({ autoReplyStrangers: false }).where(eq(schema.channel.id, 'c1'))
  const before = h.mailer.outbox.length
  expect(await h.dm('601', 'Ngọc Ánh', 'Shop ơi')).toBe('stranger')
  const th = await h.thread('601')
  expect(th.turnDueAt).toBeNull(); expect(th.botId).toBeNull()
  expect(h.mailer.outbox.slice(before).map((m) => [m.to, m.subject]).sort()).toEqual([
    ['lan@anphat.vn', '[aris] Shop An Phát: Có người lạ nhắn tới'], ['minh@anphat.vn', '[aris] Shop An Phát: Có người lạ nhắn tới'],
  ])
  expect(h.mailer.outbox.slice(before).map((m) => m.text).join()).not.toContain('Shop ơi')
})

test('người lạ, kênh bật: thành allowed, gán bot mặc định, hẹn chạy 5 giây sau tin cuối (tin mới dời hẹn)', async () => {
  expect(await h.dm('602', 'Anh Quân', 'alo')).toBe('scheduled')
  const t0 = h.now().getTime()
  expect((await h.thread('602')).turnDueAt!.getTime()).toBe(t0 + 5000)
  h.advance(3000)
  await h.dm('602', 'Anh Quân', 'cho hỏi giá sỉ')
  expect((await h.thread('602')).turnDueAt!.getTime()).toBe(t0 + 8000)
  expect((await h.thread('602')).botId).toBe('b1')
})

test('khách bị chặn: lưu tin, dừng', async () => {
  await h.dm('603', 'Spam', 'mua bán')
  await h.db.update(schema.channelContact).set({ state: 'blocked' }).where(eq(schema.channelContact.externalId, '603'))
  await h.db.update(schema.channelThread).set({ turnDueAt: null }).where(eq(schema.channelThread.externalId, '603'))
  expect(await h.dm('603', 'Spam', 'mua bán nữa')).toBe('blocked')
  expect((await h.thread('603')).turnDueAt).toBeNull()
})

test('cụm từ chuyển người (không dấu, hoa thường): gửi câu cố định, chuyển Cần người', async () => {
  expect(await h.dm('604', 'Chị Hạnh', 'Cho chị GAP NHAN VIEN với')).toBe('handoff')
  const th = await h.thread('604')
  expect(th.state).toBe('needs_human')
  expect((await h.texts(th.id)).at(-1)).toMatchObject({ sender: 'bot', text: HANDOFF_REPLY })
  expect(await h.dm('604', 'Chị Hạnh', 'có ai không')).toBe('needs_human')
})

test('tiếp quản: trong 10 phút chỉ báo, quá 10 phút về bot và hẹn lượt', async () => {
  await h.dm('605', 'Khách', 'hello')
  const th = await h.thread('605')
  await h.db.update(schema.channelThread).set({ state: 'human', humanUntil: new Date(h.now().getTime() + 600_000), turnDueAt: null }).where(eq(schema.channelThread.id, th.id))
  expect(await h.dm('605', 'Khách', 'còn đó không')).toBe('human')
  h.advance(601_000)
  expect(await h.dm('605', 'Khách', 'alo')).toBe('scheduled')
  expect((await h.thread('605')).state).toBe('bot')
})

test('nhóm: thêm vào nhóm thì chờ duyệt; sau duyệt chỉ hẹn lượt khi nhắc bot; thành viên bị chặn không tính nhắc', async () => {
  expect(await ingest(h.d, 'c1', { type: 'joined_group', thread: { kind: 'group', externalId: '-9', title: 'Đại lý miền Nam' } })).toBe('joined')
  expect((await h.thread('-9')).state).toBe('pending_group')
  expect(await h.group('-9', '7', 'Quân', '@shop_anphat_bot giá?', true)).toBe('pending_group')
  await h.db.update(schema.channelThread).set({ state: 'bot', botId: 'b1' }).where(eq(schema.channelThread.externalId, '-9'))
  expect(await h.group('-9', '7', 'Quân', 'mọi người ơi', false)).toBe('ignored')
  expect(await h.group('-9', '7', 'Quân', '@shop_anphat_bot giá sỉ?', true)).toBe('scheduled')
  await h.group('-9', '8', 'Spam', 'chào', false)
  await h.db.update(schema.channelContact).set({ state: 'blocked' }).where(eq(schema.channelContact.externalId, '8'))
  expect(await h.group('-9', '8', 'Spam', '@shop_anphat_bot quảng cáo', true)).toBe('blocked')
})

test('bot bị gỡ khỏi nhóm: hội thoại sang Cần người, bỏ hẹn lượt, báo người trực', async () => {
  await h.db.update(schema.channelThread).set({ state: 'bot', turnDueAt: h.now(), notifiedAt: null }).where(eq(schema.channelThread.externalId, '-9'))
  const before = h.mailer.outbox.length
  expect(await ingest(h.d, 'c1', { type: 'left_group', thread: { kind: 'group', externalId: '-9' } })).toBe('left')
  const th = await h.thread('-9')
  expect([th.state, th.turnDueAt]).toEqual(['needs_human', null])
  expect(h.mailer.outbox.slice(before).map((m) => m.subject)).toContain('[aris] Shop An Phát: Khách cần người (Bot bị gỡ khỏi nhóm)')
})

test('chủ gõ từ điện thoại: ghi tin người trực (người nối kênh), hội thoại tiếp quản 10 phút, trùng mã thì bỏ', async () => {
  await h.dm('700', 'Chị Mai', 'alo shop')
  const th = await h.thread('700')
  const own = { type: 'own_message' as const, thread: { kind: 'direct' as const, externalId: '700' }, externalId: 'own-1', text: 'Dạ em đây', at: h.now() }
  expect(await ingest(h.d, 'c1', own)).toBe('own')
  expect(await ingest(h.d, 'c1', own)).toBe('duplicate')
  const t2 = await h.thread('700')
  expect(t2.state).toBe('human'); expect(t2.humanUntil!.getTime()).toBe(h.now().getTime() + 600_000); expect(t2.turnDueAt).toBeNull()
  const rows = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, th.id))
  expect(rows.filter((r) => r.sender === 'staff').map((r) => [r.staffId, r.direction, r.externalId])).toEqual([['lan', 'out', 'own-1']])
  expect(await ingest(h.d, 'c1', { ...own, thread: { kind: 'direct', externalId: 'khong-co' } })).toBe('ignored')
})

test('tin lấy bù cũ hơn 2 giờ: lưu, không hẹn lượt bot, Cần người; trong 2 giờ thì hẹn như thường', async () => {
  const old = new Date(h.now().getTime() - CATCHUP.replyMs - 60_000)
  const msg = (id: string, at: Date) => ({ type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: id }, from: { externalId: id, name: 'Khách' }, externalId: `${id}-1`, text: 'hỏi giá', mentionsBot: true, at, catchUp: true } })
  expect(await ingest(h.d, 'c1', msg('710', old))).toBe('stale')
  expect(await h.thread('710')).toMatchObject({ state: 'needs_human', turnDueAt: null })
  expect(await ingest(h.d, 'c1', msg('711', new Date(h.now().getTime() - 60_000)))).toBe('scheduled')
})

test('Zalo: tin riêng do tài khoản của kênh Zalo khác cùng công ty gửi: không lưu thành khách, không đánh thức bot', async () => {
  await h.db.insert(schema.channel).values({ id: 'z-peer', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_personal', name: 'An Phát CSKH', autoReplyStrangers: true, credential: 'khong-dung', externalRef: '9000000077' })
  const ev = { type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: '9000000077' }, from: { externalId: '9000000077', name: 'An Phát CSKH' }, externalId: 'peer-1', text: 'Dạ', mentionsBot: true, at: h.now() } }
  expect(await ingest(h.d, 'z1', ev)).toBe('ignored')
  expect(await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '9000000077'))).toEqual([])
  // Kênh Telegram không áp quy tắc này.
  expect(await ingest(h.d, 'c1', { ...ev, message: { ...ev.message, externalId: 'peer-2' } })).toBe('scheduled')
  await h.db.delete(schema.channel).where(eq(schema.channel.id, 'z-peer'))
})

test('review cuối: Zalo: tin của số aris khác trong nhóm đã có: lưu làm ngữ cảnh (chưa đọc, không nhắc bot), không hẹn lượt, không đổi giờ tin cuối', async () => {
  await h.db.insert(schema.channel).values({ id: 'z-peer', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'zalo_personal', name: 'An Phát CSKH', autoReplyStrangers: true, credential: 'khong-dung', externalRef: '9000000077' })
  try {
    const g = (from: string, name: string, id: string, mentionsBot: boolean) => ({ type: 'message' as const, message: { thread: { kind: 'group' as const, externalId: 'g-chung', title: 'Nhóm chung' }, from: { externalId: from, name }, externalId: id, text: `${name} nói`, mentionsBot, at: h.now() } })
    expect(await ingest(h.d, 'z1', g('k-1', 'Khách Nhóm', 'gc-1', true))).toBe('pending_group')
    const t = schema.channelThread
    const [before] = await h.db.select().from(t).where(and(eq(t.channelId, 'z1'), eq(t.externalId, 'g-chung')))
    await h.db.update(t).set({ state: 'bot', botId: 'b1' }).where(eq(t.id, before!.id))
    expect(await ingest(h.d, 'z1', g('9000000077', 'An Phát CSKH', 'gc-2', true))).toBe('ignored')
    const [after] = await h.db.select().from(t).where(eq(t.id, before!.id))
    expect(after).toMatchObject({ turnDueAt: null, lastMessageAt: before!.lastMessageAt })
    const msgs = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, before!.id))
    expect(msgs.find((x) => x.externalId === 'gc-2')).toMatchObject({ direction: 'in', sender: 'contact', mentionsBot: false, seenByBot: false })
    // Nhóm chưa có ở kênh này: không tạo hội thoại.
    expect(await ingest(h.d, 'z1', { ...g('9000000077', 'An Phát CSKH', 'gc-3', true), message: { ...g('9000000077', 'An Phát CSKH', 'gc-3', true).message, thread: { kind: 'group' as const, externalId: 'g-khac' } } })).toBe('ignored')
    expect(await h.db.select().from(t).where(eq(t.externalId, 'g-khac'))).toEqual([])
  } finally {
    await h.db.delete(schema.channel).where(eq(schema.channel.id, 'z-peer'))
  }
})

test('hết hạn tiếp quản đóng dòng chuyển người cũ; lần Cần người sau là dòng mới', async () => {
  await h.dm('824', 'Chị Vy', 'gặp nhân viên')
  const th = await h.thread('824')
  await h.db.update(schema.channelThread).set({ state: 'human', humanUntil: new Date(h.d.now().getTime() - 1000) }).where(eq(schema.channelThread.id, th.id))
  await h.dm('824', 'Chị Vy', 'alo')
  const rows = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id))
  expect(rows.length).toBeGreaterThanOrEqual(1)
  expect(rows[0]!.closedAt).not.toBeNull()
})

// ——— N1: sau khôi phục, tin đến trước lúc bật lại ———
const HOLD_AGO = 60_000
const holding = async (fn: () => Promise<void>) => {
  h.d.hold = Object.assign((at: Date | null | undefined) => !at || at.getTime() < h.now().getTime() - HOLD_AGO, { until: 0 })
  try { await fn() } finally { h.d.hold = undefined }
}
const caught = (from: string, id: string, ms: number) => ({ type: 'message' as const, message: { thread: { kind: 'direct' as const, externalId: from }, from: { externalId: from, name: 'Khách' }, externalId: id, text: 'hỏi giá', mentionsBot: true, at: new Date(h.now().getTime() - ms), catchUp: true } })
const sent = (to: string, id: string, ms: number, extra: object = {}) => ({ type: 'own_message' as const, thread: { kind: 'direct' as const, externalId: to }, externalId: id, text: 'dạ', at: new Date(h.now().getTime() - ms), ...extra })

test('sau khôi phục: câu trả lời cũ lấy bù không đóng việc chờ người; các tin cũ sau nó vẫn chờ người', () => holding(async () => {
  expect(await ingest(h.d, 'c1', caught('740', 'n1-a', 300_000))).toBe('stale')
  expect(await ingest(h.d, 'c1', sent('740', 'n1-b', 280_000, { restored: true }))).toBe('own')
  expect(await ingest(h.d, 'c1', caught('740', 'n1-c', 260_000))).toBe('needs_human')
  const th = await h.thread('740')
  expect(th.state).toBe('needs_human')
  expect((await h.texts(th.id)).filter((m) => m.sender === 'staff')).toHaveLength(1)
  const [ho] = await h.db.select().from(schema.channelHandoff).where(eq(schema.channelHandoff.threadId, th.id))
  expect(ho).toMatchObject({ reason: 'stale', answeredAt: null, closedAt: null })
}))

test('sau khôi phục: câu trả lời cũ lấy bù không huỷ lượt bot của tin mới; câu trả lời mới vẫn tính như thường', () => holding(async () => {
  expect(await h.dm('741', 'Khách', 'tin mới sau lúc bật lại')).toBe('scheduled')
  await ingest(h.d, 'c1', sent('741', 'n1-d', 300_000, { restored: true }))
  expect(await h.thread('741')).toMatchObject({ state: 'bot', humanUntil: null })
  expect((await h.thread('741')).turnDueAt).not.toBeNull()
  // Webhook gửi lại (không phải lấy bù) dù từ trước lúc bật lại: nhân viên đã trả lời thì bot thôi.
  await ingest(h.d, 'c1', sent('741', 'n1-f', 290_000))
  expect(await h.thread('741')).toMatchObject({ state: 'human', turnDueAt: null })
}))

test('sau khôi phục, Zalo chế độ Thành viên: tin cũ lấy bù không chạy lượt, báo người nhắn gửi lại một lần; tin mới chạy như thường', () => holding(async () => {
  const before = h.d.member
  await h.db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'owner' }).onConflictDoNothing()
  await h.db.update(schema.channel).set({ audience: 'member' }).where(eq(schema.channel.id, 'z1'))
  await h.db.insert(schema.channelMemberLink).values({ channelId: 'z1', externalUserId: '742', userId: 'lan', orgId: 'o1', email: '', linkedAt: h.now() })
  const runs: string[] = []
  h.d.member = { send: async (p: { text: string }) => { runs.push(p.text); return { runId: null } } } as never
  try {
    expect(await ingest(h.d, 'z1', caught('742', 'n1-g', 300_000))).toBe('stale')
    expect(await ingest(h.d, 'z1', caught('742', 'n1-h', 290_000))).toBe('stale')
    // Nối lại lần nữa: tin đã biết, không báo lại dù đã qua một giờ.
    h.advance(3_700_000)
    expect(await ingest(h.d, 'z1', caught('742', 'n1-g', 4_000_000))).toBe('duplicate')
    expect(runs).toEqual([])
    const [th] = await h.db.select().from(schema.channelThread).where(eq(schema.channelThread.externalId, '742'))
    expect((await h.texts(th!.id)).filter((m) => m.sender === 'bot').map((m) => m.text)).toEqual([MEMBER_RESTORED])
    await ingest(h.d, 'z1', caught('742', 'n1-i', 5_000))
    expect(runs).toEqual(['hỏi giá'])
  } finally {
    h.d.member = before
    await h.db.update(schema.channel).set({ audience: 'guest' }).where(eq(schema.channel.id, 'z1'))
  }
}))
