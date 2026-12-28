import { expect, test } from 'vitest'
import { DigestHoursZ, isRoomKind, ROOM, ROOM_KINDS, RoomPatchZ } from '../src/channels.ts'
import { ChannelKindZ, OAuthConnectZ, PAID_NOTE, PAID_TITLE, REPLY_WINDOW, replyWindow, sendFailText, splitText, windowLine, zaloOaParts, zaloOaOverflow } from '../src/channels.ts'
import { CATCHUP, CHANNEL_TEXT_MAX, ChannelPatchZ, ChannelRowZ, ConnectAppZ, MEMBER_REFUSAL, slackManifest, slackManifestUrl, ZALO_MAX_LOGINS_PER_USER, ZALO_START_GAP_MS, ZaloLoginZ, GUEST_SILENT, GuestTurnInputZ, InboxThreadDetailZ, isGuestSilent } from '../src/channels.ts'
import { contract } from '../src/contract.ts'

test('kênh email được chấp nhận ở kiểu kênh và dòng kênh', () => {
  expect(ChannelKindZ.parse('email')).toBe('email')
  expect(CHANNEL_TEXT_MAX.email).toBe(20000)
  const row = { id: 'e1', kind: 'email', name: 'Hỗ trợ', externalRef: 'hotro@anphat.vn', spaceId: 's1', externalLabel: null, audience: 'guest', status: 'connected', defaultBot: null, role: 'owner' }
  expect(ChannelRowZ.safeParse(row).success).toBe(true)
})

test('patch kênh kẹp giới hạn và cụm từ', () => {
  expect(ChannelPatchZ.safeParse({ limitPerHour: 0 }).success).toBe(false)
  expect(ChannelPatchZ.safeParse({ handoffPhrases: Array.from({ length: 21 }, (_, i) => `c${i}`) }).success).toBe(false)
  expect(ChannelPatchZ.parse({ handoffPhrases: [' gặp nhân viên '] }).handoffPhrases).toEqual(['gặp nhân viên'])
})

test('lượt khách: chữ tối đa 60.000 ký tự', () => {
  expect(GuestTurnInputZ.safeParse({ botId: 'b', channelThreadId: 't', docsOnly: false, text: 'x'.repeat(60_001) }).success).toBe(false)
})

test('chi tiết hội thoại không có trường nào chứa token', () => {
  expect(Object.keys(InboxThreadDetailZ.shape).join(',')).not.toMatch(/token|credential|secret/i)
})

test('tín hiệu im của bot: đúng chuỗi (thiếu ngoặc, hoa thường, chấm cuối vẫn nhận); chữ rỗng hay câu có chữ khác thì không', () => {
  for (const t of [GUEST_SILENT, ' [Im lặng] ', 'im lặng', '[im lặng].']) expect(isGuestSilent(t)).toBe(true)
  for (const t of ['', '  ', 'Dạ em im lặng nhé', '[im lặng] chào chị']) expect(isGuestSilent(t)).toBe(false)
})

test('trạng thái lượt quét Zalo: chỉ năm dạng, failed có mã đã biết', () => {
  expect(ZaloLoginZ.parse({ state: 'qr', image: 'data:image/png;base64,AAAA' })).toEqual({ state: 'qr', image: 'data:image/png;base64,AAAA' })
  for (const code of ['DUPLICATE', 'OTHER_ACCOUNT']) expect(ZaloLoginZ.parse({ state: 'failed', code, message: 'm' }).state).toBe('failed')
  expect(() => ZaloLoginZ.parse({ state: 'failed', code: 'LA', message: '' })).toThrow()
  expect(() => ZaloLoginZ.parse({ state: 'qr' })).toThrow()
})

test('zaloStart nhận đúng một trong botId / channelId', async () => {
  const input = contract.channels.zaloStart['~orpc'].inputSchema!
  const ok = async (v: unknown) => !(await input['~standard'].validate(v) as { issues?: unknown }).issues
  expect(await ok({ botId: 'b1' })).toBe(true)
  expect(await ok({ channelId: 'c1' })).toBe(true)
  expect(await ok({})).toBe(false)
  expect(await ok({ botId: 'b1', channelId: 'c1' })).toBe(false)
})

test('hằng số lấy bù, độ dài chữ mỗi kênh, nhiều tài khoản Zalo', () => {
  expect(CATCHUP).toEqual({ maxAgeMs: 86_400_000, replyMs: 7_200_000, maxPages: 5, maxMessages: 200 })
  expect(CHANNEL_TEXT_MAX).toEqual({ telegram: 4000, zalo_personal: 1500, zalo_bot: 2000, slack: 2900, lark: 3500, messenger: 2000, instagram: 1000, zalo_oa: 2000, web_widget: 4000, email: 20000 })
  expect(ZALO_START_GAP_MS).toBe(2000)
  expect(ZALO_MAX_LOGINS_PER_USER).toBe(2)
  expect(ChannelRowZ.shape.externalLabel.parse(null)).toBeNull()
})

test('độ dài chữ mỗi kênh và câu từ chối người lạ ở chế độ Thành viên', () => {
  expect(CHANNEL_TEXT_MAX).toEqual({ telegram: 4000, zalo_personal: 1500, zalo_bot: 2000, slack: 2900, lark: 3500, messenger: 2000, instagram: 1000, zalo_oa: 2000, web_widget: 4000, email: 20000 })
  expect(MEMBER_REFUSAL).toBe('Bạn chưa là thành viên aris của công ty này.')
  expect(ChannelRowZ.shape.audience.parse('member')).toBe('member')
  expect(() => ChannelPatchZ.parse({ audience: 'staff' })).toThrow()
})

test('connect: đúng trường theo loại kênh, token Slack đúng tiền tố, Lark đúng miền', () => {
  expect(ConnectAppZ.parse({ kind: 'zalo_bot', botId: 'b1', token: '1234567890:abcdefghijklmnopqrstuvwxyz' }).kind).toBe('zalo_bot')
  expect(() => ConnectAppZ.parse({ kind: 'slack', botId: 'b1', botToken: 'xapp-1-a', appToken: 'xapp-1-b' })).toThrow()
  expect(ConnectAppZ.parse({ kind: 'slack', botId: 'b1', botToken: 'xoxb-1-aaaaaaaaaaaa', appToken: 'xapp-1-bbbbbbbbbbbb' }).kind).toBe('slack')
  expect(() => ConnectAppZ.parse({ kind: 'lark', botId: 'b1', appId: 'cli_a1b2c3d4e5f6a7b8', appSecret: 's'.repeat(32), domain: 'larksuite' })).toThrow()
  expect(ConnectAppZ.parse({ kind: 'lark', channelId: 'c1', appId: 'cli_a1b2c3d4e5f6a7b8', appSecret: 's'.repeat(32), domain: 'feishu' }).kind).toBe('lark')
  expect(() => ConnectAppZ.parse({ kind: 'zalo_bot', token: 'x'.repeat(30) })).toThrow() // thiếu cả botId lẫn channelId
})

test('manifest Slack: Socket Mode, interactivity, đủ scope cho chế độ Thành viên (users:read.email), không slash command', () => {
  const m = slackManifest('aris') as { settings: Record<string, unknown>; oauth_config: { scopes: { bot: string[] } }; features: Record<string, unknown> }
  expect(m.settings).toMatchObject({ socket_mode_enabled: true, interactivity: { is_enabled: true } })
  expect(m.oauth_config.scopes.bot).toEqual(expect.arrayContaining(['app_mentions:read', 'chat:write', 'im:history', 'channels:history', 'groups:history', 'users:read', 'users:read.email', 'files:write']))
  expect(m.features).not.toHaveProperty('slash_commands')
  expect(m.oauth_config.scopes.bot).toContain('reactions:read')
  expect((m.settings.event_subscriptions as { bot_events: string[] }).bot_events).toEqual(expect.arrayContaining(['reaction_added', 'reaction_removed']))
  expect(slackManifestUrl('aris')).toMatch(/^https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_json=/)
})

const t0 = new Date('2026-11-12T00:00:00Z')
const at = (h: number) => new Date(t0.getTime() + h * 3_600_000)

test('hằng số thời hạn ở một chỗ', () => {
  expect(REPLY_WINDOW).toMatchObject({ metaFreeMs: 86_400_000, humanMs: 604_800_000, zaloFreeMs: 172_800_000, zaloFreeMessages: 8,
    zaloRefreshBeforeMs: 3_600_000, zaloRefreshNoticeMs: 604_800_000, profileRefreshMs: 604_800_000 })
  expect(CHANNEL_TEXT_MAX).toMatchObject({ messenger: 2000, instagram: 1000, zalo_oa: 2000 })
  expect(ChannelKindZ.options).toEqual(['telegram', 'zalo_personal', 'zalo_bot', 'slack', 'lark', 'messenger', 'instagram', 'zalo_oa', 'web_widget', 'email'])
})

test('Messenger/Instagram: 24 giờ bot và người trực; tới 7 ngày chỉ người trực; quá 7 ngày đóng', () => {
  expect(replyWindow('messenger', { lastInboundAt: t0, freeSent: 0 }, at(23))).toEqual({ state: 'free', until: at(24) })
  expect(replyWindow('instagram', { lastInboundAt: t0, freeSent: 99 }, at(25))).toEqual({ state: 'human', until: at(168) })
  expect(replyWindow('messenger', { lastInboundAt: t0, freeSent: 0 }, at(168))).toEqual({ state: 'closed', until: null })
  expect(replyWindow('messenger', { lastInboundAt: null, freeSent: 0 }, t0)).toEqual({ state: 'closed', until: null })
  expect(replyWindow('telegram', { lastInboundAt: null, freeSent: 0 }, t0)).toEqual({ state: 'none', until: null })
})

test('Zalo OA: miễn phí khi trong 48 giờ VÀ dưới 8 tin; ngoài đó tính phí tới 7 ngày', () => {
  expect(replyWindow('zalo_oa', { lastInboundAt: t0, freeSent: 7 }, at(47))).toEqual({ state: 'free', until: at(48) })
  expect(replyWindow('zalo_oa', { lastInboundAt: t0, freeSent: 8 }, at(1))).toEqual({ state: 'paid', until: at(168) })
  expect(replyWindow('zalo_oa', { lastInboundAt: t0, freeSent: 0 }, at(49))).toEqual({ state: 'paid', until: at(168) })
  expect(replyWindow('zalo_oa', { lastInboundAt: t0, freeSent: 0 }, at(169))).toEqual({ state: 'closed', until: null })
})

test('dòng thời hạn và hộp tính phí đúng chữ bản vẽ', () => {
  expect(windowLine(replyWindow('messenger', { lastInboundAt: t0, freeSent: 0 }, at(6)), at(6))).toBe('Bot còn 18 giờ để trả lời')
  expect(windowLine({ state: 'human', until: at(168) }, at(48))).toBe('Chỉ người trực trả lời được, còn 5 ngày')
  expect(windowLine({ state: 'paid', until: at(168) }, at(48))).toBe('Zalo tính phí mỗi tin, còn 5 ngày để trả lời')
  expect(windowLine({ state: 'closed', until: null }, t0)).toBe('Đã hết hạn trả lời')
  // Hạn đã qua (tính lúc tải, vẽ lại sau): không bao giờ "còn 1 giờ".
  expect(windowLine({ state: 'free', until: at(24) }, at(25))).toBe('Đã hết hạn trả lời')
  expect(windowLine({ state: 'paid', until: at(168) }, at(168))).toBe('Đã hết hạn trả lời')
  expect(windowLine({ state: 'none', until: null }, t0)).toBeNull()
  expect(PAID_TITLE).toBe('Tin này Zalo tính phí')
  expect(PAID_NOTE).toBe('Khách nhắn đã quá 48 giờ, hoặc OA đã gửi đủ 8 tin miễn phí.')
})

test('câu lỗi gửi trong hộp thư', () => {
  expect(sendFailText('paid')).toBe('Zalo sẽ tính phí tin này: gõ lại và xác nhận')
  expect(sendFailText('blocked')).toBe('Khách không nhận tin nữa')
  expect(sendFailText('window')).toBe('Đã hết hạn trả lời')
  expect(sendFailText('zalo:-999')).toBe('Zalo từ chối tin (mã -999)')
  expect(sendFailText('zalo:-201')).toBe('Zalo không nhận tin sai định dạng')
  expect(sendFailText('network')).toBeNull()
  expect(sendFailText(null)).toBeNull()
})

test('nối các kênh đã chọn: cần ít nhất một mục', () => {
  expect(() => OAuthConnectZ.parse({ oauthId: 'x', pages: [], instagram: [] })).toThrow()
  expect(OAuthConnectZ.parse({ oauthId: 'x', pages: ['1001'], instagram: [] }).pages).toEqual(['1001'])
})

test('chia chữ dài: cắt ở khoảng trắng, không cắt giữa emoji', () => {
  expect(splitText('a b', 4000)).toEqual(['a b'])
  const parts = splitText(`${'a'.repeat(3999)}😀b`, 4000)
  expect(parts.join('')).toBe(`${'a'.repeat(3999)}😀b`)
})

test('Zalo OA: số phần một tin và vượt 8 tin miễn phí', () => {
  expect(zaloOaParts({ text: 'chào' })).toBe(1)
  expect(zaloOaParts({ text: 'x'.repeat(3500) })).toBe(2)
  expect(zaloOaParts({ card: { title: 't', body: 'y'.repeat(4500) } })).toBe(3)
  expect(zaloOaParts({ file: {} })).toBe(1)
  expect(zaloOaOverflow('zalo_oa', { state: 'free', until: at(48) }, 7, 2)).toBe(true)
  expect(zaloOaOverflow('zalo_oa', { state: 'free', until: at(48) }, 7, 1)).toBe(false)
  expect(zaloOaOverflow('zalo_oa', { state: 'paid', until: at(168) }, 9, 2)).toBe(false)
  expect(zaloOaOverflow('messenger', { state: 'free', until: at(24) }, 20, 3)).toBe(false)
})

test('6E3: hằng số phòng một chỗ, đúng spec', () => {
  expect(ROOM).toEqual({ maxPasses: 3, context: 50, digestMax: 200, instructionsMax: 2000, digestHours: [1, 3, 6, 12, 24], digestDefaultHours: 6, digestMaxFails: 3, digestLineMax: 500, turnTextMax: 58_000, contextLineMax: 1_500 })
  expect(ROOM.turnTextMax).toBeLessThan(60_000)
  expect(ROOM_KINDS).toEqual(['telegram', 'zalo_personal', 'slack', 'lark'])
  expect(isRoomKind('messenger')).toBe(false)
  expect(DigestHoursZ.safeParse(5).success).toBe(false)
  expect(RoomPatchZ.safeParse({ instructions: 'a'.repeat(2001) }).success).toBe(false)
  expect(RoomPatchZ.safeParse({ instructions: 'a'.repeat(2000), listen: 'all', autoPolicy: 'digest', digestHours: 6 }).success).toBe(true)
})

test('6E3: manifest Slack có scope đọc tên kênh cho phòng; hộp thư có trường phòng; thủ tục phòng có trong contract', () => {
  const m = slackManifest('aris') as { oauth_config: { scopes: { bot: string[] } } }
  expect(m.oauth_config.scopes.bot).toEqual(expect.arrayContaining(['channels:read', 'groups:read']))
  expect(InboxThreadDetailZ.shape).toHaveProperty('room')
  expect(InboxThreadDetailZ.shape).toHaveProperty('joinRoom')
  expect(GuestTurnInputZ.safeParse({ botId: 'b', channelThreadId: 't', docsOnly: false, text: 'x', room: { peers: [{ botId: 'b2', name: 'Mai', available: true }] } }).success).toBe(true)
  for (const k of ['roomUpdate', 'markAutomated', 'memberGroups', 'setRoom']) expect(contract.channels).toHaveProperty(k)
})
