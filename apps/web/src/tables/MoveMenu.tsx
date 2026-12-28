import { useLayoutEffect, useRef, useState } from 'react'
import { usePopover } from '../lib/usePopover.ts'
import { BottomSheet } from './BottomSheet.tsx'
import type { Lane } from './kanban.ts'

/** Nút ⋯ của thẻ: "Chuyển sang…" liệt kê các làn khác (đường cho bàn phím và điện thoại; điện thoại mở tấm dưới "Chuyển <mã> sang"). */
export function MoveMenu({ title, lanes, current, phone, onMove, onWork }: { title: string; lanes: Lane[]; current: string | null; phone: boolean; onMove(optionId: string | null): void; onWork?(): void }) {
  const pop = usePopover()
  const [sheet, setSheet] = useState(false)
  const others = lanes.filter((l) => l.optionId !== current)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ top: 0, left: 0 })
  // Làn cuộn cắt mất menu: đặt cố định theo toạ độ nút (như ColumnMenu), lật lên khi dưới không đủ chỗ; cuộn hay đổi cỡ thì bám theo nút.
  useLayoutEffect(() => {
    if (!pop.open) return
    const place = () => {
      const r = btn.current!.getBoundingClientRect(), m = menu.current!.getBoundingClientRect()
      // Nút đã cuộn khỏi màn thì đóng, không để menu treo một mình.
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return pop.setOpen(false)
      const below = r.bottom + 4
      const top = below + m.height <= window.innerHeight - 8 ? below : Math.max(8, r.top - 4 - m.height)
      setAt({ top, left: Math.max(8, Math.min(r.right - m.width, window.innerWidth - m.width - 8)) })
    }
    place()
    window.addEventListener('scroll', place, true); window.addEventListener('resize', place)
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place) }
  }, [pop.open, pop.setOpen])
  if (phone) {
    return (
      <div className="tb-pw tb-kc-more">
        <button type="button" className="icon-btn" aria-label={`Tuỳ chọn thẻ ${title}`} aria-haspopup="dialog" aria-expanded={sheet} onClick={() => setSheet(true)}>⋯</button>
        {sheet && (
          <BottomSheet title={`Chuyển ${title} sang`} onClose={() => setSheet(false)}>
            <div className="tb-sheet-list">
              {onWork && <button type="button" className="tb-sheet-btn" onClick={() => { setSheet(false); onWork() }}>Nhờ bot làm</button>}
              {others.map((l) => <button key={l.optionId ?? '_none'} type="button" className="tb-sheet-btn" onClick={() => { setSheet(false); onMove(l.optionId) }}>{l.label}</button>)}
            </div>
          </BottomSheet>
        )}
      </div>
    )
  }
  return (
    <div className="tb-pw tb-kc-more" ref={pop.ref}>
      <button ref={btn} type="button" className="icon-btn" aria-label={`Tuỳ chọn thẻ ${title}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>⋯</button>
      {pop.open && (
        <div ref={menu} className="tb-menu tb-fixed" role="menu" aria-label="Chuyển sang…" style={at}>
          {onWork && <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onWork() }}>Nhờ bot làm</button>}
          <span className="tb-menu-head" aria-hidden="true">Chuyển sang…</span>
          {others.map((l) => <button key={l.optionId ?? '_none'} type="button" role="menuitem" onClick={() => { pop.setOpen(false); onMove(l.optionId) }}>{l.label}</button>)}
        </div>
      )}
    </div>
  )
}
