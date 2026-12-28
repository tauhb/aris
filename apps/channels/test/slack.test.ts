import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { openChannelCredential, schema } from '@aris/db'
import type { InboundEvent } from '../src/adapters/types.ts'
import { startFakeSlack, type FakeSlack } from '@aris/testkit'
import { makeAdapters } from '../src/adapters/index.ts'
import { parseSlackAction, parseSlackEvent, slackDriver, slackUploadOrigin } from '../src/adapters/slack.ts'
import { connectApp, reconnectApp } from '../src/internal.ts'
import { slackSendError, SlackError } from '../src/slack/api.ts'
import { SLACK_STALE_MS } from '../src/slack/socket.ts'
import { cardBlocks, mdFit } from '../src/slack/blocks.ts'
import { loadChannel } from '../src/store.ts'
import { mentionText } from '../src/rooms/keys.ts'
import { startHarness, type Harness } from './harness.ts'

let h: Harness, sl: FakeSlack, slackId: string
const flush = () => new Promise((r) => setTimeout(r, 80))
const conn = (cred: Record<string, string>) => connectApp(h.d, { kind: 'slack', orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', cred })
const pending = () => h.scheduled.filter((s) => !s.cancelled)

beforeAll(async () => {
  h = await startHarness()
  sl = await startFakeSlack()
  h.d.adapters = makeAdapters({ master: h.master, telegramApiUrl: h.tg.url, publicUrl: 'http://127.0.0.1:1', slackApiUrl: sl.url, zalo: () => null })
  slackId = (await conn({ botToken: sl.botToken, appToken: sl.appToken })).channelId
})
afterAll(async () => { await h.close(); await sl.close() })

test('nối Slack: auth.test + apps.connections.open; external_ref team:bot; tên kênh = tên workspace; token sai → câu tiếng Việt, không lộ token', async () => {
  const ch = await loadChannel(h.db, slackId)
  expect(ch).toMatchObject({ kind: 'slack', externalRef: `${sl.teamId}:${sl.botUserId}`, name: 'An Phát Team', status: 'connected', audience: 'guest' })
  expect(ch!.credential).not.toContain(sl.botToken)
  expect(openChannelCredential(h.master, ch!)).toEqual({ kind: 'slack', botToken: sl.botToken, appToken: sl.appToken })
  await expect(conn({ botToken: sl.botToken, appToken: sl.appToken })).rejects.toMatchObject({ code: 'DUPLICATE' })
  await expect(conn({ botToken: 'xoxb-sai', appToken: sl.appToken })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'Bot token không hợp lệ (cần token bắt đầu bằng xoxb-)' })
  await expect(conn({ botToken: sl.botToken, appToken: 'xapp-sai' })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'App token phải là token cấp app (xapp-) có quyền connections:write' })
  // Dán nhầm bot token vào ô app token.
  await expect(conn({ botToken: sl.botToken, appToken: `xapp-${sl.botToken}` })).rejects.toMatchObject({ code: 'APP_REJECTED' })
  await expect(conn({ botToken: 'abc', appToken: sl.appToken })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'Bot token phải bắt đầu bằng xoxb- (OAuth & Permissions → Bot User OAuth Token)' })
  await expect(conn({ botToken: sl.botToken, appToken: sl.botToken })).rejects.toMatchObject({ code: 'APP_REJECTED', message: 'App token phải bắt đầu bằng xapp- (Basic Information → App-Level Tokens)' })
  sl.failNext({ error: 'ratelimited', retryAfter: 1 })
  const e = await conn({ botToken: sl.botToken, appToken: sl.appToken }).catch((x: Error) => x)
  expect(e).toMatchObject({ code: 'UPSTREAM', message: 'Chưa gọi được Slack, thử lại sau' })
  expect(await h.db.select().from(schema.channel).where(eq(schema.channel.kind, 'slack'))).toHaveLength(1)
  // Nối lại bằng token đã lưu: cùng app → được.
  await reconnectApp(h.d, { channelId: slackId, cred: {} })
})

test('Socket Mode: ack mọi envelope ngay; tin riêng vào ingest; app_mention và message trùng ts chỉ một lần; bỏ tin có bot_id', async () => {
  const hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport })); await hub.sync(); await flush()
  expect(hub.held()).toEqual([slackId])
  sl.users.set('U-hanh', { name: 'Chị Hạnh' })
  sl.dm({ user: 'U-hanh', text: 'Shop ơi &amp; <@U0KHAC>' }); await flush()
  expect(sl.acks).toHaveLength(1)
  const dm = await h.thread(sl.lastDmChannel)
  expect(dm).toMatchObject({ kind: 'direct', channelId: slackId })
  expect((await h.texts(dm.id)).map((m) => m.text)).toEqual(['Shop ơi & @U0KHAC'])
  const [contact] = await h.db.select().from(schema.channelContact).where(eq(schema.channelContact.externalId, 'U-hanh'))
  expect(contact!.displayName).toBe('Chị Hạnh')
  sl.channelMsg({ channel: 'C1', user: 'U-hanh', text: 'giá áo?', mention: true }); await flush()
  expect(sl.acks).toHaveLength(3)
  const msgs = await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, (await h.thread('C1')).id))
  expect(msgs).toHaveLength(1)
  expect(msgs[0]!.mentionsBot).toBe(true)
  expect((await h.texts((await h.thread('C1')).id)).map((m) => m.text)).toEqual(['giá áo?'])
  sl.channelMsg({ channel: 'C1', user: 'U-hanh', text: 'ngữ cảnh' }); await flush()
  expect((await h.db.select().from(schema.channelMessage).where(eq(schema.channelMessage.threadId, (await h.thread('C1')).id))).map((m) => m.mentionsBot).sort()).toEqual([false, true])
  // 6E3: tin nhóm mang tên kênh (conversations.info); thiếu quyền/không tra được thì #<mã kênh>.
  sl.chans.set('C7', 'kinh-doanh')
  sl.channelMsg({ channel: 'C7', user: 'U-hanh', text: 'chào' }); await flush()
  sl.channelMsg({ channel: 'C8', user: 'U-hanh', text: 'chào' }); await flush()
  expect((await h.thread('C7')).title).toBe('#kinh-doanh')
  expect((await h.thread('C8')).title).toBe('#C8')
  await hub.stop()
})

test('parseSlackEvent: bỏ tin bot, tin của chính bot, tin sửa, tin trong thread Slack', () => {
  const bot = 'U0ARISBOT'
  const base = { type: 'message', channel: 'D1', channel_type: 'im', user: 'U1', text: 'a', ts: '1.1' }
  expect(parseSlackEvent({ event: base }, bot)).toMatchObject({ type: 'message', message: { thread: { kind: 'direct' }, mentionsBot: true, externalId: '1.1' } })
  expect(parseSlackEvent({ event: { ...base, bot_id: 'B1' } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, user: bot } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, subtype: 'message_changed' } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, thread_ts: '0.5' } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, channel: 'C1', channel_type: 'channel', text: `<@${bot}> hi` } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, type: 'reaction_added' } }, bot)).toBeNull()
})

test('disconnect (xoay socket): mở socket mới ngay, không qua lịch nối lại; mất socket: hub nối lại 5s', async () => {
  h.scheduled.length = 0
  const hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport })); await hub.sync(); await flush()
  const before = sl.opens
  sl.rotate(); await flush()
  expect(sl.opens).toBe(before + 1)
  expect(pending()).toEqual([])
  // Socket mới nhận tin bình thường.
  const acks = sl.acks.length
  sl.dm({ user: 'U-hanh', text: 'sau khi xoay' }); await flush()
  expect(sl.acks.length).toBe(acks + 1)
  sl.drop(); await flush()
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await h.runNext(); await flush()
  expect(hub.held()).toEqual([slackId])
  expect(sl.opens).toBe(before + 2)
  await hub.stop()
})

test('token bị thu hồi lúc mở: kênh disconnected/auth, không hẹn nối lại', async () => {
  h.scheduled.length = 0
  sl.failNext({ error: 'token_revoked' })
  const hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport })); await hub.sync(); await flush()
  expect(await loadChannel(h.db, slackId)).toMatchObject({ status: 'disconnected', statusDetail: 'auth' })
  expect(pending()).toEqual([])
  await hub.stop()
  await reconnectApp(h.d, { channelId: slackId, cred: {} })
  expect(await loadChannel(h.db, slackId)).toMatchObject({ status: 'connected', statusDetail: null })
})

test('gửi: cắt 2900; 429 → rate + Retry-After; token_revoked → auth; not_in_channel → gone "Bot chưa được mời vào kênh này"; tệp qua upload ngoài', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  await a.send({ kind: 'group', externalId: 'C1' }, { text: 'x'.repeat(6000) })
  expect(sl.posted.slice(-3).map((p) => p.text!.length)).toEqual([2900, 2900, 200])
  sl.failNext({ error: 'ratelimited', retryAfter: 3 })
  await expect(a.send({ kind: 'group', externalId: 'C1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'temporary', code: 'rate', retryAfterMs: 3000 })
  sl.failNext({ error: 'token_revoked' })
  await expect(a.send({ kind: 'group', externalId: 'C1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'auth' })
  sl.failNext({ error: 'not_in_channel' })
  await expect(a.send({ kind: 'group', externalId: 'C1' }, { text: 'x' })).rejects.toMatchObject({ kind: 'permanent', code: 'gone', message: 'Bot chưa được mời vào kênh này' })
  await a.send({ kind: 'group', externalId: 'C1' }, { text: 'hết lỗi' })
  const r = await a.send({ kind: 'direct', externalId: 'D1' }, { file: { id: 'f1', name: 'bao-gia.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') }, caption: 'Báo giá' })
  expect(sl.uploads.get(r.externalId)!.toString()).toBe('%PDF')
  expect(sl.posted.at(-1)).toMatchObject({ method: 'files.completeUploadExternal', channel: 'D1', text: 'Báo giá' })
})

test('thẻ: Block Kit có tiêu đề, nội dung, nút value đúng; update thẻ đã xử lý bỏ nút; bấm nút → InboundEvent action', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  const { externalId } = await a.send({ kind: 'direct', externalId: 'D1' }, { card: { title: 'Tín muốn gửi email', body: 'Gửi báo giá cho chị <Hạnh>', buttons: [{ value: 'm1|once', label: 'Cho phép một lần', style: 'primary' }, { value: 'm1|deny', label: 'Từ chối', style: 'danger' }] } })
  const blocks = sl.posted.at(-1)!.blocks as Array<{ type: string; text?: { text: string }; elements?: Array<{ value: string; style?: string }> }>
  expect(blocks[0]!.text!.text).toBe('*Tín muốn gửi email*\nGửi báo giá cho chị &lt;Hạnh&gt;')
  expect(blocks.find((b) => b.type === 'actions')!.elements!.map((e) => [e.value, e.style])).toEqual([['m1|once', 'primary'], ['m1|deny', 'danger']])
  await a.update!({ kind: 'direct', externalId: 'D1' }, externalId, { card: { title: 'Tín muốn gửi email', body: 'Gửi báo giá cho chị Hạnh', buttons: [], done: 'Đã cho phép một lần' } })
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.update', ts: externalId })
  expect((sl.posted.at(-1)!.blocks as Array<{ type: string }>).map((b) => b.type)).toEqual(['section', 'context'])
  expect(cardBlocks({ title: 't', body: 'b', buttons: [{ value: 'm|x', label: 'X' }], done: 'xong' }).some((b) => (b as { type: string }).type === 'actions')).toBe(false)
  expect(parseSlackAction({ type: 'block_actions', user: { id: 'U-lan', name: 'lan' }, channel: { id: 'D1' }, container: { message_ts: externalId }, actions: [{ action_id: 'aris_btn', value: 'm1|once' }] }))
    .toMatchObject({ type: 'action', thread: { kind: 'direct', externalId: 'D1' }, from: { externalId: 'U-lan' }, value: 'm1|once', messageExternalId: externalId })
  expect(parseSlackAction({ type: 'block_actions', user: { id: 'U-lan' }, channel: { id: 'D1' }, container: { message_ts: externalId }, actions: [{ action_id: 'aris_btn', value: 'x; drop|once' }] })).toBeNull()
  expect(parseSlackAction({ type: 'block_actions', user: { id: 'U-lan' }, channel: { id: 'D1' }, container: { message_ts: externalId }, actions: [{ action_id: 'khac', value: 'm1|once' }] })).toBeNull()
  expect(parseSlackAction({ type: 'view_submission' })).toBeNull()
})

test('bấm nút qua socket: ack, chống trùng, respond gửi ephemeral đúng người bấm; answerAction cũng vậy', async () => {
  const events: Array<{ type: string; respond?: (t: string) => void }> = []
  const hub = h.liveHub({ ...slackDriver({ apiUrl: sl.url, transport: sl.transport }), open: (ch, cred, hs) => slackDriver({ apiUrl: sl.url, transport: sl.transport }).open(ch, cred, { ...hs, sink: async (e) => { events.push(e) } }) })
  await hub.sync(); await flush()
  sl.click({ user: 'U-minh', channel: 'C1', messageTs: '9.9', value: 'm1|once' })
  sl.click({ user: 'U-minh', channel: 'C1', messageTs: '9.9', value: 'm1|once' }); await flush()
  expect(events.filter((e) => e.type === 'action')).toHaveLength(1)
  events[0]!.respond!('Chỉ Lan bấm được nút này.'); await flush()
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postEphemeral', channel: 'C1', user: 'U-minh', text: 'Chỉ Lan bấm được nút này.' })
  const a = hub.adapter(slackId)!
  await a.answerAction!({ thread: { kind: 'group', externalId: 'C2' }, from: { externalId: 'U-x' } }, 'ok')
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postEphemeral', channel: 'C2', user: 'U-x' })
  await hub.stop()
})

test('email người nhắn: users.info → profile.email đã xác minh; chưa xác minh, không có quyền/email → null', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  sl.users.set('U-lan', { name: 'Lan', email: 'Lan@AnPhat.vn' })
  sl.users.set('U-chua', { name: 'Chưa', email: 'chua@anphat.vn', emailConfirmed: false })
  sl.users.set('U-noemail', { name: 'Không' })
  expect(await a.userEmail!('U-lan')).toBe('lan@anphat.vn')
  expect(await a.userEmail!('U-chua')).toBeNull()
  expect(await a.userEmail!('U-noemail')).toBeNull()
  expect(await a.userEmail!('U-khong')).toBeNull()
  sl.failNext({ error: 'missing_scope' })
  expect(await a.userEmail!('U-lan')).toBeNull()
})

test('review T4: chữ gửi Slack thoát &,<,> (text, tiêu đề dự phòng, chú thích tệp, ephemeral); khách không chèn được <!channel> hay link giả', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  await a.send({ kind: 'group', externalId: 'C1' }, { text: 'xin <!channel> xem <http://gia.vn|ngân hàng> & giá' })
  expect(sl.posted.at(-1)!.text).toBe('xin &lt;!channel&gt; xem &lt;http://gia.vn|ngân hàng&gt; &amp; giá')
  await a.send({ kind: 'group', externalId: 'C1' }, { card: { title: '<!here> tiêu đề', body: 'b', buttons: [] } })
  expect(sl.posted.at(-1)!.text).toBe('&lt;!here&gt; tiêu đề')
  await a.send({ kind: 'direct', externalId: 'D1' }, { file: { id: 'f1', name: 'a.pdf', mime: 'application/pdf', data: Buffer.from('%PDF') }, caption: '<@U0KHAC> xem' })
  expect(sl.posted.at(-1)!.text).toBe('&lt;@U0KHAC&gt; xem')
  await a.answerAction!({ thread: { kind: 'group', externalId: 'C1' }, from: { externalId: 'U-x' } }, '<!everyone>')
  expect(sl.posted.at(-1)).toMatchObject({ method: 'chat.postEphemeral', text: '&lt;!everyone&gt;' })
  // Cắt theo code point, không tách thực thể; nút link chỉ http(s).
  expect(mdFit('😀😀', 3)).toBe('😀')
  expect(mdFit('a&b', 4)).toBe('a')
  expect(JSON.stringify(cardBlocks({ title: 't', body: 'b', buttons: [], link: { label: 'Mở', url: 'javascript:alert(1)' } }))).not.toContain('aris_link')
  expect(JSON.stringify(cardBlocks({ title: 't', body: 'b', buttons: [], link: { label: 'Mở', url: 'https://aris.vn/x' } }))).toContain('aris_link')
})

test('review T4: userEmail chỉ thành viên thật cùng workspace (không khách mời, bot, đã xoá, người ngoài); lỗi gửi có câu riêng; upload_url đúng gốc', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  sl.users.set('U-ok', { name: 'Lan', email: 'lan@anphat.vn' })
  sl.users.set('U-team', { name: 'Ngoài', email: 'x@khac.vn', teamId: 'T0KHAC' })
  sl.users.set('U-del', { name: 'Xoá', email: 'x@anphat.vn', deleted: true })
  sl.users.set('U-bot', { name: 'Bot', email: 'b@anphat.vn', isBot: true })
  sl.users.set('U-guest', { name: 'Khách', email: 'g@anphat.vn', restricted: true })
  sl.users.set('U-la', { name: 'Lạ', email: 'l@anphat.vn', stranger: true })
  expect(await a.userEmail!('U-ok')).toBe('lan@anphat.vn')
  for (const u of ['U-team', 'U-del', 'U-bot', 'U-guest', 'U-la']) expect(await a.userEmail!(u)).toBeNull()
  expect(slackSendError(new SlackError('channel_not_found')).message).toBe('Không tìm thấy kênh Slack này (đã xoá hoặc bot không thấy)')
  expect(slackSendError(new SlackError('is_archived')).message).toBe('Kênh Slack này đã được lưu trữ')
  expect(slackUploadOrigin('https://slack.com/api')).toBe('https://files.slack.com/')
  expect(slackUploadOrigin(sl.url)).toBe(`${new URL(sl.url).origin}/`)
})

test('review T4: bỏ sự kiện/lượt bấm của workspace khác (Slack Connect)', async () => {
  const events: Array<{ type: string }> = []
  const drv = slackDriver({ apiUrl: sl.url, transport: sl.transport })
  const hub = h.liveHub({ ...drv, open: (ch, cred, hs) => drv.open(ch, cred, { ...hs, sink: async (e) => { events.push(e) } }) })
  await hub.sync(); await flush()
  sl.dm({ user: 'U-ngoai', text: 'chào', team: 'T0KHAC' })
  sl.channelMsg({ channel: 'C1', user: 'U-ngoai', text: 'giá', mention: true, team: 'T0KHAC' })
  sl.click({ user: 'U-ngoai', channel: 'C1', messageTs: '1.1', value: 'm1|once', team: 'T0KHAC' }); await flush()
  expect(events).toEqual([])
  sl.click({ user: 'U-lan', channel: 'C1', messageTs: '1.1', value: 'm1|once' }); await flush()
  expect(events.map((e) => e.type)).toEqual(['action'])
  await hub.stop()
})

test('review T4: không có hello trong hạn / im quá lâu / link_disabled / xoay quá dày → báo hub nối lại; xoay giữ socket cũ tới khi socket mới chào', async () => {
  const drv = (o: { helloMs?: number; staleMs?: number } = {}) => slackDriver({ apiUrl: sl.url, transport: sl.transport, ...o })
  // Không có hello.
  h.scheduled.length = 0
  sl.holdHello = true
  let hub = h.liveHub(drv({ helloMs: 40 })); await hub.sync(); await flush()
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await hub.stop(); sl.holdHello = false
  // Im quá lâu (stale). Mặc định 30 phút: workspace yên lặng không làm mở lại socket dày.
  expect(SLACK_STALE_MS).toBe(30 * 60_000)
  h.scheduled.length = 0
  hub = h.liveHub(drv({ staleMs: 120 })); await hub.sync(); await flush()
  expect(pending()).toEqual([])
  await new Promise((r) => setTimeout(r, 200))
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await hub.stop()
  // link_disabled.
  h.scheduled.length = 0
  hub = h.liveHub(drv()); await hub.sync(); await flush()
  sl.rotate('link_disabled'); await flush()
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await hub.stop()
  // Xoay: socket mới chưa chào thì socket cũ vẫn giữ, tin vẫn được ack; 4 lần xoay trong một phút → báo hub.
  h.scheduled.length = 0
  hub = h.liveHub(drv()); await hub.sync(); await flush()
  const opens = sl.opens
  sl.holdHello = true
  sl.rotate(); await flush()
  expect(sl.opens).toBe(opens + 1)
  const acks = sl.acks.length
  sl.dm({ user: 'U-hanh', text: 'trong lúc xoay' }); await flush()
  expect(sl.acks.length).toBe(acks + 1)
  expect(pending()).toEqual([])
  sl.holdHello = false
  await hub.stop()
  h.scheduled.length = 0
  hub = h.liveHub(drv()); await hub.sync(); await flush()
  for (let i = 0; i < 3; i++) { sl.rotate(); await flush() }
  expect(pending()).toEqual([])
  sl.rotate(); await flush()
  expect(pending().map((s) => s.ms)).toEqual([5_000])
  await hub.stop()
})

test('review T4: nối lại khi hub đang giữ kênh → nhả phiên cũ, mở bằng token đã lưu ngay', async () => {
  const hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport })); await hub.sync(); await flush()
  h.d.refreshLive = async (_k, id) => { await hub.refresh(id) }
  const opens = sl.opens
  await reconnectApp(h.d, { channelId: slackId, cred: {} }); await flush(); await flush()
  expect(sl.opens).toBeGreaterThanOrEqual(opens + 2) // verify (apps.connections.open) + mở lại phiên
  expect(hub.held()).toEqual([slackId])
  delete h.d.refreshLive
  await hub.stop()
})

test('6E3: tin bot khác trong kênh là người gửi tự động (kể cả bot_message cũ); danh sách nhắc theo thứ tự; tin bot nhắn riêng vẫn bỏ', () => {
  const bot = 'U0ARISBOT'
  const ch = { type: 'message', channel: 'C1', channel_type: 'channel', text: 'Đơn #12 đã giao', ts: '2.1' }
  expect(parseSlackEvent({ event: { ...ch, user: 'U0OTHERBOT', bot_id: 'B9' } }, bot)).toMatchObject({ message: { from: { externalId: 'U0OTHERBOT', automated: true }, mentionsBot: false } })
  expect(parseSlackEvent({ event: { ...ch, subtype: 'bot_message', bot_id: 'B7' } }, bot)).toMatchObject({ message: { from: { externalId: 'B7', automated: true } } })
  expect(parseSlackEvent({ event: { ...ch, user: 'U1', text: '<@U0MAI> và <@U0TIN> xem giúp' } }, bot)).toMatchObject({ message: { mentions: ['U0MAI', 'U0TIN'] } })
  expect(parseSlackEvent({ event: { ...ch, channel: 'D1', channel_type: 'im', user: 'U0OTHERBOT', bot_id: 'B9' } }, bot)).toBeNull()
})

test('review cuối I2: tin chuyển lượt ở phòng Slack nhắc `@tên bot` — qua SlackAdapter không hiện `<@U…>` thô (cũng không `&lt;@`)', async () => {
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  const tag = mentionText({ kind: 'slack', externalRef: 'T1:U0TIN' }, 'Tín')
  await a.send({ kind: 'group', externalId: 'C1' }, { text: `${tag} Để Tín bên kỹ thuật giúp anh` })
  const t = sl.posted.at(-1)!.text!
  expect(t).toBe('@Tín Để Tín bên kỹ thuật giúp anh')
  expect(t).not.toMatch(/&lt;|<@/)
})

test('parseSlackEvent reaction_added; bỏ reaction của bot và item file', () => {
  const bot = 'U0ARISBOT'
  const base = { type: 'reaction_added', user: 'U1', reaction: '+1::skin-tone-3', item: { type: 'message', channel: 'C1', ts: '1700000000.000100' }, item_user: bot, event_ts: '1700000001.000200' }
  expect(parseSlackEvent({ event: base }, bot)).toEqual({ type: 'reaction', platform: 'slack', thread: { kind: 'group', externalId: 'C1' }, externalMessageId: '1700000000.000100', emoji: '+1::skin-tone-3', added: true,
    from: { externalId: 'U1', name: 'U1' }, at: new Date(1700000001.0002 * 1000) })
  expect(parseSlackEvent({ event: { ...base, type: 'reaction_removed', item: { ...base.item, channel: 'D9' } } }, bot)).toMatchObject({ added: false, thread: { kind: 'direct', externalId: 'D9' } })
  expect(parseSlackEvent({ event: { ...base, user: bot } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, item: { type: 'file', file: 'F1' } } }, bot)).toBeNull()
  expect(parseSlackEvent({ event: { ...base, reaction: undefined } }, bot)).toBeNull()
})

test('Slack: reaction qua Socket Mode ra sự kiện có tên người, trùng envelope chỉ một lần; verify đọc x-oauth-scopes và ghi channel.granted_scopes', async () => {
  const events: InboundEvent[] = []
  const hub = h.liveHub({ ...slackDriver({ apiUrl: sl.url, transport: sl.transport }), open: (ch, cred, hs) => slackDriver({ apiUrl: sl.url, transport: sl.transport }).open(ch, cred, { ...hs, sink: async (e) => { events.push(e) } }) })
  await hub.sync(); await flush()
  sl.users.set('U-hanh', { name: 'Chị Hạnh' })
  sl.reaction({ user: 'U-hanh', channel: 'C1', ts: '1700000000.000100', reaction: 'thumbsup', added: true }); await flush()
  sl.reaction({ user: 'U-hanh', channel: 'C1', ts: '1700000000.000100', reaction: 'thumbsup', added: false }); await flush()
  const rs = events.filter((e) => e.type === 'reaction')
  expect(rs).toEqual([
    expect.objectContaining({ platform: 'slack', emoji: 'thumbsup', added: true, externalMessageId: '1700000000.000100', from: { externalId: 'U-hanh', name: 'Chị Hạnh' } }),
    expect.objectContaining({ emoji: 'thumbsup', added: false }),
  ])
  // Thả → gỡ → thả lại: ba sự kiện (không bị chống trùng nuốt); cùng event_id giao hai lần: một sự kiện.
  events.length = 0
  for (const added of [true, false, true]) { sl.reaction({ user: 'U-hanh', channel: 'C1', ts: '1700000000.000100', reaction: 'thumbsup', added }); await flush() }
  expect(events.filter((e) => e.type === 'reaction').map((e) => e.type === 'reaction' && e.added)).toEqual([true, false, true])
  events.length = 0
  for (let i = 0; i < 2; i++) { sl.reaction({ user: 'U-hanh', channel: 'C1', ts: '1700000000.000100', reaction: 'heart', added: true, eventId: 'Ev-giao-lai' }); await flush() }
  expect(events.filter((e) => e.type === 'reaction')).toHaveLength(1)
  await hub.stop()
  // Quyền đã cấp: verify trả, nối lại ghi vào kênh; header mất thì null.
  const a = h.d.adapters.forChannel((await loadChannel(h.db, slackId))!)
  expect((await a.verify()).grantedScopes).toEqual(['chat:write', 'im:history', 'reactions:read'])
  sl.scopes = ['chat:write', 'reactions:read']
  await reconnectApp(h.d, { channelId: slackId, cred: {} })
  expect((await loadChannel(h.db, slackId))!.grantedScopes).toEqual(['chat:write', 'reactions:read'])
  sl.scopes = null
  expect((await a.verify()).grantedScopes).toBeNull()
  sl.scopes = ['chat:write', 'im:history', 'reactions:read']
})

test('NC20: mở phiên Socket Mode đọc lại quyền (auth.test) và ghi channel.granted_scopes cho kênh cũ chưa có scope', async () => {
  await h.db.update(schema.channel).set({ grantedScopes: null }).where(eq(schema.channel.id, slackId))
  sl.scopes = ['chat:write', 'reactions:read']
  const save = async (id: string, scopes: string[]) => { await h.db.update(schema.channel).set({ grantedScopes: scopes }).where(eq(schema.channel.id, id)) }
  const hub = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport, onScopes: save }))
  await hub.sync(); await flush()
  expect((await loadChannel(h.db, slackId))!.grantedScopes).toEqual(['chat:write', 'reactions:read'])
  await hub.stop()
  // Lỗi lưu chỉ ghi log, phiên vẫn mở.
  const bad = h.liveHub(slackDriver({ apiUrl: sl.url, transport: sl.transport, onScopes: async () => { throw new Error('db') } }))
  await bad.sync(); await flush()
  expect(bad.held().length).toBeGreaterThan(0)
  await bad.stop()
  sl.scopes = ['chat:write', 'im:history', 'reactions:read']
})
