import { type RefObject, useEffect, useRef } from 'react'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Các chỗ Tab dừng được trong hộp. Nhóm radio chỉ tính một ô (ô đang chọn, chưa chọn thì ô đầu) như trình duyệt. */
function tabbables(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (el.closest('[hidden]')) return false
    if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true
    const group = [...box.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((r) => r.name === el.name)
    return el.checked || (!group.some((r) => r.checked) && group[0] === el)
  })
}

/**
 * Hành vi chung của hộp thoại: Tab và Shift+Tab đi vòng trong hộp, Esc đóng, đóng hộp thì trả focus về chỗ đã focus lúc mở.
 * Khi `busy` (đang gửi yêu cầu) thì Esc và bấm nền không đóng hộp. Focus ban đầu do từng hộp tự đặt.
 * Gọi trước các effect đặt focus của hộp để kịp nhớ chỗ mở. Trả về `requestClose` cho nền mờ: đang bận thì bỏ qua.
 */
export function useDialogTrap(ref: RefObject<HTMLElement | null>, { onClose, busy = false }: { onClose: () => void; busy?: boolean }) {
  const latest = useRef({ onClose, busy })
  latest.current = { onClose, busy }
  const requestClose = () => { if (!latest.current.busy) latest.current.onClose() }

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    return () => { if (back?.isConnected) back.focus() }
  }, [])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const box = ref.current
      if (!box) return
      if (e.key === 'Escape') { if (!latest.current.busy) latest.current.onClose(); return }
      if (e.key !== 'Tab') return
      const list = tabbables(box)
      if (!list.length) { e.preventDefault(); return }
      const first = list[0]!; const last = list.at(-1)!
      const at = document.activeElement
      const inside = !!at && box.contains(at)
      if (e.shiftKey ? (!inside || at === first) : (!inside || at === last)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [ref])

  return { requestClose }
}
