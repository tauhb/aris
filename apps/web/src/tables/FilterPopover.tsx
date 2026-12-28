import type { ReactNode } from 'react'
import { OPS_BY_TYPE, TABLE_LIMITS, type Column, type Filter, type FilterOp, type Member } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'
import { colorVars, isBot, opLabel, peopleFor } from './format.ts'

const NO_VALUE: readonly FilterOp[] = ['empty', 'not_empty']
const MULTI: readonly FilterOp[] = ['any_of', 'none_of', 'has_any', 'has_all', 'has_none']
const DATE_MARKS: Array<[string, string]> = [['today', 'Hôm nay'], ['today-7', '7 ngày trước'], ['today+30', '30 ngày tới']]

/** Điều kiện đã đủ giá trị để gửi truy vấn (điều kiện đang gõ dở thì bỏ qua, nhưng vẫn lưu vào dạng xem). */
export function filterReady(f: Filter): boolean {
  if (NO_VALUE.includes(f.op)) return true
  const v = f.value
  if (Array.isArray(v)) return v.length > 0
  if (typeof v === 'number') return Number.isFinite(v)
  return typeof v === 'string' && v !== ''
}

/** Đổi toán tử thì giữ giá trị nếu còn hợp (một ↔ nhiều lựa chọn thì đổi dạng), bỏ giá trị khi sang trống / không trống. */
function coerce(op: FilterOp, v: unknown): unknown {
  if (NO_VALUE.includes(op)) return undefined
  if (MULTI.includes(op)) return Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : undefined
  return Array.isArray(v) ? v[0] : v
}

function ChipList({ items, multi, value, onChange, label }: { items: Array<{ id: string; label: string; style?: { background: string; color: string }; bot?: boolean }>; multi: boolean; value: unknown; onChange(v: unknown): void; label: string }) {
  const picked = new Set(Array.isArray(value) ? value.map(String) : typeof value === 'string' && value ? [value] : [])
  const toggle = (id: string) => {
    if (!multi) return onChange(picked.has(id) ? undefined : id)
    const next = picked.has(id) ? [...picked].filter((x) => x !== id) : [...picked, id]
    onChange(next.length ? next : undefined)
  }
  return (
    <div className="tb-chips" role="group" aria-label={label}>
      {items.map((it) => <button key={it.id} type="button" className="tb-chip" style={it.style} aria-pressed={picked.has(it.id)} onClick={() => toggle(it.id)}>{it.label}{it.bot && <small className="tb-bot">Bot</small>}</button>)}
    </div>
  )
}

function ValueEditor({ col, f, members, onChange }: { col: Column; f: Filter; members: Member[]; onChange(v: unknown): void }) {
  if (NO_VALUE.includes(f.op)) return <span className="tb-fv none" />
  const multi = MULTI.includes(f.op)
  if (col.type === 'text') return <input className="tb-fv" aria-label="Giá trị" value={typeof f.value === 'string' ? f.value : ''} onChange={(e) => onChange(e.target.value)} />
  if (col.type === 'number') return <input className="tb-fv" type="number" aria-label="Giá trị" value={typeof f.value === 'number' ? f.value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
  if (col.type === 'date') {
    const mark = typeof f.value === 'string' && DATE_MARKS.some(([k]) => k === f.value) ? f.value : ''
    return (
      <span className="tb-fv date">
        <input type="date" aria-label="Ngày" value={mark ? '' : typeof f.value === 'string' ? f.value : ''} onChange={(e) => onChange(e.target.value || undefined)} />
        <select aria-label="Mốc nhanh" value={mark} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Mốc nhanh</option>
          {DATE_MARKS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </span>
    )
  }
  if (col.type === 'select') {
    const items = (col.select?.options ?? []).map((o) => ({ id: o.id, label: o.label, style: colorVars(o.color) }))
    return <ChipList label="Giá trị" items={items} multi={multi} value={f.value} onChange={onChange} />
  }
  if (col.type === 'person') {
    const items = [{ id: 'me', label: 'Tôi' }, ...peopleFor(col, members).map((m) => ({ id: m.id, label: m.name, bot: isBot(m.id) }))]
    return <ChipList label="Giá trị" items={items} multi={multi} value={f.value} onChange={onChange} />
  }
  return null
}

/** Nội dung bảng lọc (bản vẽ 2): mỗi dòng một điều kiện = cột, toán tử, giá trị. Đổi là áp ngay (TablePage lưu vào dạng xem). */
export function FilterPopover({ columns, members, filters, viewName, note, embedded, rowKeys, renderValue, onChange }: { columns: Column[]; members: Member[]; filters: Filter[]; viewName: string; /** Nhúng trong form khác (không phải hộp thoại nổi): không mang role=dialog. */ embedded?: boolean; /** Câu ghi chú cuối bảng: bỏ trống thì dùng câu của dạng xem; chuỗi rỗng thì không ghi chú. */ note?: string; /** Thay ô giá trị của một điều kiện (workflow dùng ô có gợi ý biến); trả về falsy thì dùng ô mặc định. */ /** Khoá ổn định của từng hàng (cùng thứ tự `filters`); bỏ trống thì khoá theo vị trí. */ rowKeys?: string[]; renderValue?(col: Column, f: Filter, i: number, onChange: (v: unknown) => void, def: (wrap?: (v: unknown) => unknown) => ReactNode): ReactNode; onChange(next: Filter[]): void }) {
  const set = (i: number, f: Filter) => onChange(filters.map((x, j) => (j === i ? f : x)))
  const foot = note ?? `Lọc lưu vào dạng xem "${viewName}", mọi thành viên cùng thấy.`
  const colOf = (id: string) => columns.find((c) => c.id === id)
  const add = () => {
    const c = columns[0]
    if (c) onChange([...filters, { column: c.id, op: OPS_BY_TYPE[c.type][0]! }])
  }
  return (
    <div className="tb-pop tb-filter" role={embedded ? 'group' : 'dialog'} aria-label="Lọc">
      {filters.map((f, i) => {
        const col = colOf(f.column)
        const ops = col ? OPS_BY_TYPE[col.type] : []
        return (
          <div key={rowKeys?.[i] ?? i} className="tb-frow">
            <select aria-label="Cột" value={f.column} onChange={(e) => { const c = colOf(e.target.value); if (c) set(i, { column: c.id, op: OPS_BY_TYPE[c.type][0]! }) }}>
              {!col && <option value={f.column}>(cột đã xoá)</option>}
              {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select aria-label="Toán tử" value={f.op} onChange={(e) => { const op = e.target.value as FilterOp; const v = coerce(op, f.value); set(i, { column: f.column, op, ...(v !== undefined ? { value: v } : {}) }) }}>
              {ops.map((o) => <option key={o} value={o}>{opLabel(o)}</option>)}
            </select>
            {col ? (() => {
              const onv = (v: unknown) => set(i, v === undefined ? { column: f.column, op: f.op } : { ...f, value: v })
              const def = (wrap?: (v: unknown) => unknown) => <ValueEditor col={col} f={f} members={members} onChange={wrap ? (v) => onv(wrap(v)) : onv} />
              return (!NO_VALUE.includes(f.op) && renderValue?.(col, f, i, onv, def)) || def()
            })() : <span className="tb-fv none" />}
            <button type="button" className="icon-btn" aria-label="Xoá điều kiện" onClick={() => onChange(filters.filter((_, j) => j !== i))}><Icon name="x" /></button>
          </div>
        )
      })}
      {filters.length === 0 && <p className="tb-pop-empty">Chưa có điều kiện lọc.</p>}
      <button type="button" className="tb-add" disabled={filters.length >= TABLE_LIMITS.filters || columns.length === 0} onClick={add}>+ Thêm điều kiện</button>
      {foot && <p className="tb-pop-note">{foot}</p>}
    </div>
  )
}
