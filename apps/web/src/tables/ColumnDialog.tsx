import { useRef, useState } from 'react'
import { COLUMN_TYPES, SELECT_COLORS, TABLE_LIMITS, newColumnId, newOptionId, type Column, type ColumnType, type IssueRole, type IssueTemplateMap, type SelectColor } from '@aris/contracts/tables'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useRpc } from '../lib/rpc.ts'
import { ConvertBlockedDialog, InUseDialog, TemplateRoleDialog, rpcErrInfo } from './GridDialogs.tsx'
import { colorVars, typeLabel } from './format.ts'

export const TYPE_GLYPH: Record<ColumnType, string> = { text: 'Aa', number: '#', date: '◷', select: '◉', person: '@', file: '⎘' }
const COLOR_NAME: Record<SelectColor, string> = { gray: 'Xám', red: 'Đỏ', orange: 'Cam', yellow: 'Vàng', green: 'Xanh lá', blue: 'Xanh dương', purple: 'Tím', pink: 'Hồng' }
const FORMATS = [['plain', 'Số thường'], ['vnd', 'Tiền đồng (₫)'], ['percent', 'Phần trăm (%)']] as const
type Opt = { id: string; label: string; color: SelectColor }
type Saved = { schemaRev: number; columns: Column[] }
type Blocked = { column: string; count: number; examples: Array<{ rowId: string; label: string; value: unknown }>; target: ColumnType }

/** Màu lựa chọn kế tiếp: xoay vòng theo số lựa chọn đã có. */
export const nextColor = (n: number): SelectColor => SELECT_COLORS[(n + 1) % SELECT_COLORS.length]!

/**
 * Hộp "Sửa cột" / "Thêm cột" (bản vẽ 5): tên, 6 kiểu, tuỳ chọn theo kiểu. Lưu gọi `columns.save({ expectedRev })` với cả danh sách cột.
 * CONVERT và IN_USE hiện hộp riêng, CONFLICT báo cho nơi gọi tải lại bảng.
 */
export function ColumnDialog({ tableId, schemaRev, columns, column, issues, onClose, onSaved, onConflict, onFilterRows }: {
  tableId: string; schemaRev: number; columns: Column[]; column: Column | null; issues?: IssueTemplateMap
  onClose(): void; onSaved(r: Saved): void; onConflict(): void; onFilterRows(columnId: string): void
}) {
  const rpc = useRpc()
  const boxRef = useRef<HTMLFormElement>(null)
  const [busy, setBusy] = useState(false)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  const [name, setName] = useState(column?.name ?? '')
  const [type, setType] = useState<ColumnType>(column?.type ?? 'text')
  const [multi, setMulti] = useState(column?.select?.multi ?? column?.person?.multi ?? false)
  const [options, setOptions] = useState<Opt[]>(column?.select?.options.map((o) => ({ ...o })) ?? [])
  const [bots, setBots] = useState(column?.person?.bots ?? false)
  const [broken, setBroken] = useState<{ next: Column[]; roles: IssueRole[] } | null>(null)
  const [decimals, setDecimals] = useState<number>(column?.number?.decimals ?? 0)
  const [format, setFormat] = useState<'plain' | 'vnd' | 'percent'>(column?.number?.format ?? 'plain')
  const [withTime, setWithTime] = useState(column?.date?.withTime ?? false)
  const [error, setError] = useState<string | null>(null)
  const [blocked, setBlocked] = useState<Blocked | null>(null)
  const [uses, setUses] = useState<string[] | null>(null)
  const [palette, setPalette] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const id = column?.id ?? ''

  const setOpt = (oid: string, patch: Partial<Opt>) => setOptions((l) => l.map((o) => (o.id === oid ? { ...o, ...patch } : o)))
  const move = (from: number, to: number) => setOptions((l) => { if (to < 0 || to >= l.length || from === to) return l; const n = [...l]; n.splice(to, 0, n.splice(from, 1)[0]!); return n })

  function build(newId: string): Column {
    const base: Column = { id: newId, name: name.trim(), type, ...(column?.required ? { required: true } : {}) }
    if (type === 'number') base.number = { decimals: decimals as 0 | 1 | 2 | 3 | 4, format }
    if (type === 'date') base.date = { withTime }
    if (type === 'select') base.select = { multi, options: options.map((o) => ({ id: o.id, label: o.label.trim(), color: o.color })) }
    if (type === 'person') base.person = { multi, ...(bots ? { bots: true } : {}) }
    return base
  }

  async function submit() {
    if (busy) return
    if (!name.trim()) return setError('Tên cột không được trống.')
    if (type === 'select' && options.some((o) => !o.label.trim())) return setError('Nhãn lựa chọn không được trống.')
    const built = build(column ? id : newColumnId())
    const next = column ? columns.map((c) => (c.id === id ? built : c)) : [...columns, built]
    setBusy(true); setError(null)
    try {
      const r = await rpc.tables.columns.save({ tableId, expectedRev: schemaRev, columns: next })
      onSaved(r)
    } catch (e) {
      const { kind, message, data } = rpcErrInfo(e)
      if (kind === 'CONFLICT') onConflict()
      else if (kind === 'CONVERT') setBlocked({ column: String(data.column ?? name), count: Number(data.count ?? 0), examples: Array.isArray(data.examples) ? data.examples : [], target: type })
      else if (kind === 'TEMPLATE_ROLE' && issues) setBroken({ next, roles: data.roles as IssueRole[] })
      else if (kind === 'IN_USE') setUses(Array.isArray(data.uses) ? data.uses.map(String) : [message])
      else setError(message || 'Không lưu được cột. Thử lại sau.')
    } finally { setBusy(false) }
  }

  if (broken && issues) {
    return <TemplateRoleDialog columns={broken.next} map={issues} roles={broken.roles} onClose={() => setBroken(null)}
      save={async (templateMap) => onSaved(await rpc.tables.columns.save({ tableId, expectedRev: schemaRev, columns: broken.next, templateMap }))} />
  }
  if (blocked) return <ConvertBlockedDialog {...blocked} onClose={() => setBlocked(null)} onFilter={() => { onFilterRows(id); onClose() }} />
  if (uses) return <InUseDialog column={column?.name ?? name} uses={uses} onClose={() => setUses(null)} />

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog tb-dlg tb-coldlg" role="dialog" aria-modal="true" aria-labelledby="tb-col-title" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <h2 id="tb-col-title">{column ? `Sửa cột "${column.name}"` : 'Thêm cột'}</h2>
        <div className="field"><label htmlFor="tb-col-name">Tên cột</label><input id="tb-col-name" autoFocus value={name} maxLength={TABLE_LIMITS.columnName} onChange={(e) => setName(e.target.value)} /></div>
        <div className="tb-types" role="group" aria-label="Kiểu cột">
          {COLUMN_TYPES.map((t) => <button key={t} type="button" className="tb-type" aria-pressed={type === t} onClick={() => setType(t)}><span aria-hidden="true">{TYPE_GLYPH[t]}</span>{typeLabel(t)}</button>)}
        </div>
        {type === 'number' && (
          <div className="tb-opts">
            <label className="tb-lbl">Số chữ số thập phân
              <select aria-label="Số chữ số thập phân" value={decimals} onChange={(e) => setDecimals(Number(e.target.value))}>{[0, 1, 2, 3, 4].map((d) => <option key={d} value={d}>{d}</option>)}</select>
            </label>
            <label className="tb-lbl">Định dạng
              <select aria-label="Định dạng số" value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>{FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
          </div>
        )}
        {type === 'date' && <label className="tb-check"><input type="checkbox" checked={withTime} onChange={(e) => setWithTime(e.target.checked)} />Có giờ</label>}
        {(type === 'select' || type === 'person') && <label className="tb-check"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} />Cho chọn nhiều</label>}
        {type === 'person' && <label className="tb-check"><input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} />Cho chọn bot</label>}
        {type === 'select' && (
          <div className="tb-optlist">
            {options.map((o, i) => (
              <div key={o.id} className="tb-optrow" onDragOver={(e) => { if (dragId) e.preventDefault() }} onDrop={() => { if (dragId) move(options.findIndex((x) => x.id === dragId), i); setDragId(null) }}>
                <span className="tb-grip" aria-hidden="true" draggable onDragStart={(e) => { setDragId(o.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => setDragId(null)}>⋮⋮</span>
                <button type="button" className="tb-dotbtn" aria-label="Đổi màu lựa chọn" aria-expanded={palette === o.id} style={{ background: colorVars(o.color).color }} onClick={() => setPalette(palette === o.id ? null : o.id)} />
                <input aria-label="Nhãn lựa chọn" value={o.label} maxLength={60} onChange={(e) => setOpt(o.id, { label: e.target.value })} />
                <button type="button" className="icon-btn" aria-label="Chuyển lên" disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                <button type="button" className="icon-btn" aria-label="Chuyển xuống" disabled={i === options.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                <button type="button" className="icon-btn" aria-label="Xoá lựa chọn" onClick={() => setOptions((l) => l.filter((x) => x.id !== o.id))}>✕</button>
                {palette === o.id && (
                  <div className="tb-palette" role="group" aria-label="Màu">
                    {SELECT_COLORS.map((c) => <button key={c} type="button" className="tb-dotbtn" aria-label={COLOR_NAME[c]} aria-pressed={o.color === c} style={{ background: colorVars(c).color }} onClick={() => { setOpt(o.id, { color: c }); setPalette(null) }} />)}
                  </div>
                )}
              </div>
            ))}
            <button type="button" className="tb-add" disabled={options.length >= TABLE_LIMITS.options} onClick={() => setOptions((l) => [...l, { id: newOptionId(), label: '', color: nextColor(l.length) }])}>+ Thêm lựa chọn</button>
          </div>
        )}
        {column && column.type !== type && <p className="tb-pop-note">Đổi kiểu sẽ chuyển giá trị của mọi dòng. Dòng nào không chuyển được thì thao tác bị chặn và không dòng nào bị đổi.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={busy}>Lưu</button>
        </div>
      </form>
    </div>
  )
}
