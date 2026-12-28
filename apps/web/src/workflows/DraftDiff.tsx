// Dải "Bot <tên> sửa nháp lúc 10:42" trên canvas: Xem thay đổi (so với bản trước khi bot sửa), Hoàn tác (có hỏi vì đè nháp hiện tại).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { diffGraphs } from '@aris/contracts/workflow-diff'
import { graphNamesToIds, type Graph } from '@aris/contracts/workflows'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { isStale } from './useAutosave.ts'
import { useInitialFocus, useSpaceBots } from './forms/shared.tsx'

export interface DiffMark { added: string[]; changed: string[] }
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })
/** "10:42", hoặc "10:42 ngày 02/12" khi không phải hôm nay. */
const when = (iso: string) => {
  const d = new Date(iso)
  const now = new Date()
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  return same ? hhmm(iso) : `${hhmm(iso)} ngày ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
}
const HIDE_KEY = (workflowId: string) => `aris.wf.botbar.hidden.${workflowId}`
const hiddenId = (workflowId: string): string | null => { try { return localStorage.getItem(HIDE_KEY(workflowId)) } catch { return null } }

/** Hộp thoại dùng chung của phần so bản (DraftBanner, khác biệt phiên bản workflow con ở form Lặp/Gọi). */
export function Box({ title, id, busy, focus, onClose, children }: { title: string; id: string; busy?: boolean; /** Nút nhận focus lúc mở (selector). */ focus?: string; onClose(): void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(ref, { onClose, busy })
  useInitialFocus(ref, focus)
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={ref} tabIndex={-1} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby={id}>
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </div>
  )
}

interface Props {
  workflowId: string
  spaceId: string
  /** Nháp đang mở trên canvas (dạng tên). */
  graph: Graph
  /** Revision nháp đã lưu mà người dùng đang thấy. */
  draftRevision: number
  /** Canvas còn chỗ sửa chưa lưu. */
  unsaved: boolean
  /** Lưu nốt nháp rồi trả revision mới nhất để hoàn tác đúng bản (null: chưa lưu được). Mặc định dùng `draftRevision`. */
  prepare?(): Promise<number | null>
  /** Hoàn tác xong (máy chủ đã ghi): chủ gọi nạp lại nháp. */
  onRestored(): void | Promise<void>
  /** Tô bước thêm/đổi trên canvas; null là bỏ tô. Đang tô thì gọi lại mỗi khi nháp đổi. */
  onDiff?(d: DiffMark | null): void
  /** Lúc xuất bản gần nhất (phiên bản hiện hành): bản sao của bot trước đó thì dải tự ẩn. */
  publishedAt?: string | null
  /** Máy chủ báo nháp đã đổi (STALE) khi hoàn tác: chủ bật băng "Có người vừa sửa". */
  onStale?(): void
}

export function DraftBanner({ workflowId, spaceId, graph, draftRevision, unsaved, prepare, onRestored, onDiff, publishedAt, onStale }: Props) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const bots = useSpaceBots(spaceId)
  const list = useQuery({ queryKey: ['workflow-backups', workflowId], queryFn: () => rpc.workflows.backups.list({ id: workflowId }), staleTime: 30_000, retry: false })
  const [dlg, setDlg] = useState<null | 'diff' | 'undo'>(null)
  const [hidden, setHidden] = useState<string | null>(() => hiddenId(workflowId))
  const [marked, setMarked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const b = list.data?.[0]
  const cur = useMemo(() => graphNamesToIds(graph), [graph])
  const d = useMemo(() => (b ? diffGraphs(b.graph, cur) : null), [b, cur])
  // Đang tô trên canvas: tính lại theo nháp hiện tại mỗi khi nó đổi (bước bị sửa tay thành giống bản cũ thì hết tô, bước mới thêm thì được tô).
  const sig = d && marked ? `${d.added.join(',')}|${d.changed.join(',')}` : ''
  useEffect(() => { if (d && marked) onDiff?.({ added: d.added, changed: d.changed }) }, [sig])
  // Dải còn hiện không: bản sao còn, chưa hoàn tác, chưa bị ẩn, chưa xuất bản sau lần bot sửa.
  const shown = !!b && !!d && !b.restoredAt && hidden !== b.id && !(publishedAt && new Date(publishedAt).getTime() > new Date(b.createdAt).getTime())
  // Dải biến mất (hoặc cả dải bị gỡ) khi đang tô thì bỏ tô trên canvas.
  useEffect(() => { if (!shown && marked) { setMarked(false); onDiff?.(null) } }, [shown, marked])
  useEffect(() => () => { onDiff?.(null) }, [])
  if (!shown || !b || !d) return null
  const bot = bots.data?.find((x) => x.id === b.botId)?.name
  const edited = draftRevision > b.revision + 1
  const mark = (on: boolean) => { setMarked(on); onDiff?.(on ? { added: d.added, changed: d.changed } : null) }
  const hide = () => { mark(false); setHidden(b.id); try { localStorage.setItem(HIDE_KEY(workflowId), b.id) } catch { /* không nhớ được thì chỉ ẩn lần này */ } }
  const undo = async () => {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      const rev = prepare ? await prepare() : draftRevision
      if (rev == null) { setErr('Chưa lưu được bản nháp nên chưa hoàn tác. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.'); setBusy(false); return }
      await rpc.workflows.backups.restore({ id: workflowId, backupId: b.id, revision: rev })
      mark(false)
      void qc.invalidateQueries({ queryKey: ['workflow-backups', workflowId] })
      setDlg(null); setBusy(false)
      await onRestored()
    } catch (e) {
      // Nháp đã bị người khác đổi: đóng hộp, để băng "Có người vừa sửa" dẫn người dùng tải bản mới rồi mới hoàn tác.
      if (isStale(e)) { setDlg(null); setBusy(false); onStale?.(); return }
      setErr(errText(e, 'Không hoàn tác được.')); setBusy(false)
    }
  }
  return (
    <>
      <div className="wf-banner wf-botbar" role="status">
        <span>{`Bot ${bot ?? 'đã'} sửa nháp lúc ${when(b.createdAt)}`}</span>
        <button type="button" className="btn-text" onClick={() => setDlg('diff')}>Xem thay đổi</button>
        <button type="button" className="btn-text" onClick={() => { setErr(null); setDlg('undo') }}>Hoàn tác</button>
        {marked && <button type="button" className="btn-text" onClick={() => mark(false)}>Bỏ tô</button>}
        <button type="button" className="btn-text" onClick={hide}>Ẩn</button>
      </div>
      {dlg === 'diff' && (
        <Box title="Thay đổi so với bản trước khi bot sửa" id="wf-diff-title" onClose={() => setDlg(null)}>
          <GraphDiffList before={b.graph} after={cur} same="Nháp hiện tại giống bản trước khi bot sửa." />
          <div className="ng-foot">
            <button type="button" className="btn-text" onClick={() => setDlg(null)}>Đóng</button>
            {(d.added.length > 0 || d.changed.length > 0) && <button type="button" className="btn-primary" onClick={() => { mark(true); setDlg(null) }}>Tô trên canvas</button>}
          </div>
        </Box>
      )}
      {dlg === 'undo' && (
        <Box title="Hoàn tác bản bot sửa" id="wf-undo-title" busy={busy} focus="[data-safe]" onClose={() => setDlg(null)}>
          <p className="sp-body">{`Nháp sẽ quay về bản trước khi bot sửa lúc ${when(b.createdAt)}. Việc này đè lên nháp hiện tại và các sửa tay đã lưu sau đó; những sửa tay đó không được giữ bản sao nên mất hẳn.`}</p>
          {(edited || unsaved) && <p className="wf-note warn" role="alert">{edited ? 'Bạn đã sửa thêm sau khi bot sửa, phần đó sẽ mất.' : 'Canvas còn chỗ sửa chưa lưu, sẽ được lưu rồi bị đè.'}</p>}
          <p className="wf-hint">Phiên bản đã xuất bản không bị đổi. Muốn giữ phần nào của nháp hiện tại, hãy mở Xem thay đổi và chép lại trước.</p>
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="ng-foot">
            <button type="button" className="btn-text" disabled={busy} data-safe="" onClick={() => setDlg(null)}>Giữ nháp hiện tại</button>
            <button type="button" className="btn-primary wf-danger" disabled={busy} onClick={() => void undo()}>{busy ? 'Đang hoàn tác…' : 'Hoàn tác và đè nháp'}</button>
          </div>
        </Box>
      )}
    </>
  )
}

/** Danh sách bước thêm, đổi, bỏ và số đường nối khác nhau giữa hai đồ (dạng mã). `same`: lời khi hai đồ giống nhau. */
export function GraphDiffList({ before, after, same }: { before: Graph; after: Graph; same: string }) {
  const d = useMemo(() => diffGraphs(before, after), [before, after])
  const nameIn = (g: Graph, id: string) => g.steps.find((s) => s.id === id)?.name ?? id
  const rows = [
    ...d.added.map((id) => ({ id, tag: 'add', text: `Thêm: ${nameIn(after, id)}` })),
    ...d.changed.map((id) => ({ id, tag: 'chg', text: `Đổi: ${nameIn(after, id)}` })),
    ...d.removed.map((id) => ({ id, tag: 'del', text: `Bỏ: ${nameIn(before, id)}` })),
  ]
  if (rows.length === 0 && d.edges === 0) return <p className="sp-body">{same}</p>
  return (
    <ul className="wf-diff" aria-label="Các thay đổi">
      {rows.map((r) => <li key={`${r.tag}-${r.id}`} className={`wf-diff-${r.tag}`}>{r.text}</li>)}
      {d.edges > 0 && <li className="wf-diff-edge">{`${d.edges} đường nối khác nhau (thêm hoặc bỏ)`}</li>}
    </ul>
  )
}
