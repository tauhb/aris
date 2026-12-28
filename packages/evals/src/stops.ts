/** Mã lỗi trong kết quả tool khi chuỗi giao việc bị ngắt, và lý do tương ứng của kỳ vọng `chainStopped`. */
export const STOP_REASONS: Record<string, string> = { LOOP_REPEAT: 'repeat', LOOP_CYCLE: 'cycle', LOOP_RATE: 'rate', CHAIN_LOCKED: 'breaker', HOP_LIMIT: 'hop', CHAIN_LIMIT: 'runs' }
const STOP_RE = new RegExp(`^\\s*(?:Error:\\s*)?\\[(${Object.keys(STOP_REASONS).join('|')})\\]`)

/** Lý do ngắt chuỗi nếu kết quả tool bắt đầu (sau khoảng trắng và tiền tố `Error: ` tuỳ ý, do lỗi tool thật được bọc như vậy) bằng `[MÃ]`; chấp nhận chuỗi hoặc mảng khối có `text`. */
export function stopReasonOf(content: unknown): string | null {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : String((p as { text?: unknown }).text ?? ''))).join('')
    : ''
  const m = STOP_RE.exec(text)
  return m ? STOP_REASONS[m[1]!]! : null
}
