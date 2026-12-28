/**
 * Hình Lark mà aris dùng, tách khỏi SDK (`@larksuiteoapi/node-sdk` chỉ import ở `sdk.ts`). Bản thật: `larkSdkClient()`; test: `FakeLark` (@aris/testkit).
 * Mọi lỗi ném ra từ LarkClient mang `name: 'LarkError'`, `code` (mã số Lark) và `kind`; bên dùng đọc theo trường (không `instanceof`) để FakeLark
 * (không import được mã apps/channels) ném cùng hình.
 */
export type LarkDomain = 'lark' | 'feishu'
/** App ID mà WSClient của SDK 1.74.0 nhận (`cli_` + 16 hex; khác thì `start()` chỉ log rồi im lặng, không báo lỗi). */
export const LARK_SDK_APP_ID = /^cli_[0-9a-fA-F]{16}$/
export interface LarkCreds { appId: string; appSecret: string; domain: LarkDomain }
export interface LarkRawMessage {
  messageId: string; chatId: string; chatType: 'p2p' | 'group'; senderOpenId: string; senderType: string; messageType: string; content: string
  mentions: Array<{ key: string; openId: string; name: string }>; createTime: number; parentId?: string
}
/** `value`: chuỗi `<id>|<lựa chọn>` lấy từ `value.v` của nút (bản thật đã bóc, chưa kiểm định dạng). */
export interface LarkRawAction { operatorOpenId: string; openMessageId: string; chatId: string; value: string }
/** NC20: thả/gỡ cảm xúc lên tin. Sự kiện không có chat_id. `operatorType`: 'user' hoặc 'app' (reaction của app/bot). */
export interface LarkRawReaction { messageId: string; emojiType: string; operatorOpenId: string; operatorType: string; /** event_id của sự kiện (chống giao lại); thiếu thì không chống trùng. */ eventId?: string }
export interface LarkHandlers {
  /** Trả về là ack: bộ nối tự giới hạn thời gian (Lark chờ ack ~3 giây). */
  message(m: LarkRawMessage): Promise<void>
  /** Trả về là phản hồi callback của thẻ (toast chỉ người bấm thấy). */
  action(a: LarkRawAction): Promise<{ toast?: string }>
  /** Thả (added) hoặc gỡ cảm xúc; trả về là ack. */
  reaction(r: LarkRawReaction, added: boolean): Promise<void>
  ready(): void
  /** Kết nối dài đóng sau khi đã sẵn sàng (một lần mỗi kết nối). */
  closed(e: { kind: 'network' | 'auth'; code: string }): void
}
export interface LarkApi {
  /** open_id và tên app của bot. App chưa bật Bot / chưa phát hành: LarkError mã -1 (bad_request). */
  botInfo(): Promise<{ openId: string; name: string }>
  sendText(chatId: string, text: string): Promise<string>
  sendCard(chatId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
  uploadImage(data: Buffer): Promise<string>; sendImage(chatId: string, imageKey: string): Promise<string>
  uploadFile(name: string, data: Buffer): Promise<string>; sendFile(chatId: string, fileKey: string): Promise<string>
  /** Email ĐÃ XÁC MINH (email doanh nghiệp do tenant cấp), chữ thường; null nếu không có/không có quyền/lỗi. */
  userEmail(openId: string): Promise<string | null>
  /** Tên hiển thị người dùng (contact.v3); null nếu không có quyền/lỗi. */
  userName(openId: string): Promise<string | null>
  leaveChat(chatId: string): Promise<void>
  /**
   * GĐ 6E3: App ID của app đã gửi tin (im/v1/messages/:id trả sender.id với id_type app_id). null: người gửi không phải app.
   * Lỗi (mạng, thiếu quyền): ném. Tuỳ chọn (Lark giả cũ không có): thiếu thì tin app trong nhóm bị bỏ.
   */
  messageSenderApp?(messageId: string): Promise<string | null>
}
export interface LarkClient { api(c: LarkCreds): LarkApi; connect(c: LarkCreds, h: LarkHandlers): Promise<{ close(): void }> }

/** Lỗi API Lark có mã số; không bao giờ mang thông điệp gốc (có thể chứa URL/token). */
export class LarkError extends Error {
  constructor(public code: number, public kind: 'auth' | 'rate' | 'gone' | 'upstream' | 'bad_request' | 'network') { super(`lark ${code}`); this.name = 'LarkError' }
}
export type LarkErrorKind = LarkError['kind']
/** Đọc lỗi theo trường (LarkError thật hoặc object cùng hình của FakeLark); không phải lỗi Lark → null. */
export const asLarkError = (e: unknown): { code: number; kind: LarkErrorKind } | null => {
  const x = e as { name?: unknown; code?: unknown; kind?: unknown } | null
  return x && x.name === 'LarkError' && typeof x.code === 'number' && typeof x.kind === 'string' ? { code: x.code, kind: x.kind as LarkErrorKind } : null
}

/**
 * Mã lỗi Lark (tài liệu "Server error codes" + mã IM v1): token/app hỏng → auth; giới hạn tốc độ → rate; bot không ở nhóm/tin bị xoá → gone.
 * 99991661/99991668: thiếu/sai định dạng token; 99991663/99991664/99991665: tenant/app token không hợp lệ; 99991671: token sai loại;
 * 10003: app không hợp lệ/chưa phát hành; 10014: app secret sai. 99991400: quá tần suất; 230020: quá tần suất nhóm.
 * 230002: bot không ở nhóm; 230011: tin đã thu hồi → gone. 230001 (tham số/nội dung sai) → bad_request, không phải "bot chưa ở nhóm".
 */
export const LARK_AUTH_CODES = new Set([99991661, 99991663, 99991664, 99991665, 99991668, 99991671, 10003, 10014])
export const LARK_RATE_CODES = new Set([99991400, 230020])
export const LARK_GONE_CODES = new Set([230002, 230011])
export const larkErrorKind = (code: number): LarkErrorKind =>
  LARK_AUTH_CODES.has(code) ? 'auth' : LARK_RATE_CODES.has(code) ? 'rate' : LARK_GONE_CODES.has(code) ? 'gone' : code >= 500 && code < 600 ? 'upstream' : 'bad_request'
