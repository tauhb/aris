// Tab Lịch sử chạy (spec 9.4): danh sách lần chạy có lọc, và chi tiết một lần chạy khi URL có runId.
import { useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { RunStatus } from '@aris/contracts/workflows'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { fmtDayTime } from '../lib/time.ts'
import { blockedWhy, fmtDuration, fmtRel, pollWhileOpen, RUN_OPEN, isBlocked, runErrMsg, runPill, runSourceLabel } from './format.ts'
import { RunDetail } from './RunDetail.tsx'

type WorkflowDetail = Awaited<ReturnType<Rpc['workflows']['get']>>

const STATUS_FILTERS: Array<{ key: string; label: string; aria: string; status?: RunStatus[] }> = [
  { key: 'all', label: 'Tất cả', aria: 'Tất cả trạng thái' },
  { key: 'wait', label: 'Đang chạy', aria: 'Đang chạy', status: ['queued', 'running', 'waiting'] },
  { key: 'failed', label: 'Lỗi', aria: 'Lỗi', status: ['failed'] },
  { key: 'ok', label: 'Xong', aria: 'Xong', status: ['succeeded'] },
  { key: 'cancelled', label: 'Đã huỷ', aria: 'Đã huỷ', status: ['cancelled'] },
]
const MODE_FILTERS: Array<{ key: string; label: string; aria: string; mode?: 'real' | 'test' }> = [
  { key: 'all', label: 'Tất cả', aria: 'Tất cả loại' },
  { key: 'real', label: 'Thật', aria: 'Thật', mode: 'real' },
  { key: 'test', label: 'Thử', aria: 'Thử', mode: 'test' },
]

const goTo = (href: string) => (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number }) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || (e.button ?? 0) !== 0) return
  e.preventDefault()
  navigate(href)
}

export function RunsTab({ workflow, runId }: { workflow: WorkflowDetail; runId: string | null }) {
  const rpc = useRpc()
  const [statusKey, setStatusKey] = useState('all')
  const [modeKey, setModeKey] = useState('all')
  const status = STATUS_FILTERS.find((f) => f.key === statusKey)?.status
  const mode = MODE_FILTERS.find((f) => f.key === modeKey)?.mode
  const list = useInfiniteQuery({
    queryKey: ['workflow-runs', workflow.id, statusKey, modeKey],
    initialPageParam: undefined as { before: string; beforeId: string } | undefined,
    queryFn: ({ pageParam }) => rpc.workflows.runs.list({ id: workflow.id, ...(status ? { status } : {}), ...(mode ? { mode } : {}), ...(pageParam ?? {}) }),
    getNextPageParam: (last) => (last.nextBefore && last.nextBeforeId ? { before: last.nextBefore, beforeId: last.nextBeforeId } : undefined),
    refetchInterval: (q) => pollWhileOpen(!!q.state.data?.pages.some((p) => p.items.some((r) => RUN_OPEN.has(r.status)))),
    enabled: runId == null,
  })
  if (runId) return <RunDetail key={runId} workflow={workflow} runId={runId} />
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const now = new Date()
  return (
    <section className="wf-history" aria-label="Lịch sử chạy">
      <div className="wf-history-bar">
        <div className="wf-seg" role="group" aria-label="Lọc theo trạng thái">
          {STATUS_FILTERS.map((f) => <button key={f.key} type="button" aria-label={f.aria} aria-pressed={statusKey === f.key} onClick={() => setStatusKey(f.key)}>{f.label}</button>)}
        </div>
        <div className="wf-seg" role="group" aria-label="Lọc theo loại lần chạy">
          {MODE_FILTERS.map((f) => <button key={f.key} type="button" aria-label={f.aria} aria-pressed={modeKey === f.key} onClick={() => setModeKey(f.key)}>{f.label}</button>)}
        </div>
      </div>
      {list.isPending && <p className="pg-empty" role="status">Đang tải…</p>}
      {list.error != null && (
        <p className="form-error" role="alert">
          {runErrMsg(list.error, 'Không tải được lịch sử chạy.')}{' '}
          <button type="button" className="btn-text" onClick={() => void list.refetch()}>Thử lại</button>
        </p>
      )}
      {list.data && items.length === 0 && <p className="pg-empty">{statusKey === 'all' && modeKey === 'all' ? 'Workflow này chưa chạy lần nào.' : 'Không có lần chạy nào khớp bộ lọc.'}</p>}
      {items.length > 0 && (
        <ul className="wf-run-list">
          {items.map((r) => {
            const st = runPill(r)
            const href = workflowPath(workflow.id, 'runs', r.id)
            const dur = r.endedAt ? fmtDuration(new Date(r.endedAt).getTime() - new Date(r.createdAt).getTime()) : null
            const where = isBlocked(r) ? blockedWhy(r) ?? (r.at ? `Bị chặn ở: ${r.at.name}` : null) : r.at ? (r.at.status === 'failed' ? `Lỗi ở: ${r.at.name}` : `Đang chờ: ${r.at.name}`) : null
            return (
              <li key={r.id}>
                <a className="wf-run-row" href={href} onClick={goTo(href)}>
                  <span className={`wf-pill${st.tone ? ` ${st.tone}` : ''}`}>{st.label}</span>
                  <span className="wf-run-src">{runSourceLabel(r.trigger)}</span>
                  {r.mode === 'test' && <span className="wf-pill off">Chạy thử</span>}
                  <span className="wf-run-when">{`${fmtDayTime(new Date(r.createdAt))} · ${fmtRel(new Date(r.createdAt), now)}`}</span>
                  {dur && <span className="wf-run-dur">{dur}</span>}
                  {where && <span className="wf-run-at">{where}</span>}
                </a>
              </li>
            )
          })}
        </ul>
      )}
      {list.hasNextPage && <button type="button" className="btn-text wf-run-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? 'Đang tải…' : 'Xem thêm'}</button>}
    </section>
  )
}
