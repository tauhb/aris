import { useMemo, useRef, useState, type DragEvent } from 'react'
import type { IssueWorkView } from '@aris/contracts/issues'
import type { Column, Member, Row, TableDetail, TableView, ViewConfig } from '@aris/contracts/tables'
import { useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { tablePath } from '../lib/route.ts'
import { rpcErrInfo } from './GridDialogs.tsx'
import { MoveMenu } from './MoveMenu.tsx'
import { colorVars, fmtCell } from './format.ts'
import { dropTarget, lanesOf } from './kanban.ts'
import { useBotTouched } from './useBotTouched.ts'
import { blankValues } from './issues.ts'
import { OPEN_STATES, stateLabel } from './issueWork.ts'
import { StartWorkDialog } from './StartWorkDialog.tsx'

export interface KanbanProps {
  table: TableDetail
  view: TableView
  /** Cấu hình đang xem (cột nhóm, trường trên thẻ, sắp xếp). */
  cfg: ViewConfig
  rows: Row[]
  /** Cột đang hiện theo thứ tự của dạng xem: cột đầu làm tiêu đề thẻ. */
  columns: Column[]
  hasNext: boolean
  onFetchNext(): void
  members: Member[]
  /** Thay một dòng trong bộ nhớ sau khi chuyển hoặc khi gặp xung đột. */
  patchLocal(row: Row): void
  onOpenRow(rowId: string): void
  /** Đã thêm hoặc chuyển dòng: nơi gọi tải lại dòng và bảng. */
  onSaved(): void
  /** Màn điện thoại: nút ⋯ mở tấm dưới thay vì menu nổi. */
  phone?: boolean
  /** GĐ 4: lần chạy việc nền mới nhất của từng dòng; chỉ bảng Issues có. */
  work?: Map<string, IssueWorkView>
  onWorkStarted?(): void
}

const key = (id: string | null) => id ?? '_none'
const CONFLICT_TEXT = (name: string) => `Thẻ vừa được ${name} sửa. Đã tải bản mới, hãy thử chuyển lại.`

/**
 * Kanban của dạng xem "kanban" (NC18, bản vẽ 3): mỗi lựa chọn của cột nhóm là một làn.
 * Kéo thả HTML5; mỗi thẻ có nút ⋯ "Chuyển sang…" cho bàn phím và điện thoại. Đang có sắp xếp thì chỉ đổi làn, không đổi thứ tự trong làn.
 */
export function Kanban(p: KanbanProps) {
  const { table, view, cfg, rows } = p
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), enabled: !!p.work?.size })
  const column = table.columns.find((c) => c.id === cfg.groupBy && !c.archived && c.type === 'select' && !c.select?.multi)
  const lanes = useMemo(() => (column ? lanesOf(column, rows) : []), [column, rows])
  const members = useMemo(() => new Map(p.members.map((m) => [m.id, m])), [p.members])
  const cols = table.columns.filter((c) => !c.archived)
  const titleCol = p.columns[0] ?? cols[0]
  const fields = (cfg.cardFields ?? []).flatMap((id) => { const c = cols.find((x) => x.id === id); return c ? [c] : [] }).slice(0, 4)
  const manual = cfg.query.sort.length === 0

  const drag = useRef<{ rowId: string; rev: number; from: string | null } | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [over, setOver] = useState<{ lane: string | null; index: number } | null>(null)
  const inflight = useRef(false)
  const [busy, setBusy] = useState(false)
  const start = () => { inflight.current = true; setBusy(true) }
  const stop = () => { inflight.current = false; setBusy(false) }
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null)
  const [starting, setStarting] = useState<Row | null>(null)
  const touched = useBotTouched(rows)

  if (!column) return <p className="pg-empty">Chọn một cột chọn một để nhóm các thẻ.</p>
  const groupBy = column.id

  async function move(row: Row, rev: number, target: string | null, from: string | null, at: { before: string | null; after: string | null }) {
    if (inflight.current) return
    const set = target === from ? undefined : { [groupBy]: target }
    setNotice(null); start()
    try {
      const r = await rpc.tables.rows.move({ tableId: table.id, rowId: row.id, expectedRevision: rev, before: at.before, after: at.after, ...(set ? { set } : {}) })
      p.patchLocal(r); p.onSaved()
    } catch (e) {
      const { kind, message, data } = rpcErrInfo(e)
      if (kind === 'CONFLICT' && data.row) { const latest = data.row as Row; p.patchLocal(latest); setNotice({ text: CONFLICT_TEXT(latest.updatedBy?.name ?? 'người khác'), warn: true }) }
      else { setNotice({ text: message || 'Không chuyển được thẻ. Thử lại sau.', warn: false }); p.onSaved() }
    } finally { stop() }
  }
  async function add(optionId: string | null) {
    if (inflight.current) return
    setNotice(null); start()
    try {
      const r = await rpc.tables.rows.create({ tableId: table.id, values: blankValues(table, { column: groupBy, value: optionId }) })
      p.onSaved()
      if (table.issues) p.onOpenRow(r.id)
    } catch (e) { setNotice({ text: rpcErrInfo(e).message || 'Không thêm được thẻ.', warn: false }) } finally { stop() }
  }

  const canStart = (rowId: string) => { const w = p.work?.get(rowId); return !!table.issues && (!w || !OPEN_STATES.has(w.state)) }
  const clearDrag = () => { drag.current = null; setDragId(null); setOver(null) }
  const onDrop = (e: DragEvent, lane: string | null) => {
    e.preventDefault()
    const d = drag.current, o = over
    clearDrag()
    if (!d || inflight.current) return
    const row = rows.find((r) => r.id === d.rowId)
    if (!row) return
    const l = lanes.find((x) => x.optionId === lane)!
    if (lane === d.from && !manual) return
    let at = { before: null as string | null, after: null as string | null }
    if (manual) {
      const idx = o && o.lane === lane ? o.index : l.rows.length
      const oldIdx = l.rows.findIndex((r) => r.id === d.rowId)
      const rest = l.rows.filter((r) => r.id !== d.rowId)
      at = dropTarget(rest, oldIdx >= 0 && oldIdx < idx ? idx - 1 : idx)
      // Thả đúng chỗ cũ trong cùng làn: không có gì để đổi.
      if (lane === d.from && at.before === (l.rows[oldIdx + 1]?.id ?? null) && at.after === (l.rows[oldIdx - 1]?.id ?? null)) return
    }
    void move(row, d.rev, lane, d.from, at)
  }
  const overCard = (e: DragEvent, lane: string | null, i: number) => {
    if (!drag.current || !manual) return
    e.preventDefault(); e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const idx = e.clientY < rect.top + rect.height / 2 ? i : i + 1
    setOver((o) => (o && o.lane === lane && o.index === idx ? o : { lane, index: idx }))
  }

  return (
    <div className="tb-kanban">
      <div className="tb-lanes">
        {lanes.map((lane) => {
          const target = over?.lane === lane.optionId && !!dragId && (manual || drag.current?.from !== lane.optionId)
          const bar = (i: number) => target && manual && over!.index === i ? <div className="tb-kc-drop" aria-hidden="true" /> : null
          return (
            <section key={key(lane.optionId)} className={target ? 'tb-lane drop' : 'tb-lane'} aria-label={`Làn ${lane.label}`}
              onDragOver={(e) => { if (!drag.current) return; e.preventDefault(); setOver((o) => (o && o.lane === lane.optionId ? o : { lane: lane.optionId, index: lane.rows.length })) }}
              onDrop={(e) => onDrop(e, lane.optionId)}>
              <header className="tb-lane-head"><span className="tb-pill-chip" style={colorVars(lane.color)}>{lane.label}</span><span className="tb-lane-count">{lane.rows.length}{p.hasNext ? '+' : ''}</span></header>
              <div className="tb-cards">
                {lane.rows.map((r, i) => {
                  const title = titleCol ? fmtCell(titleCol, r.values[titleCol.id], { members }) : ''
                  return (
                    <div key={r.id}>
                      {bar(i)}
                      <article className={['tb-kcard', dragId === r.id && 'dragging', touched.has(r.id) && 'bot'].filter(Boolean).join(' ')} data-row={r.id} draggable
                        onDragStart={(e) => { drag.current = { rowId: r.id, rev: r.revision, from: lane.optionId }; setDragId(r.id); e.dataTransfer?.setData('text/plain', r.id); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move' }}
                        onDragEnd={clearDrag}
                        onDragOver={(e) => overCard(e, lane.optionId, i)}>
                        <div className="tb-kc-top">
                          <a className="tb-kc-title" href={tablePath(table.id, view.id, r.id)} draggable={false} onClick={(e) => { e.preventDefault(); p.onOpenRow(r.id) }}>{title || 'Không tên'}</a>
                          <MoveMenu onWork={canStart(r.id) ? () => setStarting(r) : undefined} phone={!!p.phone} title={title || 'Không tên'} lanes={lanes} current={lane.optionId} onMove={(to) => void move(r, r.revision, to, lane.optionId, manual ? dropTarget(lanes.find((l) => l.optionId === to)!.rows, Infinity) : { before: null, after: null })} />
                        </div>
                        {fields.length > 0 && <p className="tb-kc-fields">{fields.map((c) => fmtCell(c, r.values[c.id], { members })).filter(Boolean).join(' · ')}</p>}
                        {p.work?.get(r.id) && <p className="tb-kc-work"><span className="tb-work-state" data-state={p.work.get(r.id)!.state}>{`${p.work.get(r.id)!.botName}: ${stateLabel(p.work.get(r.id)!, me.data?.user.id)}`}</span></p>}
                      </article>
                    </div>
                  )
                })}
                {bar(lane.rows.length)}
              </div>
              <button type="button" className="tb-lane-add" disabled={busy} onClick={() => void add(lane.optionId)}>+ Thêm</button>
            </section>
          )
        })}
      </div>
      {p.hasNext && <button type="button" className="btn-text tb-kmore" onClick={p.onFetchNext}>Tải thêm</button>}
      {starting && <StartWorkDialog table={table} row={starting} onClose={() => setStarting(null)} onStarted={() => { setStarting(null); p.onWorkStarted?.() }} />}
      {notice && (
        <div className={notice.warn ? 'tb-toast warn' : 'tb-toast'} role="status">
          <span>{notice.text}</span>
          <button type="button" className="icon-btn" aria-label="Đóng thông báo" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}
    </div>
  )
}
