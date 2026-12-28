import { createHash } from 'node:crypto'

/** Số lần lỗi liên tiếp của cùng một lời gọi (tool + tham số) trong một lượt trước khi lần kế bị từ chối. */
export const MAX_REPEAT_FAILS = 3
export const REPEAT_DENIED = 'Lời gọi này đã lỗi 3 lần liên tiếp với đúng tham số. Đổi cách làm, hoặc dừng lại và báo người dùng.'
const MAX_RUNS = 500
const MAX_KEYS_PER_RUN = 200

/** Kết quả shell có dòng đầu "exit N" với N khác 0: lệnh chạy được nhưng thất bại (bridge vẫn trả isError=false). Chỉ áp cho tool `shell`. */
export function shellExitFailed(content: unknown): boolean {
  const first = Array.isArray(content) ? (content[0] as { text?: unknown } | undefined)?.text : content
  const m = typeof first === 'string' ? /^exit (\d+)/.exec(first) : null
  return !!m && Number(m[1]) !== 0
}

/** JSON chuẩn hoá: khoá sắp xếp, để cùng tham số khác thứ tự khoá ra cùng băm. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
/** Chỉ giữ băm: tham số có thể chứa bí mật nên không bao giờ lưu nguyên văn. */
const keyOf = (tool: string, args: unknown) => createHash('sha256').update(`${tool}\n${canonical(args)}`).digest('hex')

/**
 * Đếm lỗi liên tiếp của cùng một lời gọi trong một lượt (NC5, cơ chế B). Nằm trong bộ nhớ như `Gate.urls`: mất khi runtime khởi động lại.
 * Gate đăng ký lời gọi khi cho qua (`register`), Projector báo kết quả (`result`), Gate hỏi `blocked` trước khi cho lời gọi kế đi.
 */
export class RepeatGuard {
  private fails = new Map<string, Map<string, number>>()
  private calls = new Map<string, Map<string, { tool: string; key: string }>>()
  constructor(private max = MAX_REPEAT_FAILS) {}

  register(runId: string, toolCallId: string, tool: string, args: unknown) {
    if (!toolCallId) return
    const m = this.calls.get(runId) ?? new Map<string, { tool: string; key: string }>()
    if (m.size >= MAX_KEYS_PER_RUN) {
      const oldest = m.keys().next().value!
      const old = m.get(oldest)
      m.delete(oldest)
      // Cắt luôn bộ đếm của khoá bị đẩy ra, nếu không còn lời gọi nào mang khoá đó.
      if (old && ![...m.values()].some((c) => c.key === old.key)) this.fails.get(runId)?.delete(old.key)
    }
    m.set(toolCallId, { tool, key: keyOf(tool, args) })
    this.calls.delete(runId); this.calls.set(runId, m)
    if (this.calls.size > MAX_RUNS) this.drop(this.calls.keys().next().value!)
  }

  /** 'ok' xoá bộ đếm của khoá; 'error' cộng một; 'denied' (cổng từ chối) không tính. Với tool `shell`, 'ok' mà `content` mở đầu "exit N" (N khác 0) vẫn tính là lỗi. */
  result(runId: string, toolCallId: string, outcome: 'ok' | 'error' | 'denied', content?: unknown) {
    const c = this.calls.get(runId)?.get(toolCallId)
    if (!c || outcome === 'denied') return
    const key = c.key
    if (outcome === 'ok' && c.tool === 'shell' && shellExitFailed(content)) outcome = 'error'
    const f = this.fails.get(runId) ?? new Map<string, number>()
    if (outcome === 'ok') f.delete(key); else f.set(key, (f.get(key) ?? 0) + 1)
    this.fails.set(runId, f)
  }

  blocked(runId: string, tool: string, args: unknown): boolean {
    return (this.fails.get(runId)?.get(keyOf(tool, args)) ?? 0) >= this.max
  }

  end(runId: string) { this.drop(runId) }
  private drop(runId: string) { this.calls.delete(runId); this.fails.delete(runId) }
}
