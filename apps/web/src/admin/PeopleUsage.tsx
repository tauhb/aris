import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { formatMoney, safeMoney } from '../lib/money.ts'
import { useRpc } from '../lib/rpc.ts'
import { num } from './util.ts'

const two = (n: number) => String(n).padStart(2, '0')
/** 12 tháng gần nhất, tháng này đầu tiên: [YYYY-MM, "Tháng M/YYYY"]. */
export function lastMonths(now = new Date(), n = 12): Array<[string, string]> {
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    return [`${d.getFullYear()}-${two(d.getMonth() + 1)}`, `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`] as [string, string]
  })
}
/** Token: từ một triệu trở lên viết "18,6 triệu", còn lại có dấu chấm ngăn nghìn. */
export const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString('vi-VN', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} triệu` : num(n))

/** B5f Usage theo người: lượt, token và chi phí theo đơn vị tiền của công ty. */
export function PeopleUsage() {
  const rpc = useRpc()
  const months = lastMonths()
  const [month, setMonth] = useState(months[0]![0])
  const usage = useQuery({ queryKey: ['admin', 'usage', month], queryFn: () => rpc.admin.usage({ month }) })
  const d = usage.data
  const money = safeMoney(d?.money ?? { currency: 'USD', vndPerUsd: null })
  const sorted = [...(d?.rows ?? [])].sort((a, b) => b.tokens - a.tokens)
  const botIds = new Set(sorted.flatMap((r) => r.bots.map((b) => b.id)))
  const sum = (k: 'readChars' | 'createChars' | 'sttSeconds') => sorted.reduce((n, r) => n + (r[k] ?? 0), 0)
  const voice = sorted.some((r) => r.readChars || r.createChars || r.sttSeconds)
  const chars = (n: number) => (n ? `${num(n)} ký tự` : '–')
  const secs = (n: number) => (n ? `${num(n)} giây` : '–')
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Usage theo người</h1><p className="adm-sub">Lượt, token và chi phí tính cho người bắt đầu lượt</p></div>
        <label className="adm-filter"><span className="adm-sr">Tháng</span>
          <select value={month} aria-label="Tháng" onChange={(e) => setMonth(e.target.value)}>{months.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
        </label>
      </div>
      {usage.isError && <p className="form-error" role="alert">{(usage.error as Error).message}</p>}
      <div className="adm-strip adm-strip4">
        <div className="adm-stat lead"><span className="adm-stat-l">Token</span><b>{d ? tokens(d.totals.tokens) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Lượt</span><b>{d ? num(d.totals.turns) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Chi phí</span><b>{d ? formatMoney(d.totals.costUsd, money) : '–'}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Người dùng</span><b>{d ? num(d.totals.people) : '–'}</b></div>
      </div>
      <section className="adm-card">
        {/* Cột giọng (GĐ 6B): chỉ hiện khi tháng này có dùng; đơn vị ký tự/giây, không quy ra token. */}
        {usage.isPending ? <p className="adm-empty">Đang tải…</p> : sorted.length === 0 ? <p className="adm-empty">Tháng này chưa có lượt nào.</p> : (
          <table className="adm-table adm-usage">
            <thead><tr><th>Người</th><th>Bot đã dùng</th><th className="r">Lượt</th><th className="r">Token</th><th className="r">Chi phí</th>{voice && <><th className="r">Đọc to</th><th className="r">Tạo giọng nói</th><th className="r">Nhận giọng</th></>}</tr></thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.userId}>
                  <td><span className="adm-person"><Avatar id={r.userId} name={r.name} /><b>{r.name}</b>{r.departments.length > 0 && <span className="adm-faint">{r.departments.join(', ')}</span>}</span></td>
                  <td><span className="adm-botsline">{r.bots.map((b) => <span key={b.id} className="adm-bot"><Mascot id={b.mascot} size={18} />{b.name}</span>)}</span></td>
                  <td className="r">{num(r.turns)}</td>
                  <td className="r">{tokens(r.tokens)}</td>
                  <td className="r">{formatMoney(r.costUsd, money)}</td>
                  {voice && <><td className="r">{chars(r.readChars)}</td><td className="r">{chars(r.createChars)}</td><td className="r">{secs(r.sttSeconds)}</td></>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td><b>{`Cả công ty · ${d?.totals.people ?? sorted.length} người`}</b></td><td className="adm-faint">{`${botIds.size} bot`}</td><td className="r"><b>{num(d?.totals.turns ?? 0)}</b></td><td className="r"><b>{tokens(d?.totals.tokens ?? 0)}</b></td><td className="r"><b>{formatMoney(d?.totals.costUsd ?? 0, money)}</b></td>{voice && <><td className="r"><b>{chars(sum('readChars'))}</b></td><td className="r"><b>{chars(sum('createChars'))}</b></td><td className="r"><b>{secs(sum('sttSeconds'))}</b></td></>}</tr>
            </tfoot>
          </table>
        )}
      </section>
      <p className="adm-note">Lượt tính cho người nhắn bot; lượt lịch việc và lượt không có người tính cho chủ bot. Số trước 09/11/2026 tính cho chủ bot.</p>
    </>
  )
}
