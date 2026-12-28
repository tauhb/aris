import { useEffect, useState } from 'react'

export const TIP_DELAY = 400

/**
 * Một tooltip cho cả app (GĐ 7A): phần tử có `data-tip` hiện chữ đó sau 400ms khi rê chuột hay focus, sát mép phải phần tử.
 * Vị trí `fixed` để không bị cột danh sách và tấm (overflow) cắt.
 */
export function TipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let cur: Element | null = null
    // Chạm (touch) không có tooltip: mouseover/focus giả lập sau cú chạm bị bỏ qua tới khi chuột thật hay bàn phím dùng lại.
    let touch = false
    const show = (e: Event) => {
      if (touch) return
      const el = (e.target as Element | null)?.closest?.('[data-tip]') ?? null
      if (!el || el === cur) return
      cur = el; clearTimeout(timer); setTip(null)
      timer = setTimeout(() => { if (!el.isConnected) return; const r = el.getBoundingClientRect(); setTip({ text: el.getAttribute('data-tip') ?? '', x: r.right + 8, y: r.top + r.height / 2 }) }, TIP_DELAY)
    }
    const hide = (e: Event) => {
      const to = (e as MouseEvent).relatedTarget as Node | null
      if (cur && to && cur.contains(to)) return
      cur = null; clearTimeout(timer); setTip(null)
    }
    document.addEventListener('mouseover', show); document.addEventListener('focusin', show)
    document.addEventListener('mouseout', hide); document.addEventListener('focusout', hide)
    // Đổi cỡ hay bấm: phần tử có thể bị gỡ (dải icon → thanh dưới) mà không có mouseout, nên tắt luôn.
    const drop = () => { cur = null; clearTimeout(timer); setTip(null) }
    const down = (e: Event) => { touch = (e as PointerEvent).pointerType === 'touch'; drop() }
    const move = (e: Event) => { if ((e as PointerEvent).pointerType === 'mouse') touch = false }
    const key = (e: KeyboardEvent) => { touch = false; if (e.key === 'Escape' && document.querySelector('.tip[role="tooltip"]')) { e.preventDefault(); drop() } }
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', drop); document.addEventListener('pointerdown', down)
    document.addEventListener('pointermove', move); document.addEventListener('keydown', key)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mouseover', show); document.removeEventListener('focusin', show)
      document.removeEventListener('mouseout', hide); document.removeEventListener('focusout', hide)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', drop); document.removeEventListener('pointerdown', down)
      document.removeEventListener('pointermove', move); document.removeEventListener('keydown', key)
    }
  }, [])
  return tip ? <div className="tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>{tip.text}</div> : null
}
