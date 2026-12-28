import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openChannelCredential, schema } from '@aris/db'
import { FakeLark } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { larkDriver, larkSafeText, parseLarkMessage } from '../src/adapters/lark.ts'
import type { InboundEvent } from '../src/adapters/types.ts'
import { connectApp, reconnectApp } from '../src/internal.ts'
import { larkCard } from '../src/lark/card.ts'
import type { LarkClient, LarkRawMessage } from '../src/lark/client.ts'
import { larkForeignEvent, toRawAction, toRawMessage, toRawReaction } from '../src/lark/sdk.ts'
import { loadChannel } from '../src/store.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness, fake: FakeLark, larkId: string
const flush = () => new Promise((r) => setTimeout(r, 60))
const base = { kind: 'lark' as const, orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1' }
const pending = () => h.scheduled.filter((s) => !s.cancelled)

beforeAll(async () => {
  h = await startHarness()
  fake = new FakeLark()
  // FakeLark cùng hình LarkClient (kiểm bằng kiểu).
  const client: LarkClient = fake
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1', zalo: () => null, lark: () => client })
})
afterAll(async () => { await h.close() })

test('nối Lark: App ID sai định dạng, sai secret, app chưa phát hành/chưa bật Bot → câu tiếng Việt cụ thể; đúng → external_ref app_id, tên app', async () => {
  await expect(connectApp(h.d, { ...base, cred: { appId: 'abc', appSecret: 's'.repeat(32), domain: 'lark' } })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'App ID không đúng định dạng (cli_ và 16 ký tự, lấy ở Credentials & Basic Info)' })
  // SDK chỉ nhận 16 ký tự hex: chữ ngoài a-f cũng là sai định dạng.
  await expect(connectApp(h.d, { ...base, cred: { appId: 'cli_zzzzzzzzzzzzzzzz', appSecret: 's'.repeat(32), domain: 'lark' } })).rejects.toMatchObject({ code: 'APP_REJECTED' })
  await expect(connectApp(h.d, { ...base, cred: { appId: fake.appId, appSecret: 'sai'.repeat(8), domain: 'lark' } })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'App ID hoặc App Secret không đúng' })
  fake.apps.get(fake.appId)!.published = false
  await expect(connectApp(h.d, { ...base, cred: { appId: fake.appId, appSecret: fake.secret, domain: 'lark' } })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'App chưa bật tính năng Bot hoặc chưa phát hành phiên bản' })
  fake.apps.get(fake.appId)!.published = true
  fake.failNext(500)
  await expect(connectApp(h.d, { ...base, cred: { appId: fake.appId, appSecret: fake.secret, domain: 'lark' } })).rejects.toMatchObject({ code: 'UPSTREAM', message: 'Chưa gọi được Lark, thử lại sau' })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'lark'))).toHaveLength(0)
  const { channelId } = await connectApp(h.d, { ...base, cred: { appId: fake.appId, appSecret: fake.secret, domain: 'feishu' } })
  larkId = channelId
  const ch = await loadChannel(h.db, channelId)
  expect(ch).toMatchObject({ kind: 'lark', externalRef: fake.appId, name: 'Tín An Phát', status: 'connected' })
  expect(ch!.credential).not.toContain(fake.secret)
  expect(openChannelCredential(h.master, ch!)).toMatchObject({ domain: 'feishu' })
  await expect(connectApp(h.d, { ...base, cred: { appId: fake.appId, appSecret: fake.secret, domain: 'lark' } })).rejects.toMatchObject({ code: 'DUPLICATE' })
  await reconnectApp(h.d, { channelId, cred: {} })
  expect(openChannelCredential(h.master, (await loadChannel(h.db, channelId))!)).toMatchObject({ domain: 'feishu', appSecret: fake.secret })
})

test('kết nối dài: tin p2p vào ingest; nhóm chỉ nhắc khi mentions có open_id bot; bỏ sender_type khác user; ack trong 3 giây kể cả khi ghi chậm', async () => {
  const hub = h.liveHub(larkDriver(fake)); await hub.sync(); await flush()
  expect(hub.held()).toEqual([larkId])
  fake.users.set('ou_hanh', { name: 'Chị Hạnh', email: null })
  await fake.dm({ openId: 'ou_hanh', text: 'Shop ơi' })
  const dm = await h.thread(fake.lastP2pChat)
  expect(dm).toMatchObject({ kind: 'direct', channelId: larkId })
  expect((await h.texts(dm.id)).map((m) => m.text)).toEqual(['Shop ơi'])
  const [contact] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'ou_hanh'))
  expect(contact!.displayName).toBe('Chị Hạnh')
  await fake.groupMsg({ chatId: 'oc_g1', openId: 'ou_hanh', text: 'giá?', mentionBot: true })
  await fake.groupMsg({ chatId: 'oc_g1', openId: 'ou_hanh', text: 'chào cả nhà' })
  const g = await h.thread('oc_g1')
  const rows = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, g.id)).orderBy(schema.channelMessage.createdAt)
  expect(rows.map((r) => r.mentionsBot)).toEqual([true, false])
  expect((await h.texts(g.id)).map((m) => m.text)).toEqual(['giá?', 'chào cả nhà'])
  // Tin của bot khác: bỏ.
  const before = (await h.texts(dm.id)).length
  await fake.dm({ openId: 'ou_hanh', text: 'tin bot', senderType: 'app' })
  expect((await h.texts(dm.id)).length).toBe(before)
  expect(fake.acked.every((ms) => ms < 3000)).toBe(true)
  await hub.stop()
})

test('ack đúng hạn khi ghi treo; tin trùng (Lark giao lại) chỉ ghi một lần', async () => {
  const seen: InboundEvent[] = []
  const drv = larkDriver(fake, { ackMs: 50 })
  const hub = h.liveHub({ ...drv, open: (ch, cred, hs) => drv.open(ch, cred, { ...hs, sink: async (e) => { seen.push(e); await new Promise(() => {}) } }) })
  await hub.sync(); await flush()
  fake.acked.length = 0
  await fake.dm({ openId: 'ou_cham', text: 'ghi chậm' })
  expect(fake.acked[0]).toBeLessThan(1000)
  await hub.stop()
  // Chống trùng theo message_id.
  const evs: InboundEvent[] = []
  const hub2 = h.liveHub({ ...drv, open: (ch, cred, hs) => drv.open(ch, cred, { ...hs, sink: async (e) => { evs.push(e) } }) })
  const realConnect = fake.connect.bind(fake)
  let handlers: Parameters<LarkClient['connect']>[1] | null = null
  fake.connect = async (c, hs) => { handlers = hs; return realConnect(c, hs) }
  await hub2.sync(); await flush()
  fake.connect = realConnect
  const raw: LarkRawMessage = { messageId: 'om_dup', chatId: 'oc_p2p_x', chatType: 'p2p', senderOpenId: 'ou_x', senderType: 'user', messageType: 'text', content: '{"text":"a"}', mentions: [], createTime: Date.now() }
  await handlers!.message(raw); await handlers!.message(raw); await flush()
  expect(evs.filter((e) => e.type === 'message')).toHaveLength(1)
  await hub2.stop()
})

test('mất kết nối dài: hub nối lại 5s; App Secret bị đổi lúc mở → disconnected/auth, không hẹn nối lại', async () => {
  h.scheduled.length = 0
  const hub = h.liveHub(larkDriver(fake)); await hub.sync(); await flush()
  const n = fake.connects
  fake.drop(); await flush()
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await h.runNext(); await flush()
  expect(hub.held()).toEqual([larkId])
  expect(fake.connects).toBe(n + 1)
  await hub.stop()
  h.scheduled.length = 0
  fake.apps.get(fake.appId)!.secret = 'doi'.repeat(11)
  const hub2 = h.liveHub(larkDriver(fake)); await hub2.sync(); await flush()
  expect(await loadChannel(h.db, larkId)).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(pending()).toEqual([])
  await hub2.stop()
  fake.apps.get(fake.appId)!.secret = fake.secret
  await reconnectApp(h.d, { channelId: larkId, cred: {} })
  expect(await loadChannel(h.db, larkId)).toMatchObject({ status: 'connected', statusDetail: null })
})

test('gửi: cắt 3500 mỗi tin chữ; ảnh image.create rồi gửi image_key; tệp khác qua file; mã token hỏng → SendError auth; bot không ở nhóm → gone', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, larkId))!)
  await a.send({ kind: 'group', externalId: 'oc_g1' }, { text: 'x'.repeat(7200) })
  expect(fake.sent.slice(-3).map((s) => s.text!.length)).toEqual([3500, 3500, 200])
  await a.send({ kind: 'group', externalId: 'oc_g1' }, { file: { id: 'f1', name: 'ao.png', mime: 'image/png', data: Buffer.from('png') } })
  expect(fake.sent.at(-1)).toMatchObject({ kind: 'image' })
  await a.send({ kind: 'group', externalId: 'oc_g1' }, { file: { id: 'f2', name: 'bao-gia.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') }, caption: 'Báo giá' })
  expect(fake.sent.slice(-2).map((s) => s.kind)).toEqual(['file', 'text'])
  fake.failNext(99991663)
  await expect(a.send({ kind: 'group', externalId: 'oc_g1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'auth' })
  fake.failNext(230002)
  await expect(a.send({ kind: 'group', externalId: 'oc_g1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'gone', message: 'Bot chưa được mời vào nhóm này' })
  fake.failNext(99991400)
  await expect(a.send({ kind: 'group', externalId: 'oc_g1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate', retryAfterMs: 30_000 })
  // Chữ khách không nhắc được cả nhóm hay chèn thẻ link.
  await a.send({ kind: 'group', externalId: 'oc_g1' }, { text: 'xin <at user_id="all"></at> và <a href="http://x">y</a>' })
  expect(fake.sent.at(-1)!.text).not.toMatch(/<at|<a /)
  expect(larkSafeText('a < b')).toBe('a < b')
  await a.leave({ kind: 'group', externalId: 'oc_g1' })
  expect(fake.left.at(-1)).toMatchObject({ chatId: 'oc_g1' })
})

test('thẻ tương tác: nút có value; patch thẻ đã xử lý; bấm nút → InboundEvent action với open_message_id, toast về người bấm; email từ contact.v3', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, larkId))!)
  const { externalId } = await a.send({ kind: 'direct', externalId: 'oc_p1' }, { card: { title: 'Tín muốn gửi email', body: 'Báo giá', buttons: [{ value: 'm1|once', label: 'Cho phép một lần', style: 'primary' }] } })
  expect(JSON.stringify(fake.sent.at(-1)!.card)).toContain('"value":{"v":"m1|once"}')
  await a.update!({ kind: 'direct', externalId: 'oc_p1' }, externalId, { card: { title: 'Tín muốn gửi email', body: 'Báo giá', buttons: [], done: 'Đã cho phép một lần' } })
  expect(fake.patched.at(-1)).toMatchObject({ messageId: externalId })
  expect(JSON.stringify(fake.patched.at(-1)!.card)).not.toContain('"tag":"action"')
  // Thẻ đã xử lý không còn nút; nội dung là chữ thường (không markdown/link giả).
  const card = larkCard({ title: 't', body: '[bấm](http://gia) <at id=all></at>', buttons: [{ value: 'm|x', label: 'X' }], link: { label: 'Mở', url: 'javascript:alert(1)' } })
  expect(JSON.stringify(card)).toContain('"tag":"plain_text","content":"[bấm](http://gia)')
  expect(JSON.stringify(card)).not.toContain('javascript:')
  expect((larkCard({ title: 't', body: 'b', buttons: [{ value: 'm|x', label: 'X' }], done: 'xong' }).elements as Array<{ tag: string }>).some((e) => e.tag === 'action')).toBe(false)

  const events: InboundEvent[] = []
  const drv = larkDriver(fake)
  const hub = h.liveHub({ ...drv, open: (ch, cred, hs) => drv.open(ch, cred, { ...hs, sink: async (e) => { events.push(e); if (e.type === 'action') e.respond?.('Chỉ Lan bấm được nút này.') } }) })
  await hub.sync(); await flush()
  expect(await fake.click({ openId: 'ou_minh', messageId: externalId, chatId: 'oc_p1', value: 'm1|once' })).toEqual({ toast: 'Chỉ Lan bấm được nút này.' })
  // Bấm trùng và value sai định dạng: bỏ, không toast.
  expect(await fake.click({ openId: 'ou_minh', messageId: externalId, chatId: 'oc_p1', value: 'm1|once' })).toEqual({})
  expect(await fake.click({ openId: 'ou_minh', messageId: externalId, chatId: 'oc_p1', value: 'x; drop|once' })).toEqual({})
  expect(events.filter((e) => e.type === 'action')).toEqual([expect.objectContaining({ type: 'action', thread: { kind: 'group', externalId: 'oc_p1' }, from: { externalId: 'ou_minh', name: 'ou_minh' }, value: 'm1|once', messageExternalId: externalId })])
  await hub.stop()

  fake.users.set('ou_lan', { name: 'Lan', email: 'Lan@AnPhat.vn' })
  expect(await a.userEmail!('ou_lan')).toBe('lan@anphat.vn')
  expect(await a.userEmail!('ou_khong')).toBeNull()
  // Lỗi tạm của contact.v3.user (mạng, 5xx, giới hạn tốc độ) → LookupRetry (thử lại sau), lỗi khác → null.
  const { LarkAdapter } = await import('../src/adapters/lark.ts')
  const { LarkError } = await import('../src/lark/client.ts')
  for (const [kind, want] of [['network', 'retry'], ['upstream', 'retry'], ['rate', 'retry'], ['bad_request', null], ['gone', null]] as const) {
    const client = { api: () => ({ userEmail: async () => { throw new LarkError(1, kind) } }) } as unknown as LarkClient
    const la = new LarkAdapter({ client, creds: { appId: 'cli_x', appSecret: 'y', domain: 'lark' } } as never)
    if (want === 'retry') await expect(la.userEmail('ou_x')).rejects.toMatchObject({ name: 'LookupRetry', code: kind })
    else expect(await la.userEmail('ou_x')).toBeNull()
  }
})

test('parseLarkMessage: bỏ bot/chính bot; @bot bỏ khỏi chữ, @người khác thành @tên; post lấy chữ; ảnh/tệp/thoại thành nhãn; thread Lark nhận như tin thường', () => {
  const bot = 'ou_bot'
  const raw: LarkRawMessage = { messageId: 'om_1', chatId: 'oc_g', chatType: 'group', senderOpenId: 'ou_a', senderType: 'user', messageType: 'text',
    content: JSON.stringify({ text: '@_user_1 hỏi @_user_2 giá' }), mentions: [{ key: '@_user_1', openId: bot, name: 'Tín' }, { key: '@_user_2', openId: 'ou_b', name: 'Minh' }], createTime: Date.now() }
  expect(parseLarkMessage(raw, bot)).toMatchObject({ type: 'message', message: { text: 'hỏi @Minh giá', mentionsBot: true, thread: { kind: 'group' } } })
  expect(parseLarkMessage({ ...raw, senderType: 'app' }, bot)).toMatchObject({ message: { from: { externalId: 'ou_a', automated: true } } })
  expect(parseLarkMessage({ ...raw, senderType: 'app', chatType: 'p2p', mentions: [] }, bot)).toBeNull()
  expect(parseLarkMessage({ ...raw, senderOpenId: bot }, bot)).toBeNull()
  expect(parseLarkMessage({ ...raw, content: JSON.stringify({ text: '@_user_1' }), mentions: [raw.mentions[0]!] }, bot)).toBeNull()
  expect(parseLarkMessage({ ...raw, messageType: 'post', content: JSON.stringify({ title: 'Đơn', content: [[{ tag: 'text', text: 'áo ' }, { tag: 'at', user_id: bot }], [{ tag: 'text', text: 'size M' }]] }) }, bot))
    .toMatchObject({ message: { text: 'Đơn\náo\nsize M' } })
  expect(parseLarkMessage({ ...raw, messageType: 'image', content: '{"image_key":"k"}' }, bot)).toMatchObject({ message: { text: '[Ảnh]' } })
  expect(parseLarkMessage({ ...raw, messageType: 'file', content: '{}' }, bot)).toMatchObject({ message: { text: '[Tệp]' } })
  expect(parseLarkMessage({ ...raw, messageType: 'audio', content: '{}' }, bot)).toMatchObject({ message: { text: '[Tin nhắn thoại]' } })
  expect(parseLarkMessage({ ...raw, parentId: 'om_0' }, bot)).toMatchObject({ type: 'message' })
  expect(parseLarkMessage({ ...raw, chatType: 'p2p', mentions: [] }, bot)).toMatchObject({ message: { thread: { kind: 'direct' }, mentionsBot: true } })
  expect(parseLarkMessage({ ...raw, createTime: 5 }, bot, 1_800_000_000_000)!.type === 'message' && (parseLarkMessage({ ...raw, createTime: 5 }, bot, 1_800_000_000_000) as { message: { at: Date } }).message.at.getTime()).toBe(1_800_000_000_000)
})

test('toRawMessage/toRawAction: payload SDK (đã gộp header + event) → hình thô; thiếu trường → null', () => {
  const ev = { event_type: 'im.message.receive_v1', app_id: 'cli_x', sender: { sender_id: { open_id: 'ou_a' }, sender_type: 'user' },
    message: { message_id: 'om_1', chat_id: 'oc_1', chat_type: 'p2p', message_type: 'text', content: '{"text":"hi"}', create_time: '1700000000000', mentions: [{ key: '@_user_1', id: { open_id: 'ou_b' }, name: 'B' }] } }
  expect(toRawMessage(ev)).toMatchObject({ messageId: 'om_1', chatId: 'oc_1', chatType: 'p2p', senderOpenId: 'ou_a', createTime: 1700000000000, mentions: [{ key: '@_user_1', openId: 'ou_b', name: 'B' }] })
  expect(toRawMessage({ ...ev, message: { ...ev.message, chat_type: 'topic' } })).toBeNull()
  expect(toRawMessage({ sender: ev.sender })).toBeNull()
  const act = { operator: { open_id: 'ou_a' }, action: { value: { v: 'm1|once' }, tag: 'button' }, context: { open_message_id: 'om_9', open_chat_id: 'oc_1' } }
  expect(toRawAction(act)).toEqual({ operatorOpenId: 'ou_a', openMessageId: 'om_9', chatId: 'oc_1', value: 'm1|once' })
  expect(toRawAction({ ...act, action: { value: '{"v":"m2|deny"}' } })).toMatchObject({ value: 'm2|deny' })
  expect(toRawAction({ ...act, action: { value: 'khong-json' } })).toBeNull()
  expect(toRawAction({ ...act, operator: {} })).toBeNull()
})

test('bỏ sự kiện của app khác hoặc người gửi/người bấm thuộc tenant khác tenant của app', () => {
  const app = 'cli_a1b2c3d4e5f60718'
  expect(larkForeignEvent({ app_id: app, tenant_key: 't1', sender: { tenant_key: 't1' } }, app)).toBe(false)
  expect(larkForeignEvent({ app_id: 'cli_khac', tenant_key: 't1' }, app)).toBe(true)
  expect(larkForeignEvent({ app_id: app, tenant_key: 't1', sender: { tenant_key: 't2' } }, app)).toBe(true)
  expect(larkForeignEvent({ app_id: app, tenant_key: 't1', operator: { tenant_key: 't2' } }, app)).toBe(true)
  expect(larkForeignEvent({}, app)).toBe(false)
})

test('review T5: larkSafeText khử link [nhãn](url) và thẻ b/i/u/s; post at theo khoá nhắc; khoá nhắc dài thay trước', () => {
  const safe = larkSafeText('[bấm](https://x.vn) <b>đậm</b> <i>n</i> <u>g</u> <s>x</s> <at user_id="all"></at>')
  expect(safe).not.toMatch(/\]\(/)
  expect(safe).not.toMatch(/<(?:b|i|u|s|at)\b/)
  expect(safe.replace(/​/g, '')).toBe('[bấm](https://x.vn) <b>đậm</b> <i>n</i> <u>g</u> <s>x</s> <at user_id="all"></at>')
  const bot = 'ou_bot'
  const mentions = [{ key: '@_user_1', openId: bot, name: 'Tín' }, ...Array.from({ length: 8 }, (_, i) => ({ key: `@_user_${i + 2}`, openId: `ou_${i + 2}`, name: `N${i + 2}` })), { key: '@_user_10', openId: 'ou_10', name: 'Mười' }]
  const raw = { messageId: 'om_1', chatId: 'oc_1', chatType: 'group' as const, senderOpenId: 'ou_k', senderType: 'user', messageType: 'text', content: JSON.stringify({ text: '@_user_1 hỏi @_user_10' }), mentions, createTime: 0 }
  expect(parseLarkMessage(raw, bot)).toMatchObject({ message: { text: 'hỏi @Mười', mentionsBot: true } })
  const post = { ...raw, messageType: 'post', content: JSON.stringify({ content: [[{ tag: 'at', user_id: '@_user_1' }, { tag: 'text', text: ' gửi ' }, { tag: 'at', user_id: '@_user_10', user_name: 'x' }]] }) }
  expect((parseLarkMessage(post, bot) as { message: { text: string } }).message.text).toBe("gửi @Mười")
})

test('6E3: Lark tin nhóm có danh sách nhắc (open_id theo app) theo thứ tự', () => {
  const raw: LarkRawMessage = { messageId: 'om_2', chatId: 'oc_g', chatType: 'group', senderOpenId: 'ou_a', senderType: 'user', messageType: 'text',
    content: JSON.stringify({ text: '@_user_1 @_user_2 hỏi' }), mentions: [{ key: '@_user_1', openId: 'ou_x', name: 'Tín' }, { key: '@_user_2', openId: 'ou_bot', name: 'Mai' }], createTime: Date.now() }
  expect(parseLarkMessage(raw, 'ou_bot')).toMatchObject({ message: { mentions: ['ou_x', 'ou_bot'], mentionsBot: true } })
})

test('Lark reaction.created_v1/deleted_v1 ra InboundEvent (không có thread); operator app và chính bot bị bỏ; toRawReaction', async () => {
  const events: InboundEvent[] = []
  const drv = larkDriver(fake)
  const hub = h.liveHub({ ...drv, open: (ch, cred, hs) => drv.open(ch, cred, { ...hs, sink: async (e) => { events.push(e) } }) })
  await hub.sync(); await flush()
  fake.users.set('ou_hanh', { name: 'Chị Hạnh', email: null })
  events.length = 0
  for (const added of [true, false, true]) await fake.react({ openId: 'ou_hanh', messageId: 'om_78', emojiType: 'Fire', added })
  await fake.react({ openId: 'ou_hanh', messageId: 'om_79', emojiType: 'Fire', eventId: 'ev_dup' })
  await fake.react({ openId: 'ou_hanh', messageId: 'om_79', emojiType: 'Fire', eventId: 'ev_dup' })
  await flush()
  expect(events.filter((e) => e.type === 'reaction' && e.externalMessageId === 'om_78').map((e) => e.type === 'reaction' && e.added)).toEqual([true, false, true])
  expect(events.filter((e) => e.type === 'reaction' && e.externalMessageId === 'om_79')).toHaveLength(1)
  events.length = 0
  await fake.react({ openId: 'ou_hanh', messageId: 'om_77', emojiType: 'THUMBSUP' })
  await fake.react({ openId: 'ou_hanh', messageId: 'om_77', emojiType: 'THUMBSUP', added: false })
  await fake.react({ openId: 'ou_app', messageId: 'om_77', emojiType: 'HEART', operatorType: 'app' })
  await fake.react({ openId: 'ou_bot_tin', messageId: 'om_77', emojiType: 'HEART' })
  await flush()
  const rs = events.filter((e) => e.type === 'reaction')
  expect(rs).toEqual([
    expect.objectContaining({ type: 'reaction', platform: 'lark', externalMessageId: 'om_77', emoji: 'THUMBSUP', added: true, from: { externalId: 'ou_hanh', name: 'Chị Hạnh' } }),
    expect.objectContaining({ emoji: 'THUMBSUP', added: false }),
  ])
  expect('thread' in rs[0]!).toBe(false)
  await hub.stop()
  expect(toRawReaction({ message_id: 'om_1', reaction_type: { emoji_type: 'Fire' }, operator_type: 'user', user_id: { open_id: 'ou_a' }, app_id: fake.appId }))
    .toEqual({ messageId: 'om_1', emojiType: 'Fire', operatorOpenId: 'ou_a', operatorType: 'user' })
  expect(toRawReaction({ message_id: 'om_1', operator_type: 'user' })).toBeNull()
  expect(toRawReaction({ message_id: 'om_1', reaction_type: { emoji_type: 'FIRE' }, user_id: { open_id: 'ou_a' } })).toBeNull()
  expect(larkForeignEvent({ app_id: 'cli_khac', message_id: 'om_1' }, fake.appId)).toBe(true)
})
