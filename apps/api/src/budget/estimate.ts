/** Ước tính một lời gọi model để giữ chỗ ngân sách (GĐ 3 đợt 3). Gần đúng, chỉ dùng cho phần giữ; tiền thật theo usage. */
import type { CallEstimate } from '@aris/db'

export const DEFAULT_OUTPUT = 8192

type Message = { content?: unknown; reasoning_content?: unknown; tool_calls?: Array<{ function?: { name?: unknown; arguments?: unknown } }> }

const length = (v: unknown) => (typeof v === 'string' ? v.length : 0)
/** Chỉ đếm chữ: ảnh base64 không tính theo độ dài. */
const contentChars = (c: unknown) => (Array.isArray(c) ? c.reduce((n: number, p) => n + length((p as { text?: unknown })?.text), 0) : length(c))
const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined)

/**
 * `declared`: header `x-aris-max-output` của bridge (số dsh thật sự khai, hoặc `none`). pi-ai luôn tự điền max_tokens rất lớn
 * nên không tin số trong body khi có header; header cũng không hạ được phần giữ xuống dưới min(8192, body).
 */
export function estimateRequest(body: Record<string, unknown>, declared: string | undefined): CallEstimate {
  let chars = body.tools ? JSON.stringify(body.tools).length : 0
  for (const m of (Array.isArray(body.messages) ? body.messages : []) as Message[]) {
    chars += contentChars(m?.content) + length(m?.reasoning_content)
    for (const t of m?.tool_calls ?? []) chars += length(t.function?.name) + length(t.function?.arguments)
  }
  const inBody = positive(body.max_completion_tokens) ?? positive(body.max_tokens)
  const floor = Math.min(DEFAULT_OUTPUT, inBody ?? DEFAULT_OUTPUT)
  const said = positive(Number(declared))
  const outputTokens = declared === 'none' ? floor : said ? Math.max(said, floor) : inBody ?? DEFAULT_OUTPUT
  return { inputTokens: Math.ceil((chars / 4) * 1.2), outputTokens }
}
