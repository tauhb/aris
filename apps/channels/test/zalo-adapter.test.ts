import { randomBytes } from 'node:crypto'
import { expect, test } from 'vitest'
import { sealChannelCredential } from '@aris/db'
import { FakeZalo } from '@aris/testkit'
import type { InboundEvent } from '../src/adapters/types.ts'
import { ZaloPersonalAdapter } from '../src/adapters/zalo-personal.ts'
import { SendError } from '../src/adapters/types.ts'
import type { ZaloClient } from '../src/zalo/client.ts'
import { makeAdapters } from '../src/adapters/index.ts'

const NOW = Date.parse('2026-11-11T03:00:00Z')
const flush = () => new Promise((r) => setTimeout(r, 10))
async function open(o: { since?: number } = {}) {
  const fake = new FakeZalo(); fake.now = () => NOW
  const client: ZaloClient = fake   // kiểm khớp hình interface
  const conn = await client.login({ uid: fake.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
  const events: InboundEvent[] = [], closed: number[] = []
  const a = new ZaloPersonalAdapter({ channelId: 'z1', conn, selfUid: fake.account.uid, catchUpSince: o.since ?? NOW - 86_400_000, onClosed: (c) => closed.push(c), now: () => NOW })
  await a.start(async (e) => { events.push(e) })
  await flush()
  return { fake, a, events, closed }
}

test('tin riêng thành Inbound: luôn nhắc bot, tên khách, mã tin', async () => {
  const { fake, events } = await open()
  fake.dm({ fromUid: 'u1', name: 'Chị Hạnh', text: 'Cho chị hỏi giá', msgId: 'm1' })
  await flush()
  expect(events).toEqual([{ type: 'message', message: { thread: { kind: 'direct', externalId: 'u1' }, from: { externalId: 'u1', name: 'Chị Hạnh' }, externalId: 'm1', text: 'Cho chị hỏi giá', mentionsBot: true, at: new Date(NOW) } }])
})

test('nhóm: chỉ nhắc tên (mention theo uid) hoặc trả lời tin bot mới tính là nhắc; tên nhóm lấy từ Zalo', async () => {
  const { fake, events } = await open()
  fake.groupNames.set('g1', 'Đại lý miền Nam')
  fake.groupMsg({ groupId: 'g1', fromUid: 'u2', name: 'Anh Quân', text: 'mọi người ơi' })
  fake.groupMsg({ groupId: 'g1', fromUid: 'u2', name: 'Anh Quân', text: '@Shop nhóm hỏi giá', mention: true })
  fake.groupMsg({ groupId: 'g1', fromUid: 'u2', name: 'Anh Quân', text: 'còn hàng không', quoteBot: true })
  await flush()
  expect(events.map((e) => e.type === 'message' && [e.message.thread.title, e.message.mentionsBot])).toEqual([['Đại lý miền Nam', false], ['Đại lý miền Nam', true], ['Đại lý miền Nam', true]])
})

test('chủ gõ từ điện thoại thành own_message; tin aris vừa gửi quay lại và Cloud của tôi bị bỏ', async () => {
  const { fake, a, events } = await open()
  const r = await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'Dạ shop chào chị' })
  fake.selfMsg({ threadId: 'u1', text: 'Dạ shop chào chị', msgId: r.externalId })
  fake.selfMsg({ threadId: fake.account.uid, text: 'ghi chú riêng' })
  fake.selfMsg({ threadId: 'u1', text: 'Chị chờ em xíu nhé', msgId: 'own1' })
  await flush()
  expect(events).toEqual([{ type: 'own_message', thread: { kind: 'direct', externalId: 'u1' }, externalId: 'own1', text: 'Chị chờ em xíu nhé', at: new Date(NOW) }])
})

test('ảnh, tệp, nhãn dán thành chữ giữ chỗ', async () => {
  const { fake, events } = await open()
  const live = (m: Parameters<FakeZalo['raw']>[0]) => (fake as unknown as { lives: Map<string, { message(x: unknown): void }> }).lives.get(fake.account.uid)!.message(fake.raw(m))
  live({ threadId: 'u1', msgType: 'chat.photo', content: { href: 'https://x', description: 'mẫu này' } })
  live({ threadId: 'u1', msgType: 'share.file', content: { href: 'https://x', title: 'bao-gia.pdf' } })
  live({ threadId: 'u1', msgType: 'chat.sticker', content: { id: 1 } })
  await flush()
  expect(events.map((e) => e.type === 'message' && e.message.text)).toEqual(['[Ảnh] mẫu này', '[Tệp: bao-gia.pdf]', '[Nhãn dán]'])
})

test('lấy bù: bỏ tin cũ hơn mốc, bỏ tin đã có người trả lời sau đó, xếp theo giờ, đánh dấu catchUp', async () => {
  const fake0 = new FakeZalo()
  const h = 3_600_000
  fake0.old = [
    fake0.raw({ threadId: 'u1', fromName: 'Chị Hạnh', content: 'tin 30 giờ trước', ts: NOW - 30 * h }),
    fake0.raw({ threadId: 'u2', fromName: 'Anh Quân', content: 'hỏi 3 giờ trước', ts: NOW - 3 * h }),
    fake0.raw({ threadId: 'u2', isSelf: true, content: 'chủ đã trả lời', ts: NOW - 2.5 * h }),
    fake0.raw({ threadId: 'u3', fromName: 'Ngọc Ánh', content: 'hỏi 1 giờ trước', ts: NOW - 1 * h }),
    fake0.raw({ threadId: 'u3', fromName: 'Ngọc Ánh', content: 'hỏi 2 giờ trước', ts: NOW - 2 * h }),
  ]
  const conn = await fake0.login({ uid: fake0.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
  const events: InboundEvent[] = []
  await new ZaloPersonalAdapter({ channelId: 'z1', conn, selfUid: fake0.account.uid, catchUpSince: NOW - 24 * h, onClosed: () => {}, now: () => NOW }).start(async (e) => { events.push(e) })
  await flush()
  expect(events.map((e) => e.type === 'message' && [e.message.text, e.message.catchUp])).toEqual([['hỏi 2 giờ trước', true], ['hỏi 1 giờ trước', true]])
})

test('bị đá ra báo mã đóng; dừng chủ động thì không báo', async () => {
  const { fake, a, closed } = await open()
  fake.kick(3000)
  expect(closed).toEqual([3000])
  const b = await open()
  await b.a.stop()
  b.fake.kick(3003)
  expect(b.closed).toEqual([])
  void a
})

test('gửi: chữ dài hơn 1500 chia hai tin; tệp thiếu đuôi được thêm đuôi; lỗi mạng là lỗi tạm, không lộ chi tiết', async () => {
  const { fake, a } = await open()
  await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'a'.repeat(1600) })
  expect(fake.sent.map((s) => s.text?.length)).toEqual([1500, 100])
  await a.send({ kind: 'group', externalId: 'g1' }, { file: { name: 'bang-gia', mime: 'application/pdf', data: Buffer.from('x') } })
  expect(fake.sent.at(-1)).toMatchObject({ threadId: 'g1', group: true, fileName: 'bang-gia.pdf' })
  fake.failSend = 'network'
  const e = await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'x' }).catch((x) => x)
  expect(e).toBeInstanceOf(SendError); expect(e).toMatchObject({ kind: 'temporary', code: 'network' })
  expect(JSON.stringify(a)).not.toContain('zpw_sek')
})

test('được thêm vào nhóm / bị gỡ khỏi nhóm thành joined_group / left_group; rời nhóm gọi leaveGroup', async () => {
  const { fake, a, events } = await open()
  fake.addToGroup('g9', 'Khách sỉ')
  fake.removeFromGroup('g9')
  await flush()
  expect(events).toEqual([{ type: 'joined_group', thread: { kind: 'group', externalId: 'g9', title: 'Khách sỉ' } }, { type: 'left_group', thread: { kind: 'group', externalId: 'g9' } }])
  await a.leave({ kind: 'group', externalId: 'g9' })
  expect(fake.left).toEqual(['g9'])
})

test('forChannel Zalo: không giữ ở tiến trình này thì gửi báo lỗi tạm; xoá kênh gọi drop', async () => {
  const master = randomBytes(32), dropped: string[] = []
  const ad = makeAdapters({ master, telegramApiUrl: 'http://127.0.0.1:1', publicUrl: 'http://127.0.0.1:1', zalo: () => ({ adapter: () => null, drop: async (id) => { dropped.push(id) } }) })
  const ch = { id: 'z1', credential: sealChannelCredential(master, 'z1', { kind: 'zalo_personal', uid: '1', cookie: [], imei: 'i', userAgent: 'u' }) } as never
  await expect(ad.forChannel(ch).send({ kind: 'direct', externalId: 'u1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'network' })
  await ad.forChannel(ch).stop()
  expect(dropped).toEqual(['z1'])
})

test('nhiều tài khoản: hai bộ nối song song, tin tới A chỉ vào A, gửi đúng tài khoản, kick A không đóng B', async () => {
  const fake = new FakeZalo(); fake.now = () => NOW
  const B = fake.addAccount({ uid: '9000000002', name: 'An Phát CSKH', phone: null })
  const A = fake.account
  const make = async (uid: string, id: string) => {
    const conn = await fake.login({ uid, cookie: [], imei: `imei-${id}`, userAgent: 'u' })
    const events: InboundEvent[] = [], closed: number[] = []
    const a = new ZaloPersonalAdapter({ channelId: id, conn, selfUid: uid, catchUpSince: NOW, onClosed: (c) => closed.push(c), now: () => NOW })
    await a.start(async (e) => { events.push(e) })
    return { a, events, closed }
  }
  const za = await make(A.uid, 'za'), zb = await make(B.uid, 'zb')
  await flush()
  fake.dm({ fromUid: 'k1', name: 'Khách X', text: 'hỏi A', msgId: 'x1', to: A.uid })
  fake.dm({ fromUid: 'k1', name: 'Khách X', text: 'hỏi B', msgId: 'x2', to: B.uid })
  fake.groupMsg({ groupId: 'g1', fromUid: 'k2', name: 'Anh Quân', text: '@CSKH ơi', mention: true, to: B.uid })
  await flush()
  expect(za.events.map((e) => e.type === 'message' && e.message.text)).toEqual(['hỏi A'])
  expect(zb.events.map((e) => e.type === 'message' && [e.message.text, e.message.mentionsBot])).toEqual([['hỏi B', true], ['@CSKH ơi', true]])
  expect((await zb.a.verify()).externalRef).toBe(B.uid)
  expect(zb.a.credentials()).toMatchObject({ uid: B.uid, imei: 'imei-zb' })
  await za.a.send({ kind: 'direct', externalId: 'k1' }, { text: 'A trả lời' })
  await zb.a.send({ kind: 'direct', externalId: 'k1' }, { text: 'B trả lời' })
  expect(fake.sent.map((s) => [s.fromUid, s.text])).toEqual([[A.uid, 'A trả lời'], [B.uid, 'B trả lời']])
  fake.kick(3000, A.uid)
  expect(za.closed).toEqual([3000]); expect(zb.closed).toEqual([])
  expect(fake.connected(B.uid)).toBe(true)
  fake.dm({ fromUid: 'k1', name: 'Khách X', text: 'B còn nghe', msgId: 'x3', to: B.uid })
  await flush()
  expect(zb.events.at(-1)).toMatchObject({ type: 'message', message: { text: 'B còn nghe' } })
})

test('echo tệp/ảnh: tin của tài khoản tới trước khi sendFile trả về là echo; tới sau thì khớp chữ giữ chỗ một lần; chủ gõ lại đúng chữ đó vẫn là tin người trực', async () => {
  const fake = new FakeZalo(); fake.now = () => NOW
  const conn = await fake.login({ uid: fake.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
  const real = conn.sendFile.bind(conn)
  conn.sendFile = async (threadId, group, f, caption) => {
    fake.selfMsg({ threadId, text: caption ? `[Ảnh] ${caption}` : '[Ảnh]', msgId: 'echo-som' })   // Zalo đẩy echo trước khi trả mã tin
    await flush()
    return real(threadId, group, f, caption)
  }
  const events: InboundEvent[] = []
  const a = new ZaloPersonalAdapter({ channelId: 'z1', conn, selfUid: fake.account.uid, catchUpSince: NOW - 86_400_000, onClosed: () => {}, now: () => NOW })
  await a.start(async (e) => { events.push(e) }); await flush()
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { name: 'bang-gia.png', mime: 'image/png', data: Buffer.from('x') }, caption: 'Bảng giá' })
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { name: 'hop-dong.pdf', mime: 'application/pdf', data: Buffer.from('x') } })
  fake.selfMsg({ threadId: 'u1', text: '[Tệp: hop-dong.pdf]', msgId: 'echo-muon' })   // echo tới muộn, mã khác
  fake.selfMsg({ threadId: 'u1', text: '[Tệp: hop-dong.pdf]', msgId: 'chu-go' })      // chủ gửi lại đúng tệp đó từ điện thoại
  await flush()
  expect(events.map((e) => e.type === 'own_message' && e.externalId)).toEqual(['chu-go'])
})

test('onReady: chỉ báo khi websocket đã sẵn sàng (đăng nhập xong chưa đủ)', async () => {
  const fake = new FakeZalo(); fake.now = () => NOW
  const make = async () => {
    const conn = await fake.login({ uid: fake.account.uid, cookie: [], imei: 'i', userAgent: 'u' })
    const r = { n: 0 }
    await new ZaloPersonalAdapter({ channelId: 'z1', conn, selfUid: fake.account.uid, catchUpSince: NOW, onClosed: () => {}, onReady: () => { r.n++ }, now: () => NOW }).start(async () => {})
    await flush()
    return r.n
  }
  fake.holdReady = true
  expect(await make()).toBe(0)
  fake.holdReady = false
  expect(await make()).toBe(1)
})

test('review T4: khoá echo của một lần gửi tệp gom nhóm: echo khớp một dạng thì xoá cả nhóm; chủ gõ đúng chú thích sau đó vẫn là tin người trực', async () => {
  const { fake, a, events } = await open()
  await a.send({ kind: 'direct', externalId: 'u1' }, { file: { name: 'bang-gia.png', mime: 'image/png', data: Buffer.from('x') }, caption: 'Bảng giá' })
  fake.selfMsg({ threadId: 'u1', text: '[Ảnh] Bảng giá', msgId: 'echo-khac-ma' })
  fake.selfMsg({ threadId: 'u1', text: 'Bảng giá', msgId: 'chu-go-chu-thich' })
  fake.selfMsg({ threadId: 'u1', text: '[Tệp: bang-gia.png]', msgId: 'chu-go-ten-tep' })
  await flush()
  expect(events.map((e) => e.type === 'own_message' && e.externalId)).toEqual(['chu-go-chu-thich', 'chu-go-ten-tep'])
})

test('review cuối: khoá echo tin chữ chuẩn hoá khoảng trắng/xuống dòng: echo mã khác, đổi \\r\\n và dấu cách vẫn là echo', async () => {
  const { fake, a, events } = await open()
  await a.send({ kind: 'direct', externalId: 'u1' }, { text: 'Dạ shop chào chị\nGiá  4.500.000đ ' })
  fake.selfMsg({ threadId: 'u1', text: 'Dạ shop chào chị\r\nGiá 4.500.000đ', msgId: 'echo-ma-khac' })
  fake.selfMsg({ threadId: 'u1', text: 'Dạ shop chào chị Giá 4.500.000đ', msgId: 'chu-go-lai' })
  await flush()
  expect(events.map((e) => e.type === 'own_message' && e.externalId)).toEqual(['chu-go-lai'])
})
