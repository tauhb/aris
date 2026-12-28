import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { newStepId } from '@aris/contracts/workflows'
import { OPS_BY_TYPE, TABLE_LIMITS, type Column, type Filter, type Member, type TableDetail, type TableQuery, type ViewConfig, type ViewKind } from '@aris/contracts/tables'
import { Icon } from '../components/Icon.tsx'
import { navigate, tablePath, tablesPath, workflowPath, workflowsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { BottomSheet } from './BottomSheet.tsx'
import { MobileList } from './MobileList.tsx'
import { FilterPopover, filterReady } from './FilterPopover.tsx'
import { Grid } from './Grid.tsx'
import { Kanban } from './Kanban.tsx'
import { RowPanel } from './RowPanel.tsx'
import { CsvImportDialog } from './CsvImportDialog.tsx'
import { downloadCsv } from './csvDownload.ts'
import { TableHistoryDialog } from './TableHistoryDialog.tsx'
import { CardFieldsPopover, HideColumnsPopover } from './HideColumnsPopover.tsx'
import { SortPopover, sortable, sortLabel } from './SortPopover.tsx'
import { ViewTabs } from './ViewTabs.tsx'
import { isNetworkErr } from '../workflows/errors.ts'
import { runErrMsg } from '../workflows/format.ts'
import { opLabel } from './format.ts'
import { useRows } from './useRows.ts'
import { blankValues, quickFilters } from './issues.ts'
import { latestByRow, OPEN_STATES } from './issueWork.ts'

const num = new Intl.NumberFormat('vi-VN')
const SAVE_MS = 600
const SEARCH_MS = 300
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Nút thanh công cụ mở một bảng nổi (đóng khi bấm ra ngoài hoặc Esc); trên điện thoại mở tấm dưới (BottomSheet). */
function ToolPop({ title, label, on, openSignal, children }: { title: string; label: string; on?: boolean; openSignal?: number; children: ReactNode }) {
  const pop = usePopover()
  const phone = useMedia(MQ.phone)
  // openSignal tăng thì mở bảng nổi (menu đầu cột "Lọc theo cột này").
  useEffect(() => { if (openSignal) pop.setOpen(true) }, [openSignal]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="tb-pw" ref={pop.ref}>
      <button type="button" className={on ? 'tb-pill on' : 'tb-pill'} aria-haspopup="dialog" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>{label}</button>
      {pop.open && (phone ? <BottomSheet title={title} dialog={false} onClose={() => pop.setOpen(false)}>{children}</BottomSheet> : children)}
    </div>
  )
}

/** Chữ sửa tại chỗ: bấm để sửa, Enter hoặc rời ô để lưu, Esc để huỷ. */
function InlineText({ value, label, placeholder, max, tag, onSave }: { value: string; label: string; placeholder?: string; max: number; tag: 'h1' | 'p'; onSave(v: string): void }) {
  const [editing, setEditing] = useState(false)
  const [v, setV] = useState(value)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (editing) { ref.current?.focus(); ref.current?.select() } }, [editing])
  const done = (save: boolean) => { setEditing(false); if (save && v.trim() !== value && (tag === 'p' || v.trim())) onSave(v.trim()) }
  if (editing) return <input ref={ref} className={`tb-inline ${tag}`} aria-label={label} value={v} maxLength={max} onChange={(e) => setV(e.target.value)} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false) }} />
  const text = value || placeholder || ''
  const btn = <button type="button" className={value ? 'tb-edit' : 'tb-edit empty'} title={label} onClick={() => { setV(value); setEditing(true) }}>{text}</button>
  return tag === 'h1' ? <h1 className="tb-title">{btn}</h1> : <span className="tb-desc">{btn}</span>
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Thứ tự cột theo `order` (cột thiếu xếp cuối), bỏ cột ẩn. */
function visibleColumns(columns: Column[], cfg: ViewConfig): Column[] {
  const rank = (id: string) => { const i = cfg.order.indexOf(id); return i < 0 ? Infinity : i }
  return columns.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.id) - rank(b.c.id) || a.i - b.i).map((x) => x.c).filter((c) => !cfg.hidden.includes(c.id))
}

/**
 * Trang một bảng (NC18; bản vẽ 2): đầu trang, tab dạng xem, thanh công cụ, nội dung.
 * Lọc, sắp xếp, ẩn cột áp ngay và lưu vào dạng xem (gỡ dội 600 ms); "Đặt lại" trả về cấu hình lúc mở trang.
 * Dạng xem lưới dùng Grid. Dạng xem kanban dùng Kanban. `rowId` (query `?dong=`) mở bảng bên của dòng (RowPanel).
 */
export function TablePage({ tableId, viewId, rowId }: { tableId: string; viewId: string | null; rowId: string | null }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const detailKey = ['table', tableId] as const
  const detail = useQuery({ queryKey: detailKey, queryFn: () => rpc.tables.get({ tableId }) })
  const spaceId = detail.data?.spaceId
  const members = useQuery({ queryKey: ['table-members', spaceId], enabled: !!spaceId, queryFn: () => rpc.tables.members({ spaceId: spaceId! }) })
  const memberList: Member[] = members.data ?? []
  // NC19: "Tạo workflow khi có dòng mới". Ai là thành viên space của bảng thì tạo được workflow ở space đó (workflows.create chỉ cần thế).
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [wf, setWf] = useState<{ busy: boolean; note: string | null; unsure: boolean }>({ busy: false, note: null, unsure: false })
  const wfLock = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const t = detail.data
  const canWorkflow = !!t && !t.archivedAt && !!spaces.data?.some((x) => x.id === t.spaceId)
  const view = t ? t.views.find((v) => v.id === viewId) ?? t.views[0] : undefined
  const columns = useMemo(() => (t?.columns ?? []).filter((c) => !c.archived), [t?.columns])

  // Cấu hình đang xem của từng dạng xem; `baseline` là bản lúc mở trang cho nút "Đặt lại".
  const [local, setLocal] = useState<Record<string, ViewConfig>>({})
  const baseline = useRef<Record<string, ViewConfig>>({})
  if (view && !baseline.current[view.id]) baseline.current[view.id] = view.config
  const cfg: ViewConfig = (view && local[view.id]) || view?.config || { query: { filters: [], sort: [] }, hidden: [], order: [] }
  const dirty = !!view && !sameJson(cfg, baseline.current[view.id])

  // Lỗi mới nhất của các thao tác ghi: bắt đầu thao tác mới thì xoá lỗi cũ.
  const [failure, setFailure] = useState<unknown>(null)
  const track = { onMutate: () => setFailure(null), onError: (e: unknown) => setFailure(e) }
  const save = useMutation({
    ...track,
    mutationFn: (v: { viewId: string; config: ViewConfig }) => rpc.tables.views.update(v),
    onSuccess: (_r, v) => {
      qc.setQueryData<TableDetail>(detailKey, (d) => d && { ...d, views: d.views.map((x) => (x.id === v.viewId ? { ...x, config: v.config } : x)) })
      // Đã lưu và chưa có thay đổi mới: bỏ bản cục bộ để lần tải lại sau hiện cấu hình của người khác.
      // chỉ khi bản cục bộ đúng bằng bản vừa lưu: nếu người dùng đã đổi tiếp trong lúc chờ thì giữ bản đó
      if (pending.current?.viewId !== v.viewId) setLocal((l) => { if (!(v.viewId in l) || !sameJson(l[v.viewId], v.config)) return l; const { [v.viewId]: _drop, ...rest } = l; return rest })
    },
  })
  const pending = useRef<{ viewId: string; config: ViewConfig } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveRef = useRef(save.mutate); saveRef.current = save.mutate
  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    const p = pending.current; pending.current = null
    if (p) saveRef.current(p)
  }
  useEffect(() => flush, [])
  const change = (next: ViewConfig) => {
    if (!view) return
    setLocal((l) => ({ ...l, [view.id]: next }))
    pending.current = { viewId: view.id, config: next }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_MS)
  }
  /** Xuất theo dạng xem đã lưu: đẩy nốt bản lưu đang chờ rồi mới gọi csv.export. */
  const exportCsv = async (vid: string) => {
    setExportError(null); setExporting(true)
    try {
      if (timer.current) { clearTimeout(timer.current); timer.current = null }
      const p = pending.current; pending.current = null
      if (p) await save.mutateAsync(p)
      const r = await rpc.tables.csv.export({ tableId, viewId: vid })
      downloadCsv(r.fileName, r.csv)
    } catch (e) { setExportError(errText(e, 'Không xuất được CSV. Thử lại sau.')) } finally { setExporting(false) }
  }
  const [filterSignal, setFilterSignal] = useState(0)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [csvOpen, setCsvOpen] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [filterNote, setFilterNote] = useState<string | null>(null)
  // Lọc tạm ("Lọc n dòng này" của hộp đổi kiểu bị chặn): chỉ trong phiên xem này, không lưu vào dạng xem dùng chung.
  const [temp, setTemp] = useState<{ viewId: string | undefined; filters: Filter[] }>({ viewId: undefined, filters: [] })
  const tempFilters = temp.viewId === view?.id ? temp.filters : []
  const setQuery = (q: Partial<ViewConfig['query']>) => change({ ...cfg, query: { ...cfg.query, ...q } })

  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => { const h = setTimeout(() => setSearch(searchText.trim()), SEARCH_MS); return () => clearTimeout(h) }, [searchText])

  const ids = new Set(columns.map((c) => c.id))
  const sortIds = new Set(sortable(columns).map((o) => o.id))
  const readyFilters = cfg.query.filters.filter((f) => ids.has(f.column) && filterReady(f))
  const query: TableQuery = useMemo(
    () => ({ filters: [...readyFilters, ...tempFilters.filter((f) => ids.has(f.column))].slice(0, TABLE_LIMITS.filters), sort: cfg.query.sort.filter((s) => sortIds.has(s.column)), ...(search ? { search } : {}) }),
    [JSON.stringify(readyFilters), JSON.stringify(tempFilters), JSON.stringify(cfg.query.sort), search, columns], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const rows = useRows(tableId, query)
  // GĐ 4: tình trạng việc nền nạp một lần cho cả bảng, không gọi theo từng thẻ.
  const work = useQuery({
    queryKey: ['issue-work', tableId, 'all'], enabled: !!detail.data?.issues, queryFn: () => rpc.tables.work.list({ tableId }), retry: false,
    refetchInterval: (q) => (q.state.data?.some((w) => OPEN_STATES.has(w.state)) ? 5_000 : false),
  })
  const workByRow = useMemo(() => latestByRow(work.data ?? []), [work.data])
  // Việc đổi trạng thái thì dòng cũng đổi (Đang làm, Chờ xem): tải lại dòng.
  const workMark = (work.data ?? []).map((w) => `${w.id}:${w.state}`).join()
  const seenMark = useRef('')
  // biome-ignore lint/correctness/useExhaustiveDependencies: chỉ chạy khi dấu đổi, rows.refresh đổi mỗi lần vẽ
  useEffect(() => { if (seenMark.current && seenMark.current !== workMark) rows.refresh(); seenMark.current = workMark }, [workMark])
  const phone = useMedia(MQ.phone)

  const rename = useMutation({ ...track, mutationFn: (v: { name?: string; description?: string | null }) => rpc.tables.update({ tableId, ...v }), onSuccess: () => { void qc.invalidateQueries({ queryKey: detailKey }); void qc.invalidateQueries({ queryKey: ['tables'] }) } })
  const addRow = useMutation({ ...track, mutationFn: () => rpc.tables.rows.create({ tableId, values: blankValues(detail.data!) }), onSuccess: (r) => { rowsSaved(); if (detail.data?.issues && view) navigate(tablePath(tableId, view.id, r.id)) } })
  const rowsSaved = () => { rows.refresh(); void qc.invalidateQueries({ queryKey: detailKey }) }
  const viewsChanged = () => qc.invalidateQueries({ queryKey: detailKey })
  const createView = useMutation({ ...track, mutationFn: (v: { name: string; kind: ViewKind; config: ViewConfig }) => rpc.tables.views.create({ tableId, ...v }), onSuccess: async (r) => { await viewsChanged(); navigate(tablePath(tableId, r.id)) } })
  const renameView = useMutation({ ...track, mutationFn: (v: { viewId: string; name: string }) => rpc.tables.views.update(v), onSuccess: viewsChanged })
  const deleteView = useMutation({ ...track, mutationFn: (id: string) => rpc.tables.views.delete({ viewId: id }), onSuccess: async () => { await viewsChanged(); navigate(tablePath(tableId)) } })

  const createWorkflow = async () => {
    if (!t || wfLock.current || wf.unsure) return
    wfLock.current = true
    setWf({ busy: true, note: null, unsure: false })
    try {
      const step = { id: newStepId(), kind: 'trigger.table_row' as const, name: 'Dòng trong bảng', config: { tableId: t.id, filters: [] }, pos: { x: 0, y: 0 } }
      const r = await rpc.workflows.create({ spaceId: t.spaceId, name: `Khi có dòng mới trong ${t.name}`.slice(0, 80).trim(), graph: { steps: [step], edges: [] } })
      void qc.invalidateQueries({ queryKey: ['workflows', t.spaceId] })
      // Giữ khoá: đã tạo xong, rời trang này, không cho bấm tạo thêm. Người dùng đã rời trang bảng thì không kéo họ đi nữa.
      if (alive.current) navigate(workflowPath(r.id))
    } catch (e) {
      // Đứt mạng thì chưa biết máy chủ đã tạo chưa: giữ khoá, không cho tạo lại ngay (tránh nhân đôi), chỉ đường tới danh sách để kiểm tra.
      if (isNetworkErr(e)) { setWf({ busy: false, unsure: true, note: 'Chưa rõ workflow đã được tạo chưa vì kết nối bị đứt. Hãy xem danh sách Workflow trước khi tạo lại.' }); return }
      wfLock.current = false
      setWf({ busy: false, unsure: false, note: runErrMsg(e, 'Không tạo được workflow. Thử lại sau.') })
    }
  }

  if (detail.isPending) return <div className="pg tb-pg"><div className="pg-main"><p className="pg-empty">Đang tải bảng…</p></div></div>
  if (!t || !view) {
    return (
      <div className="pg tb-pg"><div className="pg-main tb-main">
        <p className="form-error" role="alert">{errText(detail.error, 'Không tìm thấy bảng.')}</p>
        <a className="btn-text" href={tablesPath()} onClick={(e) => { e.preventDefault(); navigate(tablesPath()) }}>Về danh sách bảng</a>
      </div></div>
    )
  }

  const kanban = view.kind === 'kanban'
  const shown = visibleColumns(columns, cfg)
  const groupable = columns.filter((c) => c.type === 'select' && !c.select?.multi)
  const nameFor = (base: string) => { let n = base, i = 2; while (t.views.some((v) => v.name === n)) n = `${base} ${i++}`; return n.slice(0, TABLE_LIMITS.viewName) }
  const blank: ViewConfig = { query: { filters: [], sort: [] }, hidden: [], order: [] }
  const saveFail = failure
  const filtered = readyFilters.length > 0 || tempFilters.length > 0 || !!search
  const sortCfg = cfg.query.sort
  // Thêm điều kiện lọc cho một cột. Không op thì lấy toán tử đầu của kiểu cột và mở bảng Lọc để nhập giá trị.
  const filterColumn = (columnId: string, op?: 'not_empty') => {
    const col = columns.find((c) => c.id === columnId)
    if (!col) return
    const filters = cfg.query.filters
    if (op) {
      if (!view || tempFilters.some((f) => f.column === columnId && f.op === op)) return
      // Lọc đang áp (đã lưu cộng tạm) không vượt trần của một truy vấn.
      if (readyFilters.length + tempFilters.length >= TABLE_LIMITS.filters) { setFilterNote(`Đã đủ ${TABLE_LIMITS.filters} điều kiện lọc. Bỏ bớt một điều kiện rồi thử lại.`); return }
      setFilterNote(null)
      setTemp({ viewId: view.id, filters: [...tempFilters, { column: columnId, op }] })
      return
    }
    if (filters.length < TABLE_LIMITS.filters) setQuery({ filters: [...filters, { column: columnId, op: OPS_BY_TYPE[col.type][0]! }] })
    setFilterSignal((n) => n + 1)
  }

  const quick = quickFilters(t, memberList)
  const isOn = (f: Filter) => tempFilters.some((x) => sameJson(x, f))
  // Hai nút cùng cột (Của tôi, Của bot) thay nhau, không cộng dồn thành lọc rỗng.
  const toggleQuick = (f: Filter) => setTemp({ viewId: view.id, filters: [...tempFilters.filter((x) => x.column !== f.column), ...(isOn(f) ? [] : [f])] })

  return (
    <div className="pg tb-pg">
      <div className="pg-main tb-main">
        <header className="tb-head">
          {phone && <a className="icon-btn tb-back" href={tablesPath()} aria-label="Về danh sách bảng" onClick={(e) => { e.preventDefault(); navigate(tablesPath()) }}><Icon name="back" /></a>}
          <nav className="tb-crumb" aria-label="Đường dẫn"><a href={tablesPath()} onClick={(e) => { e.preventDefault(); navigate(tablesPath()) }}>Bảng</a><span aria-hidden="true">/</span><span>{t.name}</span></nav>
          <InlineText tag="h1" value={t.name} label="Sửa tên bảng" max={TABLE_LIMITS.tableName} onSave={(name) => rename.mutate({ name })} />
          {phone && <button type="button" className="icon-btn tb-head-add" aria-label="Thêm dòng" disabled={addRow.isPending} onClick={() => addRow.mutate()}><Icon name="plus" /></button>}
          <p className="tb-sub">
            <span>{filtered ? `${num.format(rows.total)} / ${num.format(t.rowCount)} dòng` : `${num.format(t.rowCount)} dòng`}</span>
            <span aria-hidden="true">·</span>
            <InlineText tag="p" value={t.description ?? ''} placeholder="Thêm mô tả" label="Sửa mô tả bảng" max={TABLE_LIMITS.description} onSave={(d) => rename.mutate({ description: d || null })} />
          </p>
        </header>
        <ViewTabs tableId={tableId} views={t.views} activeId={view.id} columns={columns}
          onCreate={(kind, groupBy) => createView.mutate({ name: nameFor(kind === 'grid' ? 'Lưới mới' : 'Kanban mới'), kind, config: groupBy ? { ...blank, groupBy } : blank })}
          onRename={(id, name) => renameView.mutate({ viewId: id, name })}
          onDuplicate={(id) => { const v = t.views.find((x) => x.id === id)!; createView.mutate({ name: nameFor(`${v.name} (bản sao)`), kind: v.kind, config: id === view.id ? cfg : v.config }) }}
          onDelete={(id) => deleteView.mutate(id)} />
        <div className="tb-bar" role="toolbar" aria-label="Công cụ bảng">
          <ToolPop title="Lọc" label={readyFilters.length ? `Lọc · ${readyFilters.length}` : 'Lọc'} on={readyFilters.length > 0} openSignal={filterSignal}>
            <FilterPopover columns={columns} members={memberList} filters={cfg.query.filters} viewName={view.name} onChange={(filters) => setQuery({ filters })} />
          </ToolPop>
          <ToolPop title="Sắp xếp" label={kanban && sortCfg.length === 0 ? 'Sắp xếp · thủ công' : sortLabel(columns, sortCfg)} on={sortCfg.length > 0}>
            <SortPopover columns={columns} sort={sortCfg} onChange={(sort) => setQuery({ sort })} />
          </ToolPop>
          <ToolPop title="Ẩn cột" label={cfg.hidden.length ? `Ẩn cột · ${cfg.hidden.length}` : 'Ẩn cột'} on={cfg.hidden.length > 0}>
            <HideColumnsPopover columns={columns} hidden={cfg.hidden} onChange={(hidden) => change({ ...cfg, hidden })} />
          </ToolPop>
          {quick.map((q) => <button key={q.label} type="button" className={isOn(q.filter) ? 'tb-pill on' : 'tb-pill'} aria-pressed={isOn(q.filter)} onClick={() => toggleQuick(q.filter)}>{q.label}</button>)}
          {tempFilters.filter((f) => !quick.some((q) => sameJson(q.filter, f))).map((f) => (
            <button key={`${f.column}:${f.op}`} type="button" className="tb-chip-temp" onClick={() => setTemp({ viewId: view.id, filters: tempFilters.filter((x) => x !== f) })}>
              {`Lọc tạm: ${columns.find((c) => c.id === f.column)?.name ?? 'Cột đã xoá'} ${opLabel(f.op)} ✕`}
            </button>
          ))}
          {kanban && (
            <>
              <label className="tb-pill tb-group">Nhóm theo
                <select aria-label="Nhóm theo" value={cfg.groupBy ?? ''} onChange={(e) => change({ ...cfg, groupBy: e.target.value })}>
                  {!groupable.some((c) => c.id === cfg.groupBy) && <option value={cfg.groupBy ?? ''}>(chưa chọn)</option>}
                  {groupable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <ToolPop title="Trường trên thẻ" label={cfg.cardFields?.length ? `Trường trên thẻ · ${cfg.cardFields.length}` : 'Trường trên thẻ'} on={!!cfg.cardFields?.length}>
                <CardFieldsPopover columns={columns} fields={cfg.cardFields ?? []} max={TABLE_LIMITS.cardFields} onChange={(cardFields) => change({ ...cfg, cardFields })} />
              </ToolPop>
            </>
          )}
          <label className="tb-search"><Icon name="search" /><input type="search" aria-label="Tìm trong bảng" placeholder="Tìm" maxLength={TABLE_LIMITS.search} value={searchText} onChange={(e) => setSearchText(e.target.value)} /></label>
          {dirty && <button type="button" className="tb-pill warn" onClick={() => { change(baseline.current[view.id]!) }}>Khác bản đã lưu · Đặt lại</button>}
          <span className="tb-fill" />
          {!phone && <button type="button" className="tb-pill add" disabled={addRow.isPending} onClick={() => addRow.mutate()}><Icon name="plus" />Thêm dòng</button>}
          <MoreMenu exporting={exporting} onHistory={() => { setExportError(null); setHistoryOpen(true) }} onImport={() => { setExportError(null); setCsvOpen(true) }} onExport={() => void exportCsv(view.id)} onWorkflow={canWorkflow ? () => void createWorkflow() : undefined} wfBlocked={wf.busy || wf.unsure} />
        </div>
        {exportError && <p className="form-error" role="alert">{exportError}</p>}
        {wf.busy && <p className="muted small" role="status">Đang tạo workflow…</p>}
        {wf.note && (
          <div className="tb-wfnote">
            <p className="form-error" role="alert">{wf.note}</p>
            {!wf.unsure && <button type="button" className="btn-text" onClick={() => setWf((w) => ({ ...w, note: null }))}>Đóng</button>}
            {wf.unsure && <a className="text-act" href={workflowsPath()} onClick={(e) => { e.preventDefault(); navigate(workflowsPath()) }}>Mở danh sách Workflow</a>}
          </div>
        )}
        {filterNote && <p className="form-error" role="status">{filterNote}</p>}
        {saveFail != null && <p className="form-error" role="alert">{errText(saveFail, 'Không lưu được thay đổi. Thử lại sau.')}</p>}
        <div className={kanban || phone ? 'tb-body' : 'tb-body grid'}>
          {rows.isError ? <p className="form-error" role="alert">{errText(rows.error, 'Không tải được dòng. Thử lại sau.')}</p>
            : rows.isLoading ? <p className="pg-empty">Đang tải dòng…</p>
            : !kanban && phone ? (
              <MobileList tableId={tableId} viewId={view.id} columns={shown} rows={rows.rows} members={memberList} hasNext={rows.hasNext} emptyText={filtered ? 'Không có dòng nào khớp.' : 'Bảng chưa có dòng nào.'}
                onFetchNext={rows.fetchNext} onOpenRow={(id) => navigate(tablePath(tableId, view.id, id))} />
            )
            : !kanban ? (
              <Grid table={t} view={view} cfg={cfg} columns={shown} rows={rows.rows} members={memberList} hasNext={rows.hasNext} emptyText={filtered ? 'Không có dòng nào khớp.' : 'Bảng chưa có dòng nào.'}
                onFetchNext={rows.fetchNext} patchLocal={rows.patchLocal} onOpenRow={(id) => navigate(tablePath(tableId, view.id, id))} onSaved={rowsSaved} onConfig={change} onFilterColumn={filterColumn} />
            )
            : <Kanban table={t} view={view} cfg={cfg} rows={rows.rows} columns={shown} members={memberList} hasNext={rows.hasNext} onFetchNext={rows.fetchNext} patchLocal={rows.patchLocal} onOpenRow={(id) => navigate(tablePath(tableId, view.id, id))} onSaved={rowsSaved} phone={phone} work={workByRow} onWorkStarted={() => { rowsSaved(); void qc.invalidateQueries({ queryKey: ['issue-work', tableId] }) }} />}
        </div>
      </div>
      {rowId && <RowPanel key={rowId} table={t} rowId={rowId} onClose={() => navigate(tablePath(tableId, view.id))} onSaved={rows.patchLocal} />}
      {csvOpen && <CsvImportDialog target={{ kind: 'existing', table: t }} onDone={() => { setCsvOpen(false); rowsSaved() }} onClose={() => setCsvOpen(false)} />}
      {historyOpen && <TableHistoryDialog table={t} onClose={() => setHistoryOpen(false)} onRestored={rowsSaved} />}
    </div>
  )
}

/** Menu ⋯: Nhập CSV, Xuất CSV (dạng xem hiện tại), Lịch sử bảng, Tạo workflow khi có dòng mới (chỉ khi tạo được workflow ở space của bảng). */
function MoreMenu({ exporting, onHistory, onImport, onExport, onWorkflow, wfBlocked }: { exporting: boolean; onHistory(): void; onImport(): void; onExport(): void; onWorkflow?: () => void; wfBlocked: boolean }) {
  const pop = usePopover()
  return (
    <div className="tb-pw" ref={pop.ref}>
      <button type="button" className="tb-pill icon" aria-label="Tác vụ khác" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="tb-menu" role="menu" aria-label="Tác vụ khác">
          <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onImport() }}>Nhập CSV</button>
          <button type="button" role="menuitem" disabled={exporting} title="Xuất theo dạng xem đã lưu" onClick={() => { pop.setOpen(false); onExport() }}>Xuất CSV</button>
          <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onHistory() }}>Lịch sử bảng</button>
          {onWorkflow && <button type="button" role="menuitem" aria-disabled={wfBlocked} onClick={() => { pop.setOpen(false); if (!wfBlocked) onWorkflow() }}>Tạo workflow khi có dòng mới</button>}
        </div>
      )}
    </div>
  )
}
