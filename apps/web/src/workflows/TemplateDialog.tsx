// "Từ mẫu" và "Nhập tệp": cùng một đường (workflows.importFile). Chạy thử (dryRun) trước để biết chỗ trống và gợi ý, người dùng xác nhận
// từng gợi ý (không có gì tự điền), rồi mới tạo workflow NHÁP. Không bao giờ tự bật.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { foldKey, WORKFLOW_FILE_MAX_BYTES, type NeedKind } from '@aris/contracts/workflow-file'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useInitialFocus } from './forms/shared.tsx'

type Source = { template: string } | { file: string }
type Dry = Awaited<ReturnType<Rpc['workflows']['importFile']>>
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const KIND: Record<NeedKind, string> = { bot: 'Bot', table: 'Bảng', column: 'Cột', channel: 'Kênh', connector: 'Kết nối', person: 'Người', workflow: 'Quy trình', note: 'Ghi chú' }
const SHOW = 40

function Box({ title, id, busy, onClose, children }: { title: string; id: string; busy?: boolean; onClose(): void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(ref, { onClose, busy })
  useInitialFocus(ref)
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={ref} tabIndex={-1} className="ng sp-dialog wf-dlg wf-dlg-wide" role="dialog" aria-modal="true" aria-labelledby={id}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  )
}

/** Chỗ trống và gợi ý của một mẫu hoặc tệp; "Tạo workflow nháp" gửi chỉ các gợi ý đã tích. */
function ImportFlow({ spaceId, source, onClose, onBack, onBusy }: { spaceId: string; source: Source; onClose(): void; onBack?(): void; /** Báo cho hộp khi đang tạo: Esc và bấm nền không đóng. */ onBusy(b: boolean): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [dry, setDry] = useState<Dry | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusyState] = useState(false)
  const setBusy = (b: boolean) => { setBusyState(b); onBusy(b) }
  // Đã tạo xong nhưng máy chủ có cảnh báo: giữ hộp để người dùng đọc rồi mới mở canvas.
  const [made, setMade] = useState<{ id: string; warnings: string[] } | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set())
  useEffect(() => {
    let live = true
    rpc.workflows.importFile({ spaceId, ...source, dryRun: true }).then((r) => { if (live) setDry(r) }, (e) => { if (live) setErr(errText(e, 'Không đọc được tệp này.')) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const create = async () => {
    if (busy || !dry) return
    setBusy(true); setErr(null)
    try {
      const picks = dry.suggestions.filter((s) => picked.has(s.need)).map((s) => ({ need: s.need, id: s.id }))
      const r = await rpc.workflows.importFile({ spaceId, ...source, ...(picks.length ? { picks } : {}) })
      if (!r.id) { setErr('Máy chủ chưa tạo workflow. Thử lại sau.'); setBusy(false); return }
      void qc.invalidateQueries({ queryKey: ['workflows'] })
      if (r.warnings.length > 0) { setMade({ id: r.id, warnings: r.warnings }); setBusy(false); return }
      onClose(); navigate(workflowPath(r.id))
    } catch (e) { setErr(errText(e, 'Không tạo được workflow.')); setBusy(false) }
  }
  const sug = new Map((dry?.suggestions ?? []).map((s) => [s.need, s] as const))
  const blanks = (dry?.needs ?? []).map((n, i) => ({ n, i })).filter((x) => x.n.kind !== 'column')
  const cols = (dry?.needs ?? []).length - blanks.length
  if (made) {
    return (
      <>
        <p className="sp-body">Đã tạo workflow nháp, chưa bật. Máy chủ lưu ý:</p>
        <div className="wf-note warn" role="status"><ul className="wf-pick-warn">{made.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>
        <div className="ng-foot"><button type="button" className="btn-primary" autoFocus onClick={() => { onClose(); navigate(workflowPath(made.id)) }}>Mở canvas</button></div>
      </>
    )
  }
  return (
    <>
      {!dry && !err && <p className="wf-hint" role="status">Đang đọc…</p>}
      {err && <p className="form-error" role="alert">{err}</p>}
      {dry && (
        <>
          <p className="sp-body">Workflow sẽ được tạo ở dạng nháp, chưa bật. Những chỗ dưới đây cần bạn chọn lại sau khi mở canvas; gợi ý chỉ được điền khi bạn tích.</p>
          {dry.warnings.length > 0 && <div className="wf-note warn" role="status"><ul className="wf-pick-warn">{dry.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
          {blanks.length === 0 && <p className="wf-hint">Không có chỗ nào cần chọn lại.</p>}
          <ul className="wf-needs" aria-label="Chỗ cần chọn lại">
            {blanks.slice(0, SHOW).map(({ n, i }) => {
              const s = sug.get(i)
              const at = n.stepName || undefined
              // Tên chỗ trống đã mở đầu bằng nhãn loại ("Bảng sổ chi") thì không ghi nhãn loại thêm lần nữa.
              const kind = foldKey(n.name).startsWith(foldKey(KIND[n.kind])) ? '' : KIND[n.kind]
              const label = `${n.name}${at ? ` (bước ${at})` : ''}: gợi ý ${s?.name ?? ''}`
              return (
                <li key={`${n.stepId}${n.path}${i}`} className={n.kind === 'note' ? 'wf-need note' : 'wf-need'}>
                  {n.kind === 'note' ? <span><b>{n.name}</b>{at ? ` (bước ${at})` : ''}{n.hint ? `: ${n.hint}` : ''}</span>
                    : s ? <label className="wf-chk"><input type="checkbox" aria-label={label} checked={picked.has(i)} onChange={(e) => setPicked((p) => { const x = new Set(p); if (e.target.checked) x.add(i); else x.delete(i); return x })} /><span>{kind && <b>{kind}</b>}{`${kind ? ' ' : ''}${n.name}${at ? ` (bước ${at})` : ''}: gợi ý `}<b>{s.name}</b>{n.hint ? ` (${n.hint})` : ''}</span></label>
                      : <span>{kind && <b>{kind}</b>}{`${kind ? ' ' : ''}${n.name}${at ? ` (bước ${at})` : ''}: chưa có gợi ý, chọn ở canvas`}{n.hint ? ` (${n.hint})` : ''}</span>}
                </li>
              )
            })}
          </ul>
          {blanks.length > SHOW && <p className="wf-hint">{`và ${blanks.length - SHOW} chỗ nữa.`}</p>}
          {cols > 0 && <p className="wf-hint">{`${cols} cột sẽ được nối theo tên khi bạn chọn bảng.`}</p>}
        </>
      )}
      <div className="ng-foot">
        {onBack && <button type="button" className="btn-text" disabled={busy} onClick={onBack}>Chọn mẫu khác</button>}
        <button type="button" className="btn-text" disabled={busy} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!dry || busy} onClick={() => void create()}>{busy ? 'Đang tạo…' : 'Tạo workflow nháp'}</button>
      </div>
    </>
  )
}

export function TemplateDialog({ spaceId, onClose }: { spaceId: string; onClose(): void }) {
  const rpc = useRpc()
  const [id, setId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const list = useQuery({ queryKey: ['workflow-templates'], queryFn: () => rpc.workflows.templates(), staleTime: Infinity })
  return (
    <Box title="Tạo từ mẫu" id="wf-tpl-title" busy={busy} onClose={onClose}>
      {id ? <ImportFlow spaceId={spaceId} source={{ template: id }} onClose={onClose} onBack={() => setId(null)} onBusy={setBusy} /> : (
        <>
          {list.isPending && <p className="wf-hint" role="status">Đang tải mẫu…</p>}
          {list.error != null && <p className="form-error" role="alert">{errText(list.error, 'Không tải được danh sách mẫu.')} <button type="button" className="btn-text" onClick={() => void list.refetch()}>Thử lại</button></p>}
          <ul className="wf-tpls">
            {(list.data ?? []).map((t) => (
              <li key={t.id}>
                <button type="button" className="wf-tpl" onClick={() => setId(t.id)}>
                  <b>{t.name}</b><span>{t.description}</span><small>{`${t.stepCount} bước`}</small>
                </button>
              </li>
            ))}
          </ul>
          <div className="ng-foot"><button type="button" className="btn-text" onClick={onClose}>Đóng</button></div>
        </>
      )}
    </Box>
  )
}

/** Đọc tệp thành chữ (FileReader chạy cả ở trình duyệt cũ). */
export const readText = (f: File): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result ?? '')); r.onerror = () => no(r.error ?? new Error('Không đọc được tệp.')); r.readAsText(f) })

export function ImportDialog({ spaceId, file, onClose }: { spaceId: string; file: File; onClose(): void }) {
  const [state, setState] = useState<{ text: string } | { error: string } | null>(file.size > WORKFLOW_FILE_MAX_BYTES ? { error: 'Tệp quá 1 MB nên chưa nhập được. Hãy chọn tệp .aris-workflow.json do Aris xuất.' } : null)
  useEffect(() => {
    if (state) return
    let live = true
    readText(file).then((text) => { if (live) setState({ text }) }, (e) => { if (live) setState({ error: errText(e, 'Không đọc được tệp.') }) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [busy, setBusy] = useState(false)
  return (
    <Box title="Nhập workflow từ tệp" id="wf-imp-title" busy={busy} onClose={onClose}>
      <p className="wf-hint">{file.name}</p>
      {!state && <p className="wf-hint" role="status">Đang đọc tệp…</p>}
      {state && 'error' in state && (<><p className="form-error" role="alert">{state.error}</p><div className="ng-foot"><button type="button" className="btn-text" onClick={onClose}>Đóng</button></div></>)}
      {state && 'text' in state && <ImportFlow spaceId={spaceId} source={{ file: state.text }} onClose={onClose} onBusy={setBusy} />}
    </Box>
  )
}
