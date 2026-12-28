import { useLayoutEffect, useRef, useState } from 'react'
import { formatMoney, fromUsd, safeMoney, type MoneyPolicy } from '../../lib/money.ts'
import { axisLabel, bucketContains, MEASURED_SINCE, periodLabel, metricValue, type Grain, type Metric, type Totals } from './rollup.ts'

const fmt = (n: number) => n.toLocaleString('vi-VN')
const niceMax = (max: number) => {
  if (max <= 0) return 4
  const mag = 10 ** Math.floor(Math.log10(max / 4))
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].map((x) => x * mag).find((x) => x * 4 > max) ?? 10 * mag) * 4
}
const tick = (n: number) => n >= 1e6 ? `${(n / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} tr` : n >= 1e3 ? `${(n / 1e3).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}k` : String(n)
const COLOR: Record<Exclude<Metric, 'token'>, string> = { cost: 'var(--accent)', input: 'var(--s-in)', output: 'var(--s-out)', cache: 'var(--s-cache)' }

/** Cột: bo 4px đỉnh, đáy vuông trên đường gốc. */
function Bar({ x, y, w, h, fill, round }: { x: number; y: number; w: number; h: number; fill: string; round: boolean }) {
  if (h <= 0) return null
  if (!round) return <rect x={x} y={y} width={w} height={h} fill={fill} />
  const r = Math.min(4, h, w / 2)
  return <path d={`M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`} fill={fill} />
}

export function UsageChart({ points, grain, metric, money: policy, selected, onSelect }: { money: MoneyPolicy; points: Array<{ period: string; total: Totals }>; grain: Grain; metric: Metric; selected?: string; onSelect: (period: string) => void }) {
  const money = safeMoney(policy)
  const host = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(640)
  const [tip, setTip] = useState<{ period: string; x: number } | null>(null)
  useLayoutEffect(() => {
    const el = host.current
    if (el?.clientWidth) setW(el.clientWidth)
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (el.clientWidth) setW(el.clientWidth) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const tickOf = (v: number) => metric !== 'cost' ? tick(v) : money.currency === 'VND' ? tick(fromUsd(v, money)) : v.toLocaleString('vi-VN', { maximumFractionDigits: 2 })
  const valueOf = (t: Totals) => metric === 'cost' ? formatMoney(t.cost, money, { approx: t.estimated > 0 }) : `${fmt(metricValue(t, metric))} token`
  const phone = w < 500, H = phone ? 170 : 150, top = 22, bottom = 22, left = 44
  const plotH = H - top - bottom, plotW = w - left, band = plotW / points.length, bw = Math.min(24, Math.max(4, band - (phone ? 2 : 4)))
  const ymax = niceMax(Math.max(...points.map((p) => metricValue(p.total, metric))))
  const y = (v: number) => top + plotH - v / ymax * plotH
  const hasData = points.some((p) => metricValue(p.total, metric) > 0)
  const marker = hasData ? points.findIndex((p) => bucketContains(grain, p.period, MEASURED_SINCE)) : -1
  const markerX = Math.round(left + marker * band) + 0.5
  const every = grain === 'day' ? (phone ? 7 : 5) : grain === 'week' ? (phone ? 3 : 2) : (phone ? 2 : 1)
  const offset = (points.length - 1) % every
  const hovered = tip && points.find((p) => p.period === tip.period)?.total
  const showTip = (period: string, i: number) => setTip({ period, x: left + i * band + band / 2 })

  return (
    <div className="ug-chart" ref={host}>
      {hovered && (
        <div className="ug-tip" style={{ left: Math.min(w - 160, Math.max(0, tip.x - 80)) }}>
          <b>{periodLabel(grain, tip.period)}</b>
          {metric === 'cost' && <div><span>Chi phí</span><span>{valueOf(hovered)}</span></div>}
          <div><span>Đầu vào</span><span>{fmt(hovered.input)}</span></div>
          <div><span>Đầu ra</span><span>{fmt(hovered.output)}</span></div>
          <div><span>Đọc từ cache</span><span>{fmt(hovered.cacheRead)}</span></div>
          <div><span>Lời gọi</span><span>{fmt(hovered.calls)}</span></div>
        </div>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: nhóm các cột trong SVG, không dùng được fieldset */}
      <svg height={H} viewBox={`0 0 ${w} ${H}`} role="group" aria-label={metric === 'cost' ? 'Biểu đồ chi phí theo kỳ' : 'Biểu đồ token theo kỳ'} onMouseLeave={() => setTip(null)}>
        {[0, 1, 2, 3, 4].filter((i) => hasData || i === 0).map((i) => {
          const yy = Math.round(y(ymax / 4 * i)) + 0.5
          return <g key={i}><line x1={left} x2={w} y1={yy} y2={yy} stroke={i === 0 ? 'var(--control)' : 'var(--ug-grid)'} /><text x={left - 8} y={yy + 4} textAnchor="end">{tickOf(ymax / 4 * i)}</text></g>
        })}
        {points.map((p, i) => {
          const x = left + i * band + (band - bw) / 2
          const stack = metric === 'token'
          const hIn = p.total.input / ymax * plotH, hOut = p.total.output / ymax * plotH
          const gap = hIn > 0 && hOut > 0 ? 2 : 0
          const v = metricValue(p.total, metric)
          return (
            <g key={p.period} opacity={selected && selected !== p.period ? 0.3 : 1}>
              {stack
                ? <><Bar x={x} y={y(p.total.input)} w={bw} h={hIn} fill="var(--s-in)" round={hOut <= 0} /><Bar x={x} y={y(p.total.input) - gap - hOut} w={bw} h={hOut} fill="var(--s-out)" round /></>
                : <Bar x={x} y={y(v)} w={bw} h={v / ymax * plotH} fill={COLOR[metric as Exclude<Metric, 'token'>]} round />}
            </g>
          )
        })}
        {marker >= 0 && (
          <g>
            <line x1={markerX} x2={markerX} y1={top - 4} y2={top + plotH} stroke="var(--faint)" />
            <text className="ug-marker" x={markerX < w - 180 ? markerX + 6 : markerX - 6} y={top - 8} textAnchor={markerX < w - 180 ? 'start' : 'end'}>Từ {MEASURED_SINCE.slice(8, 10)}/{MEASURED_SINCE.slice(5, 7)} đo đủ lời gọi nền</text>
          </g>
        )}
        {points.map((p, i) => (i - offset) % every ? null : (
          <text key={p.period} x={i === points.length - 1 && band < 30 ? w : left + i * band + band / 2} y={H - 4} textAnchor={i === points.length - 1 && band < 30 ? 'end' : 'middle'}>{axisLabel(grain, p.period)}</text>
        ))}
        {points.map((p, i) => {
          const has = p.total.calls > 0
          const pick = () => { if (has) { setTip(null); onSelect(p.period) } }
          return (
            // biome-ignore lint/a11y/useSemanticElements: vùng bấm nằm trong SVG, không đặt được thẻ button
            <rect key={p.period} className="ug-band" x={left + i * band} y={top - 4} width={band} height={plotH + 4}
              role="button" tabIndex={has ? 0 : -1} aria-pressed={selected === p.period} aria-label={`${periodLabel(grain, p.period)}: ${valueOf(p.total)}`}
              onMouseEnter={() => showTip(p.period, i)} onFocus={() => showTip(p.period, i)} onBlur={() => setTip(null)} onClick={pick}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick() } }} />
          )
        })}
      </svg>
    </div>
  )
}
