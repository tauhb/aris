export interface DictationBase { before: string; after: string }

/** Chụp ô soạn lúc bắt đầu nói: chữ trước và sau con trỏ. */
export function beginDictation(text: string, caret: number): DictationBase {
  return { before: text.slice(0, caret), after: text.slice(caret) }
}
/** Ghép chữ nói vào chỗ con trỏ, thêm khoảng trắng khi thiếu; trả cả vị trí con trỏ mới (cuối chữ nói). */
export function applyDictation(b: DictationBase, piece: string): { text: string; caret: number } {
  const p = piece.trim()
  if (!p) return { text: b.before + b.after, caret: b.before.length }
  const lead = b.before && !/\s$/.test(b.before) ? ' ' : ''
  const tail = b.after && !/^\s/.test(b.after) ? ' ' : ''
  const head = b.before + lead + p
  return { text: head + tail + b.after, caret: head.length }
}
