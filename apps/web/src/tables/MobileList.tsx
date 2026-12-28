import type { Column, Member, Row } from '@aris/contracts/tables'
import { tablePath } from '../lib/route.ts'
import { colorVars, fmtCell } from './format.ts'
import { useBotTouched } from './useBotTouched.ts'

export interface MobileListProps {
  tableId: string
  viewId: string
  /** Cột đang hiện theo thứ tự của dạng xem. */
  columns: Column[]
  rows: Row[]
  members: Member[]
  hasNext: boolean
  emptyText: string
  onFetchNext(): void
  onOpenRow(rowId: string): void
}

/**
 * Dạng xem lưới trên điện thoại (NC18, bản vẽ 9a): mỗi dòng một thẻ.
 * Dòng 1: cột đầu · cột 2; nhãn của cột chọn đầu tiên chỉ hiện bên phải khi cột đó nằm trong 4 cột đầu đang hiện. Dòng 2: hai cột kế không phải cột chọn. Nền pha màu nhấn khi bot vừa sửa.
 */
export function MobileList({ tableId, viewId, columns, rows, members, hasNext, emptyText, onFetchNext, onOpenRow }: MobileListProps) {
  const touched = useBotTouched(rows)
  const memberMap = new Map(members.map((m) => [m.id, m]))
  const chipCol = columns.slice(0, 4).find((c) => c.type === 'select')
  const textCols = columns.filter((c) => c.type !== 'select')
  const text = (c: Column, r: Row) => fmtCell(c, r.values[c.id], { members: memberMap })
  if (rows.length === 0) return <p className="pg-empty">{emptyText}</p>
  return (
    <>
      <ul className="tb-mlist" aria-label="Danh sách dòng">
        {rows.map((r) => {
          const head = textCols.slice(0, 2).map((c) => text(c, r)).filter(Boolean).join(' · ')
          const extra = textCols.slice(2, 4).flatMap((c) => { const v = text(c, r); return v ? [`${c.name}: ${v}`] : [] })
          const optId = chipCol ? [r.values[chipCol.id]].flat()[0] : undefined
          const opt = chipCol?.select?.options.find((o) => o.id === optId)
          return (
            <li key={r.id} className={touched.has(r.id) ? 'tb-mcard bot' : 'tb-mcard'} data-row={r.id}>
              <a href={tablePath(tableId, viewId, r.id)} onClick={(e) => { e.preventDefault(); onOpenRow(r.id) }}>
                <span className="tb-mc-top">
                  <span className="tb-mc-title">{head || 'Không tên'}</span>
                  {opt && <span className="tb-pill-chip" style={colorVars(opt.color)}>{opt.label}</span>}
                </span>
                {extra.length > 0 && <span className="tb-mc-sub">{extra.join(' · ')}</span>}
              </a>
            </li>
          )
        })}
      </ul>
      {hasNext && <button type="button" className="btn-text tb-kmore" onClick={onFetchNext}>Tải thêm</button>}
    </>
  )
}
