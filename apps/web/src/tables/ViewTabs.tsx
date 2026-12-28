import { useEffect, useRef, useState } from 'react'
import { TABLE_LIMITS, type Column, type TableView, type ViewKind } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'
import { navigate, tablePath } from '../lib/route.ts'
import { usePopover } from '../lib/usePopover.ts'

const kindIcon = (k: ViewKind) => (k === 'kanban' ? 'apps' : 'table')

/** Hàng tab cuộn ngang nên cắt mất menu: đặt cố định theo toạ độ nút như ColumnMenu. Trên điện thoại CSS neo xuống đáy màn. */
const menuAt = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 232)) } }

function TabMenu({ view, canDelete, onRename, onDuplicate, onDelete }: { view: TableView; canDelete: boolean; onRename(): void; onDuplicate(): void; onDelete(): void }) {
  const pop = usePopover()
  const [sure, setSure] = useState(false)
  const [at, setAt] = useState({ top: 0, left: 0 })
  const pick = (fn: () => void) => () => { pop.setOpen(false); setSure(false); fn() }
  return (
    <span className="tb-tabmenu" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Menu dạng xem ${view.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={(e) => { setSure(false); setAt(menuAt(e.currentTarget)); pop.setOpen(!pop.open) }}><Icon name="down" /></button>
      {pop.open && (
        <div className="tb-menu tb-fixed" role="menu" aria-label={`Dạng xem ${view.name}`} style={at}>
          <button type="button" role="menuitem" onClick={pick(onRename)}>Đổi tên</button>
          <button type="button" role="menuitem" onClick={pick(onDuplicate)}>Nhân bản</button>
          {canDelete && (sure
            ? <button type="button" role="menuitem" className="tb-danger" onClick={pick(onDelete)}>Xác nhận xoá</button>
            : <button type="button" role="menuitem" onClick={() => setSure(true)}>Xoá</button>)}
        </div>
      )}
    </span>
  )
}

function RenameInput({ initial, onDone }: { initial: string; onDone(name: string | null): void }) {
  const [v, setV] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const done = (save: boolean) => onDone(save && v.trim() && v.trim() !== initial ? v.trim() : null)
  return <input ref={ref} className="tb-rename" aria-label="Tên dạng xem" value={v} maxLength={TABLE_LIMITS.viewName} onChange={(e) => setV(e.target.value)} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false) }} />
}

/** Tab dạng xem (lưới hoặc kanban) của một bảng và nút "+" tạo dạng xem. Việc gọi API do TablePage làm. */
export function ViewTabs({ tableId, views, activeId, columns, onCreate, onRename, onDuplicate, onDelete }: {
  tableId: string; views: TableView[]; activeId: string; columns: Column[]
  onCreate(kind: ViewKind, groupBy?: string): void; onRename(id: string, name: string): void; onDuplicate(id: string): void; onDelete(id: string): void
}) {
  const plus = usePopover()
  const [plusAt, setPlusAt] = useState({ top: 0, left: 0 })
  const [renaming, setRenaming] = useState<string | null>(null)
  const groupable = columns.filter((c) => c.type === 'select' && !c.select?.multi)
  const full = views.length >= TABLE_LIMITS.viewsPerTable
  return (
    <div className="tb-tabs" role="tablist" aria-label="Dạng xem">
      {views.map((v) => {
        const on = v.id === activeId
        return (
          <span key={v.id} className={on ? 'tb-tab on' : 'tb-tab'}>
            {renaming === v.id
              ? <RenameInput initial={v.name} onDone={(n) => { setRenaming(null); if (n) onRename(v.id, n) }} />
              : <a role="tab" aria-selected={on} href={tablePath(tableId, v.id)} onClick={(e) => { e.preventDefault(); if (!on) navigate(tablePath(tableId, v.id)) }}><Icon name={kindIcon(v.kind)} /><span>{v.name}</span></a>}
            {on && renaming !== v.id && <TabMenu view={v} canDelete={views.length > 1} onRename={() => setRenaming(v.id)} onDuplicate={() => onDuplicate(v.id)} onDelete={() => onDelete(v.id)} />}
          </span>
        )
      })}
      <span className="tb-tabmenu" ref={plus.ref}>
        <button type="button" className="icon-btn" aria-label="Thêm dạng xem" aria-haspopup="menu" aria-expanded={plus.open} disabled={full} title={full ? `Tối đa ${TABLE_LIMITS.viewsPerTable} dạng xem` : undefined} onClick={(e) => { setPlusAt(menuAt(e.currentTarget)); plus.setOpen(!plus.open) }}><Icon name="plus" /></button>
        {plus.open && (
          <div className="tb-menu tb-fixed" role="menu" aria-label="Loại dạng xem" style={plusAt}>
            <button type="button" role="menuitem" onClick={() => { plus.setOpen(false); onCreate('grid') }}>Lưới</button>
            {groupable.length === 0
              ? <button type="button" role="menuitem" disabled title="Cần một cột Chọn (một lựa chọn) để chia làn">Kanban</button>
              : groupable.map((c) => <button key={c.id} type="button" role="menuitem" onClick={() => { plus.setOpen(false); onCreate('kanban', c.id) }}>{`Kanban theo ${c.name}`}</button>)}
          </div>
        )}
      </span>
    </div>
  )
}
