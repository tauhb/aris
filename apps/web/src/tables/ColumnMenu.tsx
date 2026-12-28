import { useState, type ReactNode } from 'react'
import type { Column } from '@aris/contracts/tables'
import { usePopover } from '../lib/usePopover.ts'

/**
 * Menu đầu cột (bản vẽ 5). Nút mở là nhãn đầu cột. Xoá cột mở hộp xác nhận ở nơi gọi.
 * Menu cố định theo toạ độ nút để không bị vùng cuộn của lưới cắt.
 */
export function ColumnMenu({ column, children, canSort, canHide, onRename, onChangeType, onSort, onFilter, onHide, onDelete }: {
  column: Column; children: ReactNode; canSort: boolean; canHide: boolean
  onRename(): void; onChangeType(): void; onSort(dir: 'asc' | 'desc'): void; onFilter(): void; onHide(): void; onDelete(): void
}) {
  const pop = usePopover()
  const [at, setAt] = useState<{ top: number; left: number }>({ top: 0, left: 0 })
  const pick = (fn: () => void) => () => { pop.setOpen(false); fn() }
  return (
    <span className="tb-colmenu" ref={pop.ref}>
      <button type="button" className="tb-colbtn" aria-label={`Menu cột ${column.name}`} aria-haspopup="menu" aria-expanded={pop.open}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 232)) }); pop.setOpen(!pop.open) }}>
        {children}
      </button>
      {pop.open && (
        <div className="tb-menu tb-fixed" role="menu" aria-label={`Cột ${column.name}`} style={at}>
          <button type="button" role="menuitem" onClick={pick(onRename)}>Đổi tên</button>
          <button type="button" role="menuitem" onClick={pick(onChangeType)}>Đổi kiểu và định dạng…</button>
          <button type="button" role="menuitem" disabled={!canSort} onClick={pick(() => onSort('asc'))}>Sắp xếp tăng dần</button>
          <button type="button" role="menuitem" disabled={!canSort} onClick={pick(() => onSort('desc'))}>Sắp xếp giảm dần</button>
          <button type="button" role="menuitem" onClick={pick(onFilter)}>Lọc theo cột này</button>
          <button type="button" role="menuitem" disabled={!canHide} onClick={pick(onHide)}>Ẩn trong dạng xem này</button>
          <hr className="tb-div" />
          <button type="button" role="menuitem" className="tb-danger" onClick={pick(onDelete)}>Xoá cột</button>
        </div>
      )}
    </span>
  )
}
