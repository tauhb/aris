import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { locLabel } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { errText, type KbCollection, type KbHit } from './types.ts'

const VIA: Record<KbHit['via'], string> = { lexical: 'từ khoá', vector: 'nghĩa', both: 'từ khoá + nghĩa' }
/** Cách khớp kèm độ giống (2 chữ số, dấu phẩy thập phân): "từ khoá + nghĩa · 0,82". */
export const viaLabel = (h: Pick<KbHit, 'via' | 'similarity'>) => (h.similarity == null ? VIA[h.via] : `${VIA[h.via]} · ${h.similarity.toFixed(2).replace('.', ',')}`)

/** Số tên tài liệu tối đa một lần lọc (khớp tham số `sources` của kb_search). */
const KB_FILTER_SOURCES_MAX = 5

/**
 * "Thử tìm" (bản vẽ "1. Trang Kho kiến thức"): hỏi thử như bot sẽ tìm, xem đoạn nào ra, từ tài liệu nào, ở đâu, khớp theo cách nào.
 * compact (điện thoại, bản vẽ 8a): chỉ một ô tìm, Enter để tìm, không có ô chọn bộ.
 */
export function TrySearch({ spaceId, collections, compact = false }: { spaceId: string | undefined; collections: KbCollection[]; compact?: boolean }) {
  const rpc = useRpc()
  const [q, setQ] = useState('')
  const [pick, setPick] = useState('')
  const [docs, setDocs] = useState('')
  const [since, setSince] = useState('')
  const run = useMutation({
    mutationFn: (v: { query: string; collectionId: string; sources: string[]; updatedAfter: string }) => rpc.kb.trySearch({
      spaceId: spaceId!, query: v.query, ...(v.collectionId ? { collectionId: v.collectionId } : {}),
      ...(v.sources.length ? { sources: v.sources } : {}), ...(v.updatedAfter ? { updatedAfter: v.updatedAfter } : {}),
    }),
  })
  const query = q.trim()
  // Tên tài liệu cách nhau dấu phẩy, bỏ ô trống và trùng; tối đa 5.
  const sources = [...new Set(docs.split(',').map((x) => x.trim()).filter(Boolean))]
  const tooMany = sources.length > KB_FILTER_SOURCES_MAX
  const ready = !!spaceId && !!query && !run.isPending && !tooMany
  const asked = run.variables?.query ?? ''
  const filtered = !!run.variables && (run.variables.sources.length > 0 || !!run.variables.updatedAfter)
  const nameOf = (id: string) => collections.find((c) => c.id === id)
  return (
    <section className={compact ? 'kb-try compact' : 'kb-try'} aria-labelledby={compact ? undefined : 'kb-try-h'} aria-label={compact ? 'Thử tìm' : undefined}>
      {!compact && <h2 id="kb-try-h">Thử tìm</h2>}
      <form className="kb-try-form" onSubmit={(e) => { e.preventDefault(); if (ready) run.mutate({ query, collectionId: compact ? '' : pick, sources: compact ? [] : sources, updatedAfter: compact ? '' : since }) }}>
        <label className="visually-hidden" htmlFor="kb-try-q">Câu hỏi thử</label>
        {compact && <Icon name="search" />}
        <input id="kb-try-q" type="search" value={q} maxLength={1000} placeholder={compact ? 'Thử tìm trong Kho' : 'Ví dụ: nhân viên được nghỉ phép bao nhiêu ngày?'} onChange={(e) => setQ(e.target.value)} />
        {!compact && (<>
          <select aria-label="Tìm trong bộ" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Mọi bộ</option>
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button type="submit" className="btn-primary" disabled={!ready}>Tìm</button>
          <div className="kb-try-filters">
            <label>Tên tài liệu chứa<input type="text" value={docs} maxLength={500} placeholder="Nhiều tên thì cách nhau dấu phẩy" aria-invalid={tooMany || undefined} onChange={(e) => setDocs(e.target.value)} /></label>
            <label>Cập nhật từ ngày<input type="date" value={since} onChange={(e) => setSince(e.target.value)} /></label>
          </div>
          {tooMany && <p className="form-error kb-try-bad" role="alert">{`Nhập tối đa ${KB_FILTER_SOURCES_MAX} tên tài liệu.`}</p>}
        </>)}
      </form>
      {!compact && <p className="kb-try-note">Hỏi không dấu vẫn ra tài liệu có dấu. Kết quả thử không ghi vào nhật ký tìm.</p>}
      {run.error && <p className="form-error" role="alert">{errText(run.error)}</p>}
      {run.data && (run.data.hits.length === 0
        ? filtered
          ? <div className="kb-none" role="status">Không có tài liệu nào khớp bộ lọc trong các bộ đang chọn.<span>Thử bỏ bớt bộ lọc, hoặc kiểm tên tài liệu và ngày cập nhật.</span></div>
          : <div className="kb-none" role="status">{`Không có đoạn nào liên quan đến "${asked}" trong các bộ đang chọn.`}<span>Bot cũng sẽ trả lời là không tìm thấy trong tài liệu. Thêm tài liệu về chủ đề này nếu cần.</span></div>
        : (<>
          <p className="kb-try-sum">
            <span className="num">{`${run.data.hits.length} đoạn`}</span>
            {run.data.reranked === true && <span className="tag acc">Đã xếp lại bằng Model phụ</span>}
            {run.data.reranked === false && <span>Xếp lại lỗi, giữ thứ tự gốc</span>}
          </p>
          <ol className="kb-hits" aria-label={`Kết quả thử tìm "${asked}"`}>
            {run.data.hits.map((h, i) => {
              const where = locLabel(h.loc)
              return (
                <li key={h.chunkId} className="kb-hit">
                  <span className="kb-num num">{`[${i + 1}]`}</span>
                  <div className="kb-hit-b">
                    <div className="kb-hit-h">
                      <strong>{h.title}</strong>
                      {nameOf(h.collectionId)?.scope === 'org' && <span className="kb-pill">Công ty</span>}
                      {where && <span className="kb-loc">{where}</span>}
                      <span className="kb-via num">{viaLabel(h)}</span>
                    </div>
                    <p>{h.text}</p>
                  </div>
                </li>
              )
            })}
          </ol>
        </>))}
    </section>
  )
}
