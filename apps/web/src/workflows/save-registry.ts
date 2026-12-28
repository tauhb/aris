// Đếm lần lưu bản nháp đang bay theo workflow, kể cả khi Editor đã đóng (rời canvas lúc còn bản chưa lưu).
// Mở lại canvas thì đợi hết lần lưu mới dựng Editor, tránh thấy đồ và revision cũ.
import { useSyncExternalStore } from 'react'

const inflight = new Map<string, number>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

/** Bọc một lần lưu: đăng ký lúc bắt đầu, bỏ đăng ký khi xong (thành công hay lỗi). */
export async function trackSave<T>(id: string, run: () => Promise<T>): Promise<T> {
  inflight.set(id, (inflight.get(id) ?? 0) + 1); emit()
  try { return await run() } finally {
    const n = (inflight.get(id) ?? 1) - 1
    if (n <= 0) inflight.delete(id); else inflight.set(id, n)
    emit()
  }
}

export function useSaving(id: string): boolean {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => (inflight.get(id) ?? 0) > 0, () => false)
}
