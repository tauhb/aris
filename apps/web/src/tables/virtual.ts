/** Cuộn ảo: Lưới chỉ dựng các dòng đang thấy cộng `overscan` dòng đệm mỗi phía. Độ cao dòng cố định. */
export const ROW_HEIGHT = 36
export const VIRTUAL_FROM = 200

/** Khoảng dòng cần dựng `[start, end)`. Cuộn tới đâu cũng nằm trong `[0, count]`. */
export function visibleRange(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 10): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewport)) / rowHeight)
  return { start: Math.max(0, Math.min(count, first - overscan)), end: Math.max(0, Math.min(count, last + overscan)) }
}
