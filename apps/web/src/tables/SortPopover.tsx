import { TABLE_LIMITS, type Column, type Sort } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'

/** Cột sắp xếp được: tệp không sắp xếp được, người nhiều lựa chọn cũng không (spec 4). Kèm hai cột hệ thống. */
export function sortable(columns: Column[]): Array<{ id: string; name: string }> {
  return [
    ...columns.filter((c) => c.type !== 'file' && !(c.type === 'person' && c.person?.multi)).map((c) => ({ id: c.id, name: c.name })),
    { id: '_created', name: 'Ngày tạo' }, { id: '_updated', name: 'Ngày sửa' },
  ]
}

export function SortPopover({ columns, sort, onChange }: { columns: Column[]; sort: Sort[]; onChange(next: Sort[]): void }) {
  const opts = sortable(columns)
  const set = (i: number, s: Sort) => onChange(sort.map((x, j) => (j === i ? s : x)))
  const free = opts.find((o) => !sort.some((s) => s.column === o.id))
  return (
    <div className="tb-pop tb-sort" role="dialog" aria-label="Sắp xếp">
      {sort.map((s, i) => (
        <div key={i} className="tb-frow tb-srow">
          <select aria-label="Cột sắp xếp" value={s.column} onChange={(e) => set(i, { ...s, column: e.target.value })}>
            {!opts.some((o) => o.id === s.column) && <option value={s.column}>(cột đã xoá)</option>}
            {opts.filter((o) => o.id === s.column || !sort.some((x) => x.column === o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <select aria-label="Chiều sắp xếp" value={s.dir} onChange={(e) => set(i, { ...s, dir: e.target.value as Sort['dir'] })}>
            <option value="asc">Tăng dần ↑</option>
            <option value="desc">Giảm dần ↓</option>
          </select>
          <button type="button" className="icon-btn" aria-label="Xoá sắp xếp" onClick={() => onChange(sort.filter((_, j) => j !== i))}><Icon name="x" /></button>
        </div>
      ))}
      {sort.length === 0 && <p className="tb-pop-empty">Đang theo thứ tự thêm dòng.</p>}
      <button type="button" className="tb-add" disabled={sort.length >= TABLE_LIMITS.sorts || !free} onClick={() => free && onChange([...sort, { column: free.id, dir: 'asc' }])}>+ Thêm cột sắp xếp</button>
      <p className="tb-pop-note">Giá trị trống luôn xếp cuối.</p>
    </div>
  )
}

/** Nhãn nút: tên cột và chiều của cột đầu ("Ngày đặt ↓"), nhiều cột thì chỉ số cột. */
export function sortLabel(columns: Column[], sort: Sort[]): string {
  if (sort.length === 0) return 'Sắp xếp'
  if (sort.length > 1) return `Sắp xếp · ${sort.length}`
  const s = sort[0]!
  const name = sortable(columns).find((o) => o.id === s.column)?.name ?? 'Cột đã xoá'
  return `Sắp xếp · ${name} ${s.dir === 'desc' ? '↓' : '↑'}`
}
