import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { TABLE_LIMITS, newOptionId, type Column, type IssueRole, type IssueTemplateMap, type Member, type Row, type TableDetail, type TableView, type ViewConfig } from '@aris/contracts/tables'
import { useRpc } from '../lib/rpc.ts'
import { CellEditor, type Move } from './CellEditor.tsx'
import { ColumnDialog, TYPE_GLYPH, nextColor } from './ColumnDialog.tsx'
import { ColumnMenu } from './ColumnMenu.tsx'
import { ConfirmDialog, InUseDialog, TemplateRoleDialog, rpcErrInfo } from './GridDialogs.tsx'
import { blankValues } from './issues.ts'
import { sortable } from './SortPopover.tsx'
import { useBotTouched } from './useBotTouched.ts'
import { colorVars, fmtCell } from './format.ts'
import { ROW_HEIGHT, VIRTUAL_FROM, visibleRange } from './virtual.ts'

const FIRST_W = 220, DEFAULT_W = 160, MIN_W = 60, MAX_W = 800
const clampW = (w: number) => Math.max(MIN_W, Math.min(MAX_W, Math.round(w)))
const norm = (v: unknown) => (v === undefined || v === '' || (Array.isArray(v) && v.length === 0) ? null : v)
const same = (a: unknown, b: unknown) => JSON.stringify(norm(a)) === JSON.stringify(norm(b))

export interface GridProps {
  table: TableDetail
  view: TableView
  /** Cấu hình đang xem của dạng xem (độ rộng cột, sắp xếp). */
  cfg: ViewConfig
  /** Cột đang hiện, đã theo thứ tự của dạng xem. Cột đầu ghim bên trái. */
  columns: Column[]
  rows: Row[]
  members: Member[]
  hasNext: boolean
  emptyText: string
  onFetchNext(): void
  /** Thay một dòng trong bộ nhớ sau khi lưu ô hoặc khi gặp xung đột. */
  patchLocal(row: Row): void
  onOpenRow(rowId: string): void
  /** Đã thêm, xoá dòng hoặc đổi cột: nơi gọi tải lại dòng và bảng. */
  onSaved(): void
  onConfig(next: ViewConfig): void
  /** "Lọc theo cột này" (menu đầu cột) và "Lọc n dòng này" (hộp đổi kiểu bị chặn). */
  onFilterColumn(columnId: string, op?: 'not_empty'): void
}

type Pos = { rowId: string; colId: string }
const CONFLICT_TEXT = (name: string) => `Dòng vừa được ${name} sửa. Đã tải bản mới. Giá trị anh vừa gõ vẫn còn trong ô để lưu lại.`

function CellView({ col, value, members }: { col: Column; value: unknown; members: Map<string, Member> }) {
  if (col.type === 'select') {
    const opts = new Map((col.select?.options ?? []).map((o) => [o.id, o]))
    const ids = Array.isArray(value) ? value : value == null || value === '' ? [] : [value]
    return <>{ids.flatMap((id) => { const o = opts.get(String(id)); return o ? [<span key={o.id} className="tb-pill-chip" style={colorVars(o.color)}>{o.label}</span>] : [] })}</>
  }
  return <span className={col.type === 'number' ? 'tb-num' : undefined}>{fmtCell(col, value, { members })}</span>
}

function RenameInput({ initial, onDone }: { initial: string; onDone(name: string | null): void }) {
  const [v, setV] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const done = (save: boolean) => onDone(save && v.trim() && v.trim() !== initial ? v.trim() : null)
  return <input ref={ref} className="tb-rename" aria-label="Tên cột" value={v} maxLength={TABLE_LIMITS.columnName} onChange={(e) => setV(e.target.value)} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false) }} />
}

/**
 * Lưới của dạng xem "grid" (NC18, bản vẽ 2): ô chọn dòng, cột đầu ghim trái kèm nút ⤢, đầu cột có ký hiệu kiểu và menu, cột "+", dòng "+ Thêm dòng".
 * Bàn phím: mũi tên đổi ô, Enter/F2 hoặc gõ chữ để sửa, Esc huỷ, Tab sang ô kế. Từ 200 dòng trở lên chỉ dựng dòng đang thấy (36 px mỗi dòng).
 */
export function Grid(p: GridProps) {
  const { table, cfg, columns, rows } = p
  const rpc = useRpc()
  const qc = useQueryClient()
  const detailKey = ['table', table.id] as const
  const latest = useRef({ table, rows, columns, p, edit: null as (Pos & { rev: number }) | null }); latest.current.table = table; latest.current.rows = rows; latest.current.columns = columns; latest.current.p = p

  const [sel, setSel] = useState<Pos | null>(null)
  const [edit, setEdit] = useState<(Pos & { seed?: string; rev: number }) | null>(null)
  latest.current.edit = edit
  const [cellErr, setCellErr] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [confirmDel, setConfirmDel] = useState<{ busy: boolean; error: string | null } | null>(null)
  const [dlg, setDlg] = useState<{ column: Column | null } | null>(null)
  const [inUse, setInUse] = useState<{ column: string; uses: string[] } | null>(null)
  const [confirmCol, setConfirmCol] = useState<{ column: Column; busy: boolean } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [live, setLive] = useState<{ id: string; w: number } | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const members = useMemo(() => new Map(p.members.map((m) => [m.id, m])), [p.members])
  const widthOf = (c: Column, i: number) => (live?.id === c.id ? live.w : cfg.widths?.[c.id] ?? (i === 0 ? FIRST_W : DEFAULT_W))
  const template = `40px ${columns.map((c, i) => `${widthOf(c, i)}px`).join(' ')} 48px`
  const rowIndex = (id: string) => rows.findIndex((r) => r.id === id)
  const colIndex = (id: string) => columns.findIndex((c) => c.id === id)

  const touched = useBotTouched(rows)

  // Cuộn ảo.
  const virtual = rows.length > VIRTUAL_FROM
  const viewport = scroller.current?.clientHeight || 600
  const range = virtual ? visibleRange(scroller.current?.scrollTop ?? scrollTop, viewport, ROW_HEIGHT, rows.length) : { start: 0, end: rows.length }
  useEffect(() => { if (virtual && p.hasNext && range.end >= rows.length - 20) p.onFetchNext() }, [virtual, p.hasNext, range.end, rows.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Ô đang chọn luôn nằm trong vùng thấy; sửa xong thì trả focus về lưới để phím tiếp tục chạy.
  useEffect(() => {
    if (!sel) return
    const i = rowIndex(sel.rowId), sc = scroller.current
    if (i < 0) return
    if (virtual && sc) {
      const top = ROW_HEIGHT + i * ROW_HEIGHT
      if (top < sc.scrollTop + ROW_HEIGHT) sc.scrollTop = top - ROW_HEIGHT
      else if (top + ROW_HEIGHT > sc.scrollTop + sc.clientHeight) sc.scrollTop = top + ROW_HEIGHT - sc.clientHeight
    } else document.querySelector<HTMLElement>(`[data-row="${sel.rowId}"] [data-col="${sel.colId}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [sel]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setChecked((s) => { if (!s.size) return s; const ids = new Set(rows.map((r) => r.id)); const n = new Set([...s].filter((id) => ids.has(id))); return n.size === s.size ? s : n }) }, [rows])
  const wasEditing = useRef(false)
  useEffect(() => { if (wasEditing.current && !edit) rootRef.current?.focus({ preventScroll: true }); wasEditing.current = !!edit }, [edit])

  const [broken, setBroken] = useState<{ next: Column[]; roles: IssueRole[] } | null>(null)
  const colErr = (e: unknown, column: string, fallback: string, next?: Column[]) => {
    const { kind, message, data } = rpcErrInfo(e)
    if (kind === 'CONFLICT') { void qc.invalidateQueries({ queryKey: detailKey }); setNotice('Cột vừa được người khác đổi.') }
    else if (kind === 'TEMPLATE_ROLE' && next) setBroken({ next, roles: data.roles as IssueRole[] })
    else if (kind === 'IN_USE') setInUse({ column, uses: Array.isArray(data.uses) ? data.uses.map(String) : [message] })
    else setNotice(message || fallback)
  }
  async function saveColumns(next: Column[], templateMap?: IssueTemplateMap | null) {
    const r = await rpc.tables.columns.save({ tableId: table.id, expectedRev: latest.current.table.schemaRev, columns: next, ...(templateMap !== undefined ? { templateMap } : {}) })
    qc.setQueryData<TableDetail>(detailKey, (d) => d && { ...d, columns: r.columns, schemaRev: r.schemaRev })
    return r
  }
  async function createOption(col: Column, label: string): Promise<string | null> {
    const cur = latest.current.table.columns.find((c) => c.id === col.id)
    const opts = cur?.select?.options ?? []
    const opt = { id: newOptionId(), label, color: nextColor(opts.length) }
    try {
      await saveColumns(latest.current.table.columns.map((c) => (c.id === col.id ? { ...c, select: { multi: c.select?.multi ?? false, options: [...opts, opt] } } : c)))
      return opt.id
    } catch (e) {
      const { kind, message } = rpcErrInfo(e)
      if (kind === 'CONFLICT') { void qc.invalidateQueries({ queryKey: detailKey }); setNotice('Cột vừa được người khác đổi.') } else setCellErr(message || 'Không thêm được nhãn. Thử lại sau.')
      return null
    }
  }

  const startEdit = (pos: Pos, seed?: string) => {
    const col = columns.find((c) => c.id === pos.colId)
    if (!col) return
    // Ô đang giữ giá trị xung đột: không mở ô khác đè mất giá trị đó; người dùng lưu lại hoặc Esc trước.
    const cur = latest.current.edit
    if (conflict && cur && (cur.rowId !== pos.rowId || cur.colId !== pos.colId)) return
    setSel(pos); setCellErr(null); setConflict(null)
    if (col.type === 'file') { p.onOpenRow(pos.rowId); return }
    // Phiên bản của dòng lúc bắt đầu sửa: lần tải lại 15 giây giữa chừng không được làm mất xung đột.
    const rev = latest.current.rows.find((r) => r.id === pos.rowId)?.revision
    if (rev == null) return
    setEdit({ ...pos, seed, rev })
  }
  const step = (from: Pos, move: Move): Pos | null => {
    const r = rowIndex(from.rowId), c = colIndex(from.colId)
    if (move === 'down') return rows[r + 1] ? { rowId: rows[r + 1]!.id, colId: from.colId } : null
    if (move === 'next') return columns[c + 1] ? { rowId: from.rowId, colId: columns[c + 1]!.id } : rows[r + 1] ? { rowId: rows[r + 1]!.id, colId: columns[0]!.id } : null
    if (move === 'prev') return columns[c - 1] ? { rowId: from.rowId, colId: columns[c - 1]!.id } : rows[r - 1] ? { rowId: rows[r - 1]!.id, colId: columns.at(-1)!.id } : null
    return null
  }
  async function commit(pos: Pos, value: unknown, move: Move) {
    const row = latest.current.rows.find((r) => r.id === pos.rowId)
    const col = latest.current.columns.find((c) => c.id === pos.colId)
    const done = () => { setEdit(null); setCellErr(null); setConflict(null); const n = move === 'none' ? null : step(pos, move); if (n) setSel(n) }
    if (!row || !col) return done()
    if (same(row.values[col.id], value)) return done()
    setSaving(true)
    try {
      const next = await rpc.tables.rows.update({ tableId: table.id, rowId: row.id, expectedRevision: latest.current.edit?.rev ?? row.revision, values: { [col.id]: value } })
      p.patchLocal(next)
      done()
    } catch (e) {
      const { kind, message, data } = rpcErrInfo(e)
      if (kind === 'CONFLICT' && data.row) {
        const latestRow = data.row as Row
        p.patchLocal(latestRow); setEdit((x) => x && { ...x, rev: latestRow.revision }); setCellErr(null); setConflict(CONFLICT_TEXT(latestRow.updatedBy?.name ?? 'người khác'))
      } else setCellErr(message || 'Không lưu được ô. Thử lại sau.')
    } finally { setSaving(false) }
  }

  async function addRow() {
    try { await rpc.tables.rows.create({ tableId: table.id, values: blankValues(table) }); p.onSaved() } catch (e) { setNotice(rpcErrInfo(e).message || 'Không thêm được dòng.') }
  }
  async function deleteChecked() {
    const ids = rows.filter((r) => checked.has(r.id)).map((r) => r.id)
    setConfirmDel({ busy: true, error: null })
    try {
      for (let i = 0; i < ids.length; i += TABLE_LIMITS.deleteRows) await rpc.tables.rows.delete({ tableId: table.id, rowIds: ids.slice(i, i + TABLE_LIMITS.deleteRows) })
      setChecked(new Set()); setConfirmDel(null); setSel(null); p.onSaved()
    } catch (e) { setConfirmDel({ busy: false, error: rpcErrInfo(e).message || 'Không xoá được dòng. Thử lại sau.' }); p.onSaved() }
  }

  const rename = async (c: Column, name: string | null) => {
    setRenaming(null)
    if (!name) return
    try { await saveColumns(table.columns.map((x) => (x.id === c.id ? { ...x, name } : x))); p.onSaved() } catch (e) { colErr(e, c.name, 'Không đổi được tên cột.') }
  }
  const removeColumn = async (c: Column) => {
    setConfirmCol({ column: c, busy: true })
    const next = table.columns.filter((x) => x.id !== c.id)
    try { await saveColumns(next); setConfirmCol(null); p.onSaved() } catch (e) { setConfirmCol(null); colErr(e, c.name, 'Không xoá được cột.', next) }
  }

  const resize = (c: Column, i: number, e: { clientX: number; preventDefault(): void }) => {
    e.preventDefault()
    const x0 = e.clientX, w0 = widthOf(c, i)
    let w = w0
    const move = (ev: PointerEvent) => { w = clampW(w0 + ev.clientX - x0); setLive({ id: c.id, w }) }
    const up = () => {
      document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up)
      setLive(null)
      if (w !== w0) p.onConfig({ ...cfg, widths: { ...cfg.widths, [c.id]: w } })
    }
    document.addEventListener('pointermove', move); document.addEventListener('pointerup', up)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (edit || e.target !== e.currentTarget || !columns.length || !rows.length) return
    const first: Pos = { rowId: rows[0]!.id, colId: columns[0]!.id }
    const arrow: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }
    if (e.key in arrow) {
      e.preventDefault()
      if (!sel || rowIndex(sel.rowId) < 0 || colIndex(sel.colId) < 0) return setSel(first)
      const [dr, dc] = arrow[e.key]!
      const r = Math.max(0, Math.min(rows.length - 1, rowIndex(sel.rowId) + dr)), c = Math.max(0, Math.min(columns.length - 1, colIndex(sel.colId) + dc))
      setSel({ rowId: rows[r]!.id, colId: columns[c]!.id })
    } else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(sel ?? first) }
    else if (e.key === 'Tab' && sel) { const n = step(sel, e.shiftKey ? 'prev' : 'next'); if (n) { e.preventDefault(); setSel(n) } }
    else if (sel && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = columns.find((c) => c.id === sel.colId)?.type
      if (t === 'text' || t === 'number') { e.preventDefault(); startEdit(sel, e.key) }
    }
  }

  const sortIds = new Set(sortable(table.columns).map((o) => o.id))
  const label = (r: Row) => (columns[0] ? fmtCell(columns[0], r.values[columns[0].id], { members }) : '') || 'không tên'
  const allOn = rows.length > 0 && rows.every((r) => checked.has(r.id))
  const body = rows.slice(range.start, range.end)
  const cellId = (pos: Pos) => `tbc-${table.id}-${pos.rowId}-${pos.colId}`
  const activeId = sel && rows.slice(range.start, range.end).some((r) => r.id === sel.rowId) && colIndex(sel.colId) >= 0 ? cellId(sel) : undefined
  const nChecked = rows.reduce((n, r) => n + (checked.has(r.id) ? 1 : 0), 0)

  return (
    <div className="tb-grid" ref={scroller} onScroll={(e) => { if (virtual) setScrollTop(e.currentTarget.scrollTop) }}>
      {nChecked > 0 && (
        <div className="tb-selbar" role="status">
          <span>{nChecked} dòng đã chọn</span>
          <button type="button" className="tb-pill warn" onClick={() => setConfirmDel({ busy: false, error: null })}>{`Xoá ${nChecked} dòng`}</button>
          <button type="button" className="btn-text" onClick={() => setChecked(new Set())}>Bỏ chọn</button>
        </div>
      )}
      <div ref={rootRef} className="tb-gt" role="grid" tabIndex={0} aria-label="Dữ liệu bảng" aria-rowcount={rows.length + 2} aria-colcount={columns.length + 2} aria-activedescendant={activeId} onKeyDown={onKeyDown}>
        <div role="row" className="tb-gr head" style={{ gridTemplateColumns: template }}>
          <div role="columnheader" className="tb-gc chk"><input type="checkbox" aria-label="Chọn tất cả dòng" checked={allOn} onChange={(e) => setChecked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></div>
          {columns.map((c, i) => (
            <div key={c.id} role="columnheader" className={i === 0 ? 'tb-gc first' : 'tb-gc'}>
              {renaming === c.id ? <RenameInput initial={c.name} onDone={(n) => void rename(c, n)} /> : (
                <ColumnMenu column={c} canSort={sortIds.has(c.id)} canHide={columns.length > 1}
                  onRename={() => setRenaming(c.id)} onChangeType={() => setDlg({ column: c })}
                  onSort={(dir) => p.onConfig({ ...cfg, query: { ...cfg.query, sort: [{ column: c.id, dir }] } })}
                  onFilter={() => p.onFilterColumn(c.id)} onHide={() => p.onConfig({ ...cfg, hidden: [...cfg.hidden, c.id] })} onDelete={() => setConfirmCol({ column: c, busy: false })}>
                  <span className="tb-glyph" aria-hidden="true">{TYPE_GLYPH[c.type]}</span><span className="tb-colname">{c.name}</span>
                </ColumnMenu>
              )}
              <span className="tb-resize" role="separator" aria-orientation="vertical" aria-label={`Đổi độ rộng cột ${c.name}`} aria-valuenow={widthOf(c, i)} aria-valuemin={MIN_W} aria-valuemax={MAX_W} tabIndex={0}
                onPointerDown={(e) => resize(c, i, e)}
                onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); p.onConfig({ ...cfg, widths: { ...cfg.widths, [c.id]: clampW(widthOf(c, i) + (e.key === 'ArrowRight' ? 10 : -10)) } }) } }} />
            </div>
          ))}
          <div role="columnheader" className="tb-gc plus"><button type="button" className="tb-colbtn" aria-label="Thêm cột" disabled={table.columns.length >= TABLE_LIMITS.columns} onClick={() => setDlg({ column: null })}>+</button></div>
        </div>
        {virtual && range.start > 0 && <div style={{ height: range.start * ROW_HEIGHT }} aria-hidden="true" />}
        {body.map((r) => (
          <div key={r.id} role="row" data-row={r.id} aria-rowindex={rowIndex(r.id) + 2} className={touched.has(r.id) ? 'tb-gr body bot' : 'tb-gr body'} style={{ gridTemplateColumns: template }}>
            <div role="gridcell" className="tb-gc chk"><input type="checkbox" aria-label={`Chọn dòng ${label(r)}`} checked={checked.has(r.id)} onChange={(e) => setChecked((s) => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n })} /></div>
            {columns.map((c, i) => {
              const here = sel?.rowId === r.id && sel.colId === c.id
              const editing = edit?.rowId === r.id && edit.colId === c.id
              return (
                <div key={c.id} id={cellId({ rowId: r.id, colId: c.id })} role="gridcell" data-col={c.id} aria-selected={here} className={`tb-gc${i === 0 ? ' first' : ''}${here ? ' sel' : ''}${editing ? ' editing' : ''}`}
                  onMouseDown={() => { if (!editing) setSel({ rowId: r.id, colId: c.id }) }} onDoubleClick={() => { if (!editing) startEdit({ rowId: r.id, colId: c.id }) }}>
                  <CellView col={c} value={r.values[c.id]} members={members} />
                  {i === 0 && <button type="button" className="tb-open" aria-label={`Mở dòng ${label(r)}`} title="Mở dòng" onClick={() => p.onOpenRow(r.id)}>⤢</button>}
                  {editing && <CellEditor col={c} value={r.values[c.id]} seed={edit.seed} conflict={!!conflict} members={p.members} error={cellErr} busy={saving}
                    onCommit={(v, m) => void commit({ rowId: r.id, colId: c.id }, v, m)} onCancel={() => { setEdit(null); setCellErr(null); setConflict(null) }} onCreateOption={(l) => createOption(c, l)} />}
                </div>
              )
            })}
            <div role="gridcell" className="tb-gc" aria-hidden="true" />
          </div>
        ))}
        {virtual && range.end < rows.length && <div style={{ height: (rows.length - range.end) * ROW_HEIGHT }} aria-hidden="true" />}
        <div role="row" aria-rowindex={rows.length + 2} className="tb-gr add"><div role="gridcell" className="tb-gc add"><button type="button" className="tb-addrow" onClick={() => void addRow()}>+ Thêm dòng</button></div></div>
      </div>
      {rows.length === 0 && <p className="pg-empty tb-gempty">{p.emptyText}</p>}
      {p.hasNext && !virtual && <button type="button" className="btn-text tb-more-rows" onClick={p.onFetchNext}>Tải thêm</button>}
      {(conflict || notice) && (
        <div className={conflict ? 'tb-toast warn' : 'tb-toast'} role="status">
          <span>{conflict ?? notice}</span>
          <button type="button" className="icon-btn" aria-label="Đóng thông báo" onClick={() => { setConflict(null); setNotice(null) }}>✕</button>
        </div>
      )}
      {confirmDel && (
        <ConfirmDialog title={`Xoá ${nChecked} dòng?`} action={`Xoá ${nChecked} dòng`} busy={confirmDel.busy} error={confirmDel.error} onConfirm={() => void deleteChecked()} onClose={() => setConfirmDel(null)}>
          <p className="tb-pop-note">Các dòng này sẽ biến mất khỏi bảng. Lịch sử bảng giữ lại để khôi phục.</p>
        </ConfirmDialog>
      )}
      {confirmCol && (
        <ConfirmDialog title={`Xoá cột "${confirmCol.column.name}"?`} action="Xoá cột" busy={confirmCol.busy} error={null} onConfirm={() => void removeColumn(confirmCol.column)} onClose={() => setConfirmCol(null)}>
          <p className="tb-pop-note">Cột biến mất khỏi mọi dạng xem. Dữ liệu giữ lại 30 ngày rồi mới dọn.</p>
        </ConfirmDialog>
      )}
      {dlg && (
        <ColumnDialog tableId={table.id} schemaRev={table.schemaRev} columns={table.columns} column={dlg.column} issues={table.issues}
          onClose={() => setDlg(null)}
          onSaved={(r) => { qc.setQueryData<TableDetail>(detailKey, (d) => d && { ...d, columns: r.columns, schemaRev: r.schemaRev }); setDlg(null); p.onSaved() }}
          onConflict={() => { setDlg(null); void qc.invalidateQueries({ queryKey: detailKey }); setNotice('Cột vừa được người khác đổi.') }}
          onFilterRows={(id) => p.onFilterColumn(id, 'not_empty')} />
      )}
      {broken && table.issues && (
        <TemplateRoleDialog columns={broken.next} map={table.issues} roles={broken.roles} onClose={() => setBroken(null)}
          save={async (templateMap) => { await saveColumns(broken.next, templateMap); setBroken(null); p.onSaved() }} />
      )}
      {inUse && <InUseDialog column={inUse.column} uses={inUse.uses} onClose={() => setInUse(null)} />}
    </div>
  )
}
