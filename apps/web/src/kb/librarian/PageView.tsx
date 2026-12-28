// apps/web/src/kb/librarian/PageView.tsx
// NC6b: xem trang wiki (bản vẽ "3. Xem trang", "DtXemTrang"). Chú thích [^k] thành chip số; bấm mở panel nguồn (điện thoại: tấm trượt từ dưới).
import { locLabel } from '@aris/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Markdown } from '../../chat/Markdown.tsx'
import { Icon } from '../../components/Icon.tsx'
import { adminKbPath, kbLibPath, kbPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDay } from '../../lib/time.ts'
import { CITE_CLOSE, CITE_OPEN } from '../../shell/Citations.tsx'
import { Confirm } from '../Confirm.tsx'
import { errText, type KbCollection } from '../types.ts'
import { LibFrame } from './LibFrame.tsx'
import { libKey, REASON } from './types.ts'

/** Chữ trang cho Markdown: [^k] có trong cites thành token chip; chú thích người gõ mới (không có trong cites) giữ là chữ (spec 5.7). */
export function pageTokens(body: string, cites: Array<{ n: number }>): string {
  const ok = new Set(cites.map((c) => c.n))
  return body.replaceAll(CITE_OPEN, '').replaceAll(CITE_CLOSE, '').replace(/\[\^(\d{1,3})\]/g, (m, k: string) => (ok.has(Number(k)) ? `${CITE_OPEN}${k}${CITE_CLOSE}` : m))
}

export type LibProps = { collection: KbCollection; sourceId: string; admin?: boolean }

export function PageView({ collection: c, sourceId, admin = false }: LibProps) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: libKey(c.id, 'page', sourceId), queryFn: () => rpc.kb.librarian.page({ sourceId }), retry: false })
  const [open, setOpen] = useState<number | null>(null)
  const [deleting, setDeleting] = useState(false)
  useEffect(() => {
    if (open === null) return
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null) }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [open])
  const refresh = () => qc.invalidateQueries({ queryKey: ['kb-lib', c.id] })
  const release = useMutation({ mutationFn: () => rpc.kb.librarian.releasePage({ sourceId }), onSuccess: refresh })
  const del = useMutation({ mutationFn: () => rpc.kb.librarian.deletePage({ sourceId }), onSuccess: async () => { await refresh(); navigate(back) } })
  const back = kbLibPath(c.id, { tab: 'pages' }, admin)
  const frame = { collection: c, admin, back, backLabel: c.name }
  if (q.isError) return <LibFrame {...frame} title="Trang wiki" trail={[{ text: 'Trang wiki' }]}><div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div></LibFrame>
  const p = q.data
  if (!p) return <LibFrame {...frame} title="Trang wiki" trail={[{ text: 'Trang wiki' }]}><p className="muted">Đang tải…</p></LibFrame>
  const cite = open ? p.cites.find((x) => x.n === open) : undefined
  const go = (view: 'edit' | 'history' | 'proposal') => navigate(kbLibPath(c.id, { page: sourceId, view }, admin))
  const proposalHref = kbLibPath(c.id, { page: sourceId, view: 'proposal' }, admin)
  const acts = (<>
    {c.canEdit && <button type="button" className="cmp-btn sm" onClick={() => go('edit')}>Sửa</button>}
    <button type="button" className="cmp-btn sm" onClick={() => go('history')}>Lịch sử</button>
    {c.canEdit && p.humanEditedAt && <button type="button" className="cmp-btn sm" disabled={release.isPending} onClick={() => { release.reset(); release.mutate() }}>Trả lại cho Thủ thư</button>}
    {c.canEdit && <button type="button" className="icon-btn lib-del" aria-label="Xoá trang" data-tip="Xoá trang" onClick={() => { del.reset(); setDeleting(true) }}><Icon name="trash" /></button>}
  </>)
  const when = p.humanEditedAt ?? p.updatedAt
  const meta = [`Bản ${p.revision}`, p.humanEditedAt ? `${p.humanEditedByName ?? 'Người đã rời'} sửa ${fmtDay(new Date(p.humanEditedAt))}` : when ? `Thủ thư viết ${fmtDay(new Date(when))}` : '', `dùng ${p.cites.length} nguồn`].filter(Boolean).join(' · ')
  return (<>
    <LibFrame {...frame} title={p.title} trail={[{ text: 'Trang wiki', to: back }]} acts={acts} className="lib-page">
      <div className="kb-meta">
        {p.humanEditedAt ? <span className="tag">Đã sửa tay</span> : <span className="tag acc">Thủ thư viết</span>}
        {p.stale && <span className="tag warn">Cũ hơn nguồn</span>}
        <span className="muted">{meta}</span>
      </div>
      {release.error && <p className="form-error" role="alert">{errText(release.error)}</p>}
      {p.proposal && (
        <a className="lib-strip" href={proposalHref} onClick={(e) => { e.preventDefault(); go('proposal') }}>
          <Icon name="book" /><span>Thủ thư có đề xuất mới. {REASON[p.proposal.reason]}</span><span className="lib-strip-go">Xem và duyệt</span>
        </a>
      )}
      <article className="lib-body">
        <Markdown text={pageTokens(p.body, p.cites)} cite={(k) => (
          <button type="button" className="cite-chip" aria-label={`Chú thích ${k}`} aria-pressed={open === k} onClick={() => setOpen(k)}>{k}</button>
        )} />
      </article>
      {p.cites.length > 0 && (
        <section className="lib-srcs" aria-label="Nguồn">
          <h2>Nguồn</h2>
          <ol>{p.cites.map((x) => <li key={x.n} value={x.n}>{x.title ? <>{x.title}{locLabel(x.loc) && <span className="muted"> · {locLabel(x.loc)}</span>}</> : <span className="muted">Nguồn đã xoá</span>}</li>)}</ol>
        </section>
      )}
    </LibFrame>
    {cite && (
      <aside className="lib-cite" aria-label={`Chú thích ${cite.n}`}>
        <div className="lib-cite-head"><h2>Chú thích {cite.n}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={() => setOpen(null)}><Icon name="x" /></button></div>
        {cite.title ? (<>
          <div className="lib-cite-src">{cite.title}</div>
          {locLabel(cite.loc) && <div className="muted">{locLabel(cite.loc)}</div>}
          <button type="button" className="btn-primary" onClick={() => navigate(admin ? adminKbPath({ collectionId: c.id, sourceId: cite.sourceId }) : kbPath({ collectionId: c.id, sourceId: cite.sourceId }))}>Mở tài liệu</button>
        </>) : <p className="muted">Nguồn này đã bị xoá khỏi bộ</p>}
      </aside>
    )}
    {deleting && (
      <Confirm title={`Xoá trang "${p.title}"?`} body="Bot sẽ không tìm thấy trang này nữa. Thủ thư không viết lại chủ đề này cho tới khi anh khôi phục ở tab Thủ thư."
        busy={del.isPending} error={del.error ? errText(del.error) : null} onOk={() => del.mutate()} onClose={() => setDeleting(false)} />
    )}
  </>)
}
