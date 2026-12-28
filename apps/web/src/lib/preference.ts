import { useEffect, useSyncExternalStore } from 'react'
import { safeGet, safeSet } from './storage.ts'

/** Lựa chọn giao diện lưu theo thiết bị, có mức "theo máy" lấy từ media query. Dùng cho sáng/tối và hiệu ứng. */
export function preference<C extends string, R extends string>(o: {
  key: string; choices: readonly C[]; fallback: C; query: string
  resolve(choice: C, matches: boolean): R; apply(value: R): void
}) {
  const subs = new Set<() => void>()
  // Trình duyệt chặn localStorage: nhớ tạm trong tab để nút bấm vẫn ăn.
  let kept: C | null = null
  const media = () => window.matchMedia?.(o.query)
  const read = (): C => {
    const v = safeGet(o.key) ?? kept
    return (o.choices as readonly string[]).includes(v ?? '') ? (v as C) : o.fallback
  }
  const matches = () => !!media()?.matches
  const value = () => o.resolve(read(), matches())
  const subscribe = (cb: () => void) => {
    subs.add(cb)
    const mq = media()
    mq?.addEventListener?.('change', cb)
    window.addEventListener('storage', cb)
    return () => { subs.delete(cb); mq?.removeEventListener?.('change', cb); window.removeEventListener('storage', cb) }
  }
  const set = (c: C) => {
    safeSet(o.key, c)
    kept = safeGet(o.key) === c ? null : c
    o.apply(value())
    for (const f of subs) f()
  }
  function usePreference() {
    const choice = useSyncExternalStore(subscribe, read, () => o.fallback)
    const resolved = useSyncExternalStore(subscribe, value, () => o.resolve(o.fallback, false))
    const matched = useSyncExternalStore(subscribe, matches, () => false)
    useEffect(() => o.apply(resolved), [resolved])
    return { choice, value: resolved, matched }
  }
  return { read, value, set, use: usePreference }
}
