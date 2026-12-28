import { ORPCError } from '@orpc/server'
import { PUBLIC_ERROR_STATUS, type PublicErrorCode } from '@aris/contracts/public-api'

export function apiError(code: PublicErrorCode, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code, message } }), { status: PUBLIC_ERROR_STATUS[code], headers: { 'content-type': 'application/json; charset=utf-8', ...headers } })
}

const MAP: Record<string, PublicErrorCode> = { BAD_REQUEST: 'bad_request', NOT_FOUND: 'not_found', FORBIDDEN: 'forbidden', CONFLICT: 'conflict', PRECONDITION_FAILED: 'conflict', UNAUTHORIZED: 'unauthorized', TOO_MANY_REQUESTS: 'rate_limited', PAYLOAD_TOO_LARGE: 'too_large' }
export const FALLBACK: Record<PublicErrorCode, string> = { bad_request: 'Yêu cầu không hợp lệ.', not_found: 'Không tìm thấy.', forbidden: 'Mức khoá không đủ cho thao tác này.', conflict: 'Không làm được lúc này.', unauthorized: 'Khoá API không hợp lệ, đã hết hạn hoặc đã bị thu hồi.', too_large: 'Nội dung quá lớn.', rate_limited: 'Gọi quá nhanh, thử lại sau.', internal: 'Lỗi máy chủ, thử lại sau.', bot_unsupported: 'Bot này không chạy được qua API.', team_partial: 'Đội đã có một phần trong space.', model_unmatched: 'Space chưa có model nào cho bot trong tệp.', busy: 'Bot đang chạy, đợi xong rồi mở phiên mới.' }

export class ApiFail extends Error { constructor(readonly code: PublicErrorCode, message?: string) { super(message ?? FALLBACK[code]) } }

/** Đổi lỗi nghiệp vụ (ORPCError) sang phong bì công khai; lỗi lạ thành internal, không lộ chi tiết. */
export function toApiError(e: unknown): Response {
  if (e instanceof ApiFail) return apiError(e.code, e.message)
  if (e instanceof ORPCError) {
    const code = MAP[e.code] ?? 'internal'
    return apiError(code, code === 'internal' ? FALLBACK.internal : (e.message && e.message !== e.code ? e.message : FALLBACK[code]))
  }
  console.error(`[v1] ${(e as Error)?.name}: ${(e as Error)?.message}`)
  return apiError('internal', FALLBACK.internal)
}
