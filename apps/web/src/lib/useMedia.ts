import { useSyncExternalStore } from 'react'

/** Mốc co giãn của khung Vịnh (một chỗ; CSS dùng đúng các số này). `float`: ngăn chi tiết trượt đè; `drawer`: cột danh sách trượt ra. */
export const MQ = {
  phone: '(max-width: 767px)',
  float: '(min-width: 768px) and (max-width: 1279px)',
  drawer: '(min-width: 768px) and (max-width: 1023px)',
} as const

/** Khớp media query, cập nhật khi đổi cỡ cửa sổ. Không có matchMedia (jsdom) thì false. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia?.(query); m?.addEventListener?.('change', cb); return () => m?.removeEventListener?.('change', cb) },
    () => !!window.matchMedia?.(query).matches,
    () => false,
  )
}
