// apps/web/src/kb/librarian/PageHistory.tsx
// NC6b: lịch sử bản của trang (bản vẽ "5. Lịch sử"): danh sách bản, xem một bản, khôi phục.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Markdown } from '../../chat/Markdown.tsx'
import { kbLibPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDay, fmtDayTime } from '../../lib/time.ts'
import { errText } from '../types.ts'
import { LibFrame } from './LibFrame.tsx'
import type { LibProps } from './PageView.tsx'
import { libKey } from './types.ts'

const who = (r: { author: string; authorName: string | null }) => (r.author === 'librarian' ? 'Thủ thư' : r.authorName ?? 'Người đã rời')
/** Bản cũ hiện chữ thường: bỏ dấu [^k] (chip chỉ có ở bản hiện tại, nơi nguồn còn đối chiếu được). */
const plain = (body: string) => body.replace(/\[\^\d{1,3}\]/g, '')

export function PageHistory({ collection: c, sourceId, admin = false }: LibProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: libKey(c.id, 'revisions', sourceId), queryFn: () => rpc.kb.librarian.revisions({ sourceId }), retry: false })
  const [pick, setPick] = useState<string | null>(null)
  const sel = pick ?? list.data?.[0]?.id ?? null
  const rev = useQuery({ queryKey: libKey(c.id, 'revision', sel ?? ''), queryFn: () => rpc.kb.librarian.revision({ id: sel! }), enabled: !!sel, retry: false })
  const read = kbLibPath(c.id, { page: sourceId, view: 'read' }, admin)
  const restore = useMutation({ mutationFn: () => rpc.kb.librarian.restoreRevision({ id: sel! }), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['kb-lib', c.id] }); navigate(read) } })
  const cur = list.data?.[0]
  const isCurrent = sel === cur?.id
  const err = list.error ?? rev.error
  return (
    <LibFrame collection={c} admin={admin} title="Lịch sử bản sửa" back={read} backLabel="Trang wiki" className="lib-history"
      trail={[{ text: 'Trang wiki', to: kbLibPath(c.id, { tab: 'pages' }, admin) }, { text: 'Trang', to: read }, { text: 'Lịch sử' }]}>
      {err && <div className="kb-load-err" role="alert"><span>{errText(err)}</span></div>}
      <div className="lib-hist-grid">
        <ol className="lib-revs" aria-label="Các bản">
          {(list.data ?? []).map((r) => (
            <li key={r.id}><button type="button" aria-current={r.id === sel ? 'true' : undefined} onClick={() => { restore.reset(); setPick(r.id) }}>
              <span className="lib-rev-n">#{r.revision}</span>
              <span className="lib-rev-who">{who(r)}{r.id === cur?.id && <span className="muted"> · bản hiện tại</span>}</span>
              <span className="muted lib-rev-at">{fmtDayTime(new Date(r.createdAt))}{r.note ? ` · ${r.note}` : ''}</span>
            </button></li>
          ))}
        </ol>
        <section className="lib-rev-view" aria-labelledby="lib-rev-h">
          {rev.data ? (<>
            <div className="lib-row">
              <h2 id="lib-rev-h" className="lib-h">{`Bản ${rev.data.revision} · ${who(rev.data)} · ${fmtDay(new Date(rev.data.createdAt))}`}</h2>
              {c.canEdit && !isCurrent && <button type="button" className="btn-primary" disabled={restore.isPending} onClick={() => restore.mutate()}>Khôi phục bản này</button>}
            </div>
            <div className="lib-rev-body"><Markdown text={plain(rev.data.body)} /></div>
            {c.canEdit && !isCurrent && cur && <p className="lib-hint">Khôi phục tạo bản {cur.revision + 1} có nội dung bản {rev.data.revision}, ghi chú "Khôi phục bản {rev.data.revision}". Người khôi phục coi như sửa tay, nên Thủ thư vẫn chỉ đề xuất cho trang này.</p>}
            {restore.error && <p className="form-error" role="alert">{errText(restore.error)}</p>}
          </>) : !err && <p className="muted">Đang tải…</p>}
        </section>
      </div>
    </LibFrame>
  )
}
