import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { RatingSummary } from '@aris/contracts'
import type { z } from 'zod'
import { navigate, ratingsTabPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { RatingList, type RatingFetcher, type RatingFilterT } from '../ratings/RatingList.tsx'
import { num } from './util.ts'

type Summary = z.infer<typeof RatingSummary>
type Days = 7 | 30 | 90
type Surface = NonNullable<RatingFilterT['surface']>
const SURFACE: Record<Surface, string> = { web: 'Web', widget: 'Widget', telegram: 'Telegram', slack: 'Slack', lark: 'Lark' }
const pct = (up: number, down: number) => (up + down > 0 ? `${Math.round((up / (up + down)) * 100)}%` : '–')
const SCOPE = ['admin', 'ratings']

/** Biểu đồ cột theo ngày: mỗi ngày hai khối xếp chồng (👍 dưới, 👎 trên), cao theo tổng so với ngày cao nhất. */
function DayBars({ byDay, up, down, days }: { byDay: Summary['byDay']; up: number; down: number; days: Days }) {
  const max = Math.max(1, ...byDay.map((d) => d.up + d.down))
  return (
    <div className="adm-rt-chart">
      <div className="adm-rt-scroll">
        <div className="adm-rt-bars" role="img" aria-label={`Đánh giá theo ngày: ${up} tốt, ${down} chưa ổn trong ${days} ngày`} style={{ gridTemplateColumns: `repeat(${byDay.length}, minmax(8px, 1fr))`, minWidth: byDay.length * 10 }}>
          {byDay.map((d) => (
            <div key={d.day} className="adm-rt-col" title={`${d.day}: ${d.up} tốt, ${d.down} chưa ổn`}>
              {d.down > 0 && <span className="adm-rt-down" style={{ height: `${(d.down / max) * 100}%` }} />}
              {d.up > 0 && <span className="adm-rt-up" style={{ height: `${(d.up / max) * 100}%` }} />}
            </div>
          ))}
        </div>
        {byDay.length > 0 && <div className="adm-rt-axis"><span>{byDay[0]!.day}</span><span>{byDay[byDay.length - 1]!.day}</span></div>}
      </div>
      <p className="adm-rt-legend"><span><i className="adm-rt-up" />👍 Tốt</span><span><i className="adm-rt-down" />👎 Chưa ổn</span></p>
    </div>
  )
}

/** NC20: mục Đánh giá của quản trị (bản vẽ bảng 3): số liệu, cột theo ngày, bảng theo bot và nơi chấm, danh sách đánh giá. */
export function Ratings() {
  const rpc = useRpc()
  const [days, setDays] = useState<Days>(30)
  const [botId, setBotId] = useState('')
  const [surface, setSurface] = useState<Surface | ''>('')
  const q = useQuery({ queryKey: ['admin', 'ratings', 'summary', days], queryFn: () => rpc.admin.ratings.summary({ days }), placeholderData: keepPreviousData })
  const s = q.data
  // Tên bot đã thấy: giữ lựa chọn hiển thị được khi kỳ mới không còn bot đó trong byBot.
  const [known, setKnown] = useState<Record<string, string>>({})
  if (s && s.byBot.some((b) => known[b.botId] !== b.name)) setKnown({ ...known, ...Object.fromEntries(s.byBot.map((b) => [b.botId, b.name])) })
  const inList = !!s?.byBot.some((b) => b.botId === botId)
  const fetcher: RatingFetcher = (filter, cursor) => rpc.admin.ratings.list({ filter, cursor })
  const open = (id: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(ratingsTabPath(id)) }
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Đánh giá câu trả lời</h1><p className="adm-sub">Người dùng chấm 👍 hoặc 👎 cho câu trả lời của bot, ở mọi nơi bot trả lời</p></div>
        <div className="adm-seg" role="radiogroup" aria-label="Khoảng thời gian">
          {([7, 30, 90] as const).map((d) => <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => setDays(d)}>{`${d} ngày`}</button>)}
        </div>
      </div>
      {q.isError && <p className="form-error" role="alert">{(q.error as Error).message}</p>}
      <div className="adm-strip">
        <div className="adm-stat lead"><span className="adm-stat-l">Tổng đánh giá</span><b>{s ? num(s.total) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Hài lòng</span><b>{s ? (s.satisfaction == null ? '–' : `${Math.round(s.satisfaction * 100)}%`) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">👎</span><b>{s ? num(s.down) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Có nhận xét</span><b>{s ? num(s.withComment) : '–'}</b></div>
        <div className="adm-stat adm-stat-warn"><span className="adm-stat-l">Bot cần xem</span><b>{s ? num(s.needsReviewBots) : '–'}</b></div>
      </div>
      {q.isPending && <p className="adm-empty">Đang tải…</p>}
      {s && s.total === 0 ? <p className="adm-empty">Chưa có đánh giá nào trong khoảng này.</p> : s && (
        <>
          <section className="adm-card"><header><h2>Theo ngày</h2></header><DayBars byDay={s.byDay} up={s.up} down={s.down} days={days} /></section>
          <div className="adm-cols">
            <section className="adm-card">
              <header><h2>Theo bot</h2></header>
              <table className="adm-table" aria-label="Đánh giá theo bot">
                <thead><tr><th>Bot</th><th className="r">👍</th><th className="r">👎</th><th className="r">Lượt lỗi</th><th className="r">Hài lòng</th></tr></thead>
                <tbody>
                  {s.byBot.map((b) => (
                    <tr key={b.botId}>
                      <td><a className="adm-rt-bot" href={ratingsTabPath(b.botId)} onClick={open(b.botId)}>{b.name}</a>{b.needsReview && <span className="adm-rt-chip">Cần xem</span>}</td>
                      <td className="r">{num(b.up)}</td><td className="r">{num(b.down)}</td><td className="r">{num(b.failed)}</td><td className="r">{pct(b.up, b.down)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="adm-card">
              <header><h2>Theo nơi chấm</h2></header>
              <table className="adm-table" aria-label="Đánh giá theo nơi chấm">
                <thead><tr><th>Nơi chấm</th><th className="r">👍</th><th className="r">👎</th><th className="r">Hài lòng</th></tr></thead>
                <tbody>
                  {s.bySurface.map((x) => <tr key={x.surface}><td>{SURFACE[x.surface]}</td><td className="r">{num(x.up)}</td><td className="r">{num(x.down)}</td><td className="r">{pct(x.up, x.down)}</td></tr>)}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}
      <section className="adm-card">
        <header><h2>Các đánh giá</h2></header>
        <div className="adm-rt-filters">
          <label>Bot
            <select value={botId} onChange={(e) => setBotId(e.target.value)}>
              <option value="">Tất cả bot</option>
              {botId && !inList && <option value={botId}>{known[botId] ?? botId}</option>}
              {(s?.byBot ?? []).map((b) => <option key={b.botId} value={b.botId}>{b.name}</option>)}
            </select>
          </label>
          <label>Nơi chấm
            <select value={surface} onChange={(e) => setSurface(e.target.value as Surface | '')}>
              <option value="">Tất cả nơi</option>
              {(Object.keys(SURFACE) as Surface[]).map((k) => <option key={k} value={k}>{SURFACE[k]}</option>)}
            </select>
          </label>
        </div>
        <RatingList scope={SCOPE} fetcher={fetcher} layout="table" showBot days={days} fixed={{ ...(botId ? { botId } : {}), ...(surface ? { surface } : {}) }} />
      </section>
    </>
  )
}
