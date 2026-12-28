import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { TABLE_LIMITS, newOptionId, type Column, type Member, type Row, type TableDetail } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'
import { fmtSize, isImage } from '../lib/files.ts'
import { useRpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import { CellEditor } from './CellEditor.tsx'
import { IssueWorkPanel } from './IssueWorkPanel.tsx'
import { nextColor } from './ColumnDialog.tsx'
import { ConfirmDialog, rpcErrInfo } from './GridDialogs.tsx'
import { actorText, isAutomated, colorVars, fmtAt, fmtCell, fmtDay } from './format.ts'
import { RowHistory, fileIds, useFileMetas, type FileLookup, type FileMeta } from './RowHistory.tsx'

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const conflictText = (name: string) => `Dòng vừa được ${name} sửa. Đã tải bản mới. Giá trị anh vừa gõ vẫn còn trong ô để lưu lại.`

async function uploadTableFile(tableId: string, file: File): Promise<FileMeta> {
  if (file.size > TABLE_LIMITS.fileBytes) throw new Error(`${file.name} vượt 10 MB.`)
  const fd = new FormData(); fd.set('file', file)
  let r: Response
  try { r = await fetch(`/api/tables/${encodeURIComponent(tableId)}/files`, { method: 'POST', body: fd, credentials: 'include' }) } catch {
    throw new Error('Mất kết nối, tải lên chưa xong. Thử lại sau.')
  }
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { message?: string }).message ?? 'Không tải được tệp lên.')
  return (await r.json()) as FileMeta
}

function FileRow({ id, files, onRemove }: { id: string; files: FileLookup; onRemove(name: string): void }) {
  const m = files(id)
  const name = m ? m.name : m === undefined ? 'Đang tải…' : 'Tệp không còn'
  return (
    <li className="tb-frow">
      {m && isImage(m.mime) && <img className="tb-fthumb" src={`/api/files/${encodeURIComponent(id)}`} alt="" width={36} height={36} />}
      <a className="tb-fname" href={`/api/files/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">{name}</a>
      {m && <span className="tb-fsize">{fmtSize(m.size)}</span>}
      <button type="button" className="icon-btn" aria-label={`Gỡ ${name}`} onClick={() => onRemove(name)}><Icon name="x" /></button>
    </li>
  )
}

/**
 * Bảng bên của dòng (NC18; bản vẽ 4): tiêu đề theo hai cột đầu, người sửa cuối, tab Trường (sửa tại chỗ) và Lịch sử.
 * Sửa ô dùng cùng quy tắc với lưới: gửi kèm phiên bản dòng, CONFLICT nạp bản mới, INVALID hiện dưới ô.
 */
export function RowPanel({ table, rowId, onClose, onSaved }: { table: TableDetail; rowId: string; onClose(): void; onSaved?(row: Row): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const rowKey = ['table-row', table.id, rowId] as const
  const rowQ = useQuery({ queryKey: rowKey, queryFn: () => rpc.tables.rows.get({ tableId: table.id, rowId }), retry: false })
  const membersQ = useQuery({ queryKey: ['table-members', table.spaceId], queryFn: () => rpc.tables.members({ spaceId: table.spaceId }) })
  const memberList: Member[] = membersQ.data ?? []
  const members = new Map(memberList.map((m) => [m.id, m]))
  const columns = table.columns.filter((c) => !c.archived)
  const row = rowQ.data
  const files = useFileMetas(table.id, columns.filter((c) => c.type === 'file').flatMap((c) => fileIds(row?.values[c.id])))

  const [tab, setTab] = useState<'fields' | 'history'>('fields')
  const [edit, setEdit] = useState<string | null>(null)
  const [err, setErr] = useState<{ col: string; text: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const [confirm, setConfirm] = useState<{ busy: boolean; error: string | null } | null>(null)
  const menu = usePopover()
  const fileInput = useRef<HTMLInputElement>(null)
  const uploadCol = useRef<string | null>(null)

  const gate = useRef({ confirm, menuOpen: menu.open }); gate.current = { confirm, menuOpen: menu.open }
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !gate.current.confirm && !gate.current.menuOpen) onClose() }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])

  const put = (next: Row) => { qc.setQueryData(rowKey, next); setVersion((v) => v + 1); onSaved?.(next) }

  /** Lưu một ô. Trả true khi lưu xong (hoặc không đổi). */
  async function commit(col: Column, value: unknown, opts: { base?: Row; retry?: (latest: Row) => unknown } = {}): Promise<boolean> {
    const row = opts.base ?? rowQ.data
    if (!row) return false
    if (same(row.values[col.id], value)) { setEdit(null); setErr(null); return true }
    setBusy(true)
    try {
      const next = await rpc.tables.rows.update({ tableId: table.id, rowId, expectedRevision: row.revision, values: { [col.id]: value } })
      put(next); setEdit(null); setErr(null); setNotice(null)
      return true
    } catch (e) {
      const { kind, message, data } = rpcErrInfo(e)
      if (kind === 'CONFLICT' && data.row) {
        const latest = data.row as Row
        put(latest)
        // Ô tệp: tính lại từ dòng mới nhất rồi thử lại một lần (không mất tệp người khác vừa thêm).
        if (opts.retry && !opts.base) {
          const again = opts.retry(latest)
          if (again === undefined) { setErr({ col: col.id, text: `Mỗi ô tối đa ${TABLE_LIMITS.filesPerCell} tệp.` }); return false }
          setBusy(false)
          return commit(col, again, { base: latest })
        }
        setErr(null); setNotice(conflictText(latest.updatedBy?.name ?? 'người khác'))
      } else setErr({ col: col.id, text: message || 'Không lưu được ô. Thử lại sau.' })
      return false
    } finally { setBusy(false) }
  }

  async function createOption(col: Column, label: string): Promise<string | null> {
    const cur = columns.find((c) => c.id === col.id)
    const opts = cur?.select?.options ?? []
    const opt = { id: newOptionId(), label, color: nextColor(opts.length) }
    try {
      const r = await rpc.tables.columns.save({ tableId: table.id, expectedRev: table.schemaRev, columns: table.columns.map((c) => (c.id === col.id ? { ...c, select: { multi: c.select?.multi ?? false, options: [...opts, opt] } } : c)) })
      qc.setQueryData<TableDetail>(['table', table.id], (d) => d && { ...d, columns: r.columns, schemaRev: r.schemaRev })
      return opt.id
    } catch (e) {
      const { kind, message } = rpcErrInfo(e)
      if (kind === 'CONFLICT') void qc.invalidateQueries({ queryKey: ['table', table.id] })
      setErr({ col: col.id, text: kind === 'CONFLICT' ? 'Cột vừa được người khác đổi.' : message || 'Không thêm được nhãn. Thử lại sau.' })
      return null
    }
  }

  async function upload(col: Column, files: File[]) {
    if (!row || !files.length) return
    const have = fileIds(row.values[col.id])
    if (have.length + files.length > TABLE_LIMITS.filesPerCell) return setErr({ col: col.id, text: `Mỗi ô tối đa ${TABLE_LIMITS.filesPerCell} tệp.` })
    setBusy(true); setErr(null)
    try {
      const metas: FileMeta[] = []
      for (const f of files) metas.push(await uploadTableFile(table.id, f))
      for (const m of metas) qc.setQueryData(['table-file', m.id], m)
      setBusy(false)
      const added = metas.map((m) => m.id)
      await commit(col, [...have, ...added], { retry: (latest) => {
        const merged = [...fileIds(latest.values[col.id]), ...added.filter((id) => !fileIds(latest.values[col.id]).includes(id))]
        return merged.length > TABLE_LIMITS.filesPerCell ? undefined : merged
      } })
    } catch (e) { setErr({ col: col.id, text: e instanceof Error ? e.message : 'Không tải được tệp lên.' }) } finally { setBusy(false) }
  }

  async function removeRow() {
    setConfirm({ busy: true, error: null })
    try {
      await rpc.tables.rows.delete({ tableId: table.id, rowIds: [rowId] })
      void qc.invalidateQueries({ queryKey: ['table-rows', table.id] }); void qc.invalidateQueries({ queryKey: ['table', table.id] })
      setConfirm(null); onClose()
    } catch (e) { setConfirm({ busy: false, error: rpcErrInfo(e).message || 'Không xoá được dòng. Thử lại sau.' }) }
  }

  const title = row ? [columns[0], columns[1]].flatMap((c) => { const s = c ? fmtCell(c, row.values[c.id], { members }) : ''; return s ? [s] : [] }).join(' · ') || 'Dòng chưa có tên' : 'Dòng'

  return (
    <aside className="tb-panel" aria-label="Chi tiết dòng">
      <header className="tb-panel-head">
        <h2 className="tb-panel-title">{title}</h2>
        <div className="tb-pw" ref={menu.ref}>
          <button type="button" className="icon-btn" aria-label="Tác vụ của dòng" aria-haspopup="menu" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}><Icon name="more" /></button>
          {menu.open && <div className="tb-menu" role="menu" aria-label="Tác vụ của dòng"><button type="button" role="menuitem" disabled={!row} onClick={() => { menu.setOpen(false); setConfirm({ busy: false, error: null }) }}>Xoá dòng</button></div>}
        </div>
        <button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button>
      </header>
      {row && <p className="tb-panel-sub"><span className={isAutomated(row.updatedBy) ? 'tb-bot-dot' : 'tb-user-dot'} aria-hidden="true" />{`${actorText(row.updatedBy)} sửa lúc ${fmtAt(row.updatedAt)} · tạo bởi ${actorText(row.createdBy)} ${fmtDay(row.createdAt)}`}</p>}
      {table.issues && row && <IssueWorkPanel table={table} row={row} />}
      <div className="tb-tabs" role="tablist" aria-label="Nội dung bảng bên">
        {([['fields', 'Trường'], ['history', 'Lịch sử']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'tb-tab on' : 'tb-tab'} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {rowQ.isPending ? <p className="tb-pop-note">Đang tải dòng…</p>
        : rowQ.isError || !row ? <p className="form-error" role="alert">Không tìm thấy dòng này. Có thể dòng đã bị xoá.</p>
        : tab === 'history' ? <RowHistory tableId={table.id} rowId={rowId} columns={table.columns} members={members} version={version} />
        : (
          <div className="tb-panel-body">
            {notice && <p className="tb-toast warn" role="status">{notice}</p>}
            <dl className="tb-fields">
              {columns.map((c) => {
                const v = row.values[c.id]
                const e = err?.col === c.id ? err.text : null
                return (
                  <div className="tb-field" key={c.id}>
                    <dt>{c.name}</dt>
                    <dd>
                      {c.type === 'file' ? (
                        <>
                          <ul className="tb-flist">{fileIds(v).map((id) => <FileRow key={id} id={id} files={files} onRemove={() => { const drop = (l: unknown) => { const k = fileIds(l).filter((x) => x !== id); return k.length ? k : null }; void commit(c, drop(v), { retry: (latest) => drop(latest.values[c.id]) }) }} />)}</ul>
                          <button type="button" className="tb-upload" disabled={busy || fileIds(v).length >= TABLE_LIMITS.filesPerCell} onClick={() => { uploadCol.current = c.id; fileInput.current?.click() }}>Tải tệp lên (tối đa 10 MB, 10 tệp)</button>
                          {e && <p className="tb-cerr" role="alert">{e}</p>}
                        </>
                      ) : edit === c.id ? (
                        <div className="tb-fedit">
                          <CellEditor col={c} value={v} members={memberList} error={e} busy={busy} conflict={!!notice}
                            onCommit={(val) => void commit(c, val)} onCancel={() => { setEdit(null); setErr(null); setNotice(null) }} onCreateOption={(l) => createOption(c, l)} />
                        </div>
                      ) : (
                        <button type="button" className="tb-fval" aria-label={`Sửa ${c.name}`} onClick={() => { setErr(null); setEdit(c.id) }}>
                          {c.type === 'select' && fmtCell(c, v, { members })
                            ? <span className="tb-fchips">{(Array.isArray(v) ? v : [v]).flatMap((id) => { const o = c.select?.options.find((x) => x.id === id); return o ? [<span key={o.id} className="tb-pill-chip" style={colorVars(o.color)}>{o.label}</span>] : [] })}</span>
                            : fmtCell(c, v, { members }) || <span className="tb-dim">Trống</span>}
                        </button>
                      )}
                    </dd>
                  </div>
                )
              })}
            </dl>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
              const col = columns.find((c) => c.id === uploadCol.current); const files = [...(e.target.files ?? [])]; e.target.value = ''
              if (col) void upload(col, files)
            }} />
          </div>
        )}
      {confirm && (
        <ConfirmDialog title="Xoá dòng này?" action="Xoá" busy={confirm.busy} error={confirm.error} onConfirm={() => void removeRow()} onClose={() => setConfirm(null)}>
          <p className="tb-pop-note">Dòng biến mất khỏi bảng. Lịch sử bảng giữ lại 180 ngày để khôi phục.</p>
        </ConfirmDialog>
      )}
    </aside>
  )
}
