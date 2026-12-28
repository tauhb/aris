import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../components/Icon.tsx'

export type SectionT = { id: string; name: string; spaceId?: string }

/** Menu nổi: đóng bằng Escape hoặc bấm ra ngoài, focus mục đầu khi mở, mũi tên đi giữa các mục,
 *  Escape trả focus về chỗ đã focus lúc mở, không tràn khỏi màn hình. */
export function FloatMenu({ x, y, onClose, label, className, children }: { x: number; y: number; onClose: () => void; label?: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  // Kẹp vị trí trước khi vẽ; tính lại mỗi lần nội dung đổi (sang ô nhập) vì chiều cao khác.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8))
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }))
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus và nghe sự kiện một lần khi mở; onClose đổi mỗi lần vẽ
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const prev = document.activeElement as HTMLElement | null
    el.querySelector<HTMLElement>('button,input')?.focus()
    const away = (e: Event) => { if (!el.contains(e.target as Node) && !(e.target as Element).closest?.('[data-sect-menu]')) onClose() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { onClose(); if (prev && prev !== document.body && prev.isConnected) prev.focus() } }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [])
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); items[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); items.at(-1)?.focus() }
  }
  return <div ref={ref} className={className ? `float-menu ${className}` : 'float-menu'} role="menu" aria-label={label} style={{ left: pos.left, top: pos.top }} onKeyDown={keys}>{children}</div>
}

/** Ô nhập tên trong menu; Enter nhận, tên rỗng thì bỏ qua. */
function NameForm({ initial, onSubmit }: { initial: string; onSubmit: (name: string) => void }) {
  const [v, setV] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  return (
    <form onSubmit={(e) => { e.preventDefault(); const name = v.trim(); if (name) onSubmit(name) }}>
      <input ref={ref} aria-label="Tên section" placeholder="Tên section" maxLength={40} value={v} onChange={(e) => setV(e.target.value)} />
    </form>
  )
}

/** Menu của bot (bản vẽ 4D màn `menu`): Nhân bản, Lưu trữ, chuyển vào section, Xoá.
 *  Nhân bản có khi `onDuplicate` (bot quản lý được, kể cả Aris); Lưu trữ và Xoá chỉ có khi `canManage`. */
export function BotMenu({ botName, current, sections, x, y, onClose, onMove, onCreate, canManage, onArchive, onDelete, onDuplicate }: {
  botName: string; current: string | null; sections: SectionT[]; x: number; y: number; onClose: () => void
  onMove: (sectionId: string | null) => void; onCreate: (name: string) => void
  /** Chủ bot hoặc quản trị, và không phải Aris: mới có Lưu trữ và Xoá. */
  canManage: boolean; onArchive: () => void; onDelete: () => void
  /** Chủ bot hoặc quản trị (cả Aris): có Nhân bản ở đầu menu. */
  onDuplicate?: () => void
}) {
  const [naming, setNaming] = useState(false)
  const done = (fn: () => void) => () => { fn(); onClose() }
  return (
    <FloatMenu x={x} y={y} onClose={onClose} label={`Menu của ${botName}`}>
      {naming ? <NameForm initial="" onSubmit={(name) => { onCreate(name); onClose() }} /> : <>
        {onDuplicate && <button type="button" role="menuitem" className="lead" onClick={done(onDuplicate)}><Icon name="copy" /><span>Nhân bản</span></button>}
        {canManage && <button type="button" role="menuitem" className="lead" onClick={done(onArchive)}><Icon name="box" /><span>Lưu trữ</span></button>}
        {(onDuplicate || canManage) && <div className="gap" />}
        <div className="lab">Chuyển vào section</div>
        {sections.map((s) => (
          <button key={s.id} type="button" role="menuitem" onClick={done(() => onMove(s.id))}><span>{s.name}</span>{current === s.id ? <Icon name="check" /> : <i />}</button>
        ))}
        {current && <button type="button" role="menuitem" onClick={done(() => onMove(null))}><span>Bỏ khỏi section</span><i /></button>}
        <button type="button" role="menuitem" onClick={() => setNaming(true)}><span>Section mới</span><i /></button>
        {canManage && <>
          <div className="gap" />
          <button type="button" role="menuitem" className="lead danger" onClick={done(onDelete)}><Icon name="trash" /><span>{`Xoá ${botName}`}</span></button>
        </>}
      </>}
    </FloatMenu>
  )
}

/** Menu ở tiêu đề section: đổi tên, xoá. */
export function SectionHeadMenu({ name, x, y, onClose, onRename, onRemove }: {
  name: string; x: number; y: number; onClose: () => void; onRename: (name: string) => void; onRemove: () => void
}) {
  const [naming, setNaming] = useState(false)
  return (
    <FloatMenu x={x} y={y} onClose={onClose} label={`Section ${name}`}>
      {naming ? <NameForm initial={name} onSubmit={(v) => { onRename(v); onClose() }} /> : <>
        <button type="button" role="menuitem" onClick={() => setNaming(true)}><span>Đổi tên</span><i /></button>
        <button type="button" role="menuitem" className="danger" onClick={() => { onRemove(); onClose() }}><span>Xoá section</span><i /></button>
      </>}
    </FloatMenu>
  )
}
