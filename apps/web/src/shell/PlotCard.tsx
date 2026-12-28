import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { loadPlot, type PlotLib } from './plotLib.ts'
import { csvOf, dateLabel, fileNameOf, fmtCell, fmtNum, modelOf, noteOf, slicesOf, tableOf, valuesAt, type PlotCardData, type PlotModel } from './plotModel.ts'

export type { PlotCardData } from './plotModel.ts'

/** Màu đọc từ biến CSS (đổi theo sáng/tối). Mặc định là bộ sáng, cho môi trường không có CSS. */
interface Colors { series: string[]; grid: string; axis: string; faint: string; muted: string; text: string; surface: string }
const LIGHT: Colors = { series: ['#0b6468', '#a86404', '#1f6fd1', '#788b88', '#c4242a', '#6d4fc2'], grid: '#dfe8e6', axis: '#788b88', faint: '#5c6d6b', muted: '#4d5f5d', text: '#10201f', surface: '#f3f8f7' }
function colorsOf(el: Element | null): Colors {
  if (!el) return LIGHT
  const cs = getComputedStyle(el)
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb
  return {
    series: LIGHT.series.map((fb, i) => v(`--plot-${i + 1}`, fb)),
    grid: v('--plot-grid', LIGHT.grid), axis: v('--plot-axis', LIGHT.axis), faint: v('--faint', LIGHT.faint), muted: v('--muted', LIGHT.muted), text: v('--text', LIGHT.text), surface: v('--surface', LIGHT.surface),
  }
}
const colorAt = (c: Colors, i: number) => c.series[i % c.series.length]!

/** Đổi sáng/tối: aris đặt data-theme trên <html>. */
function useThemeStamp() {
  const [n, setN] = useState(0)
  useEffect(() => {
    const mo = new MutationObserver(() => setN((x) => x + 1))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])
  return n
}

/** Chiều rộng khung vẽ, theo dõi khi cột chat đổi cỡ (390 đến 1440). */
function useWidth(ref: React.RefObject<HTMLElement | null>) {
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => setW(Math.floor(el.clientWidth) || 600)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return w
}

const M = { top: 14, right: 12, bottom: 26, left: 46 }
type Target = { px: number; py?: number; title: string; rows: Array<{ s: string; v: number | null; c: string }>; marks: Array<{ y: number; c: string; k: number }>; hair: boolean }

/** Bớt nhãn trục khi chật: giữ một nhãn mỗi khoảng `gap` px (mặc định ~40px). */
const thin = <T,>(labels: T[], width: number, gap = 40): T[] => {
  const every = Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor((width - M.left - M.right) / gap))))
  return labels.filter((_, i) => i % every === 0)
}

/** Dựng SVG bằng Observable Plot cho năm kiểu có trục. Chữ trong Plot là nút chữ (textContent), không dựng HTML. */
function buildPlot(P: PlotLib, card: PlotCardData, model: PlotModel, width: number, height: number, c: Colors): { el: SVGSVGElement; targets: Target[] } {
  const kind = card.plotKind
  const labels = model.xs.map((x) => x.label)
  const grouped = kind === 'bar' && model.series.length > 1
  const color = { type: 'ordinal' as const, domain: model.series, range: model.series.map((_, i) => colorAt(c, i)) }
  const monthly = model.axis === 'date' && model.xs.every((x) => (x.x as Date).getUTCDate() === 1)
  const ticksX = Math.max(2, Math.floor((width - M.left - M.right) / 80))
  const ticksY = Math.max(3, Math.round(height / 60))
  const x = model.axis === 'number' ? { type: 'linear' as const, nice: kind === 'dot' }
    : model.axis === 'date' ? { type: 'utc' as const }
    : grouped ? { axis: null, domain: model.series, padding: 0.12 }
    : { type: kind === 'stacked_bar' || kind === 'bar' ? ('band' as const) : ('point' as const), domain: labels, padding: kind === 'stacked_bar' || kind === 'bar' ? 0.36 : 0.5 }
  const axisX = grouped ? P.axisFx({ tickSize: 0, tickPadding: 8, label: null, ticks: thin(labels, width) })
    // Mốc số nguyên (đếm, thứ tự): không hiện nhãn lẻ như 2,5.
    : model.axis === 'number' ? P.axisX({ tickSize: 0, tickPadding: 8, label: null, ticks: ticksX, tickFormat: (v: number) => (model.intX && !Number.isInteger(v) ? '' : fmtNum(v)) })
    // Ngày: nhãn đặt đúng các mốc có số liệu (bớt khi chật), nên không có tháng lặp hay mốc giữa hai điểm.
    : model.axis === 'date' ? P.axisX({ tickSize: 0, tickPadding: 8, label: null, ticks: thin(model.xs.map((d) => d.x as Date), width, monthly ? 64 : 44), tickFormat: (d: Date) => dateLabel(d, monthly) })
    : P.axisX({ tickSize: 0, tickPadding: 8, label: null, ticks: thin(labels, width) })
  const pts = model.points
  const marks: import('@observablehq/plot').Markish[] = [
    P.gridY({ ticks: ticksY, stroke: c.grid, strokeOpacity: 1 }),
    P.axisY({ ticks: ticksY, tickSize: 0, tickPadding: 8, label: null, tickFormat: (v: number) => fmtNum(v) }),
    axisX,
  ]
  if (kind === 'line' || kind === 'area') {
    if (kind === 'area') marks.push(P.areaY(pts, { x: 'x', y1: 0, y2: 'v', z: 's', fill: 's', fillOpacity: 0.22 }))
    marks.push(P.lineY(pts, { x: 'x', y: 'v', z: 's', stroke: 's', strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' }))
  } else if (kind === 'stacked_bar') {
    marks.push(P.barY(pts, { x: 'x', y: 'v', fill: 's', insetTop: 0.75, insetBottom: 0.75, rx: 2 }))
  } else if (kind === 'bar') {
    marks.push(grouped ? P.barY(pts, { fx: 'x', x: 's', y: 'v', fill: 's', rx: 3 }) : P.barY(pts, { x: 'x', y: 'v', fill: 's', rx: 3 }))
    if (!grouped && labels.length <= (width - M.left) / 44) marks.push(P.text(pts, { x: 'x', y: 'v', text: (d: { v: number | null }) => (d.v === null ? '' : fmtNum(d.v)), dy: -8, fill: c.muted, fontSize: 12 }))
  } else {
    marks.push(P.dot(pts, { x: 'x', y: 'v', fill: 's', r: 4.5 }))
  }
  marks.push(P.ruleY([0], { stroke: c.axis }))
  const el = P.plot({
    width, height, marginTop: M.top, marginRight: M.right, marginBottom: M.bottom, marginLeft: M.left,
    style: { fontSize: '12px', fontFamily: 'Inter, system-ui, sans-serif', color: c.faint, background: 'transparent', overflow: 'visible' },
    x, y: { nice: ticksY, label: null }, color, ...(grouped ? { fx: { domain: labels, padding: 0.2, label: null } } : {}),
    marks,
  }) as unknown as SVGSVGElement & { scale(n: string): { apply(v: unknown): number; bandwidth?: number } | undefined }

  const sx = el.scale('x'), sy = el.scale('y'), sfx = el.scale('fx')
  const yAt = (v: number | null) => (v === null || !sy ? undefined : sy.apply(v))
  const colorOf = (s: string) => colorAt(c, model.series.indexOf(s))
  const targets: Target[] = []
  if (kind === 'dot') {
    for (const p of pts) {
      if (p.v === null || !sx) continue
      const px = sx.apply(p.x) + (sx.bandwidth ?? 0) / 2
      const py = yAt(p.v)!
      targets.push({ px, py, title: p.label, rows: [{ s: p.s, v: p.v, c: colorOf(p.s) }], marks: [], hair: false })
    }
  } else {
    for (const xv of model.xs) {
      const px = grouped ? (sfx ? sfx.apply(xv.label) + (sfx.bandwidth ?? 0) / 2 : Number.NaN) : sx ? sx.apply(xv.x) + (sx.bandwidth ?? 0) / 2 : Number.NaN
      if (!Number.isFinite(px)) continue
      const rows = valuesAt(model, xv.label).map((r) => ({ ...r, c: colorOf(r.s) }))
      const line = kind === 'line' || kind === 'area'
      targets.push({ px, title: xv.label, rows, hair: line, marks: line ? rows.flatMap((r, k) => { const y = yAt(r.v); return y === undefined ? [] : [{ y, c: r.c, k }] }) : [] })
    }
  }
  el.setAttribute('data-chart', '')
  return { el, targets }
}

/** Tải tệp về máy từ Blob. */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** SVG → ảnh → canvas → PNG, kèm tiêu đề và chú giải vẽ bằng chữ trên canvas. Nhân 2 cho màn nét. */
export async function pngOf(svg: SVGSVGElement, o: { title: string; legend: Array<{ s: string; c: string }>; colors: Colors }): Promise<Blob> {
  const width = Number(svg.getAttribute('width')) || svg.clientWidth || 600
  const height = Number(svg.getAttribute('height')) || svg.clientHeight || 240
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('Không dựng được ảnh biểu đồ')); img.src = url })
    const pad = 20, scale = 2
    const head = pad + 22 + (o.legend.length > 1 ? 22 : 0) + 8
    const canvas = document.createElement('canvas')
    canvas.width = (width + pad * 2) * scale
    canvas.height = (head + height + pad) * scale
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Trình duyệt không vẽ được canvas')
    ctx.scale(scale, scale)
    ctx.fillStyle = o.colors.surface
    ctx.fillRect(0, 0, width + pad * 2, head + height + pad)
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = o.colors.text
    ctx.font = '600 15px Inter, system-ui, sans-serif'
    let title = o.title
    while (title.length > 1 && ctx.measureText(title).width > width) title = `${title.slice(0, -2)}…`
    ctx.fillText(title, pad, pad + 15)
    if (o.legend.length > 1) {
      ctx.font = '12px Inter, system-ui, sans-serif'
      let lx = pad
      for (const g of o.legend) {
        const w = ctx.measureText(g.s).width
        if (lx + w + 16 > pad + width) break
        ctx.fillStyle = g.c
        ctx.fillRect(lx, pad + 32, 10, 10)
        ctx.fillStyle = o.colors.muted
        ctx.fillText(g.s, lx + 16, pad + 41)
        lx += w + 30
      }
    }
    ctx.drawImage(img, pad, head, width, height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Không tạo được PNG'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Biểu đồ tròn tự vẽ (không qua Plot): lát theo nhãn x, chú giải và phần trăm bên phải. Chữ là nút chữ của React. */
function Pie({ card, width, height, c, onHover }: { card: PlotCardData; width: number; height: number; c: Colors; onHover: (t: Target | null) => void }) {
  const slices = slicesOf(card)
  const narrow = width < 400
  const r = Math.max(40, Math.min(height / 2 - 8, width * (narrow ? 0.2 : 0.25)))
  const cx = r + 8, cy = height / 2
  const lx = cx + r + (narrow ? 18 : 28)
  const maxChars = Math.max(6, Math.floor((width - lx - 50) / 7.5))
  let a0 = -Math.PI / 2
  const pct = (s: number) => `${Math.round(s * 100)}%`
  return (
    <svg data-chart="" aria-hidden="true" width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ fontFamily: 'Inter, system-ui, sans-serif', overflow: 'visible' }} onPointerLeave={() => onHover(null)}>
      {slices.map((s, i) => {
        const a1 = a0 + s.share * Math.PI * 2
        const p = (a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`
        const d = s.share >= 0.9999 ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z` : `M${cx} ${cy}L${p(a0)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${p(a1)}Z`
        const mid = (a0 + a1) / 2
        a0 = a1
        const tip: Target = { px: cx + (r / 2) * Math.cos(mid), py: cy + (r / 2) * Math.sin(mid), title: s.label, rows: [{ s: pct(s.share), v: s.v, c: colorAt(c, i) }], marks: [], hair: false }
        return <path key={s.label} d={d} fill={colorAt(c, i)} stroke={c.surface} strokeWidth={2} onPointerEnter={() => onHover(tip)} />
      })}
      {slices.map((s, i) => {
        const top = cy - (slices.length * 26) / 2 + i * 26
        const label = s.label.length > maxChars ? `${s.label.slice(0, maxChars - 1)}…` : s.label
        return (
          <g key={s.label}>
            <rect x={lx} y={top + 3} width={10} height={10} rx={3} fill={colorAt(c, i)} />
            <text x={lx + 18} y={top + 12.5} fontSize={13} fill={c.text}>{label}<tspan dx={8} fontWeight={500}>{pct(s.share)}</tspan></text>
          </g>
        )
      })}
    </svg>
  )
}

/** Thẻ biểu đồ trong chat (render_plot): tiêu đề, chú giải, biểu đồ, ghi chú; Xem bảng · Tải PNG · Tải CSV. */
export function PlotCard({ card }: { card: PlotCardData }) {
  const [lib, setLib] = useState<PlotLib | null>(null)
  const [failed, setFailed] = useState(false)
  const [table, setTable] = useState(false)
  const [hover, setHover] = useState<Target | null>(null)
  const [busy, setBusy] = useState(false)
  const [pngError, setPngError] = useState('')
  const cardRef = useRef<HTMLElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const targets = useRef<Target[]>([])
  const theme = useThemeStamp()
  const width = useWidth(box)
  const height = width && width < 400 ? 200 : 240
  const pie = card.plotKind === 'pie'
  const emptyPie = pie && slicesOf(card).length === 0
  const model = useMemo(() => modelOf(card), [card])
  // biome-ignore lint/correctness/useExhaustiveDependencies: đọc lại màu khi đổi sáng/tối
  const colors = useMemo(() => colorsOf(cardRef.current), [theme, width])

  useEffect(() => {
    if (pie) return
    let alive = true
    loadPlot().then((m) => { if (alive) setLib(m) }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [pie])

  useEffect(() => {
    const el = host.current
    if (pie || !lib || !width || !el) return
    try {
      const built = buildPlot(lib, card, model, width, height, colors)
      el.replaceChildren(built.el)
      targets.current = built.targets
    } catch (e) {
      console.error('[plot] không vẽ được:', (e as Error).message)
      setFailed(true)
    }
    setHover(null)
    return () => { el.replaceChildren(); targets.current = [] }
  }, [lib, width, height, colors, card, model, pie])

  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pie || !targets.current.length) return
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left, py = e.clientY - rect.top
    let best: Target | null = null, bestD = Number.POSITIVE_INFINITY
    for (const t of targets.current) {
      const d = card.plotKind === 'dot' ? Math.hypot(t.px - px, (t.py ?? 0) - py) : Math.abs(t.px - px)
      if (d < bestD) { best = t; bestD = d }
    }
    setHover(card.plotKind === 'dot' && bestD > 24 ? null : best)
  }

  const legend = pie ? [] : model.series.map((s, i) => ({ s, c: colorAt(colors, i) }))
  const tbl = table ? tableOf(card) : null
  const savePng = async () => {
    const svg = box.current?.querySelector<SVGSVGElement>('svg[data-chart]')
    if (!svg) return
    setBusy(true); setPngError('')
    try {
      saveBlob(await pngOf(svg, { title: card.title, legend, colors }), fileNameOf(card.title, 'png'))
    } catch (e) {
      setPngError((e as Error).message || 'Không tạo được PNG')
    } finally {
      setBusy(false)
    }
  }
  const saveCsv = () => saveBlob(new Blob([csvOf(card)], { type: 'text/csv;charset=utf-8' }), fileNameOf(card.title, 'csv'))
  const tipFlip = hover ? hover.px + 12 + 200 > width : false

  return (
    <article ref={cardRef} className="plot-card" aria-label={`Biểu đồ: ${card.title}`}>
      <header className="plot-head">
        <h2>{card.title}</h2>
        {legend.length > 1 && <ul className="plot-legend">{legend.map((g) => <li key={g.s}><i style={{ background: g.c }} />{g.s}</li>)}</ul>}
      </header>
      <div ref={box} className="plot-box" style={{ height }} role="img" aria-label={card.title} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {pie
          ? emptyPie ? <p className="plot-wait">Không có giá trị dương để vẽ biểu đồ tròn. Bấm Xem bảng để xem số liệu.</p> : width > 0 && <Pie card={card} width={width} height={height} c={colors} onHover={setHover} />
          : <div ref={host} className="plot-host" />}
        {!pie && !lib && !failed && <p className="plot-wait">Đang vẽ biểu đồ…</p>}
        {failed && <p className="plot-wait">Không vẽ được biểu đồ. Bấm Xem bảng để xem số liệu.</p>}
        {hover && (
          <>
            {hover.hair && <span className="plot-hair" style={{ left: hover.px, top: M.top, height: height - M.top - M.bottom }} />}
            {hover.marks.map((m) => <span key={m.k} className="plot-mark" style={{ left: hover.px, top: m.y, background: m.c }} />)}
            <div className="plot-tip" style={tipFlip ? { right: width - hover.px + 12, top: hover.py !== undefined ? Math.max(0, hover.py - 20) : M.top - 8 } : { left: hover.px + 12, top: hover.py !== undefined ? Math.max(0, hover.py - 20) : M.top - 8 }}>
              <b>{hover.title}</b>
              {hover.rows.map((r) => <span key={r.s}><i style={{ background: r.c }} /><span className="plot-tip-n">{pie ? fmtCell(r.v) : r.s}</span><span className="plot-tip-v">{pie ? r.s : fmtCell(r.v)}</span></span>)}
            </div>
          </>
        )}
      </div>
      {tbl && (
        <div className="plot-table">
          <table>
            {/* biome-ignore lint/suspicious/noArrayIndexKey: bảng tĩnh theo thẻ, tên cột và dòng có thể trùng */}
            <thead><tr>{tbl.head.map((h, i) => <th key={i} className={i ? 'num' : undefined}>{h}</th>)}</tr></thead>
            <tbody>{tbl.rows.map((r, ri) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: bảng tĩnh theo thẻ, dòng có thể trùng
              <tr key={ri}>{r.map((v, i) => <td key={i} className={typeof v === 'number' ? 'num' : undefined}>{fmtCell(v)}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <footer className="plot-foot">
        <span className="plot-note">{noteOf(card)}</span>
        <span className="plot-acts">
          <button type="button" aria-expanded={table} onClick={() => setTable(!table)}><Icon name="table" />{table ? 'Ẩn bảng' : 'Xem bảng'}</button>
          <button type="button" disabled={busy || failed || emptyPie || (!pie && !lib)} onClick={() => void savePng()}><Icon name="download" />Tải PNG</button>
          <button type="button" onClick={saveCsv}><Icon name="download" />Tải CSV</button>
        </span>
      </footer>
      {pngError && <p className="plot-err" role="alert">{pngError}</p>}
    </article>
  )
}
