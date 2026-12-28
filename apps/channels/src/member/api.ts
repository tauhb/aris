/**
 * Hợp đồng với API nội bộ (apps/api `/internal/member/*`, Task 7). `userId` chỉ đến từ khớp email đã xác minh trong space của kênh;
 * API kiểm lại mỗi lần: dòng channel_member_link đúng kênh + externalUserId + userId, người còn ở space và công ty.
 */
/** `channelThreadId`: hội thoại kênh (channel_thread.id) nơi tin tới; API chỉ lái lượt đang chạy từ đúng kênh + tài khoản + hội thoại này. */
export interface MemberSendP { channelId: string; externalUserId: string; userId: string; channelThreadId: string; text: string; clientNonce: string; via: 'slack' | 'lark' | 'telegram' | 'zalo_bot' | 'zalo_personal'
  /** GĐ 6E3: lượt phòng (chủ phòng) — API kiểm phòng Thành viên, chủ phòng = userId, hội thoại thuộc phòng và kênh. */
  roomId?: string
  /** GĐ 6E3 Task 6B: lượt của bot được chuyển ở phòng Thành viên — id ghi chú chuyển lượt (channel_message hệ thống có đích = kênh này); API cho kênh không phải bot chính. */
  passId?: string }
/** `runId` vắng khi `duplicate: true` mà tin cũ không gắn lượt. */
export interface MemberSendR { threadId: string; runId?: string; messageId: string; eventSeq: number; botId: string; duplicate: boolean }
export type MemberAnswerP = { channelId: string; externalUserId: string; userId: string; botId: string; cardId: string; runId: string }
  & ({ kind: 'approval'; decision: 'once' | 'deny' } | { kind: 'ask'; answer: string })
/** NC17: lệnh /moi, /phien trong tin nhắn riêng; `text` là câu đáp cố định để gửi lại người nhắn. */
export interface MemberSessionP { channelId: string; externalUserId: string; userId: string; op: 'new' | 'status' }
export interface MemberApi { send(p: MemberSendP): Promise<MemberSendR>; answer(p: MemberAnswerP): Promise<void>; session(p: MemberSessionP): Promise<{ text: string }> }

export type MemberErrorCode = 'NOT_MEMBER' | 'NO_BOT' | 'NOT_FOUND' | 'BUSY' | 'INTERNAL'
/** Lỗi API: NOT_MEMBER (người không còn ở space/không gắn) → gỡ gắn + từ chối; NO_BOT → báo một câu cố định; NOT_FOUND (kênh không còn ở chế độ Thành viên/không nối, hay thẻ không thuộc lượt) → bỏ; khác → ném để Slack/Lark không mất tin. */
export class MemberApiError extends Error {
  constructor(public code: MemberErrorCode, message: string) { super(message); this.name = 'MemberApiError' }
}

const KNOWN = new Set<MemberErrorCode>(['NOT_MEMBER', 'NO_BOT', 'NOT_FOUND', 'BUSY'])

export function httpMemberApi(url: string, secret: string, f: typeof fetch = fetch): MemberApi {
  const call = async <T>(path: string, body: unknown, timeoutMs = 30_000): Promise<T> => {
    let res: Response
    try {
      res = await f(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': secret }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
    } catch { throw new MemberApiError('INTERNAL', 'API chưa chạy') }
    const j = await res.json().catch(() => ({})) as { code?: string }
    if (!res.ok) {
      const code = (KNOWN.has(j.code as MemberErrorCode) ? j.code : 'INTERNAL') as MemberErrorCode
      // Không đưa thông điệp của API vào lỗi (có thể chứa dữ liệu người dùng): chỉ mã và HTTP status.
      throw new MemberApiError(code, `API trả ${res.status}`)
    }
    return j as T
  }
  return {
    send: async (p) => {
      const r = await call<Partial<MemberSendR>>('/internal/member/message', p)
      if (typeof r.threadId !== 'string' || typeof r.messageId !== 'string' || typeof r.botId !== 'string' || typeof r.eventSeq !== 'number' || typeof r.duplicate !== 'boolean'
        || (r.runId !== undefined && typeof r.runId !== 'string')) throw new MemberApiError('INTERNAL', 'API trả sai dạng')
      return r as MemberSendR
    },
    answer: async (p) => { await call('/internal/member/answer', p) },
    session: async (p) => {
      const r = await call<{ text?: unknown }>('/internal/member/session', p, 60_000)
      if (typeof r.text !== 'string') throw new MemberApiError('INTERNAL', 'API trả sai dạng')
      return { text: r.text }
    },
  }
}
