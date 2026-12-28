import type { LiveSet } from '../live/hub.ts'
import type { MailSendCtx } from '../email/store.ts'
import type { ParsedMail } from '../email/parse.ts'
export type ChannelKind = 'telegram' | 'zalo_personal' | 'zalo_bot' | 'slack' | 'lark' | 'messenger' | 'instagram' | 'zalo_oa' | 'web_widget' | 'email'
/** Tuỳ chọn gửi theo thời hạn trả lời (GĐ 6E2). humanAgent: Meta gửi `MESSAGE_TAG` + `HUMAN_AGENT` (người trực, 24 giờ – 7 ngày). */
export interface SendOpts { humanAgent?: boolean; /** NC5: số phần đã gửi xong ở lần thử trước; gửi tiếp từ phần này. */ skipParts?: number
  /** NC4 Email: thư khách để trả lời (outbox lấy trước khi gửi). */ mail?: MailSendCtx }
export interface ThreadRef { kind: 'direct' | 'group'; externalId: string }
/** Thẻ gửi ra Slack/Lark (chế độ Thành viên). `buttons[].value` là `<id channel_message>|<lựa chọn>`; `link` là nút mở aris. `done`: thẻ đã xử lý (không còn nút). */
export interface CardOut { title: string; body: string; buttons: Array<{ value: string; label: string; style?: 'primary' | 'danger' }>; link?: { label: string; url: string }; done?: string }
/** Thẻ hạ thành chữ cho kênh không có thẻ (Telegram/Zalo Thành viên): tiêu đề, nội dung, rồi link mở hội thoại trên aris (thẻ chờ xử lý). */
export const cardAsText = (c: CardOut) => `${c.title}\n${c.body}${c.link && !c.done ? `\nMở Aris để trả lời: ${c.link.url}` : ''}`
/** `file.id`: id tệp trong bảng file (outbox luôn truyền; Zalo Bot dựng link tạm theo id, thiếu thì từ chối; Telegram/Zalo cá nhân gửi `data`, bỏ qua id).
 *  Tuỳ chọn để test cũ của Telegram/Zalo cá nhân không phải sửa. */
export type OutMessage = { text: string } | { file: { id?: string; name: string; mime: string; data: Buffer }; caption?: string } | { card: CardOut }

/** Lỗi gửi có phân loại: temporary thì hàng đợi thử lại, permanent thì đánh failed ngay. Thông điệp không bao giờ chứa token hay URL. */
export class SendError extends Error {
  constructor(public kind: 'temporary' | 'permanent', public code: 'network' | 'rate' | 'upstream' | 'auth' | 'blocked' | 'gone' | 'bad_request' | 'window', message: string, public retryAfterMs?: number,
    /** Ghi vào channel_outbox.last_error thay cho code (vd "zalo:-201" để hộp thư hiện câu theo mã). Không chứa token/URL. */
    public detail?: string) {
    super(message)
  }
  /** NC5: tin nhiều phần lỗi giữa chừng: số phần đã đi (tính cả phần bỏ qua) và mã các phần gửi ở lần thử này, để thử lại không gửi trùng. */
  partsSent?: number
  sentIds?: string[]
}

/**
 * Gửi lần lượt các phần của một tin chữ, bắt đầu từ `opts.skipParts`. Lỗi giữa chừng được gắn `partsSent` (số phần đã đi, tính cả phần bỏ qua)
 * và `sentIds` (mã các phần đã gửi ở lần thử này) để hàng đợi thử lại không gửi trùng. `mapError`: đổi lỗi thô của nền tảng thành SendError như adapter vẫn làm.
 */
export async function eachPart<T>(parts: string[], opts: SendOpts | undefined, post: (part: string) => Promise<T>, idOf: (r: T) => string, mapError?: (e: unknown) => unknown): Promise<T[]> {
  const out: T[] = []
  for (let i = opts?.skipParts ?? 0; i < parts.length; i++) {
    try { out.push(await post(parts[i]!)) } catch (raw) {
      const e = mapError ? mapError(raw) : raw
      if (e instanceof SendError) { e.partsSent = i; e.sentIds = out.map(idOf) }
      throw e
    }
  }
  return out
}

/** Tra người trên nền tảng lỗi tạm: thử lại sau (tin sau), không coi là người lạ. */
export class LookupRetry extends Error {
  constructor(public code: string) { super(`tra người lỗi tạm: ${code}`); this.name = 'LookupRetry' }
}

export interface Inbound {
  thread: ThreadRef & { title?: string }
  from: { externalId: string; name: string; /** Tên tạm (nền tảng không gửi tên trong webhook): không ghi đè tên thật đã lấy. */ provisional?: boolean
    /** GĐ 6E3: nền tảng báo người gửi là bot (Slack bot_id, Lark sender_type app, Telegram is_bot). Chỉ ở tin nhóm. */
    automated?: boolean
    /** GĐ 6E3: mã tài khoản bot của người gửi để nhận ra bot aris: Telegram `@username` chữ thường; Lark App ID của app gửi (tra từ tin). */
    handle?: string }
  /** GĐ 6E3 (chỉ tin nhóm, chỉ khi có): tài khoản được nhắc theo thứ tự (Telegram `@username` chữ thường, Slack mã người, Zalo uid, Lark open_id theo app). */
  mentions?: string[]
  /** GĐ 6E3 (chỉ tin nhóm, chỉ khi có): tài khoản của tin được trả lời (Telegram `@username` của bot, Zalo uid). */
  replyTo?: string | null
  /** Mã tin của kênh, để bỏ tin trùng khi kênh gửi lại webhook. null: kênh không gửi mã (không chống trùng được, không gộp mọi tin vào một mã rỗng). */
  externalId: string | null
  text: string
  /** Riêng: luôn true. Nhóm: tin nhắc tên bot hoặc trả lời một tin của bot. */
  mentionsBot: boolean
  at: Date
  /** Tin lấy bù sau khi nối lại (Zalo cá nhân): cũ hơn CATCHUP.replyMs thì không cho bot trả lời. */
  catchUp?: boolean
  /** Ảnh/tệp khách gửi (GĐ 6E2): tải về sau khi ghi tin. */
  attachments?: Array<{ url: string; kind: 'image' | 'file' | 'audio'; name?: string } | { data: Buffer; kind: 'image' | 'file' | 'audio'; name: string; mime: string }>
  /** NC4 Email: thư gốc (đã phân tích) của tin. `hold`: thư cc_only/no_reply/stale (đến trước lúc bật lại sau khôi phục) chuyển người, không hẹn lượt bot. */
  /** `restored`: thư bị giữ sau khôi phục, kể cả khi `hold` mang lý do khác: không kích hoạt workflow, không nghe tin thoại. */
  mail?: ParsedMail & { folder: 'inbox'; ccOnly: boolean; hold: 'cc_only' | 'no_reply' | 'stale' | null; restored: boolean }
  /** NC8a: tệp widget khách đã tải lên (file.id, thư mục guest-uploads của bot kênh); ingest gắn mỗi tệp vào một tin vào riêng. */
  fileIds?: string[]
}
export type InboundEvent =
  | { type: 'message'; message: Inbound }
  | { type: 'joined_group'; thread: ThreadRef & { title: string } }
  | { type: 'left_group'; thread: ThreadRef }
  /** Chủ tài khoản gõ từ điện thoại vào một hội thoại khách (Zalo cá nhân): ghi như người trực trả lời, bot im 10 phút. */
  | { type: 'own_message'; thread: ThreadRef; externalId: string; text: string; at: Date
      /** Echo không cho biết app nào gửi (Meta thiếu app_id): tin aris đang gửi trong 2 phút trước thì coi là echo của aris (như Zalo OA). */
      appUnknown?: boolean
      /** NC4 Email: thư trong thư mục Đã gửi (người trực trả lời từ hộp thư). */
      mail?: ParsedMail
      /** N1: câu trả lời trước lúc bật lại sau khôi phục, có được do đọc bù (thư Đã gửi, tin Zalo OA); webhook gửi lại thì không gắn. */
      restored?: boolean }
  /** Bấm nút trên thẻ (Slack/Lark). `value` là `<id channel_message>|<lựa chọn>`; `messageExternalId` là mã tin thẻ trên kênh. */
  | { type: 'action'; thread: ThreadRef; from: { externalId: string; name: string }; value: string; messageExternalId: string; at: Date
      /** Trả lời riêng người bấm (Slack: ephemeral; Lark: toast). */
      respond?(text: string): void }
  /** NC20: người dùng thả/gỡ cảm xúc lên một tin. `emoji` giữ mã gốc của nền tảng (Telegram: unicode; Slack: tên; Lark: emoji_type). `thread` không có ở Lark (sự kiện không báo hội thoại). */
  | { type: 'reaction'; platform: 'telegram' | 'slack' | 'lark'; thread?: ThreadRef; externalMessageId: string; emoji: string; added: boolean; from: { externalId: string; name: string }; at: Date }

/** Kênh Zalo đang giữ kết nối ở tiến trình này (ZaloManager): phần LiveSet mã 6D2 dùng (adapter, drop; không cần held). */
export type ZaloLive = Pick<LiveSet, 'adapter' | 'drop'>

/** Nơi bộ nối đẩy sự kiện vào (ingest). Kênh dùng webhook (Telegram) không dùng sink; kênh giữ kết nối (Zalo cá nhân, 6D2) đẩy mọi tin vào đây. */
export type InboundSink = (e: InboundEvent) => Promise<void>

/** Bộ nối một kênh. Kênh webhook (Telegram): tin vào đi qua webhook rồi `ingest`, `start` chỉ đặt webhook và bỏ qua sink.
 *  Kênh giữ kết nối (Zalo cá nhân): `start(sink)` mở kết nối và gọi sink cho từng sự kiện; phiên mới do ZaloManager ghi lại. */
export interface ChannelAdapter {
  readonly kind: ChannelKind
  /** Kiểm đăng nhập; trả tên hiển thị của tài khoản kênh và mã tham chiếu (@username). */
  verify(): Promise<{ externalRef: string; name: string; /** NC20: quyền đã cấp (Slack, từ header x-oauth-scopes của auth.test); null: nền tảng không báo. */ grantedScopes?: string[] | null }>
  start(sink: InboundSink): Promise<void>
  stop(): Promise<void>
  /** partIds: mã MỌI phần khi bộ nối cắt tin thành nhiều phần (Meta): outbox lưu hết để nhận ra echo của từng phần là của aris. */
  send(thread: ThreadRef, message: OutMessage, opts?: SendOpts): Promise<{ externalId: string; partIds?: string[] }>
  leave(thread: ThreadRef): Promise<void>
  /** Sửa tin đã gửi (thẻ đã xử lý: bỏ nút, ghi trạng thái). Chỉ Slack/Lark. */
  update?(thread: ThreadRef, externalId: string, message: OutMessage): Promise<void>
  /**
   * Email ĐÃ XÁC MINH của người nhắn (chữ thường), null nếu không có/không có quyền/chưa xác minh. Chỉ Slack/Lark.
   * Lỗi tạm của nền tảng (mạng, 5xx, giới hạn tốc độ): ném LookupRetry, không trả null (null là "không phải thành viên").
   */
  userEmail?(userId: string): Promise<string | null>
  /** Trả lời riêng người vừa bấm nút (không lỗi ra ngoài). Chỉ Slack/Lark. */
  /** Tên và ảnh đại diện khách (Messenger/Instagram/Zalo OA). null: không có/không có quyền. Lỗi tạm: ném LookupRetry. */
  profile?(userId: string): Promise<{ name: string; avatarUrl: string | null } | null>
  /** Telegram: đổi file_id thành URL tải (chứa token: chỉ dùng cục bộ để tải, không log, không lưu). null: không lấy được. */
  fileUrl?(fileId: string): Promise<string | null>
  answerAction?(a: { thread: ThreadRef; from: { externalId: string } }, text: string): Promise<void>
}
