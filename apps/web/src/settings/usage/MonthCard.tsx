import { useQuery } from '@tanstack/react-query'
import { dateVi, formatMoney, levelOf, safeMoney } from '../../lib/money.ts'
import { useRpc } from '../../lib/rpc.ts'

const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(`${iso}T00:00:00`).getTime() - Date.now()) / 86_400_000))

export function MonthCard() {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['usage-month'], queryFn: () => rpc.usage.month({}) })
  const d = q.data
  if (!d) return null
  const money = safeMoney(d.money)
  const label = (l: typeof d.limits[number]) => (l.scope === 'user' ? 'Trần của anh' : l.name)
  const sub = (l: typeof d.limits[number]) => (l.scope === 'user' ? (l.kind === 'default' ? ' · mức chung' : ' · riêng') : l.scope === 'bot' ? ' · của anh' : '')
  const note = (l: typeof d.limits[number]) => (l.share >= 1 ? (l.scope === 'department' ? '100% · bot của phòng đang dừng' : '100% · đang dừng') : `${Math.round(l.share * 100)}%${l.share >= 0.8 ? ' · đã báo 80%' : ''}`)
  return (
    <section className="ug-card ug-month" aria-label="Tháng này">
      <div className="ug-month-lead">
        <span className="ug-lab">Chi phí của anh · tháng {Number(d.month.slice(5))}</span>
        <span className="ug-month-num">{formatMoney(d.spentUsd, money)}</span>
        <span className="ug-lab">Mở lại ngày {dateVi(d.resetsAt)} · còn {daysLeft(d.resetsAt)} ngày</span>
      </div>
      {d.limits.length > 0 && (
        <div className="ug-month-bars">
          {d.limits.map((l) => (
            <div key={`${l.scope}:${l.scopeId}`} className="ug-month-bar">
              <span className="ug-month-row"><span>{label(l)}<span className="ug-lab">{sub(l)}</span></span><span className="num">{formatMoney(l.spentUsd, money)} / {formatMoney(l.limitUsd, money)}</span></span>
              <div className="ug-prog" role="progressbar" aria-label={label(l)} aria-valuenow={Math.round(l.share * 100)} aria-valuemin={0} aria-valuemax={100} data-level={levelOf(l.share)}><div style={{ width: `${Math.min(100, l.share * 100)}%` }} /></div>
              <span className={`ug-lab lvl-${levelOf(l.share)}`}>{note(l)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
