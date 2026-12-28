// apps/web/src/kb/librarian/PageList.tsx
// NC6b: tab "Trang wiki" (bản vẽ artboard 1, DtTrang): bảng trang với nhãn Thủ thư viết / Đã sửa tay / Cũ hơn nguồn / Có đề xuất.
import { useQuery } from '@tanstack/react-query'
import { kbLibPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDayLine } from '../../lib/time.ts'
import { errText, type KbCollection } from '../types.ts'
import { libKey } from './types.ts'

export function PageList({ collection: c, admin = false, onOpenLibrarian }: { collection: KbCollection; admin?: boolean; onOpenLibrarian?: () => void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: libKey(c.id, 'pages'), queryFn: () => rpc.kb.librarian.pages({ collectionId: c.id }) })
  if (q.isError) return <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div>
  if (!q.data) return <p className="muted">Đang tải…</p>
  if (!q.data.length) return <div className="kb-empty-line"><p>Chưa có trang. Bật Thủ thư ở tab Thủ thư để tự viết trang từ tài liệu.</p>{onOpenLibrarian && <button type="button" className="cmp-btn sm" onClick={onOpenLibrarian}>Mở tab Thủ thư</button>}</div>
  return (
    <div className="kb-table-wrap">
      <table className="kb-table lib-pages" aria-label="Trang wiki">
        <thead><tr><th>Trang</th><th>Trạng thái</th><th className="num">Nguồn</th><th>Cập nhật</th></tr></thead>
        <tbody>
          {q.data.map((p) => (
            <tr key={p.sourceId} aria-label={p.title}>
              <td><button type="button" className="lib-link" onClick={() => navigate(kbLibPath(c.id, { page: p.sourceId, view: 'read' }, admin))}>{p.title}</button></td>
              <td className="lib-tags">
                {p.humanEdited ? <span className="tag">Đã sửa tay</span> : <span className="tag acc">Thủ thư viết</span>}
                {p.stale && <span className="tag warn">Cũ hơn nguồn</span>}
                {p.hasProposal && <span className="tag warn">Có đề xuất</span>}
              </td>
              <td className="num">{p.sourceCount}</td>
              <td>{p.updatedAt ? fmtDayLine(new Date(p.updatedAt)) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
