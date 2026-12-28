import { usePopover } from '../lib/usePopover.ts'

/**
 * Nút trắng "Tạo bảng ▾" (NC18, bản vẽ 1) và menu: Bảng trống, Issues (GĐ 4), Từ tệp CSV…
 */
export function NewTableMenu({ onBlank, onIssues, onCsv }: { onBlank(): void; onIssues(): void; onCsv?: () => void }) {
  const pop = usePopover()
  const pick = (fn: () => void) => () => { pop.setOpen(false); fn() }
  return (
    <div className="tb-menu-wrap" ref={pop.ref}>
      <button type="button" className="btn-primary tb-create" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        Tạo bảng<span aria-hidden="true">▾</span>
      </button>
      {pop.open && (
        <div className="tb-menu" role="menu" aria-label="Tạo bảng">
          <button type="button" role="menuitem" onClick={pick(onBlank)}>Bảng trống</button>
          <button type="button" role="menuitem" onClick={pick(onIssues)}>Issues</button>
          <button type="button" role="menuitem" disabled={!onCsv} onClick={onCsv ? pick(onCsv) : undefined}>Từ tệp CSV…</button>
        </div>
      )}
    </div>
  )
}
