// Form "Gọi workflow" và phần chọn workflow con dùng chung với form Lặp: chọn workflow Được gọi đã xuất bản cùng space,
// ô nhập sinh theo trường của con, báo con chưa xuất bản (có link mở), "Đang dùng v3, đã có v4" và Xem khác biệt.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { triggerOf, type FieldZ, type Graph } from '@aris/contracts/workflows'
import type { z } from 'zod'
import { navigate, workflowPath } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { Box, GraphDiffList } from '../DraftDiff.tsx'
import { VarInput } from '../VarInput.tsx'
import type { VarOption } from '../vars.ts'
import { Field, type FormProps } from './shared.tsx'

type ChildField = z.infer<typeof FieldZ>
type Summary = { id: string; name: string; status: string; triggerKind: string | null; currentVersionId?: string | null; archivedAt: string | null }

/** Workflow trong space (danh sách dùng chung khoá với trang danh sách workflow). */
function useSpaceWorkflows(spaceId: string) {
  const rpc = useRpc()
  return useQuery({ queryKey: ['workflows', spaceId], queryFn: () => rpc.workflows.list({ spaceId }), staleTime: 15_000 })
}

/** Đồ của workflow con: bản hiện hành nếu đã xuất bản (cái sẽ được ghim khi xuất bản workflow này), không thì bản nháp. */
function useChildGraph(child: Summary | undefined) {
  const rpc = useRpc()
  const vid = child?.currentVersionId ?? null
  const ver = useQuery({ queryKey: ['workflow-version', vid], queryFn: () => rpc.workflows.versions.get({ versionId: vid! }), enabled: !!vid, staleTime: 60_000 })
  const draft = useQuery({ queryKey: ['workflow', child?.id], queryFn: () => rpc.workflows.get({ id: child!.id }), enabled: !!child && !vid, staleTime: 15_000 })
  const graph: Graph | undefined = vid ? ver.data?.graph : draft.data?.draft
  return { graph, pending: vid ? ver.isPending : draft.isPending, error: (vid ? ver.error : draft.error) != null }
}

/** Trường nhập của workflow con (theo `trigger.call`). */
export const childFieldsOf = (g: Graph | undefined): ChildField[] => {
  const t = g ? triggerOf(g) : undefined
  const raw = t?.kind === 'trigger.call' ? (t.config as { fields?: unknown } | null)?.fields : undefined
  return Array.isArray(raw) ? raw.filter((f): f is ChildField => !!f && typeof f === 'object' && typeof (f as { key?: unknown }).key === 'string') : []
}

const TYPE: Record<string, string> = { text: 'Chữ', number: 'Số', choice: 'Lựa chọn', bool: 'Có/Không' }

/**
 * Chọn workflow con + ô nhập theo trường của con. `extra`: gợi ý biến thêm cho ô nhập (Phần tử.… của bước Lặp).
 * `note`: phần vẽ thêm theo đồ của con (form Lặp báo con có Chờ duyệt).
 */
export function ChildSection({ props, label, extra = [], note }: { props: FormProps; label: string; extra?: VarOption[]; note?(g: Graph | undefined): ReactNode }) {
  const { cfg, set, spaceId, workflowId, step, options } = props
  const list = useSpaceWorkflows(spaceId)
  const all = (list.data ?? []) as Summary[]
  const callable = all.filter((w) => w.id !== workflowId && w.triggerKind === 'trigger.call' && !w.archivedAt && w.currentVersionId)
  const current: string = typeof cfg.workflowId === 'string' ? cfg.workflowId : ''
  const child = all.find((w) => w.id === current)
  const g = useChildGraph(child && child.triggerKind === 'trigger.call' && !child.archivedAt ? child : undefined)
  const fields = childFieldsOf(g.graph)
  const inputs: Record<string, string> = cfg.inputs && typeof cfg.inputs === 'object' && !Array.isArray(cfg.inputs) ? cfg.inputs : {}
  const stale = Object.keys(inputs).filter((k) => g.graph && !fields.some((f) => f.key === k))
  const drafts = all.filter((w) => w.id !== workflowId && w.triggerKind === 'trigger.call' && !w.archivedAt && !w.currentVersionId)
  const setInput = (key: string, v: string) => { const next = { ...inputs }; if (v) next[key] = v; else delete next[key]; set({ inputs: next }) }
  const open = (id: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(workflowPath(id)) }
  const opts = [...extra, ...options]
  return (
    <>
      <Field label={label} hint="Chỉ workflow cùng space có kích hoạt Được gọi và đã xuất bản. Workflow con chạy dưới tên người bật workflow này.">
        {(id) => (
          <select id={id} value={current} onChange={(e) => set({ workflowId: e.target.value, inputs: {} })}>
            <option value="">Chọn workflow…</option>
            {callable.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            {current && !callable.some((w) => w.id === current) && <option value={current}>{child ? `${child.name} (chưa gọi được)` : 'Workflow không còn'}</option>}
          </select>
        )}
      </Field>
      {list.isPending && <small className="wf-hint" role="status">Đang tải danh sách workflow…</small>}
      {list.error != null && <p className="form-error" role="alert">Không tải được danh sách workflow trong space.</p>}
      {list.data && callable.length === 0 && !current && (
        <p className="wf-note">
          {'Chưa có workflow Được gọi nào đã xuất bản. Tạo workflow mới với kích hoạt Được gọi rồi xuất bản.'}
          {drafts.slice(0, 3).map((w) => <a key={w.id} className="wf-link" href={workflowPath(w.id)} onClick={open(w.id)}>{`Mở ${w.name} để xuất bản`}</a>)}
        </p>
      )}
      {current && list.data && !child && <p className="wf-note warn" role="status">Workflow con không còn (đã xoá hoặc không thuộc space này). Hãy chọn workflow khác.</p>}
      {child && child.archivedAt && <p className="wf-note warn" role="status">{`Workflow '${child.name}' đã lưu trữ nên không gọi được.`}</p>}
      {child && !child.archivedAt && child.triggerKind !== 'trigger.call' && <p className="wf-note warn" role="status">{`Workflow '${child.name}' không còn kích hoạt Được gọi nên không gọi được.`}</p>}
      {child && !child.archivedAt && child.triggerKind === 'trigger.call' && !child.currentVersionId && (
        <p className="wf-note warn" role="status">
          {`Workflow '${child.name}' chưa xuất bản nên chưa gọi được. `}
          <a className="wf-link" href={workflowPath(child.id)} onClick={open(child.id)}>{`Mở ${child.name} để xuất bản`}</a>
        </p>
      )}
      {child && !child.archivedAt && child.triggerKind === 'trigger.call' && child.currentVersionId && child.status !== 'on' && (
        <p className="wf-note warn" role="status">
          {`Workflow '${child.name}' đang tắt: bật nó trước khi xuất bản workflow này, và khi chạy mà con tắt thì bước lỗi. `}
          <a className="wf-link" href={workflowPath(child.id)} onClick={open(child.id)}>{`Mở ${child.name}`}</a>
        </p>
      )}
      {child && child.currentVersionId && <VersionNote workflowId={workflowId} stepId={step.id} child={child} />}
      {g.pending && child && <small className="wf-hint" role="status">Đang tải các trường của workflow con…</small>}
      {g.error && <p className="form-error" role="alert">Không tải được các trường của workflow con.</p>}
      {g.graph && fields.length === 0 && <p className="wf-hint">Workflow con không có trường nhập nào.</p>}
      {fields.map((f) => (
        <VarInput key={f.key} label={f.name} value={inputs[f.key] ?? ''} options={opts} maxLength={10_000} onChange={(v) => setInput(f.key, v)}
          hint={[TYPE[f.type] ?? f.type, f.required === false ? 'không bắt buộc' : 'bắt buộc', f.description].filter(Boolean).join(' · ')} />
      ))}
      {stale.length > 0 && (
        <div className="wf-note warn" role="status">
          <span>{`${stale.length} ô đã điền không còn là trường của workflow con: ${stale.join(', ')}.`}</span>
          <button type="button" className="btn-text" onClick={() => set({ inputs: Object.fromEntries(Object.entries(inputs).filter(([k]) => !stale.includes(k))) })}>Bỏ các ô cũ</button>
        </div>
      )}
      {note?.(g.graph)}
    </>
  )
}

/** Con bị ghim theo phiên bản lúc xuất bản workflow này (T1): con có bản mới thì báo và cho xem khác biệt giữa hai bản. */
function VersionNote({ workflowId, stepId, child }: { workflowId: string; stepId: string; child: Summary }) {
  const rpc = useRpc()
  const ups = useQuery({ queryKey: ['workflow-child-updates', workflowId], queryFn: () => rpc.workflows.childUpdates({ id: workflowId }), staleTime: 30_000, retry: false })
  const [open, setOpen] = useState(false)
  // Bước trong bản đã xuất bản có thể đang gọi workflow khác với nháp: chỉ báo khi đúng workflow con đang chọn.
  const row = ups.data?.find((u) => u.stepId === stepId && u.workflowId === child.id)
  if (!row || row.latest <= row.pinned) return null
  return (
    <>
      <div className="wf-note warn wf-ver">
        <span>{`Đang dùng v${row.pinned}, đã có v${row.latest}.`}</span>
        <button type="button" className="btn-text" onClick={() => setOpen(true)}>Xem khác biệt</button>
      </div>
      {open && <VersionDiff childId={child.id} name={child.name} from={row.pinned} to={row.latest} onClose={() => setOpen(false)} />}
    </>
  )
}

function VersionDiff({ childId, name, from, to, onClose }: { childId: string; name: string; from: number; to: number; onClose(): void }) {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['workflow-versions', childId], queryFn: () => rpc.workflows.versions.list({ id: childId }), staleTime: 30_000 })
  const idOf = (v: number) => list.data?.find((x) => x.version === v)?.id
  const a = useQuery({ queryKey: ['workflow-version', idOf(from)], queryFn: () => rpc.workflows.versions.get({ versionId: idOf(from)! }), enabled: !!idOf(from), staleTime: 60_000 })
  const b = useQuery({ queryKey: ['workflow-version', idOf(to)], queryFn: () => rpc.workflows.versions.get({ versionId: idOf(to)! }), enabled: !!idOf(to), staleTime: 60_000 })
  const failed = list.error != null || a.error != null || b.error != null || (list.data && (!idOf(from) || !idOf(to)))
  return (
    <Box title={`${name}: khác biệt giữa v${from} và v${to}`} id="wf-child-diff" onClose={onClose}>
      {failed ? <p className="form-error" role="alert">Không tải được hai phiên bản để so (có thể bản cũ đã được dọn).</p>
        : a.data && b.data ? <GraphDiffList before={a.data.graph} after={b.data.graph} same="Hai phiên bản giống nhau về các bước." />
          : <p className="wf-hint" role="status">Đang tải hai phiên bản…</p>}
      <p className="wf-hint">{`Workflow này vẫn chạy v${from} cho tới khi bạn xuất bản lại. Xuất bản lại workflow này để dùng v${to}; hộp xuất bản sẽ hỏi đồng ý lại nếu thao tác ghi của con đổi.`}</p>
      <div className="ng-foot"><button type="button" className="btn-text" onClick={onClose}>Đóng</button></div>
    </Box>
  )
}

export function CallForm(props: FormProps) {
  return (
    <>
      <ChildSection props={props} label="Workflow con" />
      <small className="wf-hint">Bước đợi workflow con chạy xong rồi đi cổng Xong, với đầu ra là các trường của bước Trả kết quả trong con. Con lỗi hoặc đang tắt thì đi cổng Lỗi.</small>
    </>
  )
}
