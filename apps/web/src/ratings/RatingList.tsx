import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { RatingFilter, RatingRow } from '@aris/contracts'
import type { z } from 'zod'
import { navigate } from '../lib/route.ts'
import { fmtDayTime } from '../lib/time.ts'

export type RatingRowT = z.infer<typeof RatingRow>
export type RatingFilterT = z.input<typeof RatingFilter>
export type RatingFetcher = (filter: RatingFilterT, cursor: string | null) => Promise<{ rows: RatingRowT[]; next: string | null }>

const SURFACE: Record<RatingRowT['surface'], string> = { web: 'Web', widget: 'Widget', telegram: 'Telegram', slack: 'Slack', lark: 'Lark' }
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s)

/** Đường dẫn tới hội thoại có tin được đánh giá; thread của người khác thêm ?xem=<userId>. */
export function ratingHref(link: RatingRowT['link'], meId?: string | null): string | null {
  if (!link) return null
  if (link.kind === 'group') return `/app/g/${link.groupId}`
  if (link.kind === 'channel') return `/app/inbox/${link.channelThreadId}`
  return link.userId && link.userId !== meId ? `/app/${link.botId}?xem=${encodeURIComponent(link.userId)}` : `/app/${link.botId}`
}

/** NC20: bộ lọc + danh sách đánh giá + "Xem thêm"; dùng ở tab Đánh giá của bot (list) và trang quản trị (table). */
export function RatingList({ scope, fetcher, layout = 'list', showBot = false, meId, onAddTestCase, days: fixedDays, fixed }: {
  /** Khoá cache; đổi theo bot hay trang để danh sách không lẫn nhau. */
  scope: unknown[]
  fetcher: RatingFetcher
  layout?: 'list' | 'table'
  showBot?: boolean
  meId?: string | null
  /** Trang cha giữ khoảng ngày (admin): có thì ẩn ô chọn ngày bên trong và dùng giá trị này. */
  days?: 7 | 30 | 90
  /** Bộ lọc cố định từ trang cha (admin: bot, nơi chấm), gộp vào bộ lọc gửi đi. */
  fixed?: { botId?: string; surface?: RatingFilterT['surface'] }
  /** Có thì dòng 👎 chưa ở bộ câu thử có nút "Thêm vào bộ câu thử". Có thể trả Promise; lỗi hiện dưới danh sách. */
  onAddTestCase?: (row: RatingRowT) => void | Promise<void>
}) {
  const [value, setValue] = useState<'down' | 'up' | 'all'>('down')
  const [withComment, setWithComment] = useState(true)
  const [ownDays, setDays] = useState<7 | 30 | 90>(30)
  const days = fixedDays ?? ownDays
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const filter: RatingFilterT = { days, ...(fixed?.botId ? { botId: fixed.botId } : {}), ...(fixed?.surface ? { surface: fixed.surface } : {}), ...(value === 'all' ? {} : { value: value === 'down' ? -1 : 1 }), ...(withComment ? { withComment: true } : {}) }
  const q = useInfiniteQuery({
    queryKey: [...scope, 'list', filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetcher(filter, pageParam),
    getNextPageParam: (last) => last.next,
  })
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? []
  const add = async (r: RatingRowT) => {
    if (!onAddTestCase) return
    setBusyId(r.id); setError(null)
    try { await onAddTestCase(r) } catch (e) { setError((e as Error).message) } finally { setBusyId(null) }
  }
  const open = (r: RatingRowT) => {
    const href = ratingHref(r.link, meId)
    return href ? <a className="rt-open" href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>Mở hội thoại</a> : null
  }
  const tests = (r: RatingRowT) => r.testCaseId
    ? <span className="rt-intests">Đã ở bộ câu thử</span>
    : onAddTestCase && r.value === -1
    ? <button type="button" className="ghost sm" disabled={busyId === r.id} onClick={() => void add(r)}>Thêm vào bộ câu thử</button>
    : null
  const who = (r: RatingRowT) => `${r.rater.name} · ${SURFACE[r.surface]} · ${fmtDayTime(new Date(r.createdAt))}`
  return (
    <div className="rt-list">
      <div className="rt-filters" role="group" aria-label="Lọc đánh giá">
        {([['down', '👎'], ['up', '👍'], ['all', 'Tất cả']] as const).map(([v, l]) => (
          <button type="button" key={v} className="rt-chip" aria-pressed={value === v} onClick={() => setValue(v)}>{l}</button>
        ))}
        <label className="rt-check"><input type="checkbox" checked={withComment} onChange={(e) => setWithComment(e.target.checked)} />Có nhận xét</label>
        {fixedDays == null && (
          <select aria-label="Khoảng thời gian" value={days} onChange={(e) => setDays(Number(e.target.value) as 7 | 30 | 90)}>
            <option value={7}>7 ngày</option><option value={30}>30 ngày</option><option value={90}>90 ngày</option>
          </select>
        )}
      </div>
      {q.isError && <p className="form-error small" role="alert">{(q.error as Error).message}</p>}
      {error && <p className="form-error small" role="alert">{error}</p>}
      {layout === 'table' ? (
        rows.length > 0 && (
          <table className="rt-table">
            <thead><tr><th>Điểm</th>{showBot && <th>Bot</th>}<th>Người chấm</th><th>Nhận xét</th><th>Câu trả lời</th><th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.value === 1 ? '👍' : '👎'}</td>
                  {showBot && <td>{r.botName}</td>}
                  <td>{who(r)}</td>
                  <td>{r.comment ?? ''}</td>
                  <td>{clip(r.answer, 160)}</td>
                  <td className="rtg-acts">{open(r)}{tests(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <ul className="rt-rows">
          {rows.map((r) => (
            <li key={r.id} className="rt-row">
              <div className="rt-meta"><span aria-label={r.value === 1 ? 'Tốt' : 'Chưa ổn'}>{r.value === 1 ? '👍' : '👎'}</span>{showBot && <strong>{r.botName}</strong>}<span>{who(r)}</span></div>
              {r.comment && <p className="rt-comment">{r.comment}</p>}
              <p className="rt-answer">{clip(r.answer, 240)}</p>
              <div className="rtg-acts">{open(r)}{tests(r)}</div>
            </li>
          ))}
        </ul>
      )}
      {q.isPending && <p className="faint small">Đang tải…</p>}
      {q.isSuccess && rows.length === 0 && <p className="faint small">{`Chưa có đánh giá nào trong ${days} ngày.`}</p>}
      {q.hasNextPage && <button type="button" className="ghost" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Xem thêm</button>}
    </div>
  )
}
