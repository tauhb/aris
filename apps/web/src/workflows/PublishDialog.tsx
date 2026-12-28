// Hộp Xuất bản (spec 9.3): tab "Xuất bản" (ghi chú, danh sách lỗi bấm được, nút khoá khi có lỗi) và tab "Phiên bản" (xem chỉ đọc, chép sang nháp).
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { GraphIssue } from '@aris/contracts/workflows'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { ConsentList, consentOf, type ConsentGiven, type ConsentWrite } from './ConsentList.tsx'
import type { SummaryCtx } from './graph-state.ts'
import { VersionsPanel, type RestoreInput } from './VersionsPanel.tsx'

/** Danh sách lỗi đồ: tiêu đề đếm số lỗi, mỗi dòng có biểu tượng cảnh báo và mũi tên; dòng có bước thì bấm để tới bước. */
export function IssuesList({ issues, onPick, purpose = 'xuất bản' }: { issues: GraphIssue[]; onPick(stepId: string): void; purpose?: string }) {
  if (issues.length === 0) return null
  return (
    <div className="wf-issues-box">
      <p className="wf-issues-h"><Icon name="warn" />{`Cần sửa trước khi ${purpose} (${issues.length})`}</p>
      <ul className="wf-issues" aria-label="Cần sửa trước">
        {issues.map((i, n) => (
          <li key={`${i.code}-${i.stepId ?? 'all'}-${n}`}>
            {i.stepId
              ? <button type="button" className="wf-issue" onClick={() => onPick(i.stepId!)}><span className="wf-issue-t">{i.message}</span><Icon name="chevron" /></button>
              : <span className="wf-issue-plain">{i.message}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không tải được danh sách thao tác ghi.')

interface Props {
  workflowId: string
  ctx: SummaryCtx
  busy: boolean
  error: string | null
  issues: GraphIssue[]
  /** Danh sách máy chủ vừa trả (NEED_CONSENT khi xuất bản): thay danh sách đang hiện, người dùng phải đọc và đồng ý lại. */
  needWrites?: ConsentWrite[] | null
  /** Lưu nốt nháp trước khi đọc danh sách thao tác ghi (false: chưa lưu được). */
  flush?(): Promise<boolean>
  /** `consent`: (khoá, chữ ký) các thao tác ghi người dùng đã đồng ý (không có thao tác ghi thì undefined). */
  onPublish(note: string, consent?: ConsentGiven[]): void
  onPick(stepId: string): void
  /** Chép phiên bản sang nháp; ném lỗi (có thông điệp) khi không làm được. Thành công thì chủ gọi tự đóng hộp. */
  onRestore(v: RestoreInput): Promise<void>
  onClose(): void
  /** Ghi chú đã gõ được giữ ở chủ gọi để đóng nhầm hộp không mất. */
  noteRef?: MutableRefObject<string>
  /** false (điện thoại): chỉ xem phiên bản, không chép sang nháp. */
  canRestore?: boolean
  /** NC25: bản đang xuất bản: so thao tác ghi của nháp với bản này để đánh dấu "Mới" / "Tham số đã đổi". Chưa xuất bản lần nào: null. */
  currentVersionId?: string | null
  /** Space của workflow: canvas phiên bản đọc tên workflow con. */
  spaceId?: string
}

export function PublishDialog({ workflowId, ctx, busy, error, issues, onPublish, onPick, onRestore, onClose, noteRef, canRestore = true, needWrites, flush, currentVersionId, spaceId }: Props) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<'publish' | 'versions'>('publish')
  const [note, setNote] = useState(noteRef?.current ?? '')
  const [restoring, setRestoring] = useState(false)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: busy || restoring })
  const rpc = useRpc()
  // Thao tác ghi qua kết nối trong bản nháp: lưu nháp xong mới đọc (không thì đọc bản cũ), và phải đồng ý trước khi xuất bản.
  const writesQ = useQuery({
    queryKey: ['workflow-writes', workflowId],
    queryFn: async () => {
      if (flush && !(await flush())) throw new Error('Chưa lưu được bản nháp nên chưa kiểm được thao tác ghi. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.')
      return rpc.workflows.writesOf({ id: workflowId })
    },
    gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const writes = (needWrites ?? writesQ.data ?? []) as ConsentWrite[]
  // Thao tác ghi của bản đang xuất bản: chỉ đọc khi nháp có thao tác ghi; đọc không được thì thôi đánh dấu.
  const liveQ = useQuery({
    queryKey: ['workflow-writes', workflowId, currentVersionId],
    queryFn: () => rpc.workflows.writesOf({ id: workflowId, versionId: currentVersionId! }),
    enabled: !!currentVersionId && (writesQ.data?.length ?? 0) > 0,
    gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const before = (needWrites ? writesQ.data : liveQ.data) as ConsentWrite[] | undefined
  // Chữ ký gồm cả tham số: khoá giữ nguyên mà tham số đổi thì đồng ý cũ không còn đúng.
  const sig = writes.map((w) => `${w.key}\u0000${w.sig}\u0000${w.args ?? ''}`).sort().join('|')
  // Đồng ý gắn với đúng danh sách đã đọc: danh sách đổi thì mất đồng ý.
  const [agreedSig, setAgreedSig] = useState<string | null>(null)
  const agreed = agreedSig === sig
  const changed = agreedSig !== null && !agreed
  useEffect(() => { if (changed) setAgreedSig(null) }, [changed])
  // Máy chủ trả danh sách mới (NEED_CONSENT hay STALE): luôn bỏ trống ô đồng ý, dù danh sách giống hệt lần đã đọc.
  useEffect(() => { if (needWrites) setAgreedSig(null) }, [needWrites])
  const [notice, setNotice] = useState(false)
  useEffect(() => { if (changed) setNotice(true) }, [changed])
  const needAgree = writes.length > 0
  const loading = needWrites == null && (writesQ.isPending || writesQ.isFetching)
  const loadErr = needWrites == null && writesQ.error != null
  const blocked = loading || loadErr || (needAgree && !agreed)
  // Đặt focus SAU useDialogTrap (nó nhớ chỗ mở trong effect), nên đóng hộp trả focus về nút Xuất bản chứ không về ô đã bị gỡ.
  const noteIn = useRef<HTMLInputElement>(null)
  useEffect(() => { noteIn.current?.focus() }, [])
  const tabKey = (e: React.KeyboardEvent) => {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || restoring) return
    e.preventDefault()
    const next = tab === 'publish' ? 'versions' : 'publish'
    setTab(next)
    requestAnimationFrame(() => document.getElementById(`wf-pub-tab-${next}`)?.focus())
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className={`ng sp-dialog wf-dlg${tab === 'versions' ? ' wf-dlg-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="wf-pub-title">
        <h2 id="wf-pub-title">Xuất bản workflow</h2>
        <div className="wf-dlg-tabs" role="tablist" aria-label="Xuất bản và phiên bản" onKeyDown={tabKey}>
          {(['publish', 'versions'] as const).map((t) => (
            <button key={t} type="button" role="tab" id={`wf-pub-tab-${t}`} aria-selected={tab === t} aria-controls={`wf-pub-pane-${t}`} tabIndex={tab === t ? 0 : -1} className="wf-dlg-tab" disabled={restoring} onClick={() => setTab(t)}>
              {t === 'publish' ? 'Xuất bản' : 'Phiên bản'}
            </button>
          ))}
        </div>
        <form id="wf-pub-pane-publish" role="tabpanel" aria-labelledby="wf-pub-tab-publish" hidden={tab !== 'publish'} className="wf-dlg" onSubmit={(e) => { e.preventDefault(); if (!busy && !blocked && issues.length === 0) onPublish(note.trim(), needAgree ? consentOf(writes) : undefined) }}>
          <p className="sp-body">Bản nháp hiện tại sẽ thành phiên bản mới. Các lần chạy sau dùng phiên bản này.</p>
          <div className="field"><label htmlFor="wf-pub-note">Ghi chú phiên bản (không bắt buộc)</label><input id="wf-pub-note" ref={noteIn} value={note} maxLength={200} autoComplete="off" onChange={(e) => { setNote(e.target.value); if (noteRef) noteRef.current = e.target.value }} /></div>
          {loadErr && <p className="form-error" role="alert">{errText(writesQ.error)} <button type="button" className="btn-text" onClick={() => void writesQ.refetch()}>Thử lại</button></p>}
          {needAgree && notice && !agreed && <p className="wf-note warn" role="status">Danh sách thao tác ghi đã đổi so với lúc bạn đọc. Hãy đọc lại và đồng ý lại.</p>}
          {needAgree && <ConsentList writes={writes} checked={agreed} before={before} onChange={(v) => { setAgreedSig(v ? sig : null); if (v) setNotice(false) }} />}
          {error && <p className="form-error" role="alert">{error}</p>}
          <IssuesList issues={issues} onPick={onPick} />
          <div className="ng-foot">
            <button type="button" className="btn-text" disabled={busy} onClick={onClose}>Huỷ</button>
            <button type="submit" className="btn-primary" disabled={busy || blocked || issues.length > 0}>{busy ? 'Đang xuất bản…' : 'Xuất bản'}</button>
          </div>
        </form>
        <div id="wf-pub-pane-versions" role="tabpanel" aria-labelledby="wf-pub-tab-versions" hidden={tab !== 'versions'} className="wf-dlg">
          {tab === 'versions' && <VersionsPanel workflowId={workflowId} spaceId={spaceId} ctx={ctx} onRestore={onRestore} canRestore={canRestore} onBusy={setRestoring} onClose={onClose} />}
        </div>
      </div>
    </div>
  )
}
