import { z } from 'zod'
import { ContactInfoZ, WidgetConfigZ } from './widget.ts'
import { CARE, EMAIL, HANDOFF_REASONS, type HandoffResult } from './care.ts'

export const HANDOFF_REPLY = 'Mình đã chuyển cho nhân viên, bạn chờ chút nhé.'
/** Gom tin: chạy lượt khách 5 giây sau tin cuối. */
export const BATCH_MS = 5_000
/** Ngữ cảnh nhóm: tối đa 50 tin gần nhất bot chưa đọc. */
export const GROUP_CONTEXT = 50
export const CHANNEL_LIMITS = { perHour: [1, 1000], perDay: [1, 10_000], tokenDay: [1_000, 10_000_000], phrases: 20, phraseLen: 60 } as const

/** Lấy bù tin khi Zalo cá nhân nối lại: chỉ tin 24 giờ gần nhất; tin cũ hơn 2 giờ không cho bot trả lời (Cần người); 5 trang mỗi loại, 200 tin mỗi lần nối. */
export const CATCHUP = { maxAgeMs: 86_400_000, replyMs: 7_200_000, maxPages: 5, maxMessages: 200 } as const
/** Chia chữ bot thành nhiều tin theo kênh (Zalo cá nhân theo Tako: 1500; Zalo Bot 2000; Slack 2900; Lark 3500; Messenger 2000; Instagram 1000; Zalo OA 2000). */
export const CHANNEL_TEXT_MAX = { telegram: 4000, zalo_personal: 1500, zalo_bot: 2000, slack: 2900, lark: 3500, messenger: 2000, instagram: 1000, zalo_oa: 2000, web_widget: 4000, email: 20000 } as const
/** Slack/Lark: giãn cách mở kết nối lúc khởi động (nhẹ hơn Zalo vì là API chính thức). */
export const SOCKET_START_GAP_MS = 200
/** Link tệp tạm Zalo Bot: sống 10 phút, tối đa 3 lần tải. */
export const FILE_LINK = { ttlMs: 600_000, maxUses: 3 } as const
/** Chế độ Thành viên: người nhắn không khớp email thành viên của space kênh. Tối đa một lần mỗi giờ mỗi người. */
export const MEMBER_REFUSAL = 'Bạn chưa là thành viên aris của công ty này.'
export const MEMBER_REFUSAL_GAP_MS = 3_600_000
export const MEMBER_KINDS = ['slack', 'lark', 'telegram', 'zalo_bot', 'zalo_personal'] as const
/** Kênh Thành viên nối tài khoản bằng mã 6 số (không có email xác minh để khớp): người dùng bấm "Lấy mã" trên web rồi nhắn mã cho bot. */
export const CODE_LINK_KINDS = ['telegram', 'zalo_bot', 'zalo_personal'] as const
export const isMemberKind = (k: string): k is (typeof MEMBER_KINDS)[number] => (MEMBER_KINDS as readonly string[]).includes(k)
export const isCodeLinkKind = (k: string): k is (typeof CODE_LINK_KINDS)[number] => (CODE_LINK_KINDS as readonly string[]).includes(k)
/** Một dòng "Kênh chat của bạn": kênh Thành viên người gọi có thể nối tài khoản. */
export const ChatLinkRow = z.object({
  channelId: z.string(), kind: z.enum(MEMBER_KINDS), channelName: z.string(), botHandle: z.string().nullable(),
  linked: z.boolean(), linkedAt: z.iso.datetime().nullable(), byCode: z.boolean(),
})
export type ChatLinkRow = z.infer<typeof ChatLinkRow>
/** Bot báo nối tài khoản xong (Telegram/Zalo Thành viên). */
export const LINK_OK = (name: string) => `Đã nối với tài khoản Aris của ${name}.`
/** Người chưa nối nhắn kênh Telegram/Zalo Thành viên. */
export const LINK_HOWTO = 'Bạn chưa nối tài khoản. Vào Aris → Cài đặt → Thông báo → Kênh chat của bạn, bấm "Lấy mã" rồi nhắn 6 số đó cho bot này.'

/** GĐ 6E3: hằng số phòng nhóm — một chỗ duy nhất. */
export const ROOM = {
  /** Số lần chuyển lượt liên tiếp tối đa (không có tin người xen giữa) đều tạo lượt; lần kế tiếp (pass_count > maxPasses) không tạo lượt, phòng sang Cần người. */
  maxPasses: 3,
  /** Số tin gần nhất của phòng đưa vào mỗi lượt. */
  context: GROUP_CONTEXT,
  /** Số tin tối đa một gói gom tóm tắt (cũ hơn bỏ, ghi số tin bị bỏ). */
  digestMax: 200,
  instructionsMax: 2000,
  digestHours: [1, 3, 6, 12, 24] as const,
  digestDefaultHours: 6,
  /** Lượt gom hỏng liên tiếp tới số này thì báo người trực (gói vẫn giữ). */
  digestMaxFails: 3,
  /** Mỗi tin trong gói gom cắt còn chừng này ký tự (tổng lượt do turnTextMax giữ, không phải hằng này). */
  digestLineMax: 500,
  /** Trần chữ một lượt phòng / lượt gom (dưới 60.000 của GuestTurnInput.text): bỏ tin ngữ cảnh cũ nhất trước (gom: bỏ tin cũ nhất của gói, ghi số tin bị bỏ). */
  turnTextMax: 58_000,
  /** Mỗi tin ngữ cảnh (không new="true") của lượt phòng cắt còn chừng này ký tự. */
  contextLineMax: 1_500,
} as const
export const ROOM_KINDS = ['telegram', 'zalo_personal', 'slack', 'lark'] as const
export type RoomKind = (typeof ROOM_KINDS)[number]
export const isRoomKind = (k: string): k is RoomKind => (ROOM_KINDS as readonly string[]).includes(k)
/** Bot nhắn vào nhóm Thành viên khi bật "Mọi tin". */
export const ROOM_LISTEN_NOTICE = 'Bot sẽ đọc mọi tin trong nhóm này'
/**
 * GĐ 6E3 (sửa sau review bảo mật): chủ phòng tự nhận. Chuỗi cho web (Cài đặt → Kênh) và lỗi API.
 * invite: khuôn "Bạn được chọn làm chủ phòng <tên nhóm>".
 */
export const ROOM_OWNER_TEXT = {
  pending: 'Chờ nhận',
  invite: (title: string) => `Bạn được chọn làm chủ phòng ${title}`,
  explain: 'Bot sẽ trả lời nhóm trong một thread phòng riêng của bạn, tách khỏi chat riêng.',
  accept: 'Nhận',
  decline: 'Từ chối',
  notAccepted: 'Chủ phòng chưa nhận',
  /** Ô chủ phòng khi phòng chưa có chủ (vừa bị từ chối, mất chủ): option rỗng bị khoá. */
  none: 'Chưa chọn',
} as const
/** Kết quả tool pass_to_bot khi bot kia đang bị tiếp quản hoặc chạm giới hạn. */
export const ROOM_PASS_BLOCKED = 'Bot kia đang không trả lời được.'
export const RoomListenZ = z.enum(['mention', 'all'])
export const AutoPolicyZ = z.enum(['ignore', 'digest', 'always', 'human'])
export const DigestHoursZ = z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12), z.literal(24)])

/**
 * GĐ 6E2: MỌI hằng số thời hạn ở một chỗ (spec "Thời hạn trả lời", "Làm mới mã Zalo", "Tên, ảnh, tệp").
 * Con số Zalo (48 giờ, 8 tin, 7 ngày, ~90 ngày mã làm mới) theo tài liệu lúc viết; kiểm lại khi kiểm thật.
 */
export const REPLY_WINDOW = {
  /** Messenger/Instagram: bot và người trực gửi bình thường trong 24 giờ từ tin cuối của khách. */
  metaFreeMs: 24 * 3_600_000,
  /** Mọi kênh có thời hạn: người trực gửi được tới 7 ngày (Meta gắn HUMAN_AGENT; Zalo OA tính phí, phải xác nhận). */
  humanMs: 7 * 86_400_000,
  /** Zalo OA: khoảng miễn phí 48 giờ VÀ tối đa 8 tin OA gửi từ tin cuối của khách. */
  zaloFreeMs: 48 * 3_600_000,
  zaloFreeMessages: 8,
  /** Zalo OA: đổi mã truy cập khi còn dưới 1 giờ. */
  zaloRefreshBeforeMs: 3_600_000,
  /** Zalo OA: email "Nối lại Zalo OA" khi mã làm mới còn 7 ngày. */
  zaloRefreshNoticeMs: 7 * 86_400_000,
  /** Mã làm mới Zalo sống ~3 tháng tính từ lúc cấp (Zalo không trả hạn trong phản hồi). */
  zaloRefreshTtlMs: 90 * 86_400_000,
  /** Tên, ảnh đại diện khách: làm mới sau 7 ngày. */
  profileRefreshMs: 7 * 86_400_000,
} as const
export const WINDOW_KINDS = ['messenger', 'instagram', 'zalo_oa'] as const
export type WindowKind = (typeof WINDOW_KINDS)[number]
export const isWindowKind = (k: string): k is WindowKind => (WINDOW_KINDS as readonly string[]).includes(k)
/** free: bot và người trực; human: chỉ người trực (Meta gắn HUMAN_AGENT); paid: chỉ người trực sau khi xác nhận Zalo tính phí; closed: không gửi; none: kênh không có thời hạn. */
export const ReplyWindowZ = z.object({ state: z.enum(['none', 'free', 'human', 'paid', 'closed']), until: z.coerce.date().nullable() })
export type ReplyWindowT = z.infer<typeof ReplyWindowZ>
/** Thời hạn trả lời một khách. Hàm thuần: apps/channels (lượt bot, hàng đợi gửi) và apps/api (dòng thời hạn, chặn gửi) dùng chung. */
export function replyWindow(kind: string, c: { lastInboundAt: Date | null; freeSent: number }, now: Date): ReplyWindowT {
  if (!isWindowKind(kind)) return { state: 'none', until: null }
  if (!c.lastInboundAt) return { state: 'closed', until: null }
  const t = c.lastInboundAt.getTime(), age = now.getTime() - t
  const staffOnly = (state: 'human' | 'paid'): ReplyWindowT => (age < REPLY_WINDOW.humanMs ? { state, until: new Date(t + REPLY_WINDOW.humanMs) } : { state: 'closed', until: null })
  if (kind === 'zalo_oa') {
    if (age < REPLY_WINDOW.zaloFreeMs && c.freeSent < REPLY_WINDOW.zaloFreeMessages) return { state: 'free', until: new Date(t + REPLY_WINDOW.zaloFreeMs) }
    return staffOnly('paid')
  }
  if (age < REPLY_WINDOW.metaFreeMs) return { state: 'free', until: new Date(t + REPLY_WINDOW.metaFreeMs) }
  return staffOnly('human')
}
/** Dòng nhỏ đầu hội thoại (bản vẽ e2-thoi-han). Giờ/ngày làm tròn lên, tối thiểu 1; hạn đã qua thì "Đã hết hạn trả lời". */
export function windowLine(w: ReplyWindowT, now: Date): string | null {
  if (w.state === 'none') return null
  const left = w.until ? w.until.getTime() - now.getTime() : 0
  if (w.state === 'closed' || left <= 0) return 'Đã hết hạn trả lời'
  if (w.state === 'free') return `Bot còn ${Math.max(1, Math.ceil(left / 3_600_000))} giờ để trả lời`
  const days = Math.max(1, Math.ceil(left / 86_400_000))
  if (w.state === 'paid') return `Zalo tính phí mỗi tin, còn ${days} ngày để trả lời`
  return `Chỉ người trực trả lời được, còn ${days} ngày`
}

/** Chia chữ dài thành đoạn ≤ max, ưu tiên cắt ở xuống dòng rồi khoảng trắng. Dùng chung: bộ nối kênh (cắt thật) và API (đếm phần Zalo OA). */
export function splitText(text: string, max = 4000): string[] {
  const out: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf('\n', max), rest.lastIndexOf(' ', max))
    let at = cut > max / 2 ? cut : max
    // Không cắt giữa cặp surrogate (emoji).
    const c = rest.charCodeAt(at - 1)
    if (at === max && c >= 0xd800 && c <= 0xdbff) at -= 1
    out.push(rest.slice(0, at).trim()); rest = rest.slice(at).trim()
  }
  if (rest) out.push(rest)
  return out
}
/** Zalo OA: số tin Zalo một tin aris thành (chữ cắt 2000 ký tự; thẻ thành chữ; ảnh/tệp một tin). Mỗi phần tính một lượt trong 8 tin miễn phí. */
export function zaloOaParts(m: { text: string } | { card: { title: string; body: string } } | { file: unknown }): number {
  if ('text' in m) return Math.max(1, splitText(m.text, CHANNEL_TEXT_MAX.zalo_oa).length)
  if ('card' in m) return Math.max(1, splitText(`${m.card.title}\n${m.card.body}`, CHANNEL_TEXT_MAX.zalo_oa).length)
  return 1
}
/** Zalo OA còn hạn miễn phí nhưng tin này (parts phần) sẽ vượt 8 tin miễn phí: người trực phải xác nhận tính phí như hạn paid. */
export function zaloOaOverflow(kind: string, w: ReplyWindowT, freeSent: number, parts: number): boolean {
  return kind === 'zalo_oa' && w.state === 'free' && freeSent + parts > REPLY_WINDOW.zaloFreeMessages
}
/** Hộp xác nhận tin Zalo OA ngoài khoảng miễn phí (bản vẽ e2-tinh-phi), câu dựng từ hằng số. */
export const PAID_TITLE = 'Tin này Zalo tính phí'
export const PAID_NOTE = `Khách nhắn đã quá ${REPLY_WINDOW.zaloFreeMs / 3_600_000} giờ, hoặc OA đã gửi đủ ${REPLY_WINDOW.zaloFreeMessages} tin miễn phí.`
/** Mã lỗi gửi Zalo OA → câu tiếng Việt (theo tài liệu lúc viết; mã lạ: "Zalo từ chối tin (mã N)"). Kiểm lại khi kiểm thật. */
export const ZALO_OA_ERRORS: Record<number, string> = {
  [-201]: 'Zalo không nhận tin sai định dạng',
  [-210]: 'Tệp vượt giới hạn Zalo nhận',
  [-211]: 'Zalo không nhận loại tệp này',
  [-213]: 'Khách chưa quan tâm OA',
}
/** Câu hiện dưới tin gửi lỗi trong hộp thư, theo channel_outbox.last_error. null: không có câu riêng (chỉ "Gửi lại"). */
export function sendFailText(lastError: string | null): string | null {
  if (!lastError) return null
  if (lastError === 'blocked') return 'Khách không nhận tin nữa'
  if (lastError === 'too_large') return 'Tệp quá lớn để gửi qua kênh này'
  if (lastError === 'window') return 'Đã hết hạn trả lời'
  if (lastError === 'paid') return 'Zalo sẽ tính phí tin này: gõ lại và xác nhận'
  const z = /^zalo:(-?\d+)$/.exec(lastError)
  if (z) return ZALO_OA_ERRORS[Number(z[1])] ?? `Zalo từ chối tin (mã ${z[1]})`
  return null
}

/** GĐ 6E2: nối bằng đăng nhập. */
export const OAuthProviderZ = z.enum(['meta', 'zalo'])
export const OAUTH_KIND_PROVIDER = { messenger: 'meta', instagram: 'meta', zalo_oa: 'zalo' } as const
export const isOAuthKind = (k: string): k is keyof typeof OAUTH_KIND_PROVIDER => k in OAUTH_KIND_PROVIDER
export const OAuthPageZ = z.object({
  pageId: z.string(), name: z.string(), connected: z.boolean(),
  instagram: z.object({ id: z.string(), username: z.string(), connected: z.boolean() }).nullable(),
})
export type OAuthPageT = z.infer<typeof OAuthPageZ>
export const OAuthConnectZ = z.object({ oauthId: z.string().max(64), pages: z.array(z.string().max(64)).max(50), instagram: z.array(z.string().max(64)).max(50) })
  .refine((v) => v.pages.length + v.instagram.length > 0)
export const OAuthConnectResultZ = z.object({ channelIds: z.array(z.string()), failed: z.array(z.object({ ref: z.string(), message: z.string() })) })
export type OAuthConnectResultT = z.infer<typeof OAuthConnectResultZ>
/** Cửa sổ đăng nhập báo về hộp nối bằng postMessage (type OAUTH_MESSAGE). Không bao giờ chứa token, code, state. */
export type OAuthPopupResult = { status: 'pages'; oauthId: string } | { status: 'connected'; channelId: string; name: string } | { status: 'cancelled' } | { status: 'error'; message: string }
export const OAUTH_MESSAGE = 'aris-channel-oauth'
/** Mã lượt đăng nhập (web sinh, 16–64 ký tự base64url): tên BroadcastChannel dự phòng khi trang đăng nhập cắt window.opener. */
export const OAUTH_NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/
export const oauthChannelName = (nonce: string) => `${OAUTH_MESSAGE}:${nonce}`
/** ZaloManager đăng nhập lại các kênh tuần tự, cách nhau chừng này (tránh nhiều đăng nhập cùng lúc từ một IP). */
export const ZALO_START_GAP_MS = 2000
/** Mỗi người tối đa chừng này lượt quét mã Zalo đang mở. */
export const ZALO_MAX_LOGINS_PER_USER = 2

export const ZALO_FAIL_CODES = ['DUPLICATE', 'OTHER_ACCOUNT', 'ZALO_UPSTREAM', 'NOT_FOUND'] as const
/** Lượt quét mã Zalo: qr (ảnh data URL) → scanned (tên tài khoản) → confirmed (id kênh) | expired | declined | failed. */
export const ZaloLoginZ = z.discriminatedUnion('state', [
  z.object({ state: z.literal('qr'), image: z.string().startsWith('data:image/') }),
  z.object({ state: z.literal('scanned'), name: z.string() }),
  z.object({ state: z.literal('confirmed'), channelId: z.string() }),
  z.object({ state: z.literal('expired') }),
  z.object({ state: z.literal('declined') }),
  z.object({ state: z.literal('failed'), code: z.enum(ZALO_FAIL_CODES), message: z.string() }),
])
export type ZaloLoginT = z.infer<typeof ZaloLoginZ>

export const ChannelKindZ = z.enum(['telegram', 'zalo_personal', 'zalo_bot', 'slack', 'lark', 'messenger', 'instagram', 'zalo_oa', 'web_widget', 'email'])
/** Trần cỡ tệp gửi ra theo kênh. Chỉ Telegram và email có giới hạn riêng đã kiểm; kênh khác giữ 10 MB. */
export const channelFileMax = (kind: string): number => (kind === 'telegram' ? 20 * 1024 * 1024 : kind === 'email' ? EMAIL.fileOutMax : 10 * 1024 * 1024)
export const ChannelAudienceZ = z.enum(['guest', 'member'])

/** Manifest Slack aris dựng sẵn (Socket Mode nên không cần URL công khai). Không slash command, không shortcut (để sau). */
export function slackManifest(name: string): Record<string, unknown> {
  return {
    display_information: { name, description: 'Bot aris trong Slack' },
    features: { bot_user: { display_name: name, always_online: true }, app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false } },
    oauth_config: { scopes: { bot: ['app_mentions:read', 'chat:write', 'im:history', 'im:read', 'im:write', 'channels:history', 'groups:history', 'mpim:history', 'users:read', 'users:read.email', 'files:write', 'channels:read', 'groups:read', 'reactions:read'] } },
    settings: {
      event_subscriptions: { bot_events: ['app_mention', 'message.im', 'message.channels', 'message.groups', 'message.mpim', 'reaction_added', 'reaction_removed'] },
      interactivity: { is_enabled: true }, org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false,
    },
  }
}
export const slackManifestUrl = (name: string) => `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(slackManifest(name)))}`

const target = { botId: z.string().max(64).optional(), channelId: z.string().max(64).optional() }
const oneTarget = (v: { botId?: string; channelId?: string }) => !!v.botId !== !!v.channelId
/** Nối kênh dán token (mới: botId; nối lại: channelId, phải cùng bot/app). Token đi thẳng tới apps/channels, không lưu ở API. */
export const ConnectAppZ = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('zalo_bot'), token: z.string().trim().min(20).max(300), ...target }),
  z.object({ kind: z.literal('slack'), botToken: z.string().trim().startsWith('xoxb-').max(300), appToken: z.string().trim().startsWith('xapp-').max(300), ...target }),
  z.object({ kind: z.literal('lark'), appId: z.string().trim().regex(/^cli_[a-z0-9]{16}$/), appSecret: z.string().trim().min(16).max(128), domain: z.enum(['lark', 'feishu']), ...target }),
]).refine(oneTarget)
export type ConnectAppT = z.infer<typeof ConnectAppZ>

/** NC4 Email: máy chủ thư (IMAP hoặc SMTP). */
export const MailHostZ = z.object({ host: z.string().trim().min(1).max(253), port: z.number().int().min(1).max(65535), secure: z.enum(['tls', 'starttls']) })
const MailAddressZ = z.string().trim().toLowerCase().max(254).email()
const MailPasswordZ = z.string().min(1).max(1024)
/** Nối kênh email (mật khẩu ứng dụng). Google: bỏ imap/smtp; Zoho: chọn vùng; khác: bắt buộc imap và smtp. Mật khẩu chỉ đi qua tới apps/channels. */
export const ConnectEmailZ = z.object({
  botId: z.string().max(64), name: z.string().trim().min(1).max(80).optional(),
  provider: z.enum(['google', 'zoho', 'other']), zohoRegion: z.enum(['com', 'eu', 'in']).optional(),
  address: MailAddressZ, username: z.string().trim().min(1).max(254).optional(), password: MailPasswordZ,
  imap: MailHostZ.optional(), smtp: MailHostZ.optional(),
}).refine((v) => v.provider !== 'other' || (!!v.imap && !!v.smtp), { message: 'Cần máy chủ IMAP và SMTP' })
export type ConnectEmailT = z.infer<typeof ConnectEmailZ>
export const ReconnectEmailZ = z.object({ channelId: z.string().max(64), password: MailPasswordZ, username: z.string().trim().min(1).max(254).optional(), imap: MailHostZ.optional(), smtp: MailHostZ.optional() })
export type ReconnectEmailT = z.infer<typeof ReconnectEmailZ>
/** Một tin email: tiêu đề và thư mục (kênh khác: null). */
export const MailFolderZ = z.enum(['inbox', 'sent', 'outbox'])
/** Thư gốc đầy đủ (chữ thường, không HTML) cho người trực xem "Xem thư gốc". */
export const MailOriginalZ = z.object({
  from: z.string(), to: z.array(z.string()), cc: z.array(z.string()), at: z.string().nullable(), subject: z.string().nullable(), text: z.string(),
  files: z.array(z.object({ id: z.string(), name: z.string() })),
})
export type MailOriginalT = z.infer<typeof MailOriginalZ>
export const ChannelStatusZ = z.enum(['connected', 'disconnected', 'kicked'])
export const ThreadStateZ = z.enum(['bot', 'human', 'limited', 'pending_group', 'needs_human'])
const BotRef = z.object({ id: z.string(), name: z.string(), mascot: z.string() })
const UserRef = z.object({ id: z.string(), name: z.string() })

/** GĐ 6E3: khối Phòng ở hộp thư và danh sách nhóm Thành viên. */
export const RoomBotZ = z.object({ channelId: z.string(), channelName: z.string(), bot: BotRef.nullable(), primary: z.boolean() })
export const RoomAutoZ = z.object({ contactId: z.string(), name: z.string(), source: z.enum(['platform', 'manual']) })
export const RoomZ = z.object({
  id: z.string(), audience: ChannelAudienceZ, title: z.string(), platform: ChannelKindZ,
  listen: RoomListenZ, instructions: z.string(), autoPolicy: AutoPolicyZ, digestHours: DigestHoursZ,
  bots: z.array(RoomBotZ), automated: z.array(RoomAutoZ), owner: UserRef.nullable(), canEdit: z.boolean(),
  /** Phòng Thành viên: chủ phòng đã tự bấm Nhận (false + có chủ phòng → web hiện "Chờ nhận"). Phòng khách luôn false. */
  ownerAccepted: z.boolean(),
  /** Telegram + "Mọi tin": dòng nhắc privacy mode. */
  privacyHint: z.boolean(),
})
export type RoomT = z.infer<typeof RoomZ>
export const RoomPatchZ = z.object({
  primaryChannelId: z.string().max(64).optional(), listen: RoomListenZ.optional(), instructions: z.string().max(ROOM.instructionsMax).optional(),
  autoPolicy: AutoPolicyZ.optional(), digestHours: DigestHoursZ.optional(), ownerId: z.string().max(64).nullable().optional(),
})
export type RoomPatchT = z.infer<typeof RoomPatchZ>
/** Nhóm bot của kênh Thành viên đang ở (Cài đặt → Kênh): room null là chưa bật Phòng. */
export const MemberGroupZ = z.object({ threadId: z.string(), title: z.string(), room: RoomZ.nullable() })
export type MemberGroupT = z.infer<typeof MemberGroupZ>
/** Lời mời làm chủ phòng chưa nhận của người đang đăng nhập: phòng, tên nhóm, tên kênh bot chính. */
/** channelId: kênh bot chính của phòng (web lọc theo id, không theo tên kênh); null khi phòng chưa có bot chính. */
export const RoomOwnerInviteZ = z.object({ roomId: z.string(), title: z.string(), channelId: z.string().nullable(), channelName: z.string() })
export type RoomOwnerInviteT = z.infer<typeof RoomOwnerInviteZ>

export const ChannelRowZ = z.object({
  id: z.string(), kind: ChannelKindZ, name: z.string(), externalRef: z.string().nullable(),
  /** Space của kênh (workflow chỉ chọn kênh cùng space). */
  spaceId: z.string(),
  /** Số Zalo che giữa "0912 *** 456"; Telegram null. */
  externalLabel: z.string().nullable(),
  /** Người nhắn là: khách (guest) hay thành viên công ty (member, chỉ Slack/Lark). */
  audience: ChannelAudienceZ,
  status: ChannelStatusZ, defaultBot: BotRef.nullable(), role: z.enum(['owner', 'staff']),
  /** Lý do trạng thái: 'network' | 'auth' | 'kicked' | 'expired' | 'open_failed' (Zalo: phiên hỏng, cần quét lại)… */
  statusDetail: z.string().nullable().optional(),
  /** NC8a: chỉ kênh web_widget. */
  publicKey: z.string().nullable().optional(), allowedOrigins: z.array(z.string()).optional(), widget: WidgetConfigZ.nullable().optional(),
  /** NC4 Email: hộp thư, máy chủ IMAP, thư mục Đã gửi, chữ ký, bí danh (kênh khác không có). */
  mail: z.object({ address: z.string(), imapHost: z.string(), sentFolder: z.string().nullable(), signature: z.string().nullable(), aliases: z.array(z.string()) }).optional(),
})
export type ChannelRowT = z.infer<typeof ChannelRowZ>

export const ChannelDetailZ = ChannelRowZ.extend({
  autoReplyStrangers: z.boolean(), docsOnly: z.boolean(), approveBeforeSend: z.boolean(), handoffPhrases: z.array(z.string()),
  limitPerHour: z.number().int(), limitPerDay: z.number().int(), tokenCapDay: z.number().int(),
  /** NC4: giờ làm việc (cả hai null = cả ngày), cách bot xử lý ngoài giờ, nhắc, nhường, gom tin, nghe tin thoại. */
  hoursFrom: z.string().nullable(), hoursTo: z.string().nullable(), afterHours: z.enum(['reply', 'rest']), afterHoursText: z.string().nullable(),
  remindMin: z.number().int(), yieldMin: z.number().int(), batchSec: z.number().int(), voiceListen: z.boolean(),
  /** NC4: máy chủ đã cấu hình whisper (ARIS_WHISPER_URL) nên nghe được tin thoại. */
  voiceAvailable: z.boolean(),
  /** NC8a: gốc công khai của dịch vụ kênh (mã nhúng widget); null nếu máy chủ chưa đặt ARIS_CHANNELS_PUBLIC_URL. */
  channelsPublicUrl: z.string().nullable().default(null),
  owner: UserRef, staff: z.array(UserRef), blockedCount: z.number().int(),
  /** Bot trong space của kênh trả lời khách được (không gồm bot CLI). */
  bots: z.array(BotRef), canEdit: z.boolean(),
  /** Chế độ Thành viên: tài khoản Slack/Lark đã gắn (chỉ người nối thấy cả danh sách; người khác thấy dòng của mình). */
  links: z.array(z.object({ externalUserId: z.string(), userId: z.string(), name: z.string(), email: z.string(), linkedAt: z.coerce.date() })),
  /** Zalo OA: hạn mã làm mới (dòng "Mã Zalo hết hạn sau N ngày"); kênh khác null. */
  refreshExpiresAt: z.coerce.date().nullable(),
  /** NC20: kênh nhận được emoji đánh giá (Slack: có scope reactions:read; Lark: đã bật sự kiện). null: không áp dụng hoặc không biết. */
  ratingsReady: z.boolean().nullable().default(null),
})
export type ChannelDetailT = z.infer<typeof ChannelDetailZ>

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const range = ([a, b]: readonly [number, number]) => z.number().int().min(a).max(b)
export const ChannelPatchZ = z.object({
  defaultBotId: z.string().nullable().optional(),
  audience: ChannelAudienceZ.optional(),
  autoReplyStrangers: z.boolean().optional(), docsOnly: z.boolean().optional(), approveBeforeSend: z.boolean().optional(),
  handoffPhrases: z.array(z.string().trim().min(1).max(CHANNEL_LIMITS.phraseLen)).max(CHANNEL_LIMITS.phrases).optional(),
  limitPerHour: range(CHANNEL_LIMITS.perHour).optional(), limitPerDay: range(CHANNEL_LIMITS.perDay).optional(), tokenCapDay: range(CHANNEL_LIMITS.tokenDay).optional(),
  hoursFrom: z.string().regex(HHMM_RE).nullable().optional(), hoursTo: z.string().regex(HHMM_RE).nullable().optional(),
  afterHours: z.enum(['reply', 'rest']).optional(), afterHoursText: z.string().trim().max(200).nullable().optional(),
  remindMin: range([0, CARE.remind.maxMin]).optional(), yieldMin: range([CARE.yieldMin.min, CARE.yieldMin.max]).optional(), batchSec: range([CARE.batchSec.min, CARE.batchSec.max]).optional(),
  voiceListen: z.boolean().optional(),
  /** NC4 Email: chữ ký thư (≤ 500 ký tự) và bí danh nhận thư (≤ 10 địa chỉ hợp lệ, chữ thường); chỉ kênh email. */
  signature: z.string().max(EMAIL.signatureMax).nullable().optional(),
  mailAliases: z.array(MailAddressZ).max(EMAIL.aliasesMax).optional(),
})

export const InboxFilterZ = z.enum(['all', 'needs', 'mine', 'strangers', 'groups'])
export type InboxFilterT = z.infer<typeof InboxFilterZ>
/** NC4: lọc theo lý do chuyển người (đi kèm bộ lọc, không thay thế). */
export const InboxReasonZ = z.enum(HANDOFF_REASONS)

export const InboxThreadZ = z.object({
  id: z.string(), channelId: z.string(), channelKind: ChannelKindZ, channelName: z.string(), kind: z.enum(['direct', 'group']),
  /** Tên khách (riêng) hoặc tên nhóm. */
  title: z.string(), state: ThreadStateZ,
  /** Cần người: needs_human, limited, có nháp chờ duyệt hoặc tin gửi lỗi. */
  needsHuman: z.boolean(), stranger: z.boolean(), lastText: z.string().nullable(), lastAt: z.coerce.date().nullable(), unread: z.boolean(), assignee: UserRef.nullable(),
  /** Ảnh đại diện khách (tệp guest-uploads); null thì chữ cái đầu. */
  avatarFileId: z.string().nullable().default(null),
  /** GĐ 6E3: phòng của hội thoại nhóm (dòng phòng gộp mọi bot). */
  roomId: z.string().nullable().default(null),
  /** NC4: lý do của lần chuyển người đang mở (null: không có), nhãn tiếng Việt, đã nhắc người trực chưa. */
  reason: InboxReasonZ.nullable().default(null), reasonLabel: z.string().nullable().default(null), reminded: z.boolean().default(false),
})
export type InboxThreadT = z.infer<typeof InboxThreadZ>

/** GĐ 7 P2: một dòng Khách của bảng ⌘K — chỉ tên và kênh, không tin, không liên hệ. */
export const InboxSearchItemZ = InboxThreadZ.pick({ id: true, channelId: true, channelKind: true, channelName: true, kind: true, title: true })
  .extend({ spaceName: z.string().nullable() })
export type InboxSearchItemT = z.infer<typeof InboxSearchItemZ>

export const InboxMessageZ = z.object({
  id: z.string(), direction: z.enum(['in', 'out']),
  /** 'system': ghi chú tóm tắt tin tự động (GĐ 6E3). */
  sender: z.enum(['contact', 'bot', 'staff', 'system']),
  /** Tên khách (nhóm: tên thành viên), tên người trực; tin bot thì null (giao diện dùng linh vật). */
  senderName: z.string().nullable(), text: z.string().nullable(),
  file: z.object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number().int() }).nullable(),
  draft: z.boolean(), failed: z.boolean(), pending: z.boolean(), contactId: z.string().nullable(), createdAt: z.coerce.date(),
  /** Câu lỗi riêng của tin gửi lỗi (sendFailText). */
  failText: z.string().nullable().default(null),
  /** GĐ 6E3: tin bot trong phòng — bot nào nói (linh vật + tên trên bong bóng). */
  bot: BotRef.nullable().default(null),
  /** Nháp: người xem trực kênh của nháp (gửi/sửa/bỏ được). Nháp do bot kênh khác soạn trong phòng: false, web ẩn nút. */
  draftMine: z.boolean().default(true),
  /** NC4: tin thoại — trạng thái phiên âm, số giây, chữ phiên âm đã giải mã (null: không phải tin thoại). */
  voice: z.object({ state: z.enum(['pending', 'done', 'failed']), seconds: z.number().int().nullable(), transcript: z.string().nullable() }).nullable().default(null),
  /** NC4 Email: tiêu đề và thư mục của thư (kênh khác: null). */
  subject: z.string().nullable().default(null), mailFolder: MailFolderZ.nullable().default(null),
  /** NC4 Email: thư chỉ CC hộp (không có hộp trong Tới); tin không phải thư: null. */
  ccOnly: z.boolean().nullable().default(null),
})
export type InboxMessageT = z.infer<typeof InboxMessageZ>

export const InboxThreadDetailZ = InboxThreadZ.extend({
  contact: z.object({ id: z.string(), name: z.string(), firstSeenAt: z.coerce.date(), state: z.enum(['new', 'allowed', 'blocked']), avatarFileId: z.string().nullable() }).nullable(),
  /** NC8a: khách widget để lại tên/sđt/email và trang đang xem (địa chỉ không tham số); kênh khác null. */
  contactInfo: ContactInfoZ.nullable().default(null), lastPage: z.string().nullable().default(null),
  /** Thời hạn trả lời (kênh không có thời hạn: none). */
  replyWindow: ReplyWindowZ,
  bot: BotRef.nullable(), bots: z.array(BotRef), staff: z.array(UserRef),
  humanUntil: z.coerce.date().nullable(), overrideToday: z.boolean(),
  messages: z.array(InboxMessageZ), hasOlder: z.boolean(),
  /** GĐ 6E3: khối Phòng (hội thoại nhóm đã ghép phòng). */
  room: RoomZ.nullable().default(null),
  /** Nhóm chờ duyệt mà đã có phòng cùng nhóm trong space: "Vào phòng sẵn có <title>". */
  joinRoom: z.object({ title: z.string() }).nullable().default(null),
  /** NC4: thẻ chuyển người (dòng mở). summary/suggestedReply đã giải mã. */
  handoff: z.object({
    reason: InboxReasonZ, reasonLabel: z.string(), source: z.enum(['bot', 'system']), briefState: z.enum(['ready', 'pending', 'none']),
    createdAt: z.coerce.date(), summary: z.string().nullable(), suggestedReply: z.string().nullable(), afterHours: z.boolean(),
  }).nullable().default(null),
  /** NC4: giờ làm việc của kênh tại lúc xem; null nếu kênh chưa đặt giờ. */
  workHours: z.object({ inside: z.boolean(), openLabel: z.string() }).nullable().default(null),
  /** NC4 Email: người nhận thư trả lời (địa chỉ trả lời của thư khách mới nhất) và tiêu đề "Re: …"; kênh khác hoặc chưa có thư khách: null. */
  mailTo: z.object({ address: z.string(), subject: z.string() }).nullable().default(null),
})
export type InboxThreadDetailT = z.infer<typeof InboxThreadDetailZ>

export const InboxAlertZ = z.object({ threadId: z.string(), channelName: z.string(), kind: z.enum(['needs', 'stranger', 'group', 'limited', 'failed']), at: z.coerce.date() })
/** `needs`: số hội thoại Cần người (số trên mục Hội thoại khách của dải icon, GĐ 7A). */
/** `off`: công ty tắt Chăm sóc khách (NC4): giao diện ẩn mục, API channels.* trả FEATURE_OFF. */
export const InboxSummaryZ = z.object({ show: z.boolean(), off: z.boolean().default(false), unread: z.number().int(), needs: z.number().int(), alerts: z.array(InboxAlertZ) })
export type InboxSummaryT = z.infer<typeof InboxSummaryZ>

export const GuestTurnInputZ = z.object({ botId: z.string().min(1), channelThreadId: z.string().min(1), docsOnly: z.boolean(), text: z.string().min(1).max(60_000),
  /** GĐ 6E3: lượt trong phòng có bot khác → runtime bật pass_to_bot; available=false: tool trả ROOM_PASS_BLOCKED. */
  room: z.object({ peers: z.array(z.object({ botId: z.string(), name: z.string(), available: z.boolean() })).max(20) }).optional() })
export type GuestTurnInput = z.infer<typeof GuestTurnInputZ>
export type GuestTurnError = 'NO_BOT' | 'AGENT_ENGINE' | 'BUSY' | 'TIMEOUT' | 'RUN_FAILED' | 'BUDGET_EXCEEDED' | 'FEATURE_OFF'
/**
 * Bot cố ý im (tin rác, không cần trả lời): persona dặn viết đúng chuỗi này. Runtime đổi thành chữ rỗng kèm `silent: true`.
 * Chữ rỗng, không tệp, không handoff mà thiếu cờ này là lượt hỏng (apps/channels chuyển Cần người).
 */
export const GUEST_SILENT = '[im lặng]'
/** Chữ trả về là tín hiệu im: đúng GUEST_SILENT, cho phép thiếu ngoặc, hoa thường, dấu chấm cuối. */
export const isGuestSilent = (text: string) => /^\[?\s*im lặng\s*\]?\.?$/iu.test(text.trim())
export type GuestTurnResult =
  | { status: 'ok'; text: string; files: Array<{ fileId: string; name: string; mime: string; size: number }>; handoff: string | HandoffResult | null; tokens: number; silent?: boolean
      /** NC20: lượt chạy tạo ra câu trả lời (kênh dùng để gắn đánh giá bằng emoji). */
      runId?: string
      /** GĐ 6E3: bot gọi pass_to_bot (bot đích còn trả lời được lúc gọi). */
      pass?: { botId: string; note: string } | null
      /** NC6: dòng nguồn cho nhân viên khi khách không thấy nguồn. */
      sources?: string }
  | { status: 'error'; code: GuestTurnError }

export * from './care.ts'
