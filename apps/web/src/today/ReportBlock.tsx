import type { Highlight, TodayOverview } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { dayLine, hoursText, usd, usdShort } from './format.ts'

const open = (path: string) => (e: { preventDefault(): void }) => { e.preventDefault(); navigate(path) }
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/** Khối đầu trang: trợ lý chưa bật, đêm qua chạm trần, hay báo cáo ngày (bản vẽ Main, TrangThai A và B). */
export function ReportBlock({ overview: d, compact }: { overview: TodayOverview; /** Không còn gì cần bạn: chỉ một dòng tóm tắt (TrangThai C). */ compact?: boolean }) {
  if (!d.enabled) {
    return (
      <section className="today-note" aria-label="Trợ lý chủ động">
        <h2>Trợ lý chủ động chưa bật cho công ty</h2>
        <p>Khi bật, mỗi đêm trợ lý đọc trí nhớ, việc dở và routine của từng người để viết báo cáo ngày và đề xuất việc nên làm. Tối đa 3 lượt model mỗi người mỗi đêm, tính vào trần chi phí.</p>
        {d.isAdmin && <a className="btn-primary" href="/admin" onClick={open('/admin')}>Bật ở Quản trị</a>}
      </section>
    )
  }
  const r = d.report
  const skipped = d.night?.state === 'skipped_budget'
  const limit = r?.body.cost.limitUsd
  const warn = skipped && (
    <p className="today-warn" role="status">
      <Icon name="warn" />
      <span>Đêm qua trợ lý không chạy vì bạn đã dùng hết trần chi phí{limit != null ? ` tháng (${usdShort(limit)})` : ''}. Không có đề xuất mới.{r ? ' Báo cáo dưới đây chỉ có số liệu.' : ''}</span>
    </p>
  )
  if (!r) return <>{warn}</>
  const b = r.body
  const runs = sum(b.runs.map((x) => x.runs)), failed = sum(b.runs.map((x) => x.failed))
  const bots = b.runs.filter((x) => x.runs > 0).length
  const hl: Highlight[] = b.highlights ?? []
  const minutes = sum(hl.map((h) => h.minutesSaved))
  if (compact) {
    return (
      <>
        {warn}
        <p className="today-line">Hôm qua bot làm {runs} lượt · {usd(b.cost.usd)}{hl.length > 0 && <> · ≈ {minutes} phút <span className="today-ai">(AI ước lượng)</span></>}</p>
      </>
    )
  }
  const botName = (id: string) => b.runs.find((x) => x.botId === id)?.botName ?? ''
  return (
    <>
      {warn}
      <section className="today-report" aria-label="Hôm qua bot đã làm">
        <div className="today-h"><h2>Hôm qua bot đã làm</h2><span className="today-sub">{dayLine(r.day)}</span></div>
        <div className="today-stats">
          <div className="today-stat"><span className="k">Lượt bot</span><strong className="num">{runs}</strong><span className="s">{bots} bot · {failed} lỗi</span></div>
          <div className="today-stat"><span className="k">Routine</span><strong className="num">{b.routines.runs}</strong><span className="s">{b.routines.failed} lỗi{b.routines.failedList[0] ? ` · ${b.routines.failedList[0].name}` : ''}</span></div>
          <div className="today-stat"><span className="k">Chi phí của bạn</span><strong className="num">{usd(b.cost.usd)}</strong><span className="s">{b.cost.share != null && b.cost.limitUsd != null ? `${Math.round(b.cost.share * 100)}% trần tháng ${usdShort(b.cost.limitUsd)}` : 'Không có trần'}</span></div>
          {hl.length > 0 && <div className="today-stat"><span className="k">Giờ tiết kiệm</span><strong className="num">{hoursText(minutes)}</strong><span className="s today-ai">AI ước lượng</span></div>}
        </div>
        {hl.length > 0 && (
          <ul className="today-hl">
            {hl.map((h) => (
              <li key={h.runId}>
                <div className="t"><span className="who">{botName(h.botId)}</span><span>{h.text}</span></div>
                <span className="m num" title="AI ước lượng">≈ {h.minutesSaved} phút <span className="today-ai">AI ước lượng</span></span>
                <a className="text-act" href={`/app/${h.botId}`} onClick={open(`/app/${h.botId}`)}>Mở luồng</a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
