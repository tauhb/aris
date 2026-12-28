import { useSyncExternalStore } from 'react'
import { safeGet, safeSet } from './storage.ts'

/** Mật độ danh sách cột Bot (GĐ 7 P1, Cài đặt › Chung): lưu ở trình duyệt `aris.density` như `aris.theme`. */
export type Density = 'normal' | 'compact'
const subs = new Set<() => void>()
export const readDensity = (): Density => (safeGet('aris.density') === 'compact' ? 'compact' : 'normal')
export function setDensity(d: Density) { safeSet('aris.density', d); for (const f of subs) f() }
export function useDensity(): Density {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, readDensity, () => 'normal')
}
