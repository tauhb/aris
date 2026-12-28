import { useState } from 'react'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { toolLabel } from '@aris/contracts'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { fmtDayLine, fmtHm } from '../lib/time.ts'

type Verdict = 'allow' | 'deny' | 'ask'
type Item = Awaited<ReturnType<Rpc['approvals']['log']['list']>>['items'][number]

const VERDICT: Record<Verdict, [cls: string, label: string]> = { allow: ['ok', 'Cho phép'], deny: ['no', 'Từ chối'], ask: ['ask', 'Đã hỏi'] }
const SOURCE: Record<string, string> = {
  rule: 'Theo luật', mode: 'Theo chế độ', auto: 'Approval model', taint: 'Sau khi đọc web', timeout: 'Hết giờ chờ', cancelled: 'Đã huỷ', shell_guard: 'Lưới chặn', permit: 'Đã duyệt trước cho routine',
}

/** Dòng chính và dòng phụ của cột "Vì sao". */
function why(r: Item): [main: string, sub: string | null] {
  const verb = r.verdict === 'deny' ? 'từ chối' : 'duyệt'
  const main = r.source === 'user' ? `${r.decidedByName ?? 'Thành viên'} ${verb}${r.decidedForName ? ` thay ${r.decidedForName}` : ''}${r.hasNote ? ' · có ghi chú' : ''}` : SOURCE[r.source] ?? r.source
  return [main, r.verdict === 'ask' ? ['Đang chờ duyệt', r.reason].filter(Boolean).join(' · ') : r.reason]
}

function Row({ r }: { r: Item }) {
  const [open, setOpen] = useState(false)
  const [cls, label] = VERDICT[r.verdict]
  const [main, sub] = why(r)
  return (
    <tr className="apm-row">
      <td className="apm-log-t">{fmtHm(r.at)}</td>
      <td className="apm-log-bot"><Mascot id={r.botMascot} size={18} /><span>{r.botName}</span></td>
      <td className="apm-log-op">
        <b>{toolLabel(r.tool)}</b>
        <button type="button" className={`apm-log-sum mono${open ? ' open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><code>{r.summary}</code></button>
      </td>
      <td className={`apm-log-v ${cls}`}><i />{label}</td>
      <td className="apm-log-why"><span>{main}</span>{sub && <small title={sub}>{sub}</small>}</td>
    </tr>
  )
}

/** Nhật ký quyết định duyệt của space (Cài đặt › Duyệt), mới nhất trước, chia nhóm theo ngày. */
export function DecisionLog({ spaceId }: { spaceId: string }) {
  const rpc = useRpc()
  const [botId, setBotId] = useState('')
  const [verdict, setVerdict] = useState<Verdict | ''>('')
  const q = useInfiniteQuery({
    queryKey: ['approvals', 'log', spaceId, botId, verdict],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.approvals.log.list({ spaceId, ...(botId ? { botId } : {}), ...(verdict ? { verdict } : {}), ...(pageParam ? { cursor: pageParam } : {}) }),
    getNextPageParam: (p) => p.next ?? undefined,
    placeholderData: keepPreviousData,
  })
  const pages = q.data?.pages ?? []
  const items = pages.flatMap((p) => p.items)
  const bots = pages[0]?.bots ?? []
  const groups: Array<{ day: string; rows: Item[] }> = []
  for (const r of items) {
    const day = fmtDayLine(new Date(r.at))
    const g = groups.at(-1)
    if (g?.day === day) g.rows.push(r)
    else groups.push({ day, rows: [r] })
  }
  return (
    <section className="apm-sec apm-log" aria-labelledby="aps-log">
      <div className="apm-log-h">
        <h3 id="aps-log">Nhật ký</h3>
        <select aria-label="Lọc theo bot" value={botId} onChange={(e) => setBotId(e.target.value)}>
          <option value="">Mọi bot</option>
          {bots.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <select aria-label="Lọc theo kết quả" value={verdict} onChange={(e) => setVerdict(e.target.value as Verdict | '')}>
          <option value="">Mọi kết quả</option><option value="allow">Cho phép</option><option value="deny">Từ chối</option><option value="ask">Đã hỏi</option>
        </select>
      </div>
      <div className="apm-list">
        <table aria-label="Nhật ký duyệt">
          <thead><tr className="apm-row head"><th>Giờ</th><th>Bot</th><th>Thao tác</th><th>Kết quả</th><th>Vì sao</th></tr></thead>
          {groups.map((g) => (
            <tbody key={g.day}>
              <tr className="apm-log-day"><th colSpan={5} scope="rowgroup">{g.day}</th></tr>
              {g.rows.map((r) => <Row key={r.id} r={r} />)}
            </tbody>
          ))}
        </table>
        {q.isPending && <p className="apm-empty">Đang tải…</p>}
        {q.isSuccess && items.length === 0 && <p className="apm-empty">Chưa có quyết định nào.</p>}
        {q.isError && <p className="form-error apm-err" role="alert">{(q.error as Error).message}</p>}
      </div>
      {q.hasNextPage && <div className="apm-log-more"><button type="button" className="cmp-btn sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Xem thêm</button></div>}
    </section>
  )
}
