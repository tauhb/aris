import { type CitationItem, citationSegments, locLabel } from '@aris/contracts'
import { useQuery } from '@tanstack/react-query'
import { type JSX, type MouseEvent, useEffect } from 'react'
import { Icon } from '../components/Icon.tsx'
import { kbLibPath, kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { safeHref } from '../lib/safeHref.ts'
import { SYNC_KIND } from '../kb/types.ts'

/** Tách chữ tin bot thành đoạn chữ và số trích hợp lệ (có trong thẻ). Quy tắc nhận số và bỏ qua code nằm ở @aris/contracts. */
export function citedMarkdown(text: string, items: CitationItem[]): Array<string | { n: number }> {
  return citationSegments(text, new Set(items.map((i) => i.n)))
}

/** Ký tự riêng (vùng dùng riêng Unicode) bọc số trích trước khi đưa chữ vào Markdown; renderer chữ đổi lại thành chip. */
export const CITE_OPEN = ''
export const CITE_CLOSE = ''
/** Chữ Markdown có token thay cho số trích hợp lệ. Bỏ sẵn các ký tự token có trong chữ gốc để chữ model không giả được chip. */
export function citeTokens(text: string, items: CitationItem[]): string {
  return citedMarkdown(text.replace(/[]/g, ''), items).map((s) => (typeof s === 'string' ? s : `${CITE_OPEN}${s.n}${CITE_CLOSE}`)).join('')
}

const itemLabel = (i: CitationItem) => { const l = locLabel(i.loc); return `${i.page ? 'Trang wiki · ' : ''}${i.title}${l ? ` · ${l}` : ''}` }

export function CitationChip({ n, item, active, onOpen }: { n: number; item: CitationItem; active: boolean; onOpen: (n: number) => void }): JSX.Element {
  return (
    <button type="button" className="cite-chip" aria-label={`Trích dẫn ${n}: ${item.title}`} aria-pressed={active} onClick={() => onOpen(n)}>{n}</button>
  )
}

/** Dòng nhỏ dưới tin: "Nguồn: [1] <tên> · <loc> · [2] …", mỗi mục mở panel. */
export function SourcesLine({ items, onOpen }: { items: CitationItem[]; onOpen: (n: number) => void }): JSX.Element | null {
  if (!items.length) return null
  return (
    <p className="cite-sources">
      <span>Nguồn:</span>
      {items.map((i, k) => (
        <span key={i.n} className="cite-src">
          {k > 0 && <span aria-hidden="true">·</span>}
          <button type="button" onClick={() => onOpen(i.n)}>[{i.n}] {itemLabel(i)}</button>
        </span>
      ))}
    </p>
  )
}

const NOT_FOUND_TEXT = 'Nguồn đã xoá hoặc anh không có quyền xem.'

/**
 * Panel đoạn gốc của một trích dẫn: đọc chữ đoạn qua `kb.chunk` (giải mã theo quyền người xem).
 * Màn rộng: panel phải, nút đóng. Điện thoại: màn toàn trang, nút quay lại và danh sách các nguồn khác của câu trả lời.
 */
export function CitationPanel({ item, others = [], onOpen, onClose }: {
  item: CitationItem; onClose: () => void
  /** Các mục khác của cùng câu trả lời (điện thoại hiện thành danh sách). */
  others?: CitationItem[]; onOpen?: (n: number) => void
}): JSX.Element {
  const rpc = useRpc()
  const phone = useMedia(MQ.phone)
  const chunk = useQuery({ queryKey: ['kb-chunk', item.chunkId], queryFn: () => rpc.kb.chunk({ chunkId: item.chunkId }), retry: false })
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [onClose])
  const href = item.page ? kbLibPath(item.collectionId, { page: item.sourceId, view: 'read' }) : `${kbPath({ collectionId: item.collectionId, sourceId: item.sourceId })}#chunk-${item.chunkId}`
  const open = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(href)
  }
  const d = chunk.data
  const ext = safeHref(d?.externalUrl)
  const meta = d ? [d.collectionName, locLabel(d.loc), `đoạn ${d.ord + 1}`].filter(Boolean).join(' · ') : locLabel(item.loc)
  const notFound = chunk.isError && (chunk.error as { code?: string } | null)?.code === 'NOT_FOUND'
  const rest = others.filter((o) => o.n !== item.n)
  return (
    <aside className="cite-panel" data-phone={phone ? 'true' : undefined} aria-label="Trích dẫn">
      <header className="cite-head">
        {phone && <button type="button" className="icon-btn" aria-label="Quay lại hội thoại" onClick={onClose}><Icon name="back" /></button>}
        <span className="cite-num">{item.n}</span>
        <h2>Trích dẫn</h2>
        {!phone && <button type="button" className="icon-btn" aria-label="Đóng panel trích dẫn" onClick={onClose}><Icon name="x" /></button>}
      </header>
      <div className="cite-body">
        <div className="cite-doc">
          <strong>{item.page ? `Trang wiki · ${item.title}` : d?.title ?? item.title}</strong>
          {meta && <div className="cite-meta">{meta}</div>}
        </div>
        {chunk.isPending && <p className="cite-wait" role="status">Đang mở đoạn…</p>}
        {notFound && <div className="cite-gone" role="alert">{NOT_FOUND_TEXT}</div>}
        {chunk.isError && !notFound && (
          <div className="kb-load-err" role="alert">
            <span>{chunk.error instanceof Error && chunk.error.message ? chunk.error.message : 'Không mở được đoạn này. Thử lại sau.'}</span>
            <button type="button" className="cmp-btn sm" onClick={() => void chunk.refetch()}>Thử lại</button>
          </div>
        )}
        {d && <blockquote className="cite-quote">{d.text}</blockquote>}
        {!notFound && <a className="cite-open" href={href} onClick={open}>{item.page ? 'Mở trang' : 'Mở tài liệu'}</a>}
        {ext && <a className="cite-open" href={ext} target="_blank" rel="noopener noreferrer">{SYNC_KIND[d?.syncKind ?? 'website'].open}</a>}
        <p className="cite-note">Chữ đoạn được giải mã khi mở, theo quyền của người xem.</p>
        {phone && rest.length > 0 && (
          <div className="cite-others">
            <div className="cite-others-h">Các nguồn khác trong câu trả lời</div>
            {rest.map((o) => (
              <button key={o.n} type="button" className="cite-other" onClick={() => onOpen?.(o.n)}>
                <span className="cite-num idle">{o.n}</span><span className="cite-other-t">{itemLabel(o)}</span><Icon name="chevron" />
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
