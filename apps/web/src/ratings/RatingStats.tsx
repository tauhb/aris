import type { RatingSummary } from '@aris/contracts'
import type { z } from 'zod'

type Summary = z.infer<typeof RatingSummary>

/** NC20: 4 thẻ số liệu (Hài lòng, 👍, 👎, Lượt lỗi) dùng chung cho tab Đánh giá của bot và trang quản trị. */
export function RatingStats({ summary, days = 30 }: { summary: Summary; days?: number }) {
  const sat = summary.satisfaction == null ? '–' : `${Math.round(summary.satisfaction * 100)}%`
  const cards: Array<[string, string, string]> = [
    [`Hài lòng · ${days} ngày`, sat, ''], ['👍', String(summary.up), ''], ['👎', String(summary.down), summary.down > 0 ? 'bad' : ''], ['Lượt lỗi', String(summary.failed), summary.failed > 0 ? 'bad' : ''],
  ]
  return (
    <dl className="rt-stats">
      {cards.map(([label, value, tone]) => (
        <div key={label} className="rtg-card"><dt>{label}</dt><dd className={`num ${tone}`.trim()}>{value}</dd></div>
      ))}
    </dl>
  )
}
