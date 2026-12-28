import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { ProviderLogo } from '../components/ProviderLogo.tsx'
import { formatMoney, safeMoney, type MoneyPolicy } from '../lib/money.ts'
import { providerOfCred } from '../lib/providers.ts'
import { adminPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { MonthCard } from './usage/MonthCard.tsx'
import { UsageChart } from './usage/UsageChart.tsx'
import { applyFilters, finding, groupBy, isVoiceRow, kbLabel, keyOf, KINDS, voiceTotals, MEASURED_SINCE, modelParts, periodLabel, rangeLabel, series, todayIn, totals, windowOf, type Dim, type Filters, type Grain, type Metric, type Report, type Row, type Totals } from './usage/rollup.ts'

const fmt = (n: number) => n.toLocaleString('vi-VN')
const GRAINS: Array<[Grain, string]> = [['day', 'Ngày'], ['week', 'Tuần'], ['month', 'Tháng']]
const DIMS: Array<[Dim, string]> = [['bot', 'Bot'], ['model', 'Model'], ['kind', 'Loại lời gọi']]
const DIM_HEAD: Record<Dim, string> = { bot: 'Bot', model: 'Model', kind: 'Loại' }

function Who({ dim, id, report, pressed, label }: { dim: Dim; id: string; report: Report; pressed: boolean; label: string }) {
  if (dim === 'bot') {
    const kb = kbLabel(report, id)
    if (kb) return <button type="button" className="ug-who" aria-pressed={pressed} aria-label={label}><Icon name="book" /><b>{kb.name}</b><span>{kb.sub}</span></button>
    const b = report.bots.find((x) => x.id === id)
    return <button type="button" className="ug-who" aria-pressed={pressed} aria-label={label}><Mascot id={b?.mascot ?? ''} size={24} /><b>{b?.name ?? 'Bot đã xoá'}</b><span>{b ? `${b.spaceName}${b.archived ? ' · đã lưu trữ' : ''}` : ''}</span></button>
  }
  if (dim === 'model') {
    const { credId, id: model } = modelParts(id)
    const c = report.credentials.find((x) => x.id === credId)
    return <button type="button" className="ug-who" aria-pressed={pressed} aria-label={label}><ProviderLogo provider={c ? providerOfCred(c) : null} /><b>{model}</b><span>{c ? `${c.label}${c.scope === 'personal' ? ' · riêng' : ''}` : 'Nhà cung cấp đã gỡ'}</span></button>
  }
  return <button type="button" className="ug-who plain" aria-pressed={pressed} aria-label={label}><b>{KINDS[id]?.label ?? id}</b><span>{KINDS[id]?.hint ?? ''}</span></button>
}

/** Dòng chạy bằng khoá gói (ChatGPT, SuperGrok, Copilot): tiền nằm trong gói, không tính vào chi phí. */
const onPlan = (report: Report, r: Row) => {
  const c = report.credentials.find((x) => x.id === modelParts(r.model).credId)
  return !!c && c.authKind !== 'api_key'
}

/** Cùng nội dung với CostCell nhưng là chữ thường, cho dòng chi tiết trên điện thoại. */
function costText(t: Totals, rows: Row[], report: Report, money: MoneyPolicy) {
  if (rows.length > 0 && t.cost === 0 && rows.every((r) => onPlan(report, r))) return 'trong gói'
  if (t.unpriced > 0 && t.cost === 0) return 'chưa có giá'
  return `${formatMoney(t.cost, money, { approx: t.estimated > 0 })}${t.estimated > 0 ? ' · có ước tính' : ''}`
}

function CostCell({ t, rows, report, money, admin }: { t: Totals; rows: Row[]; report: Report; money: MoneyPolicy; admin: boolean }) {
  if (rows.length > 0 && t.cost === 0 && rows.every((r) => onPlan(report, r))) return <span className="ug-pill positive">trong gói</span>
  if (t.unpriced > 0 && t.cost === 0) return <><span className="ug-pill warning">chưa có giá</span>{admin && <a className="ug-add" href={adminPath('pricing')} onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(adminPath('pricing')) }}>Thêm giá</a>}</>
  return <>{formatMoney(t.cost, money, { approx: t.estimated > 0 })}{t.estimated > 0 && <small className="ug-pill neutral">có ước tính</small>}</>
}

const CacheCell = ({ t }: { t: Totals }) => <>{fmt(t.cacheRead)}{t.cacheWrite > 0 && <small>ghi {fmt(t.cacheWrite)}</small>}</>
const PhoneLine = ({ t, cost }: { t: Totals; cost: string }) => <td className="ug-mline"><span>Chi phí {cost}</span><span>Vào {fmt(t.input)}</span><span>Ra {fmt(t.output)}</span><span>Cache {fmt(t.cacheRead)}</span>{t.cacheWrite > 0 && <span>Ghi {fmt(t.cacheWrite)}</span>}<span>{fmt(t.calls)} lời gọi</span></td>

export function Usage() {
  const rpc = useRpc()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const [grain, setGrain] = useState<Grain>('day')
  const [back, setBack] = useState(0)
  const [metric, setMetric] = useState<Metric>('cost')
  const [dim, setDim] = useState<Dim>('bot')
  const [f, setF] = useState<Filters>({})
  const today = todayIn(me.data?.timezone ?? 'Asia/Ho_Chi_Minh')
  const win = windowOf(grain, today, back)
  const report = useQuery({ queryKey: ['usage', grain, win.from, win.to], enabled: !!me.data, placeholderData: keepPreviousData, queryFn: () => rpc.usage.report({ grain, from: win.from, to: win.to }) })

  const pickGrain = (g: Grain) => { setGrain(g); setBack(0); setF((x) => ({ ...x, period: undefined })) }
  const step = (d: number) => { setBack((b) => Math.max(0, b + d)); setF((x) => ({ ...x, period: undefined })) }
  const toggle = (k: keyof Filters, v: string) => setF((x) => ({ ...x, [k]: x[k] === v ? undefined : v }))

  const head = (
      <div className="ug-bar">
        <div className="ug-tabs" role="tablist" aria-label="Xem theo">{GRAINS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={grain === k} onClick={() => pickGrain(k)}>{l}</button>)}</div>
        {chips()}
        <div className="ug-range">
          <button type="button" className="icon-btn" aria-label="Khoảng trước" onClick={() => step(1)}><Icon name="back" /></button>
          <span>{rangeLabel(grain, win.periods, today)}</span>
          <button type="button" className="icon-btn" aria-label="Khoảng sau" disabled={back === 0} onClick={() => step(-1)}><Icon name="chevron" /></button>
        </div>
      </div>
  )
  function chips() {
    if (!report.data) return null
    const data = report.data
    const chips: Array<[keyof Filters, string]> = []
    if (f.bot) chips.push(['bot', labelOf(data, 'bot', f.bot)])
    if (f.model) chips.push(['model', labelOf(data, 'model', f.model)])
    if (f.kind) chips.push(['kind', labelOf(data, 'kind', f.kind)])
    if (f.period) chips.push(['period', periodLabel(grain, f.period)])
    if (!chips.length) return null
    return <div className="ug-filters">{chips.map(([k, l]) => <button key={k} type="button" className="ug-filter" aria-label={`Bỏ lọc ${l}`} onClick={() => setF((x) => ({ ...x, [k]: undefined }))}>{l}<Icon name="x" /></button>)}</div>
  }

  if (report.isError) {
    return (
      <section className="ug-view">
        <div className="st-head"><div><h2>Usage</h2></div></div>
        {head}
        <div className="ug-card ug-error"><Icon name="warn" /><span>Không tải được số usage.</span><button type="button" className="text-act" onClick={() => void report.refetch()}>Thử lại</button></div>
      </section>
    )
  }
  const data = report.data
  if (!data) {
    return (
      <section className="ug-view" aria-busy="true">
        <div className="st-head"><div><h2>Usage</h2><p className="sum"><span className="ug-skel" style={{ width: 360, height: 14 }} /></p></div></div>
        {head}
        <div className="ug-card">
          <div className="ug-kpis">{[['Chi phí', 110], ['Token, chưa gồm cache', 110], ['Đầu vào', 84], ['Đầu ra', 72], ['Đọc từ cache', 96]].map(([l, w], i) => <div key={l} className={`ug-kpi${i ? '' : ' lead'}`}><span className="ug-lab">{l}</span><span className="ug-skel" style={{ width: w as number, height: i ? 20 : 26, marginTop: 4 }} /></div>)}</div>
          <div className="ug-chart ug-chart-skel" />
        </div>
      </section>
    )
  }

  const voice = voiceTotals(applyFilters(data.rows.filter(isVoiceRow), { ...f, kind: undefined, model: undefined }))
  const rows = data.rows.filter((r) => !isVoiceRow(r))
  const scoped = applyFilters(rows, f)
  const t = totals(scoped)
  const said = finding(scoped, f, (d, k) => labelOf(data, d, k))
  const who = data.scope === 'org' ? 'Cả công ty.' : 'Các space của bạn.'
  const points = series(applyFilters(rows, f, 'period'), win.periods)
  const shown = applyFilters(rows, f, dim)
  const groups = groupBy(shown, dim)
  const all = totals(shown)
  const picked = f[dim]
  const money = safeMoney(data.money)
  const admin = me.data?.role === 'owner' || me.data?.role === 'admin'
  const cells: Array<[Metric, string, number, string | null, string]> = [
    ['cost', 'Chi phí', t.cost, null, formatMoney(t.cost, money, { approx: t.estimated > 0 })],
    ['token', 'Token, chưa gồm cache', t.token, null, fmt(t.token)],
    ['input', 'Đầu vào', t.input, 'var(--s-in)', fmt(t.input)],
    ['output', 'Đầu ra', t.output, 'var(--s-out)', fmt(t.output)],
    ['cache', 'Đọc từ cache', t.cacheRead, 'var(--s-cache)', fmt(t.cacheRead)],
  ]
  const empty = rows.length === 0 && back === 0
    ? 'Chưa có lời gọi model nào. Số sẽ hiện ở đây sau lượt chat đầu tiên của bot.'
    : 'Không có lời gọi nào trong khoảng này.'

  return (
    <section className="ug-view">
      <div className="st-head"><div><h2>Usage</h2><p className="sum">{`${who}${said ? ` ${said}` : ''} Tiền tính theo bảng giá lúc gọi, đơn vị ${money.currency === 'VND' ? `VND (tỉ giá ${money.vndPerUsd?.toLocaleString('vi-VN')} đ/USD)` : 'USD'}.`}</p></div></div>
      <MonthCard />
      {head}
      <div className="ug-card">
        <div className="ug-kpis" role="tablist" aria-label="Số trên biểu đồ">{cells.map(([k, l, v, c, text], i) => (
          <button key={k} type="button" className={`ug-kpi${i ? '' : ' lead'}`} role="tab" aria-selected={metric === k} onClick={() => setMetric(k)}>
            <span className="ug-lab">{c && <span className="ug-mark" style={{ background: c }} />}{l}</span>
            <span className={`ug-val num${v ? '' : ' zero'}`} data-testid={k === 'token' ? 'usage-token' : undefined}>{text}</span>
            {k === 'cost' && t.unpriced > 0 && <span className="ug-lab ug-warn">{`có ${t.unpriced} lời gọi chưa có giá`}</span>}
          </button>
        ))}</div>
        <UsageChart points={points} grain={grain} metric={metric} money={money} selected={f.period} onSelect={(p) => toggle('period', p)} />
      </div>
      <div className="ug-card ug-tcard">
        <div className="ug-tabs" role="tablist" aria-label="Chia theo">{DIMS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={dim === k} onClick={() => setDim(k)}>{l}</button>)}</div>
        {!groups.length ? <p className="ug-empty">{empty}</p> : (
          <table>
            <thead><tr><th>{DIM_HEAD[dim]}</th><th className="num cost">Chi phí</th><th className="num">Token</th><th className="num">Đầu vào</th><th className="num">Đầu ra</th><th className="num">Cache đọc</th><th className="num calls">Lời gọi</th></tr></thead>
            <tbody>{groups.map((g) => {
              const label = `${labelOf(data, dim, g.key)}: ${fmt(g.total.token)} token`
              return (
                <tr key={g.key} aria-selected={picked === g.key} className={picked && picked !== g.key ? 'dim' : ''} onClick={() => toggle(dim, g.key)}>
                  <td><Who dim={dim} id={g.key} report={data} pressed={picked === g.key} label={label} /></td>
                  <td className="num cost d"><CostCell t={g.total} rows={shown.filter((r) => keyOf(r, dim) === g.key)} report={data} money={money} admin={admin} /></td>
                  <td className="num token">{fmt(g.total.token)}<small>{shareLabel(g.total.token, all.token)}</small></td>
                  <td className="num d">{fmt(g.total.input)}</td><td className="num d">{fmt(g.total.output)}</td><td className="num d"><CacheCell t={g.total} /></td><td className="num calls d">{fmt(g.total.calls)}</td>
                  <PhoneLine t={g.total} cost={costText(g.total, shown.filter((r) => keyOf(r, dim) === g.key), data, money)} />
                </tr>
              )
            })}</tbody>
            {!picked && <tfoot><tr><td>Cộng</td><td className="num cost d">{formatMoney(all.cost, money, { approx: all.estimated > 0 })}</td><td className="num" data-testid="usage-foot-token">{fmt(all.token)}</td><td className="num d">{fmt(all.input)}</td><td className="num d">{fmt(all.output)}</td><td className="num d"><CacheCell t={all} /></td><td className="num calls d">{fmt(all.calls)}</td><PhoneLine t={all} cost={formatMoney(all.cost, money, { approx: all.estimated > 0 })} /></tr></tfoot>}
          </table>
        )}
        {dim === 'kind' && win.from < MEASURED_SINCE && groups.length > 0 && <p className="ug-note">Trước 04/11 sổ chỉ ghi lượt chính, nên các loại khác chưa có số của những ngày đó. Tiền của sổ cũ tính lại theo bảng giá hiện tại.</p>}
      </div>
      {voice.some((v) => v.calls > 0) && (
        <section className="ug-card ug-tcard ug-voice" aria-label="Giọng">
          <table>
            <thead><tr><th>Giọng</th><th className="num">Số lượng</th><th className="num calls">Lời gọi</th></tr></thead>
            <tbody>{voice.map((v) => (
              <tr key={v.kind} className={v.calls ? undefined : 'dim'}><td>{v.label}</td><td className="num">{fmt(v.units)} {v.unit}</td><td className="num calls">{fmt(v.calls)}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}
    </section>
  )
}

function shareLabel(part: number, whole: number) {
  if (!whole) return ''
  const pct = part / whole * 100
  return part > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`
}

function labelOf(r: Report, dim: Dim, key: string) {
  if (dim === 'bot') {
    const kb = kbLabel(r, key)
    if (kb) return kb.sub ? `${kb.name} · ${kb.sub}` : kb.name
    return r.bots.find((b) => b.id === key)?.name ?? 'Bot đã xoá'
  }
  if (dim === 'model') return modelParts(key).id
  return KINDS[key]?.label ?? key
}
