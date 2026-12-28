import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { joinRoom, newWrappedSpaceKey, schema, sealChannelCredential } from '@aris/db'
import type { Inbound } from '../src/adapters/types.ts'
import { withSenderApp, type SenderAppCache } from '../src/adapters/lark.ts'
import { groupHasRoom } from '../src/rooms/ingest.ts'
import { ingest } from '../src/ingest.ts'
import { type Harness, startHarness } from './harness.ts'

// GĐ 6E3 review vòng 1: khoá đồng thời (C1), cờ tự động áp liên hệ nơi tin tới (I1), bot aris không bao giờ tạo lượt (I2), các bảo vệ tin tự động (M3).
let h: Harness
const T = schema.channelThread, M = schema.channelMessage, R = schema.channelRoom, K = schema.channelContact
const LA = 'cli_aaaaaaaaaaaaaaaa', LB = 'cli_bbbbbbbbbbbbbbbb', LX = 'cli_cccccccccccccccc'

type Msg = { id: string; from?: string; text?: string; self?: boolean; mentions?: string[]; automated?: boolean; handle?: string }
const send = (channelId: string, group: string, p: Msg) => ingest(h.d, channelId, { type: 'message', message: {
  thread: { kind: 'group', externalId: group, title: 'Nhóm' },
  from: { externalId: p.from ?? '901', name: 'Người gửi', ...(p.automated ? { automated: true } : {}), ...(p.handle ? { handle: p.handle } : {}) },
  externalId: p.id, text: p.text ?? 'chào', mentionsBot: !!p.self, at: h.now(), ...(p.mentions ? { mentions: p.mentions } : {}) } })
/** Hội thoại nhóm cho từng kênh rồi ghép phòng theo thứ tự (kênh đầu là bot chính). */
async function mkRoom(group: string, items: Array<[threadId: string, channelId: string, botId: string]>): Promise<string> {
  await h.db.insert(T).values(items.map(([id, channelId, botId]) => ({ id, orgId: 'o1', channelId, kind: 'group', externalId: group, title: 'Nhóm', botId, state: 'bot' })))
  let roomId = ''
  for (const [id] of items) roomId = (await h.db.transaction((tx) => joinRoom(tx, { threadId: id, audience: 'guest' })))!.roomId
  return roomId
}
const rows = (roomId: string, id: string) => h.db.select().from(M).where(and(eq(M.roomId, roomId), eq(M.externalMsgId, id)))
const roomRow = async (id: string) => (await h.db.select().from(R).where(eq(R.id, id)))[0]!
const contactOf = async (channelId: string, externalId: string) => (await h.db.select().from(K).where(and(eq(K.channelId, channelId), eq(K.externalId, externalId))))[0]

beforeAll(async () => {
  h = await startHarness()
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' })
  const ch = (id: string, kind: string, externalRef: string, cred: Record<string, unknown>, orgId = 'o1', spaceId = 's1') => ({ id, orgId, spaceId, ownerId: 'lan', kind, name: id,
    defaultBotId: orgId === 'o1' ? 'b2' : null, autoReplyStrangers: true, credential: sealChannelCredential(h.master, id, cred as never), externalRef })
  // Công ty khác (o2/s2): bot aris ở cùng nhóm Slack/Lark nhưng không cùng phòng.
  await h.db.insert(schema.organization).values({ id: 'o2', name: 'Công ty khác', slug: 'cong-ty-khac' })
  await h.db.insert(schema.space).values({ id: 's2', orgId: 'o2', name: 'Khác', ownerId: 'lan' })
  await h.db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o2', wrappedKey: newWrappedSpaceKey(h.master, 's2') })
  const slack = { kind: 'slack', botToken: 'xoxb-gia', appToken: 'xapp-gia' }
  const lark = (appId: string) => ({ kind: 'lark', appId, appSecret: 'S'.repeat(32), domain: 'lark' })
  await h.db.insert(schema.channel).values([
    ch('c2', 'telegram', '@mai_anphat_bot', { kind: 'telegram', token: '7000000002:AAE-gia-test-token-khong-dung-that-0002', webhookSecret: 's2' }),
    ch('sa', 'slack', 'T1:UA', slack), ch('sb', 'slack', 'T1:UB', slack), ch('sx', 'slack', 'T1:UX', slack, 'o2', 's2'),
    ch('la', 'lark', LA, lark(LA)), ch('lb', 'lark', LB, lark(LB)), ch('lx', 'lark', LX, lark(LX), 'o2', 's2'),
  ])
})
afterAll(async () => { await h.close() })

test('C1: cùng một tin tới hai tài khoản cùng lúc (20 lần): không lỗi, lưu đúng một lần, bot được nhắc nhận đích', async () => {
  const roomId = await mkRoom('-100500', [['cm', 'c2', 'b2'], ['ct', 'c1', 'b1']])
  for (let i = 0; i < 20; i++) {
    const id = `p${i}`
    const r = await Promise.allSettled([send('c2', '-100500', { id }), send('c1', '-100500', { id, self: true })])
    expect(r.filter((x) => x.status === 'rejected')).toEqual([])
    const got = await rows(roomId, id)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ targetChannelId: 'c1', mentionsBot: true })
  }
})

test('I1: đánh dấu tự động ở kênh khác của phòng → ghi lên liên hệ nơi tin tới; Trả lời từng tin và Gom', async () => {
  const roomId = await mkRoom('-100600', [['im', 'c2', 'b2'], ['it', 'c1', 'b1']])
  await h.db.insert(K).values([{ orgId: 'o1', channelId: 'c2', externalId: '888', displayName: 'Bot đơn hàng', automated: 'manual' },
    { orgId: 'o1', channelId: 'c2', externalId: '889', displayName: 'Bot kho', automated: 'manual' }])
  await h.db.update(R).set({ autoPolicy: 'always' }).where(eq(R.id, roomId))
  // Nền tảng không báo là bot, liên hệ c1 mới: vẫn là tự động (theo dòng ở c2) → bot chính, và liên hệ c1 mang cùng cờ.
  expect(await send('c1', '-100600', { id: 'a1', from: '888', text: 'Đơn #1' })).toBe('scheduled')
  expect((await rows(roomId, 'a1'))[0]).toMatchObject({ targetChannelId: 'c2', mentionsBot: false })
  expect((await contactOf('c1', '888'))!.automated).toBe('manual')
  await h.db.update(R).set({ autoPolicy: 'digest' }).where(eq(R.id, roomId))
  expect(await send('c1', '-100600', { id: 'a2', from: '889', text: 'Kho còn 3' })).toBe('digest')
  expect((await rows(roomId, 'a2'))[0]).toMatchObject({ targetChannelId: null })
  expect((await contactOf('c1', '889'))!.automated).toBe('manual')
})

test('M3: tin tự động nhắc tên bot không chọn bot được nhắc, không giành tin, cụm từ chuyển người không chuyển người', async () => {
  const roomId = await mkRoom('-100700', [['mm', 'c2', 'b2'], ['mt', 'c1', 'b1']])
  await h.db.update(R).set({ autoPolicy: 'always' }).where(eq(R.id, roomId))
  expect(await send('c2', '-100700', { id: 'm1', from: '777', automated: true, mentions: ['@shop_anphat_bot'], text: '@shop_anphat_bot làm đi' })).toBe('scheduled')
  expect((await rows(roomId, 'm1'))[0]).toMatchObject({ targetChannelId: 'c2', mentionsBot: false })
  // Tài khoản được nhắc tới sau báo "nhắc chính mình": tin tự động không giành được.
  expect(await send('c1', '-100700', { id: 'm1', from: '777', automated: true, self: true, mentions: ['@shop_anphat_bot'], text: '@shop_anphat_bot làm đi' })).toBe('duplicate')
  expect((await rows(roomId, 'm1'))[0]).toMatchObject({ targetChannelId: 'c2', mentionsBot: false })
  expect(await send('c2', '-100700', { id: 'm2', from: '777', automated: true, text: 'cho gặp nhân viên' })).toBe('scheduled')
  expect((await h.db.select().from(T).where(eq(T.roomId, roomId))).map((t) => t.state)).toEqual(['bot', 'bot'])
  await h.db.update(R).set({ autoPolicy: 'digest' }).where(eq(R.id, roomId))
  expect(await send('c2', '-100700', { id: 'm3', from: '777', automated: true, self: true, mentions: ['@shop_anphat_bot'] })).toBe('digest')
  expect((await rows(roomId, 'm3'))[0]).toMatchObject({ targetChannelId: null, mentionsBot: false })
})

test('I2 Slack: bot aris công ty khác trong cùng kênh, chính sách Trả lời từng tin: không lưu, không lượt, không đặt lại pass_count; bot cùng phòng: room_own', async () => {
  const roomId = await mkRoom('CZ', [['sa1', 'sa', 'b2'], ['sb1', 'sb', 'b2']])
  await h.db.update(R).set({ autoPolicy: 'always', passCount: 2 }).where(eq(R.id, roomId))
  expect(await send('sa', 'CZ', { id: '1.1', from: 'UX', automated: true, text: 'bot kia nói' })).toBe('ignored')
  expect(await send('sa', 'CZ', { id: '1.2', from: 'UB', automated: true, text: 'bot cùng phòng nói' })).toBe('room_own')
  expect(await h.db.select().from(M).where(eq(M.roomId, roomId))).toEqual([])
  expect((await roomRow(roomId)).passCount).toBe(2)
  expect((await h.db.select().from(T).where(eq(T.roomId, roomId))).every((t) => t.turnDueAt === null)).toBe(true)
  // Bot không phải của aris: vẫn là người gửi tự động bình thường.
  expect(await send('sa', 'CZ', { id: '1.3', from: 'U3RD', automated: true, text: 'Đơn mới' })).toBe('scheduled')
})

test('I2 Lark: nhận ra bot aris bằng App ID lấy từ tin (cùng phòng: room_own; công ty khác: bỏ), app ngoài aris vẫn là tự động', async () => {
  const roomId = await mkRoom('oc_room', [['la1', 'la', 'b2'], ['lb1', 'lb', 'b2']])
  await h.db.update(R).set({ autoPolicy: 'always', passCount: 1 }).where(eq(R.id, roomId))
  expect(await send('la', 'oc_room', { id: 'om_1', from: 'ou_b_as_seen_by_a', automated: true, handle: LB })).toBe('room_own')
  expect(await send('la', 'oc_room', { id: 'om_2', from: 'ou_x_as_seen_by_a', automated: true, handle: LX })).toBe('ignored')
  expect(await h.db.select().from(M).where(eq(M.roomId, roomId))).toEqual([])
  expect((await roomRow(roomId)).passCount).toBe(1)
  expect(await send('la', 'oc_room', { id: 'om_3', from: 'ou_other_app', automated: true, handle: 'cli_dddddddddddddddd' })).toBe('scheduled')
})

test('Lark adapter: tin app trong nhóm mang App ID tra từ tin; tra lỗi hay Lark không hỗ trợ → bỏ; tin người không tra', async () => {
  const m: Inbound = { thread: { kind: 'group', externalId: 'oc_1' }, from: { externalId: 'ou_1', name: 'x', automated: true }, externalId: 'om_9', text: 'a', mentionsBot: false, at: new Date() }
  const calls: string[] = []
  expect((await withSenderApp({ messageSenderApp: async (id) => { calls.push(id); return LB } }, m, 'om_9'))!.from.handle).toBe(LB)
  expect(calls).toEqual(['om_9'])
  expect(await withSenderApp({ messageSenderApp: async () => { throw new Error('mạng') } }, m, 'om_9')).toBeNull()
  expect(await withSenderApp({ messageSenderApp: async () => null }, m, 'om_9')).toBeNull()
  expect(await withSenderApp({}, m, 'om_9')).toBeNull()
  const human = { ...m, from: { externalId: 'ou_2', name: 'y' } }
  expect(await withSenderApp({ messageSenderApp: async () => { throw new Error('không được gọi') } }, human, 'om_9')).toBe(human)
})

test('review cuối M3 Lark: chỉ tra App ID khi nhóm có phòng; đệm theo open_id người gửi; GET quá hạn riêng → bỏ tin, không giữ hàng', async () => {
  const m: Inbound = { thread: { kind: 'group', externalId: 'oc_1' }, from: { externalId: 'ou_app', name: 'x', automated: true }, externalId: 'om_9', text: 'a', mentionsBot: false, at: new Date() }
  const calls: string[] = []
  const api = { messageSenderApp: async (id: string) => { calls.push(id); return LB } }
  // Nhóm không phòng: không gọi GET, bỏ tin app.
  expect(await withSenderApp(api, m, 'om_1', { inRoom: async () => false })).toBeNull()
  expect(calls).toEqual([])
  // Có phòng: gọi một lần, tin sau cùng người gửi lấy từ đệm.
  const cache: SenderAppCache = new Map()
  let now = 1_000_000
  expect((await withSenderApp(api, m, 'om_2', { inRoom: async () => true, cache, now: () => now }))!.from.handle).toBe(LB)
  expect((await withSenderApp(api, m, 'om_3', { inRoom: async () => true, cache, now: () => now }))!.from.handle).toBe(LB)
  expect(calls).toEqual(['om_2'])
  now += 3_600_001
  await withSenderApp(api, m, 'om_4', { inRoom: async () => true, cache, now: () => now })
  expect(calls).toEqual(['om_2', 'om_4'])
  // GET treo: hết hạn riêng (ở đây 50 ms) → null.
  const t0 = Date.now()
  expect(await withSenderApp({ messageSenderApp: () => new Promise(() => {}) }, { ...m, from: { ...m.from, externalId: 'ou_cham' } }, 'om_5', { timeoutMs: 50, cache })).toBeNull()
  expect(Date.now() - t0).toBeLessThan(1000)
})

test('review cuối M3 Lark: groupHasRoom theo kênh + mã chat, chỉ nhóm đã vào phòng', async () => {
  await mkRoom('oc_has', [['lh1', 'la', 'b2']])
  expect(await groupHasRoom(h.db, 'la', 'oc_has')).toBe(true)
  expect(await groupHasRoom(h.db, 'la', 'oc_khong')).toBe(false)
})
