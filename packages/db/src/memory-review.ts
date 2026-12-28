import { newItemId, type MemoryItem } from './memory.ts'

/** Người ghi của lượt rà memory (GĐ 5F). Mục tự nhớ nhận ra bằng tiền tố này; người sửa tay thì `by` đổi thành người đó. */
export const reviewBy = (botId: string) => `review:${botId}`
export const isReviewBy = (by: string | undefined): boolean => !!by?.startsWith('review:')

/** add: id mục vừa tạo; update: text là bản mới, before là bản cũ; delete: text là nội dung đã xoá. exp: hạn đặt kèm (NC7). */
export interface ReviewOp { op: 'add' | 'update' | 'delete'; id: string; text: string; before?: string; exp?: string }

/** Thẻ `memory_saved` trong thread. `id` trùng id tin chứa thẻ để memory.undoReview tìm lại; `undone` sau khi hoàn tác; `batchId`: lô nhật ký của lần ghi (NC7). */
export interface MemorySavedCard {
  kind: 'memory_saved'; id: string; botId: string; revisionBefore: number; revisionAfter: number
  ops: ReviewOp[]; ownerUserId: string; undone?: boolean; batchId?: string
}

const isOp = (o: unknown): o is ReviewOp => {
  const x = o as Partial<ReviewOp> | null
  return !!x && (x.op === 'add' || x.op === 'update' || x.op === 'delete') && typeof x.id === 'string' && typeof x.text === 'string'
    && (x.op !== 'update' || typeof x.before === 'string')
}

export function isMemorySavedCard(c: unknown): c is MemorySavedCard {
  const x = c as Partial<MemorySavedCard> | null
  return !!x && x.kind === 'memory_saved' && typeof x.id === 'string' && typeof x.botId === 'string' && typeof x.ownerUserId === 'string'
    && Array.isArray(x.ops) && x.ops.every(isOp)
}

/**
 * Đảo các thao tác của một lượt rà trên bản hiện tại, từ thao tác cuối về đầu:
 * add → xoá mục nếu còn và vẫn là tự nhớ; update → trả `before` nếu mục vẫn là tự nhớ và nội dung vẫn là bản lượt rà ghi;
 * delete → thêm lại nếu chưa có mục cùng nội dung (id cũ đã bị dùng thì lấy id mới). Mục trả lại mang người ghi là lượt rà.
 */
export function undoReviewItems(items: MemoryItem[], ops: ReviewOp[], botId: string, at = new Date().toISOString()): { items: MemoryItem[]; changed: number } {
  let out = items.map((i) => ({ ...i }))
  let changed = 0
  const by = reviewBy(botId)
  for (const o of [...ops].reverse()) {
    const cur = out.find((i) => i.id === o.id)
    if (o.op === 'add') {
      if (cur && isReviewBy(cur.by)) { out = out.filter((i) => i !== cur); changed++ }
    } else if (o.op === 'update') {
      if (cur && isReviewBy(cur.by) && cur.text === o.text && o.before !== undefined) { cur.text = o.before; cur.by = by; cur.at = at; changed++ }
    } else if (!out.some((i) => i.text === o.text)) {
      out.push({ id: cur ? newItemId(out.map((i) => i.id)) : o.id, text: o.text, by, at })
      changed++
    }
  }
  return { items: out, changed }
}
