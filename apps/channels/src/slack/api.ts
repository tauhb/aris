import { SendError } from '../adapters/types.ts'

/** Câu tiếng Việt cho lỗi lúc nối. */
export const SLACK_HINTS: Record<string, string> = {
  invalid_auth: 'Bot token không hợp lệ (cần token bắt đầu bằng xoxb-)',
  not_authed: 'Thiếu Bot token',
  account_inactive: 'App đã bị gỡ khỏi workspace, cài lại app',
  token_revoked: 'Token đã bị thu hồi, cài lại app rồi chép token mới',
  not_allowed_token_type: 'App token phải là token cấp app (xapp-) có quyền connections:write',
  missing_scope: 'App thiếu quyền. Tạo lại app bằng manifest có sẵn rồi cài lại',
}
/** Mã lỗi nghĩa là token hỏng: kênh "Mất kết nối" (auth), không nối lại. */
export const SLACK_AUTH = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired'])

/** Lỗi Web API. Thông điệp chỉ có mã lỗi của Slack (không token, không URL, không thân phản hồi). */
export class SlackError extends Error {
  constructor(public code: string, public retryAfterMs?: number) { super(`slack ${code}`); this.name = 'SlackError' }
}
/** Mã lỗi Slack trả về chỉ gồm chữ thường, số, gạch dưới; khác thế thì không đưa vào lỗi/log. */
const safeCode = (c: unknown) => (typeof c === 'string' && /^[a-z0-9_]{1,64}$/.test(c) ? c : 'unknown_error')

export class SlackApi {
  constructor(private o: { token: string; apiUrl: string; fetch?: typeof fetch }) {}
  /** form=true cho các method kiểu GET (users.info). Token chỉ trong header Authorization. */
  async call<T>(method: string, body: Record<string, unknown> = {}, form = false): Promise<T> {
    return (await this.callWithScopes<T>(method, body, form)).json
  }
  /** Như `call`, kèm quyền đã cấp đọc từ header `x-oauth-scopes` (chỉ auth.test có; thiếu header → null). */
  async callWithScopes<T>(method: string, body: Record<string, unknown> = {}, form = false): Promise<{ json: T; scopes: string[] | null }> {
    let res: Response
    try {
      res = await (this.o.fetch ?? fetch)(`${this.o.apiUrl}/${method}`, {
        method: 'POST', signal: AbortSignal.timeout(20_000),
        headers: { authorization: `Bearer ${this.o.token}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
        body: form ? new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString() : JSON.stringify(body),
      })
    } catch { throw new SlackError('network') }
    if (res.status === 429) {
      const s = Number(res.headers.get('retry-after'))
      throw new SlackError('ratelimited', (Number.isFinite(s) && s > 0 ? Math.min(s, 3600) : 30) * 1000)
    }
    if (res.status >= 500) throw new SlackError('upstream')
    const j = await res.json().catch(() => null) as ({ ok?: boolean; error?: string } & T) | null
    if (!j?.ok) throw new SlackError(j?.error ? safeCode(j.error) : `http_${res.status}`)
    const h = res.headers.get('x-oauth-scopes')
    const scopes = h === null ? null : h.split(',').map((x) => x.trim()).filter(Boolean)
    return { json: j as T, scopes }
  }
}

/** Lỗi gọi Slack lúc gửi → SendError có phân loại cho hàng đợi. */
export function slackSendError(e: unknown): SendError {
  const code = e instanceof SlackError ? e.code : 'network'
  if (code === 'ratelimited') return new SendError('temporary', 'rate', 'Slack giới hạn tốc độ', (e as SlackError).retryAfterMs)
  if (SLACK_AUTH.has(code)) return new SendError('permanent', 'auth', 'Slack từ chối token')
  if (code === 'not_in_channel') return new SendError('permanent', 'gone', 'Bot chưa được mời vào kênh này')
  if (code === 'channel_not_found') return new SendError('permanent', 'gone', 'Không tìm thấy kênh Slack này (đã xoá hoặc bot không thấy)')
  if (code === 'is_archived') return new SendError('permanent', 'gone', 'Kênh Slack này đã được lưu trữ')
  if (code === 'network' || code === 'upstream') return new SendError('temporary', code, 'Chưa gọi được Slack')
  return new SendError('permanent', 'bad_request', 'Slack không nhận tin')
}
