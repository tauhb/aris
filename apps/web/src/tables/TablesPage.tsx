import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { TableSummary } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'
import { fmtAgo } from '../lib/time.ts'
import { navigate, tablePath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { usePopover } from '../lib/usePopover.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import { CsvImportDialog } from './CsvImportDialog.tsx'
import { NewTableMenu } from './NewTableMenu.tsx'

const EMPTY = `Tạo bảng để lưu danh sách khách, đơn hàng hay việc theo dõi. Bot cũng đọc và ghi được: "Ghi đơn này vào bảng Đơn hàng".`
const num = new Intl.NumberFormat('vi-VN')
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Hộp đặt tên: tạo bảng trống hay đổi tên một bảng. */
function NameDialog({ title, action, initial, busy, error, onSubmit, onClose }: { title: string; action: string; initial: string; busy: boolean; error: string | null; onSubmit(name: string): void; onClose(): void }) {
  const [name, setName] = useState(initial)
  const boxRef = useRef<HTMLFormElement>(null)
  const inRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { inRef.current?.focus(); inRef.current?.select() }, [])
  const ok = name.trim().length > 0
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog tb-dlg" role="dialog" aria-modal="true" aria-labelledby="tb-name-title" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onSubmit(name.trim()) }}>
        <h2 id="tb-name-title">{title}</h2>
        <div className="field"><label htmlFor="tb-name">Tên bảng</label><input id="tb-name" ref={inRef} value={name} maxLength={64} onChange={(e) => setName(e.target.value)} /></div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ok || busy}>{action}</button>
        </div>
      </form>
    </div>
  )
}

/** Hộp xoá hẳn: nút chỉ bật khi gõ đúng tên bảng. Lỗi từ API (ví dụ không đủ quyền) hiện trong hộp. */
function DeleteDialog({ table, busy, error, onConfirm, onClose }: { table: TableSummary; busy: boolean; error: string | null; onConfirm(): void; onClose(): void }) {
  const [typed, setTyped] = useState('')
  const boxRef = useRef<HTMLFormElement>(null)
  const inRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { inRef.current?.focus() }, [])
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog tb-dlg" role="dialog" aria-modal="true" aria-labelledby="tb-del-title" onSubmit={(e) => { e.preventDefault(); if (typed === table.name && !busy) onConfirm() }}>
        <h2 id="tb-del-title">{`Xoá hẳn bảng ${table.name}?`}</h2>
        <p className="sp-body">{`Toàn bộ ${num.format(table.rowCount)} dòng và lịch sử của bảng bị xoá, không khôi phục được.`}</p>
        <div className="field"><label htmlFor="tb-del">Gõ tên bảng để xác nhận</label><input id="tb-del" ref={inRef} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} /></div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-danger" disabled={typed !== table.name || busy}>Xoá hẳn</button>
        </div>
      </form>
    </div>
  )
}

function RowMenu({ table, busy, onRename, onArchive }: { table: TableSummary; busy: boolean; onRename(): void; onArchive(): void }) {
  const pop = usePopover()
  const pick = (fn: () => void) => () => { pop.setOpen(false); fn() }
  return (
    <span role="cell" className="tb-more" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Thao tác bảng ${table.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="tb-menu" role="menu" aria-label={`Bảng ${table.name}`}>
          <button type="button" role="menuitem" onClick={pick(onRename)}>Đổi tên</button>
          <button type="button" role="menuitem" disabled={busy} onClick={pick(onArchive)}>Lưu trữ</button>
        </div>
      )}
    </span>
  )
}

const Maker = ({ t }: { t: TableSummary }) => (
  <span role="cell" className="tb-by">{t.createdBy.kind === 'bot' && <i className="tb-dot" aria-hidden="true" />}<span>{t.createdBy.name}</span></span>
)

type Dlg = { kind: 'new' } | { kind: 'issues' } | { kind: 'csv' } | { kind: 'rename'; table: TableSummary } | { kind: 'delete'; table: TableSummary }

/**
 * Danh sách bảng của space (NC18; bản vẽ 1): ô tìm, Tạo bảng, bảng danh sách, mục Đã lưu trữ thu gọn.
 * Chọn space như Trang App: ô chọn hiện khi có từ hai space.
 */
export function TablesPage() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [picked, setPicked] = useState<string | null>(null)
  const ids = (spaces.data ?? []).map((x) => x.id)
  const spaceId = picked && ids.includes(picked) ? picked : ids[0]
  const space = spaces.data?.find((x) => x.id === spaceId)
  const [q, setQ] = useState('')
  const [dlg, setDlg] = useState<Dlg | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const live = useQuery({ queryKey: ['tables', spaceId, false], enabled: !!spaceId, queryFn: () => rpc.tables.list({ spaceId: spaceId! }) })
  const archived = useQuery({ queryKey: ['tables', spaceId, true], enabled: !!spaceId, queryFn: () => rpc.tables.list({ spaceId: spaceId!, archived: true }) })
  const refresh = () => qc.invalidateQueries({ queryKey: ['tables', spaceId] })
  const create = useMutation({ mutationFn: (v: { name: string; template?: 'issues' }) => rpc.tables.create({ spaceId: spaceId!, ...v }), onSuccess: (r) => { void refresh(); setDlg(null); navigate(tablePath(r.id)) } })
  const rename = useMutation({ mutationFn: (v: { tableId: string; name: string }) => rpc.tables.update(v), onSuccess: () => { void refresh(); setDlg(null) } })
  const archive = useMutation({ mutationFn: (tableId: string) => rpc.tables.archive({ tableId }), onSuccess: () => void refresh() })
  const restore = useMutation({ mutationFn: (tableId: string) => rpc.tables.restore({ tableId }), onSuccess: () => void refresh() })
  const del = useMutation({ mutationFn: (v: { tableId: string; confirmName: string }) => rpc.tables.delete(v), onSuccess: () => { void refresh(); setDlg(null) } })
  const close = () => { setDlg(null); create.reset(); rename.reset(); del.reset(); archive.reset(); restore.reset() }
  const needle = q.trim().toLocaleLowerCase('vi')
  const items = (live.data ?? []).filter((t) => !needle || t.name.toLocaleLowerCase('vi').includes(needle))
  const gone = archived.data ?? []
  const open = (id: string) => (e: { preventDefault(): void }) => { e.preventDefault(); navigate(tablePath(id)) }
  const failed = live.error ?? archive.error ?? restore.error
  return (
    <div className="pg tb-pg">
      <div className="pg-main">
        <PageTop title="Bảng" sub={space ? `Bảng dữ liệu của ${space.name}` : undefined}>
          {(spaces.data?.length ?? 0) > 1 && <select className="app-sel" aria-label="Space" value={spaceId ?? ''} onChange={(e) => { setPicked(e.target.value); setQ('') }}>{spaces.data!.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
          <input className="app-q" type="search" aria-label="Tìm bảng" placeholder="Tìm bảng" value={q} onChange={(e) => setQ(e.target.value)} />
          {spaceId && <NewTableMenu onBlank={() => setDlg({ kind: 'new' })} onIssues={() => setDlg({ kind: 'issues' })} onCsv={() => setDlg({ kind: 'csv' })} />}
        </PageTop>
        <div className="pg-body app-body">
          {(live.data?.length ?? 0) > 0 && <p className="tb-intro">Lưu danh sách khách, đơn hàng hay việc theo dõi. Bot đọc và ghi được vào bảng.</p>}
          {failed != null && <p className="form-error" role="alert">{errText(failed, 'Không tải được danh sách bảng. Thử lại sau.')}</p>}
          {live.isSuccess && (live.data.length === 0 ? <p className="pg-empty app-empty">{EMPTY}</p>
            : items.length === 0 ? <p className="pg-empty app-empty">Không có bảng nào khớp.</p>
            : (
              <div className="tb-tbl" role="table" aria-label="Bảng dữ liệu">
                <div className="tb-row head" role="row">
                  <span role="columnheader">Tên</span><span role="columnheader" className="r">Dòng</span><span role="columnheader">Cập nhật</span><span role="columnheader">Tạo bởi</span><span role="columnheader" aria-label="Thao tác" />
                </div>
                {items.map((t) => (
                  <div key={t.id} className="tb-row" role="row">
                    <a role="cell" className="tb-name" href={tablePath(t.id)} onClick={open(t.id)}><b>{t.name}</b>{t.description && <small>{t.description}</small>}</a>
                    <span role="cell" className="r num">{num.format(t.rowCount)}</span>
                    <span role="cell" className="tb-up">{fmtAgo(new Date(t.updatedAt))}</span>
                    <Maker t={t} />
                    <RowMenu table={t} busy={archive.isPending} onRename={() => setDlg({ kind: 'rename', table: t })} onArchive={() => { restore.reset(); archive.mutate(t.id) }} />
                  </div>
                ))}
              </div>
            ))}
          {gone.length > 0 && (
            <section className="tb-arch">
              <button type="button" className="tb-arch-head" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}><Icon name="chevron" />{`Đã lưu trữ (${gone.length})`}</button>
              {showArchived && (
                <div className="tb-tbl" role="table" aria-label="Bảng đã lưu trữ">
                  {gone.map((t) => (
                    <div key={t.id} className="tb-row arch" role="row">
                      <span role="cell" className="tb-name"><b>{t.name}</b>{t.description && <small>{t.description}</small>}</span>
                      <span role="cell" className="r num">{num.format(t.rowCount)}</span>
                      <span role="cell" className="tb-up">{fmtAgo(new Date(t.updatedAt))}</span>
                      <Maker t={t} />
                      <span role="cell" className="tb-acts">
                        <button type="button" className="btn-text" disabled={restore.isPending} onClick={() => { archive.reset(); restore.mutate(t.id) }}>Khôi phục</button>
                        {t.canDelete && <button type="button" className="btn-text tb-danger" onClick={() => setDlg({ kind: 'delete', table: t })}>Xoá hẳn…</button>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      {dlg?.kind === 'new' && <NameDialog title="Bảng mới" action="Tạo bảng" initial="" busy={create.isPending} error={create.error ? errText(create.error, 'Không tạo được bảng.') : null} onSubmit={(n) => create.mutate({ name: n })} onClose={close} />}
      {dlg?.kind === 'issues' && <NameDialog title="Bảng Issues mới" action="Tạo bảng" initial="Issues" busy={create.isPending} error={create.error ? errText(create.error, 'Không tạo được bảng.') : null} onSubmit={(n) => create.mutate({ name: n, template: 'issues' })} onClose={close} />}
      {dlg?.kind === 'csv' && spaceId && <CsvImportDialog target={{ kind: 'new', spaceId }} onDone={(id) => { void refresh(); setDlg(null); navigate(tablePath(id)) }} onClose={close} />}
      {dlg?.kind === 'rename' && <NameDialog title="Đổi tên bảng" action="Lưu" initial={dlg.table.name} busy={rename.isPending} error={rename.error ? errText(rename.error, 'Không đổi được tên.') : null} onSubmit={(n) => rename.mutate({ tableId: dlg.table.id, name: n })} onClose={close} />}
      {dlg?.kind === 'delete' && <DeleteDialog table={dlg.table} busy={del.isPending} error={del.error ? errText(del.error, 'Không xoá được bảng.') : null} onConfirm={() => del.mutate({ tableId: dlg.table.id, confirmName: dlg.table.name })} onClose={close} />}
    </div>
  )
}
