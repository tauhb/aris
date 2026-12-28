import { useEffect, useRef, useState } from 'react'
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import { fmtRel, runStatusLabel, triggerLabel } from './format.ts'
import { ConsentDialog, needConsent, staleVersionId, staleWrites, type ConsentGiven, type ConsentWrite } from './ConsentList.tsx'
import { KeyDialog } from './KeyDialog.tsx'
import { ImportDialog, TemplateDialog } from './TemplateDialog.tsx'
import { WorkflowMenu } from './WorkflowMenu.tsx'

const EMPTY = 'Workflow nối các bước: khi có dòng mới, giao việc cho bot, chờ người duyệt, ghi bảng… Bạn kéo thả các bước trên canvas, bấm xuất bản rồi bật lên là chạy.'
const num = new Intl.NumberFormat('vi-VN')
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Hộp "Workflow mới": chỉ hỏi tên, tạo xong mở canvas. */
function NewDialog({ busy, error, onSubmit, onClose }: { busy: boolean; error: string | null; onSubmit(name: string): void; onClose(): void }) {
  const [name, setName] = useState('')
  const boxRef = useRef<HTMLFormElement>(null)
  const inRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { inRef.current?.focus() }, [])
  const ok = name.trim().length > 0
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-new-title" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onSubmit(name.trim()) }}>
        <h2 id="wf-new-title">Workflow mới</h2>
        <div className="field"><label htmlFor="wf-new-name">Tên workflow</label><input id="wf-new-name" ref={inRef} value={name} maxLength={WORKFLOW_LIMITS.name} autoComplete="off" onChange={(e) => setName(e.target.value)} /></div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ok || busy}>Tạo</button>
        </div>
      </form>
    </div>
  )
}

/**
 * Danh sách workflow của space (NC19; artboard Main): mỗi workflow một thẻ có tên, kiểu kích hoạt, công tắc, lần chạy gần nhất, số lần chạy 7 ngày.
 * Chọn space như Bảng: ô chọn hiện khi có từ hai space.
 */
export function WorkflowsPage() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [picked, setPicked] = useState<string | null>(null)
  const ids = (spaces.data ?? []).map((x) => x.id)
  const spaceId = picked && ids.includes(picked) ? picked : ids[0]
  const space = spaces.data?.find((x) => x.id === spaceId)
  const [creating, setCreating] = useState(false)
  const [tpl, setTpl] = useState(false)
  const [imp, setImp] = useState<File | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  // Khoá webhook về nhiều cái gần nhau thì xếp hàng, hiện lần lượt (không ghi đè).
  const [keys, setKeys] = useState<Array<{ name: string; secret: string }>>([])
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const list = useQuery({ queryKey: ['workflows', spaceId], enabled: !!spaceId, queryFn: () => rpc.workflows.list({ spaceId: spaceId! }) })
  const refresh = () => qc.invalidateQueries({ queryKey: ['workflows', spaceId] })
  const create = useMutation({ mutationFn: (name: string) => rpc.workflows.create({ spaceId: spaceId!, name }), onSuccess: (r) => { void refresh(); setCreating(false); navigate(workflowPath(r.id)) } })
  const mark = (id: string, on: boolean) => setPending((p) => { const n = new Set(p); if (on) n.add(id); else n.delete(id); return n })
  /** Bật cần đồng ý các thao tác ghi (NEED_CONSENT): hộp đồng ý, rồi bật lại kèm khoá. */
  // Hàng đợi: nhiều workflow đòi đồng ý gần nhau thì hỏi lần lượt, không ghi đè.
  const [needs, setNeeds] = useState<Array<{ writes: ConsentWrite[]; v: { id: string; name: string; on: boolean; versionId?: string | null }; /** Lệch phiên bản: danh sách đã đọc trước đó để đánh dấu chỗ mới, chỗ đổi tham số. */ before?: ConsentWrite[] | undefined; stale?: boolean }>>([])
  const need = needs[0] ?? null
  const toggle = useMutation({
    mutationFn: async (v: { id: string; name: string; on: boolean; versionId?: string | null; consent?: ConsentGiven[] }) => (v.on ? rpc.workflows.enable({ id: v.id, ...(v.versionId ? { versionId: v.versionId } : {}), ...(v.consent?.length ? { consent: v.consent } : {}) }) : rpc.workflows.disable({ id: v.id })),
    onMutate: (v) => { mark(v.id, true); setRowErrors(({ [v.id]: _drop, ...rest }) => rest) },
    onSuccess: (r, v) => {
      void refresh(); void qc.invalidateQueries({ queryKey: ['workflow', v.id] })
      const secret = (r as { webhookKey?: string | null }).webhookKey
      if (v.on && secret) setKeys((q) => [...q, { name: v.name, secret }])
    },
    onError: (e, v) => {
      const w = needConsent(e)
      if (w) { setNeeds((q) => (q.some((x) => x.v.id === v.id) ? q : [...q, { writes: w, v }])); return }
      void refresh() // bản mới hơn thì danh sách tải lại, lần bấm sau gửi mã bản mới
      // Lệch phiên bản mà bản mới có thao tác ghi: mở hộp đồng ý với danh sách của bản mới (ô đồng ý bỏ trống); đồng ý xong bật bản hiện hành.
      const fresh = staleWrites(e)
      if (fresh) {
        const add = (before?: ConsentWrite[]) => setNeeds((q) => (q.some((x) => x.v.id === v.id) ? q : [...q, { writes: fresh, v: { id: v.id, name: v.name, on: v.on, versionId: staleVersionId(e) }, before, stale: true }]))
        if (v.versionId) void rpc.workflows.writesOf({ id: v.id, versionId: v.versionId }).then((x) => add(x as ConsentWrite[]), () => add())
        else add()
        return
      }
      setRowErrors((m) => ({ ...m, [v.id]: errText(e, 'Không đổi được trạng thái workflow.') }))
    },
    onSettled: (_r, _e, v) => mark(v.id, false),
  })
  const key = keys[0] ?? null
  const closeNew = () => { setCreating(false); create.reset() }
  const items = list.data ?? []
  const open = (id: string) => (e: { preventDefault(): void }) => { e.preventDefault(); navigate(workflowPath(id)) }
  const newBtn = <button type="button" className="btn-primary wf-new" onClick={() => setCreating(true)}><Icon name="plus" />Tạo workflow</button>
  const createBtn = (
    <>
      <button type="button" className="btn-text wf-new-alt" onClick={() => setTpl(true)}>Từ mẫu</button>
      <button type="button" className="btn-text wf-new-alt" onClick={() => fileRef.current?.click()}>Nhập tệp</button>
      {newBtn}
    </>
  )
  return (
    <div className="pg wf-pg">
      <div className="pg-main">
        <PageTop title="Workflow" sub={space ? `Quy trình tự động của ${space.name}` : undefined}>
          {(spaces.data?.length ?? 0) > 1 && <select className="app-sel" aria-label="Space" value={spaceId ?? ''} onChange={(e) => setPicked(e.target.value)}>{spaces.data!.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
          {spaceId && createBtn}
        </PageTop>
        <div className="pg-body app-body">
          {spaces.isPending && <p className="pg-empty app-empty" role="status">Đang tải…</p>}
          {spaces.error != null && <p className="form-error" role="alert">{errText(spaces.error, 'Không tải được danh sách space. Thử lại sau.')}</p>}
          {spaces.isSuccess && !spaceId && <p className="pg-empty app-empty">Bạn chưa thuộc space nào.</p>}
          {list.isPending && spaceId && <p className="pg-empty app-empty" role="status">Đang tải…</p>}
          {list.error != null && <div className="wf-loaderr"><p className="form-error" role="alert">{errText(list.error, 'Không tải được danh sách workflow. Thử lại sau.')}</p><button type="button" className="btn-text" onClick={() => void list.refetch()}>Thử lại</button></div>}
          {list.isSuccess && items.length === 0 && (
            <div className="pg-empty app-empty"><p>{EMPTY}</p>{newBtn}</div>
          )}
          {items.length > 0 && (
            <ul className="wf-list" aria-label="Danh sách workflow">
              {items.map((w) => {
                const trig = triggerLabel(w.triggerKind)
                const last = w.lastRun ? runStatusLabel(w.lastRun.status) : null
                const on = w.status === 'on'
                const err = rowErrors[w.id] ?? null
                const busy = pending.has(w.id)
                return (
                  <li key={w.id} className="wf-card" data-wf={w.id}>
                    <a className="wf-name" href={workflowPath(w.id)} title={w.name} onClick={open(w.id)}>{w.name}</a>
                    <span className="wf-trig"><Icon name={trig.icon} />{trig.label}</span>
                    <span className="wf-last">
                      {last && w.lastRun ? <><span className={`wf-pill${last.tone ? ` ${last.tone}` : ''}`}>{last.label}</span><span className="wf-when">{fmtRel(new Date(w.lastRun.at))}</span></> : <span className="wf-when">Chưa chạy lần nào</span>}
                    </span>
                    <span className="wf-runs num">{`${num.format(w.runs7d)} lần chạy 7 ngày`}</span>
                    <label className="wf-sw"><input type="checkbox" className="switch" role="switch" aria-label={`Bật workflow ${w.name}`} aria-checked={on} aria-disabled={busy || undefined} checked={on} onChange={() => { if (!busy) toggle.mutate({ id: w.id, name: w.name, on: !on, versionId: w.currentVersionId ?? null }) }} /></label>
                    <WorkflowMenu id={w.id} name={w.name} onDone={() => { void refresh() }} />
                    {err && <p className="form-error wf-err" role="alert">{err}</p>}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>
      {creating && <NewDialog busy={create.isPending} error={create.error ? errText(create.error, 'Không tạo được workflow.') : null} onSubmit={(n) => create.mutate(n)} onClose={closeNew} />}
      <input ref={fileRef} type="file" accept=".json,application/json" hidden aria-label="Chọn tệp workflow" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setImp(f) }} />
      {tpl && spaceId && <TemplateDialog spaceId={spaceId} onClose={() => setTpl(false)} />}
      {imp && spaceId && <ImportDialog spaceId={spaceId} file={imp} onClose={() => setImp(null)} />}
      {need && <ConsentDialog writes={need.writes} before={need.before} notice={need.stale ? 'Workflow vừa có phiên bản mới. Hãy đọc lại danh sách thao tác ghi và đồng ý lại.' : undefined} key={need.v.id} onClose={() => setNeeds((q) => q.slice(1))} onConfirm={async (consent) => { const v = need.v; setNeeds((q) => q.slice(1)); toggle.mutate({ ...v, consent }) }} />}
      {key && <KeyDialog key={key.secret} name={key.name} secret={key.secret} onClose={() => setKeys((q) => q.slice(1))} />}
    </div>
  )
}
