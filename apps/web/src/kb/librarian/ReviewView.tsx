// apps/web/src/kb/librarian/ReviewView.tsx
// NC6b: review tuần (bản vẽ "Review tuần", "Điện thoại: Review tuần"). Mỗi mục là một thẻ; trang và đề xuất mở được; mục lạ (NC6d thêm sau) hiện bằng tên khoá và số mục.
import { LINT_LABELS, type LintKind, REVIEW_KEYS, type ReviewSections } from '@aris/contracts'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useId, useState } from 'react'
import { Icon } from '../../components/Icon.tsx'
import { kbLibPath, navigate } from '../../lib/route.ts'
import { useRpc } from '../../lib/rpc.ts'
import { fmtDayTime } from '../../lib/time.ts'
import { MQ, useMedia } from '../../lib/useMedia.ts'
import { errText, type KbCollection } from '../types.ts'
import { LibFrame } from './LibFrame.tsx'
import { libKey, weekLabel } from './types.ts'

const n = (x: number) => x.toLocaleString('vi-VN')
const Stat = ({ value, label, tone }: { value: ReactNode; label: string; tone?: 'warn' }) => (
  <div className="lib-stat"><div className={`lib-rnum${tone ? ` ${tone}` : ''}`}>{value}</div><span className="muted">{label}</span></div>
)
function Card({ title, tone, children }: { title: string; tone?: 'odd'; children: ReactNode }) {
  const id = useId()
  return (
    <section role="group" aria-labelledby={id} className={`lib-rcard${tone ? ` ${tone}` : ''}`}>
      <h2 id={id} className="lib-rh">{title}</h2>
      {children}
    </section>
  )
}
type Entry = { id: string; tag?: string; to?: string }
/** Danh sách tên hiện hành: hai mục đầu, "Xem cả N" mở hết. Tên null là mục đã xoá. */
function Names({ items, labels }: { items: Entry[]; labels: Record<string, string | null> }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all ? items : items.slice(0, 2)
  return (
    <ul className="lib-rlist">
      {shown.map((x) => {
        const name = labels[x.id]
        return (<li key={x.id}>
          {name && x.to ? <a href={x.to} onClick={(e) => { e.preventDefault(); navigate(x.to!) }}>{name}</a> : <span>{name ?? 'Đã xoá'}</span>}
          {x.tag && <span className="muted"> · {x.tag}</span>}
        </li>)
      })}
      {!all && items.length > 2 && <li><button type="button" className="lib-link" onClick={() => setAll(true)}>{`Xem cả ${items.length}`}</button></li>}
    </ul>
  )
}
/** Số mục của một mục lạ: số, mảng, hay đối tượng có `count`; không đoán được thì null. */
const oddCount = (v: unknown): number | null =>
  typeof v === 'number' ? v : Array.isArray(v) ? v.length : v && typeof v === 'object' && typeof (v as { count?: unknown }).count === 'number' ? (v as { count: number }).count : null

export function ReviewView({ collection: c, reviewId, admin = false }: { collection: KbCollection; reviewId: string; admin?: boolean }) {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const q = useQuery({ queryKey: libKey(c.id, 'review', reviewId), queryFn: () => rpc.kb.librarian.review({ id: reviewId }), retry: false })
  const list = useQuery({ queryKey: libKey(c.id, 'reviews'), queryFn: () => rpc.kb.librarian.reviews({ collectionId: c.id }) })
  const props = useQuery({ queryKey: libKey(c.id, 'proposals'), queryFn: () => rpc.kb.librarian.proposals({ collectionId: c.id }) })
  const tab = kbLibPath(c.id, { tab: 'librarian' }, admin)
  const frame = { collection: c, admin, title: 'Review tuần', back: tab, backLabel: 'Thủ thư', trail: [{ text: 'Thủ thư', to: tab }, { text: 'Review tuần' }] }
  const r = q.data
  if (!r) {
    return (
      <LibFrame {...frame}>
        {q.isError ? <div className="kb-load-err" role="alert"><span>{errText(q.error)}</span><button type="button" className="cmp-btn sm" onClick={() => void q.refetch()}>Thử lại</button></div> : <p className="muted">Đang tải…</p>}
      </LibFrame>
    )
  }
  const s = r.sections as ReviewSections
  const lintOpen = Object.entries(s.lint?.open ?? {}).filter(([, v]) => (v ?? 0) > 0) as Array<[LintKind, number]>
  const open = lintOpen.reduce((a, [, v]) => a + v, 0)
  const idx = (list.data ?? []).findIndex((x) => x.id === r.id)
  const older = idx >= 0 ? list.data![idx + 1] : undefined, newer = idx > 0 ? list.data![idx - 1] : undefined
  const go = (id: string | undefined) => { if (id) navigate(kbLibPath(c.id, { review: id }, admin)) }
  const page = (id: string, tag?: string): Entry => ({ id, tag, to: kbLibPath(c.id, { page: id, view: 'read' }, admin) })
  const proposal = (id: string): Entry => { const p = props.data?.find((x) => x.id === id); return { id, to: p ? kbLibPath(c.id, { page: p.pageId, view: 'proposal' }, admin) : undefined } }
  const odd = Object.keys(s).filter((k) => !(REVIEW_KEYS as readonly string[]).includes(k))
  const nav = (
    <>
      <button type="button" className={phone ? 'cmp-btn lib-wk' : 'icon-btn lib-wk'} aria-label="Tuần trước" disabled={!older} onClick={() => go(older?.id)}>{phone ? 'Tuần trước' : <Icon name="back" />}</button>
      <button type="button" className={phone ? 'cmp-btn lib-wk' : 'icon-btn lib-wk'} aria-label="Tuần sau" disabled={!newer} onClick={() => go(newer?.id)}>{phone ? 'Tuần sau' : <Icon name="chevron" />}</button>
    </>
  )
  return (
    <LibFrame {...frame} sub={`${weekLabel(r.week)} · ${c.name}`} acts={phone ? undefined : nav} className="lib-review">
      {r.notifiedAt && <p className="muted lib-rsent">{`Đã gửi ${fmtDayTime(new Date(r.notifiedAt))}`}</p>}
      <div className="lib-rgrid">
        {s.pages && (
          <Card title="Trang wiki">
            <div className="lib-stats"><Stat value={s.pages.created.length} label="trang mới" /><Stat value={s.pages.updated.length} label="cập nhật" /><Stat value={s.pages.humanEdits} label="sửa tay" /></div>
            <Names items={[...s.pages.created.map((id) => page(id, 'mới')), ...s.pages.updated.map((id) => page(id, 'cập nhật'))]} labels={r.labels} />
          </Card>
        )}
        {s.proposals && (
          <Card title="Đề xuất chờ duyệt">
            <Stat value={s.proposals.pending.length} label="cần duyệt" tone={s.proposals.pending.length ? 'warn' : undefined} />
            <Names items={s.proposals.pending.map(proposal)} labels={r.labels} />
          </Card>
        )}
        {s.lint && (
          <Card title="Vấn đề đang mở">
            <div className="lib-stats"><Stat value={open} label="đang mở" /><Stat value={s.lint.opened.length} label="mới trong tuần" /></div>
            {lintOpen.length > 0 && <div className="lib-rpills">{lintOpen.map(([k, v]) => <span key={k} className={`lib-rpill ${k}`}>{`${LINT_LABELS[k] ?? k} ${v}`}</span>)}</div>}
          </Card>
        )}
        {s.searches && (
          <Card title="Lượt bot tìm trong bộ">
            <div className="lib-stats"><Stat value={n(s.searches.total)} label="lượt tìm" /><Stat value={n(s.searches.withHits)} label="có kết quả" /></div>
          </Card>
        )}
        {s.librarian && (
          <Card title="Thủ thư">
            <div className="lib-stats"><Stat value={s.librarian.runs} label="lần chạy" /><Stat value={s.librarian.skipped} label="chủ đề bỏ qua" /></div>
            <div className="muted">{`${n(s.librarian.tokensIn)} token vào · ${n(s.librarian.tokensOut)} token ra`}</div>
          </Card>
        )}
        {odd.map((k) => { const m = oddCount(s[k]); return m === null ? null : <Card key={k} title={k} tone="odd"><div className="muted">{`${n(m)} mục`}</div></Card> })}
      </div>
      {phone && <div className="lib-weeknav">{nav}</div>}
    </LibFrame>
  )
}
