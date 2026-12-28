import { useEffect, useRef } from 'react'

/** Ý định chờ trang đích làm (GĐ 7 P2): bảng ⌘K chọn "Lịch việc mới"/"Skill mới" thì đi tới trang rồi trang tự mở luồng tạo có sẵn.
 *  NC23a: có thể kèm `draft` (từ menu Thêm trên tin) để trình sửa mở với giá trị điền sẵn. ⌘K không có `draft`. */
export type Intent =
  | { kind: 'new-routine'; draft?: { botId: string; name: string; instruction: string } }
  | { kind: 'new-skill'; draft?: { name: string; description: string; body: string; botId: string } }
let pending: Intent | null = null
const subs = new Set<() => void>()
export function requestIntent(i: Intent) { pending = i; for (const f of subs) f() }
/** Trang đích gọi: khi `ready` (dữ liệu cần đã tải) và đang có ý định loại `kind` thì chạy `run` một lần, kèm ý định (có thể có `draft`). */
export function useIntent<K extends Intent['kind']>(kind: K, run: (i: Extract<Intent, { kind: K }>) => void, ready: boolean) {
  const latest = useRef(run); latest.current = run
  useEffect(() => {
    const take = () => {
      if (ready && pending?.kind === kind) { const i = pending as Extract<Intent, { kind: K }>; pending = null; latest.current(i) }
    }
    take(); subs.add(take)
    return () => { subs.delete(take) }
  }, [kind, ready])
}
