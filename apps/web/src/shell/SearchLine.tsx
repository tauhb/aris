import { useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { fmtNum } from './plotModel.ts'

/** Thẻ `search` runtime đăng sau mỗi lời gọi web_search thành công (apps/runtime/src/web-search/card.ts). */
export interface SearchCardData { kind: 'search'; id: string; queries: string[]; source: string; resultCount: number; results: Array<{ title: string; url: string }> }

/** Số kết quả hiện khi mở dòng; phần còn lại mở bằng "Và N kết quả khác". */
const SHOWN = 4

/** Đường dẫn bấm được chỉ khi là http/https; trả tên miền (bỏ www.) để hiện bên phải. */
function linkOf(url: string): { href?: string; host: string } {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    return u.protocol === 'https:' || u.protocol === 'http:' ? { href: u.href, host } : { host }
  } catch {
    return { host: '' }
  }
}

/** Dòng "Đã tìm 2 câu · Brave · 8 kết quả"; bấm để xem câu tìm và tiêu đề, tên miền từng kết quả. */
export function SearchLine({ card }: { card: SearchCardData }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const results = Array.isArray(card.results) ? card.results : []
  const queries = Array.isArray(card.queries) ? card.queries : []
  const shown = all ? results : results.slice(0, SHOWN)
  const more = Math.max(0, (card.resultCount ?? results.length) - shown.length)
  return (
    <div className="search-line">
      <button type="button" className="sl-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="search" />
        <span>Đã tìm {queries.length} câu{card.source ? <> · <b>{card.source}</b></> : null} · {fmtNum(card.resultCount ?? results.length)} kết quả</span>
        <Icon name="down" />
      </button>
      {open && (
        <div className="sl-body">
          <ul className="sl-queries">{queries.map((q, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: danh sách tĩnh, câu tìm có thể trùng
            <li key={i}><span className="sl-k">Câu tìm</span><span>{q}</span></li>
          ))}</ul>
          {shown.length > 0 && (
            <ul className="sl-results">
              {shown.map((r, i) => {
                const l = linkOf(r.url)
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: danh sách tĩnh, đường dẫn có thể trùng
                  <li key={i}>
                    {l.href ? <a href={l.href} target="_blank" rel="noopener noreferrer nofollow">{r.title}</a> : <span className="sl-t">{r.title}</span>}
                    <span className="sl-host">{l.host}</span>
                  </li>
                )
              })}
            </ul>
          )}
          {more > 0 && (!all && results.length > shown.length
            ? <button type="button" className="sl-more" onClick={() => setAll(true)}>Và {fmtNum(more)} kết quả khác</button>
            : <span className="sl-more">Và {fmtNum(more)} kết quả khác</span>)}
        </div>
      )}
    </div>
  )
}
