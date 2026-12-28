import type { KeyboardEvent } from 'react'

/** Phím trong menu nhỏ: mũi tên lên/xuống vòng quanh, Home/End về đầu/cuối. Trả true nếu đã xử lý phím. */
export function menuArrowKeys(e: KeyboardEvent, root: HTMLElement | null, selector = '[role^="menuitem"]'): boolean {
  const all = Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? [])
  const i = all.indexOf(document.activeElement as HTMLElement)
  const go = (el: HTMLElement | undefined) => { e.preventDefault(); el?.focus(); return true }
  if (e.key === 'ArrowDown') return go(all[(i + 1) % all.length])
  if (e.key === 'ArrowUp') return go(all[(i - 1 + all.length) % all.length])
  if (e.key === 'Home') return go(all[0])
  if (e.key === 'End') return go(all.at(-1))
  return false
}
