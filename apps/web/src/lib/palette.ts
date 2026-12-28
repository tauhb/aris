import { useSyncExternalStore } from 'react'

/** Bảng ⌘K đang mở hay không (GĐ 7 P2): phím tắt, gợi ý ⌘K ở ô tìm cột, nút kính lúp điện thoại cùng mở một bảng. */
let open = false
const subs = new Set<() => void>()
const set = (v: boolean) => { if (open !== v) { open = v; for (const f of subs) f() } }
export const openPalette = () => set(true)
export const closePalette = () => set(false)
export function usePaletteOpen(): boolean {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, () => open, () => false)
}
