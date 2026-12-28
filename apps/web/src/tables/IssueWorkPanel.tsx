import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { IssueWorkView } from '@aris/contracts/issues'
import type { Row, TableDetail } from '@aris/contracts/tables'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { rpcErrInfo } from './GridDialogs.tsx'
import { StartWorkDialog } from './StartWorkDialog.tsx'
import { fmtAt } from './format.ts'
import { OPEN_STATES, stateLabel, WORK_REASONS } from './issueWork.ts'

/** GĐ 4: khu "Bot làm việc" của ngăn dòng Issues: giao việc, tình trạng, kết quả, các lần chạy trước. */
export function IssueWorkPanel({ table, row }: { table: TableDetail; row: Row }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const key = ['issue-work', table.id, row.id] as const
  const list = useQuery({
    queryKey: key, queryFn: () => rpc.tables.work.list({ tableId: table.id, rowIds: [row.id] }), retry: false,
    refetchInterval: (q) => (q.state.data?.some((w) => OPEN_STATES.has(w.state)) ? 4_000 : false),
  })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const [starting, setStarting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Việc đổi trạng thái thì dòng cũng đổi (Đang làm, Chờ xem): đọc lại dòng đang mở.
  const mark = list.data?.[0] ? `${list.data[0].id}:${list.data[0].state}` : ''
  const seen = useRef('')
  useEffect(() => {
    if (seen.current && seen.current !== mark) void qc.invalidateQueries({ queryKey: ['table-row', table.id, row.id] })
    seen.current = mark
  }, [mark, qc, table.id, row.id])
  if (!list.data) return null

  const [latest, ...older] = list.data
  const mine = !!latest && latest.requestedBy === me.data?.user.id
  const open = !!latest && OPEN_STATES.has(latest.state)
  const canStop = open && (mine || !!bots.data?.find((b) => b.id === latest!.botId)?.canManage)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['issue-work', table.id] }), qc.invalidateQueries({ queryKey: ['table-row', table.id, row.id] }), qc.invalidateQueries({ queryKey: ['table-rows', table.id] })])
  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn() } catch (e) { setError(rpcErrInfo(e).message || 'Chưa làm được. Thử lại sau.') } finally { setBusy(false); void refresh() }
  }

  return (
    <section className="tb-work" aria-label="Bot làm việc">
      <h3 className="tb-work-title">Bot làm việc</h3>
      {latest && (
        <>
          <p className="tb-work-line">
            <span className="tb-work-state" data-state={latest.state}>{stateLabel(latest, me.data?.user.id)}</span>
            <span>{`${latest.botName}, ${mine ? 'bạn' : latest.requestedByName} giao lúc ${fmtAt(new Date(latest.createdAt))}`}</span>
          </p>
          {latest.reason && <p className="tb-pop-note">{WORK_REASONS[latest.reason]}</p>}
          <WorkResult work={latest} mine={mine} />
        </>
      )}
      <div className="tb-work-acts">
        {latest && mine && latest.resultPrivate && !latest.published && latest.result && (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void act(() => rpc.tables.work.publish({ workId: latest.id }))}>Đăng kết quả vào issue</button>
        )}
        {latest?.threadId && <a className="btn-text" href={`/app/${latest.botId}?work=${encodeURIComponent(latest.threadId)}`} onClick={(e) => { e.preventDefault(); navigate(`/app/${latest.botId}?work=${encodeURIComponent(latest.threadId!)}`) }}>Mở cuộc chat</a>}
        {canStop && <button type="button" className="btn-text" disabled={busy} onClick={() => void act(() => rpc.tables.work.stop({ workId: latest!.id }))}>Dừng</button>}
        {latest && !open && mine && <button type="button" className="btn-text" disabled={busy} onClick={() => void act(() => rpc.tables.work.rerun({ workId: latest.id }))}>Chạy lại</button>}
        {!open && <button type="button" className="btn-text" onClick={() => setStarting(true)}>Nhờ bot làm</button>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {older.length > 0 && (
        <ul className="tb-work-history" aria-label="Lần chạy trước">
          {older.map((w) => <li key={w.id}>{`${fmtAt(new Date(w.createdAt))}, ${w.botName}: ${stateLabel(w, me.data?.user.id)}`}</li>)}
        </ul>
      )}
      {starting && <StartWorkDialog table={table} row={row} onClose={() => setStarting(false)} onStarted={() => { setStarting(false); void refresh() }} />}
    </section>
  )
}

function WorkResult({ work, mine }: { work: IssueWorkView; mine: boolean }) {
  if (work.result) {
    return (
      <>
        {work.resultPrivate && !work.published && mine && <p className="tb-pop-note">Chỉ bạn đọc được kết quả này.</p>}
        <p className="tb-work-result">{work.result}</p>
      </>
    )
  }
  return work.state === 'done' && work.resultPrivate && !mine ? <p className="tb-pop-note">{`Xong, kết quả ở chỗ ${work.requestedByName}`}</p> : null
}
