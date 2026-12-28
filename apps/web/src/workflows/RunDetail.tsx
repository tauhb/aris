// Chi tiết một lần chạy (spec 9.4): canvas chỉ đọc theo đồ của lần chạy, bảng các bước, và các nút Chạy lại / Huỷ / Bỏ qua chờ.
// Dữ liệu bước có thể nhạy cảm và lớn: chỉ hiện dạng chữ đã rút gọn, không ghi log.
import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { graphIdsToNames } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { fmtDayTime } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { CanvasBoundary } from './CanvasBoundary.tsx'
import { useSpaceMembers } from './forms/shared.tsx'
import { errCode, fmtDuration, fmtRel, pollWhileOpen, RUN_OPEN, runErrMsg, runPill, runSourceLabel, stepStatusLabel } from './format.ts'
import { branchesQuery, ChildRuns, type ChildKind } from './ChildRuns.tsx'
import { branchName, branchOf, portLabel } from './run-graph.ts'
import { ConsentDialog, needConsent, type ConsentGiven, type ConsentWrite } from './ConsentList.tsx'
import { DataView } from './TestDataTab.tsx'

// @xyflow/react chỉ nằm trong chunk canvas: trang danh sách không phải tải nó.
const RunCanvas = lazy(() => import('./RunCanvas.tsx'))

type WorkflowDetail = Awaited<ReturnType<Rpc['workflows']['get']>>
type Run = Awaited<ReturnType<Rpc['workflows']['runs']['get']>>
type StepRun = Run['steps'][number]

const cfgOf = (c: unknown) => (c && typeof c === 'object' ? (c as Record<string, unknown>) : {})
/** Loại lần chạy con theo bước sinh ra nó. */
const KID_KIND: Record<string, ChildKind> = { 'flow.each': 'item', 'flow.call': 'call', 'flow.parallel': 'branch' }
const goTo = (href: string) => (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number }) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || (e.button ?? 0) !== 0) return
  e.preventDefault()
  navigate(href)
}

/** Lần chạy này là con: dòng dẫn về lần chạy cha, nói rõ nó là nhánh / phần tử / lần gọi của bước nào. */
function ParentLine({ workflowId, parent }: { workflowId: string; parent: NonNullable<Run['parent']> }) {
  const rpc = useRpc()
  const up = useQuery({ queryKey: ['workflow-run', parent.runId], queryFn: () => rpc.workflows.runs.get({ runId: parent.runId }), staleTime: 30_000, retry: false })
  const g = useMemo(() => (up.data ? graphIdsToNames(up.data.graph) : null), [up.data])
  const step = g?.steps.find((x) => x.id === parent.stepId)
  const href = workflowPath(workflowId, 'runs', parent.runId)
  const what = !g || !step ? 'Lần chạy con' : step.kind === 'flow.parallel' ? `Nhánh ${branchName(g, step.id, parent.index)} của bước ${step.name}` : step.kind === 'flow.each' ? `Phần tử ${parent.index + 1} của bước ${step.name}` : `Lần gọi từ bước ${step.name}`
  return (
    <p className="wf-hint wf-rd-parent">
      <span>{what}</span> · <a href={href} onClick={goTo(href)}>Lần chạy cha</a>
      <span className="wf-rd-parent-note">Lần chạy con chỉ chạy lại hoặc huỷ được qua lần chạy cha.</span>
    </p>
  )
}

function Ask({ text, buttons, onClose }: { text: string; buttons: Array<{ label: string; onClick(): void; primary?: boolean }>; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(ref, { onClose })
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={ref} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-ask-text">
        <p id="wf-ask-text" className="sp-body">{text}</p>
        <div className="ng-foot">
          {buttons.map((b, i) => <button key={b.label} type="button" className={b.primary ? 'btn-primary' : 'btn-text'} autoFocus={i === 0} onClick={b.onClick}>{b.label}</button>)}
        </div>
      </div>
    </div>
  )
}

/** Đầu vào của bước ghi bảng: tên bảng và tên cột thay cho mã khi đọc được bảng; không đọc được (không có quyền, đã xoá) thì giữ mã. */
function StepInput({ spaceId, kind, value }: { spaceId: string; kind: string | undefined; value: unknown }) {
  const rpc = useRpc()
  const obj = cfgOf(value)
  const tableId = kind === 'table.write' && typeof obj.tableId === 'string' ? obj.tableId : null
  const table = useQuery({ queryKey: ['workflow-run-table', spaceId, tableId], queryFn: () => rpc.tables.get({ tableId: tableId! }), enabled: !!tableId, staleTime: 60_000, retry: false })
  if (!tableId || !table.data) return <DataView title="Đầu vào" value={value} mode="json" />
  // Hai cột trùng tên thì giữ mã để không nhập nhằng.
  const colName = (id: string) => {
    const c = table.data.columns.find((x) => x.id === id)
    return c && table.data.columns.filter((x) => x.name === c.name).length === 1 ? c.name : id
  }
  const out: Record<string, unknown> = { ...obj, tableId: table.data.name }
  if (obj.values && typeof obj.values === 'object' && !Array.isArray(obj.values)) out.values = Object.fromEntries(Object.entries(obj.values as Record<string, unknown>).map(([k, v]) => [colName(k), v]))
  const m = cfgOf(obj.match)
  if (typeof m.columnId === 'string') out.match = { ...m, columnId: colName(m.columnId) }
  return <DataView title="Đầu vào" value={out} mode="json" />
}

export function RunDetail({ workflow, runId }: { workflow: WorkflowDetail; runId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const run = useQuery({
    queryKey: ['workflow-run', runId],
    queryFn: () => rpc.workflows.runs.get({ runId }),
    refetchInterval: (q) => pollWhileOpen(!!q.state.data && RUN_OPEN.has(q.state.data.status)),
  })
  const members = useSpaceMembers(workflow.spaceId)
  const [open, setOpen] = useState<string | null>(null)
  const [dlg, setDlg] = useState<null | 'retry' | 'cancel'>(null)
  /** "Dùng cấu hình mới" có thao tác ghi chưa đồng ý (NEED_CONSENT): hộp đồng ý, rồi chạy lại kèm đồng ý. */
  const [need, setNeed] = useState<ConsentWrite[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [showLink, setShowLink] = useState(false)
  const busyRef = useRef(false)
  const graph = useMemo(() => (run.data ? graphIdsToNames(run.data.graph) : null), [run.data])
  const steps = useMemo(() => [...(run.data?.steps ?? [])].sort((a, b) => a.seq - b.seq || a.attempt - b.attempt), [run.data?.steps])
  // NC25: bước trong nhánh Song song chạy ở lần chạy nhánh (con). Canvas gom bước của các nhánh để tô đúng bước và cạnh trong nhánh.
  const runOpen = !!run.data && RUN_OPEN.has(run.data.status)
  const parallels = useMemo(() => (graph ? [...new Set(steps.filter((s) => graph.steps.find((x) => x.id === s.stepId)?.kind === 'flow.parallel').map((s) => s.stepId))] : []), [graph, steps])
  const branchLists = useQueries({ queries: parallels.map((pid) => branchesQuery(rpc, runId, pid, runOpen)) })
  const branchIds = branchLists.flatMap((q) => q.data?.items.map((c) => ({ id: c.id, open: RUN_OPEN.has(c.status) })) ?? [])
  const branchRuns = useQueries({ queries: branchIds.map((b) => ({ queryKey: ['workflow-run', b.id], queryFn: () => rpc.workflows.runs.get({ runId: b.id }), refetchInterval: pollWhileOpen(b.open), retry: false })) })
  const branchSteps = branchRuns.flatMap((q) => q.data?.steps ?? [])
  const back = (
    <a className="wf-run-back" href={workflowPath(workflow.id, 'runs')} onClick={(e) => { e.preventDefault(); navigate(workflowPath(workflow.id, 'runs')) }}><Icon name="back" />Lịch sử chạy</a>
  )
  if (run.isPending) return <section className="wf-rd">{back}<p className="pg-empty" role="status">Đang tải…</p></section>
  if (!run.data || !graph) {
    const gone = errCode(run.error) === 'NOT_FOUND'
    return <section className="wf-rd">{back}<p className="form-error" role="alert">{gone ? 'Không tìm thấy lần chạy này.' : runErrMsg(run.error, 'Không tải được lần chạy.')}{!gone && <> <button type="button" className="btn-text" onClick={() => void run.refetch()}>Thử lại</button></>}</p></section>
  }
  const r = run.data
  // Bị chặn: dùng cờ `blocked` của API (bước lỗi cuối có mã LOOP_BLOCKED, runtime từ chối chạy lại). Máy chủ cũ không gửi cờ thì mới suy từ mã lỗi của bước lỗi cuối.
  const lastFailed = r.status === 'failed' ? [...steps].reverse().find((x) => x.status === 'failed') : undefined
  const blocked = r.blocked ?? (lastFailed?.errorCode === 'LOOP_BLOCKED')
  const blockedAtTrigger = blocked && (graph.steps.find((x) => x.id === lastFailed!.stepId)?.kind.startsWith('trigger.') ?? false)
  const st = runPill({ ...r, blocked })
  const isChild = r.parent != null
  const stepName = (id: string) => graph.steps.find((s) => s.id === id)?.name ?? 'Bước đã xoá'
  const lastSeq = new Map<string, string>()
  for (const s of steps) lastSeq.set(s.stepId, s.id)

  const act = async (fn: () => Promise<unknown>, fallback: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true); setMsg(null)
    try { await fn() } catch (e) { setMsg(runErrMsg(e, fallback)) }
    void qc.invalidateQueries({ queryKey: ['workflow-runs', workflow.id] })
    // Nút còn khoá tới khi dữ liệu mới về, để không bấm lại trên trạng thái cũ.
    try { await qc.invalidateQueries({ queryKey: ['workflow-run', runId] }) } finally { busyRef.current = false; setBusy(false) }
  }
  const retry = (useCurrentConfig: boolean, consent?: ConsentGiven[]) => {
    setDlg(null); setNeed(null)
    void act(async () => {
      try { await rpc.workflows.runs.retry({ runId, useCurrentConfig, ...(consent?.length ? { consent } : {}) }) } catch (e) {
        const w = needConsent(e)
        if (!w) throw e
        setNeed(w)
      }
    }, 'Không chạy lại được.')
  }
  const cancel = () => { setDlg(null); void act(() => rpc.workflows.runs.cancel({ runId }), 'Không huỷ được lần chạy.') }
  // Gửi mã bước chờ đang hiện trên trang (bước chờ mới nhất): bước đã sang chỗ khác thì máy chủ báo lệch, không bỏ qua nhầm.
  const skip = () => { const w = [...steps].reverse().find((x) => x.status === 'waiting'); void act(() => rpc.workflows.runs.skipWait({ runId, ...(w ? { stepRunId: w.id } : {}) }), 'Không bỏ qua chờ được.') }
  const copyLink = async () => {
    if (!r.linkUrl) return
    try { await navigator.clipboard.writeText(r.linkUrl); setCopied(true); setShowLink(false); setTimeout(() => setCopied(false), 2000) } catch { setShowLink(true) }
  }
  const nameOf = (id: string) => (members.data ? (members.data.find((m) => m.userId === id)?.name ?? 'Người đã rời space') : '…')
  // Luồng của bước bot: API chỉ trả botThreadId (kèm botId) cho chủ luồng, nên luôn mở /app/<bot>.
  const canvasSteps = [...steps, ...branchSteps.filter((b) => !lastSeq.has(b.stepId))].map((s) => ({ stepId: s.stepId, seq: s.seq, attempt: s.attempt, status: s.status, port: s.port }))
  const kidsOf = new Map((r.childrenSummary ?? []).map((c) => [c.stepId, c] as const))
  // Lặp lỗi vì có phần tử lỗi: chạy lại chỉ làm phần tử lỗi (con đã xong giữ nguyên).
  const failedStep = [...steps].reverse().find((x) => x.status === 'failed')
  const failedKids = failedStep && graph.steps.find((x) => x.id === failedStep.stepId)?.kind === 'flow.each' ? kidsOf.get(failedStep.stepId)?.failed ?? 0 : 0
  const retryLabel = failedKids > 0 ? `Chạy lại ${failedKids} phần tử lỗi` : 'Chạy lại từ bước lỗi'
  // Bấm bước trên canvas: bước của lần chạy này, hoặc bước trong nhánh (chạy ở lần chạy nhánh) thì mở dòng Song song.
  const pickOnCanvas = (id: string) => {
    const sid = lastSeq.get(id) ?? (() => { const b = branchOf(graph, id); return b ? lastSeq.get(b.parallelId) ?? null : null })()
    setOpen(sid)
    if (sid) document.getElementById(`wf-step-${sid}`)?.scrollIntoView?.({ block: 'nearest' })
  }
  const selectedStep = open ? steps.find((s) => s.id === open)?.stepId ?? null : null
  const dur = r.endedAt ? fmtDuration(new Date(r.endedAt).getTime() - new Date(r.createdAt).getTime()) : null
  const t = runSourceLabel(r.trigger)

  const renderStep = (s: StepRun) => {
    const def = graph.steps.find((x) => x.id === s.stepId)
    const ss = stepStatusLabel(s.status)
    const isOpen = open === s.id
    const sdur = s.endedAt ? fmtDuration(new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) : null
    const approvers = def?.kind === 'wait.approval' && Array.isArray(cfgOf(def.config).approvers) ? (cfgOf(def.config).approvers as string[]) : null
    const waiting = s.status === 'waiting'
    const errLine = [s.errorCode, s.error].filter(Boolean).join(': ')
    const kind = def ? KID_KIND[def.kind] : undefined
    const kids = kind && lastSeq.get(s.stepId) === s.id ? kidsOf.get(s.stepId) : undefined
    // Duyệt lô đã quyết: đầu ra có `items` (dòng được chọn) và `skipped` (dòng bỏ) → "· k/N dòng" (màn 4).
    const out = def?.kind === 'wait.approval' && s.output && typeof s.output === 'object' ? (s.output as { items?: unknown; skipped?: unknown }) : null
    const batch = out && Array.isArray(out.items) && typeof out.skipped === 'number' ? { k: out.items.length, n: out.items.length + out.skipped } : null
    return (
      <li key={s.id} id={`wf-step-${s.id}`} className="wf-rs">
        <button type="button" className="wf-rs-head" aria-expanded={isOpen} aria-controls={isOpen ? `wf-rs-${s.id}` : undefined} onClick={() => setOpen(isOpen ? null : s.id)}>
          <span className="wf-rs-name">{batch ? `${stepName(s.stepId)} · ${batch.k}/${batch.n} dòng` : stepName(s.stepId)}</span>
          <span className={`wf-pill${ss.tone ? ` ${ss.tone}` : ''}`}>{ss.label}</span>
          {sdur && <span className="wf-rs-dur">{sdur}</span>}
          {s.attempt > 1 && <span className="wf-rs-try">{`Lần thử ${s.attempt}`}</span>}
        </button>
        {s.status === 'failed' && s.error && !isOpen && !r.restricted && <p className="form-error wf-rs-err">{s.error}</p>}
        {kind && def && s.port && <p className="wf-hint">{`Đi tiếp qua cổng: ${portLabel(def, s.port)}`}</p>}
        {kind && kids && <ChildRuns workflowId={workflow.id} runId={runId} stepId={s.stepId} stepName={stepName(s.stepId)} kind={kind} summary={kids} graph={graph} live={RUN_OPEN.has(r.status)} />}
        {waiting && s.waitReason === 'approval' && approvers && (
          <p className="wf-hint">{`Người duyệt: ${approvers.map(nameOf).join(', ')}`}{s.dueAt ? ` · Hạn: ${fmtDayTime(new Date(s.dueAt))}` : ''}</p>
        )}
        {waiting && s.waitReason === 'link' && r.linkUrl && lastSeq.get(s.stepId) === s.id && (
          <p className="wf-hint"><button type="button" className="btn-text" onClick={() => void copyLink()}>Sao chép link</button>{copied && <span role="status"> Đã sao chép</span>}</p>
        )}
        {waiting && s.waitReason === 'link' && showLink && r.linkUrl && lastSeq.get(s.stepId) === s.id && (
          <p className="wf-hint"><label>Không chép tự động được, hãy chọn và chép link này<input className="wf-url-in" readOnly value={r.linkUrl} onFocus={(e) => e.currentTarget.select()} /></label></p>
        )}
        {waiting && s.waitReason === 'retry' && s.dueAt && (
          <p className="wf-hint wf-retry-line" role="status">{`Đang chờ thử lại${typeof s.retryLeft === 'number' ? ` lần ${Math.min(3, Math.max(1, 4 - s.retryLeft))}/3` : ''}, lúc ${new Date(s.dueAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })}`}</p>
        )}
        {waiting && s.waitReason !== 'approval' && s.waitReason !== 'retry' && s.dueAt && <p className="wf-hint">{`Hạn: ${fmtDayTime(new Date(s.dueAt))}`}</p>}
        {s.botId && s.botThreadId && (
          <p className="wf-hint"><a href={`/app/${s.botId}`} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(`/app/${s.botId}`) }}>Mở trong luồng</a></p>
        )}
        {isOpen && r.restricted && (
          <div id={`wf-rs-${s.id}`} className="wf-rs-body"><p className="wf-hint">Nội dung bước này (lỗi, đầu vào, đầu ra) chỉ người trực kênh xem được.</p></div>
        )}
        {isOpen && !r.restricted && (
          <div id={`wf-rs-${s.id}`} className="wf-rs-body">
            <section className="wf-data"><h3>Lỗi</h3>{errLine ? <p className="form-error wf-step-err">{errLine}</p> : <p className="wf-hint">Không có lỗi.</p>}</section>
            <StepInput spaceId={workflow.spaceId} kind={def?.kind} value={s.input} />
            <DataView title="Đầu ra" value={s.output} mode="json" />
          </div>
        )}
      </li>
    )
  }

  return (
    <section className="wf-rd" aria-label="Chi tiết lần chạy">
      {back}
      <header className="wf-rd-head">
        <span className={`wf-pill${st.tone ? ` ${st.tone}` : ''}`}>{st.label}</span>
        <span>{t}</span>
        {r.mode === 'test' && <span className="wf-pill off">Chạy thử</span>}
        <span className="wf-hint">{`Bắt đầu ${fmtDayTime(new Date(r.createdAt))} (${fmtRel(new Date(r.createdAt))})`}{dur ? ` · ${dur}` : ''}</span>
        <span className="wf-bar-sp" />
        {r.status === 'failed' && !blocked && !isChild && <button type="button" className="btn-primary wf-rd-btn" disabled={busy} onClick={() => (r.retryNeedsConfig && r.canUseCurrentConfig ? setDlg('retry') : retry(false))}>{retryLabel}</button>}
        {r.mode === 'test' && r.status === 'waiting' && !isChild && <button type="button" className="btn-text wf-rd-btn" disabled={busy} onClick={skip}>Bỏ qua chờ</button>}
        {(r.status === 'queued' || r.status === 'running' || r.status === 'waiting') && !isChild && <button type="button" className="btn-text wf-rd-btn" disabled={busy} onClick={() => setDlg('cancel')}>Huỷ</button>}
      </header>
      {r.parent && <ParentLine workflowId={workflow.id} parent={r.parent} />}
      {blocked && <p className="wf-hint" role="note">{blockedAtTrigger ? 'Lần chạy này bị chặn để tránh vòng gọi vô tận, workflow không làm bước nào. Chạy lại cũng sẽ bị chặn y hệt.' : 'Bước này bị chặn khi tạo lần chạy con để tránh vòng gọi vô tận. Chạy lại cũng sẽ bị chặn y hệt.'}</p>}
      {r.status === 'failed' && r.error && !steps.some((x) => x.status === 'failed' && x.error === r.error) && <p className="form-error wf-rd-err">{r.error}</p>}
      {r.status === 'failed' && r.retryNeedsConfig && !r.canUseCurrentConfig && !isChild && <p className="wf-hint">Bước này đã đổi trong bản đang chạy. Chạy lại sẽ giữ cấu hình cũ; chỉ người chạy workflow mới dùng được cấu hình mới.</p>}
      {msg && <p className="form-error" role="alert">{msg}</p>}
      {r.restricted && <p className="wf-hint wf-restricted" role="note">Chỉ người trực kênh xem được nội dung của lần chạy này (đầu vào, đầu ra, lỗi). Bạn vẫn thấy trạng thái và thời gian.</p>}
      <div className="wf-rd-cols">
        <div className="wf-rd-canvas" role="region" aria-label="Đồ của lần chạy">
          <CanvasBoundary>
            <Suspense fallback={<p className="pg-empty" role="status">Đang mở canvas…</p>}>
              <RunCanvas graph={graph} steps={canvasSteps} spaceId={workflow.spaceId} selected={selectedStep} onSelect={pickOnCanvas} />
            </Suspense>
          </CanvasBoundary>
        </div>
        <section className="wf-rd-steps" aria-label="Các bước của lần chạy">
          {steps.length === 0 ? <p className="pg-empty">{r.restricted ? 'Nội dung các bước chỉ người trực kênh xem được.' : 'Chưa có bước nào chạy.'}</p> : <ol className="wf-rs-list">{steps.map(renderStep)}</ol>}
        </section>
      </div>
      {need && <ConsentDialog writes={need} onClose={() => setNeed(null)} onConfirm={async (c) => { retry(true, c) }} />}
      {dlg === 'retry' && <Ask text="Bước này đã đổi trong bản đang chạy. Dùng cấu hình mới?" onClose={() => setDlg(null)} buttons={[{ label: 'Dùng cấu hình mới', primary: true, onClick: () => retry(true) }, { label: 'Giữ cấu hình cũ', onClick: () => retry(false) }]} />}
      {dlg === 'cancel' && <Ask text="Huỷ lần chạy này? Các bước đang chờ sẽ dừng và không chạy tiếp." onClose={() => setDlg(null)} buttons={[{ label: 'Giữ lại', onClick: () => setDlg(null) }, { label: 'Huỷ lần chạy', primary: true, onClick: cancel }]} />}
    </section>
  )
}
