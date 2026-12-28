import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Member, TableDetail } from '@aris/contracts/tables'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useRpc } from '../lib/rpc.ts'
import { rpcErrInfo } from './GridDialogs.tsx'
import { actorText, fmtCell } from './format.ts'
import { HistoryEntry, historyFileIds, useFileMetas, useInfiniteHistory } from './RowHistory.tsx'

/** Lịch sử bảng: mọi thay đổi (dòng, cột, nhập CSV), lọc theo người hoặc bot; dòng đã xoá khôi phục được. */
export function TableHistoryDialog({ table, onClose, onRestored }: { table: TableDetail; onClose(): void; onRestored?(): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const boxRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: busy !== null })
  useEffect(() => { boxRef.current?.querySelector<HTMLElement>('button')?.focus() }, [])
  const membersQ = useQuery({ queryKey: ['table-members', table.spaceId], queryFn: () => rpc.tables.members({ spaceId: table.spaceId }) })
  const members = new Map((membersQ.data ?? ([] as Member[])).map((m) => [m.id, m]))
  const [version, setVersion] = useState(0)
  const q = useInfiniteHistory(rpc, table.id, undefined, version)
  const files = useFileMetas(table.id, historyFileIds(q.items, table.columns))
  const [who, setWho] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [restored, setRestored] = useState<Set<string>>(new Set())

  const actorKey = (a: { kind: string; id: string | null; name: string }) => `${a.kind}:${a.id ?? a.name}`
  const actors = [...new Map(q.items.map((i) => [actorKey(i.actor), i.actor])).entries()]
  const shown = who ? q.items.filter((i) => actorKey(i.actor) === who) : q.items

  async function restore(id: string) {
    setBusy(id); setError(null)
    try {
      await rpc.tables.rows.restore({ tableId: table.id, historyId: id })
      setRestored((s) => new Set(s).add(id)); setVersion((v) => v + 1)
      void qc.invalidateQueries({ queryKey: ['table-rows', table.id] }); void qc.invalidateQueries({ queryKey: ['table', table.id] })
      onRestored?.()
    } catch (e) { setError(rpcErrInfo(e).message || 'Không khôi phục được dòng. Thử lại sau.') } finally { setBusy(null) }
  }
  const deletedName = (values: Record<string, unknown> | null) => {
    const cols = table.columns.filter((c) => !c.archived).slice(0, 2)
    return cols.flatMap((c) => { const s = fmtCell(c, values?.[c.id], { members }); return s ? [s] : [] }).join(' · ')
  }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng sp-dialog tb-dlg tb-hdlg" role="dialog" aria-modal="true" aria-labelledby="tb-hist-title">
        <h2 id="tb-hist-title">Lịch sử bảng</h2>
        <label className="tb-hfilter">Lọc theo người hoặc bot
          <select aria-label="Lọc theo người hoặc bot" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Tất cả</option>
            {actors.map(([k, a]) => <option key={k} value={k}>{actorText(a)}</option>)}
          </select>
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="tb-hscroll">
          {q.isPending ? <p className="tb-pop-note">Đang tải lịch sử…</p>
            : q.isError ? <p className="form-error" role="alert">Không tải được lịch sử. Thử lại sau.</p>
            : shown.length === 0 ? <p className="tb-pop-note">{who && q.hasNext ? 'Chưa thấy trong các mục đã tải.' : 'Chưa có thay đổi nào.'}</p>
            : (
              <ul className="tb-hlist">
                {shown.map((it) => (
                  <HistoryEntry key={it.id} item={it} columns={table.columns} members={members} files={files}>
                    {it.op === 'delete' && it.restorable && (
                      <div className="tb-hrestore">
                        {deletedName(it.before) && <span className="tb-dim">{deletedName(it.before)}</span>}
                        {restored.has(it.id)
                          ? <span>Đã khôi phục</span>
                          : <button type="button" className="btn-text" disabled={busy !== null} onClick={() => void restore(it.id)}>Khôi phục dòng</button>}
                      </div>
                    )}
                  </HistoryEntry>
                ))}
              </ul>
            )}
          {q.hasNext && <button type="button" className="btn-text" disabled={q.more} onClick={q.fetchNext}>Xem thêm</button>}
        </div>
        <p className="tb-pop-note">Lịch sử giữ 180 ngày.</p>
        <div className="ng-foot"><button type="button" className="btn-text" onClick={onClose}>Đóng</button></div>
      </div>
    </div>
  )
}
