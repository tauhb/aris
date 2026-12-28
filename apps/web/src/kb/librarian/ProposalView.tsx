// apps/web/src/kb/librarian/ProposalView.tsx
// NC6b: so sánh đề xuất (bản vẽ "6. So sánh", "DtSoSanh"). Máy tính: Theo dòng / Hai cột; điện thoại: Hiện tại / Đề xuất / Thay đổi.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { lineDiff } from '../../lib/line-diff.ts'
import { kbLibPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDay, fmtHm } from '../../lib/time.ts'
import { MQ, useMedia } from '../../lib/useMedia.ts'
import { Confirm } from '../Confirm.tsx'
import { errText } from '../types.ts'
import { LibFrame } from './LibFrame.tsx'
import type { LibProps } from './PageView.tsx'
import { libKey, REASON } from './types.ts'

type View = 'diff' | 'split' | 'current' | 'proposed'

export function ProposalView({ collection: c, sourceId, admin = false }: LibProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const phone = useMedia(MQ.phone)
  const page = useQuery({ queryKey: libKey(c.id, 'page', sourceId), queryFn: () => rpc.kb.librarian.page({ sourceId }), retry: false })
  const pid = page.data?.proposal?.id
  const q = useQuery({ queryKey: libKey(c.id, 'proposal', pid ?? ''), queryFn: () => rpc.kb.librarian.proposal({ id: pid! }), enabled: !!pid, retry: false })
  const [view, setView] = useState<View>('diff')
  const [confirm, setConfirm] = useState(false)
  const read = kbLibPath(c.id, { page: sourceId, view: 'read' }, admin)
  const decide = useMutation({
    mutationFn: (v: { accept: boolean; confirmChanged?: boolean }) => rpc.kb.librarian.decide({ id: pid!, ...v }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['kb-lib', c.id] }); navigate(read) },
  })
  const p = q.data
  const tabs: Array<[View, string]> = phone ? [['current', 'Hiện tại'], ['proposed', 'Đề xuất'], ['diff', 'Thay đổi']] : [['diff', 'Theo dòng'], ['split', 'Hai cột']]
  const shown: View = !phone && (view === 'current' || view === 'proposed') ? 'diff' : phone && view === 'split' ? 'diff' : view
  const diff = p ? lineDiff(p.current.body, p.body) : []
  const add = diff.filter((l) => l.kind === 'add').length, del = diff.filter((l) => l.kind === 'del').length
  const err = page.error ?? q.error
  return (<>
    <LibFrame collection={c} admin={admin} title="Đề xuất của Thủ thư" back={read} backLabel="Trang wiki" className="lib-proposal"
      trail={[{ text: 'Trang wiki', to: kbLibPath(c.id, { tab: 'pages' }, admin) }, { text: p?.current.title ?? 'Trang', to: read }, { text: 'Đề xuất' }]}
      acts={tabs.length > 0 && p ? (
        <div className="lib-seg" role="group" aria-label="Cách xem">
          {tabs.map(([k, t]) => <button key={k} type="button" aria-pressed={shown === k} onClick={() => setView(k)}>{t}</button>)}
        </div>
      ) : undefined}>
      {err && <div className="kb-load-err" role="alert"><span>{errText(err)}</span></div>}
      {page.data && !pid && <p className="muted">Đề xuất này đã được xử lý.</p>}
      {p && (<>
        <div className="muted">{p.current.title}</div>
        <p className="lib-why">Lý do: {REASON[p.reason]} Viết lúc {fmtHm(p.createdAt)}, {fmtDay(new Date(p.createdAt))} dựa trên bản {p.baseRevision}.</p>
        {p.changed && (
          <div className="lib-warnbox" role="alert">
            <span>Trang đã có người sửa sau khi Thủ thư viết đề xuất này. Nhận đề xuất sẽ thay nội dung bản {p.currentRevision}. <a href={kbLibPath(c.id, { page: sourceId, view: 'history' }, admin)} onClick={(e) => { e.preventDefault(); navigate(kbLibPath(c.id, { page: sourceId, view: 'history' }, admin)) }}>Xem bản {p.currentRevision}</a></span>
          </div>
        )}
        {shown === 'diff' && (
          <div className="lib-diff">
            <div className="lib-diff-hd">Bản hiện tại → đề xuất · <span className="plus">+{add}</span> <span className="minus">−{del}</span></div>
            {diff.map((l, i) => <div key={i} className={l.kind}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : '  '}{l.text}</div>)}
          </div>
        )}
        {shown === 'split' && <div className="lib-split"><pre aria-label="Hiện tại">{p.current.body}</pre><pre aria-label="Đề xuất">{p.body}</pre></div>}
        {shown === 'current' && <pre className="lib-one" aria-label="Hiện tại">{p.current.body}</pre>}
        {shown === 'proposed' && <pre className="lib-one" aria-label="Đề xuất">{p.body}</pre>}
        <p className="lib-hint">Thủ thư giữ cấu trúc và phần anh chị viết thêm khi có thể, nhưng hãy đọc kỹ dòng bị bỏ trước khi nhận.</p>
        {decide.error && !confirm && <p className="form-error" role="alert">{errText(decide.error)}</p>}
        {c.canEdit && (
          <div className="lib-actions lib-end lib-decide">
            <button type="button" className="cmp-btn" disabled={decide.isPending} onClick={() => { decide.reset(); decide.mutate({ accept: false }) }}>Từ chối</button>
            <button type="button" className="btn-primary" disabled={decide.isPending} onClick={() => { decide.reset(); if (p.changed) setConfirm(true); else decide.mutate({ accept: true }) }}>Nhận đề xuất</button>
          </div>
        )}
      </>)}
    </LibFrame>
    {confirm && p && (
      <Confirm title="Nhận đề xuất?" ok="Nhận" body={`Trang đã có người sửa sau khi Thủ thư viết đề xuất này. Nhận sẽ thay nội dung bản ${p.currentRevision} bằng đề xuất; bản đó vẫn còn trong lịch sử.`}
        busy={decide.isPending} error={decide.error ? errText(decide.error) : null} onOk={() => decide.mutate({ accept: true, confirmChanged: true })} onClose={() => { decide.reset(); setConfirm(false) }} />
    )}
  </>)
}
