import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../components/Icon.tsx'
import { menuArrowKeys } from '../lib/menuKeys.ts'

export type MenuItemFn = (label: string, fn: () => void, cls?: string) => ReactNode

/**
 * Nút ⋯ và menu của một dòng trong bảng nguồn (nguồn, nhóm đồng bộ, nguồn con).
 * Menu vẽ ra ngoài khung bảng (portal, position: fixed theo vị trí nút) để khung cuộn ngang không cắt mất; thiếu chỗ bên dưới thì mở lên trên.
 * Bấm ra ngoài, Esc, cuộn hay đổi cỡ cửa sổ thì đóng. Chọn một mục thì focus về nút ⋯ trước, để hộp thoại mở sau đó trả focus về đúng nút.
 * `items` nhận hàm vẽ mục và hàm đóng menu (cho mục là link).
 */
export function MoreMenu({ label, items }: { label: string; items(item: MenuItemFn, close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const close = (focus = true) => { setOpen(false); setPos(null); if (focus) btn.current?.focus() }
  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const h = menu.current?.offsetHeight ?? 0
    const right = Math.max(8, innerWidth - r.right)
    setPos(r.bottom + 4 + h > innerHeight && r.top - 4 - h > 0 ? { bottom: innerHeight - r.top + 4, right } : { top: r.bottom + 4, right })
  }, [open])
  useEffect(() => { if (open && pos) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus() }, [open, pos])
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) close(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close() } }
    const away = (e: Event) => { if (!menu.current?.contains(e.target as Node)) close(false) }
    document.addEventListener('mousedown', down); document.addEventListener('keydown', key)
    addEventListener('scroll', away, true); addEventListener('resize', away)
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); removeEventListener('scroll', away, true); removeEventListener('resize', away) }
  }, [open])
  const item: MenuItemFn = (text, fn, cls) => <button type="button" role="menuitem" className={cls} onClick={() => { close(); fn() }}><span>{text}</span></button>
  return (
    <div className="kb-more">
      <button ref={btn} type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}><Icon name="more" /></button>
      {open && createPortal(
        <div ref={menu} className="menu kb-menu" role="menu" aria-label={label}
          style={pos ? { top: pos.top ?? 'auto', bottom: pos.bottom ?? 'auto', right: pos.right } : { visibility: 'hidden' }}
          onKeyDown={(e) => { if (e.key === 'Tab') { close(false); return } menuArrowKeys(e, menu.current) }}>
          {items(item, () => close())}
        </div>,
        document.body,
      )}
    </div>
  )
}
