import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtRun, hhmm, runResult, SOURCE_LABEL, type RoutineItem } from './format.ts'
import { Overlay } from './Overlay.tsx'

const PAGE = 20

/** Lịch sử chạy phân trang bằng con trỏ; giữ các con trỏ đã qua để quay lại. */
export function RoutineRuns({ routine, onClose, onLeave }: { routine: Pick<RoutineItem, 'id' | 'name' | 'botId' | 'botMascot' | 'timezone'>; onClose(): void; onLeave?(): void }) {
  const rpc = useRpc()
  const [cursors, setCursors] = useState<Date[]>([])
  const before = cursors.at(-1)
  const q = useQuery({
    queryKey: ['routine-runs', routine.id, before?.getTime() ?? 0],
    queryFn: () => rpc.routines.runs({ id: routine.id, limit: PAGE, ...(before ? { before } : {}) }),
    placeholderData: keepPreviousData,
  })
  const items = q.data?.items ?? []
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / PAGE))
  const page = cursors.length + 1
  const tz = routine.timezone
  const jump = (e: React.MouseEvent, href: string) => {
    e.preventDefault()
    navigate(href)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    onClose(); onLeave?.()
  }
  return (
    <Overlay onClose={onClose}>
      <div className="rt-hist" role="dialog" aria-modal="true" aria-labelledby="rt-hist-h">
        <header className="rt-ehead">
          <Mascot id={routine.botMascot} size={22} />
          <h2 id="rt-hist-h">{`Lịch sử · ${routine.name}`}</h2>
          <button type="button" className="icon-btn rt-x" aria-label="Đóng lịch sử" onClick={onClose}><Icon name="x" /></button>
        </header>
        <div className="rt-hrow rt-hhead"><span>Hẹn</span><span>Chạy</span><span>Nguồn</span><span>Kết quả</span><span /></div>
        {q.error && <p className="form-error" role="alert">{(q.error as Error).message}</p>}
        {q.data && !q.error && items.length === 0 && <p className="rt-empty">Chưa có lượt chạy nào.</p>}
        {items.map((r) => {
          const res = runResult(r)
          return (
            <div className="rt-hrow num" key={r.id}>
              <span>{fmtRun(new Date(r.scheduledFor), tz)}</span>
              <span>{r.startedAt ? hhmm(new Date(r.startedAt), tz) : '—'}</span>
              <span>{SOURCE_LABEL[r.trigger]}</span>
              <span className="rt-st"><span className={`rt-dot ${res.dot}`} />{res.text}</span>
              {r.messageId
                ? <a href={`/app/${routine.botId}#msg-${r.messageId}`} onClick={(e) => jump(e, `/app/${routine.botId}#msg-${r.messageId}`)}>{r.status === 'done' || r.status === 'tool_error' ? 'Xem tin' : 'Chi tiết'}</a>
                : <span />}
            </div>
          )
        })}
        <div className="rt-pager">
          <span className="num">{`Trang ${page} / ${pages}`}</span>
          <span className="rt-pager-acts">
            <button type="button" className="cmp-btn sm" disabled={page <= 1} onClick={() => setCursors(cursors.slice(0, -1))}>Trước</button>
            <button type="button" className="cmp-btn sm" disabled={page >= pages || !items.length} onClick={() => setCursors([...cursors, new Date(items.at(-1)!.scheduledFor)])}>Sau</button>
          </span>
        </div>
      </div>
    </Overlay>
  )
}
