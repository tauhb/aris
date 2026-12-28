// NC25 lịch sử lần chạy con (bản vẽ màn 4): dưới bước Lặp, Gọi workflow, Song song của một lần chạy. Danh sách chỉ hiện lần chạy gốc; con mở từ bước của cha.
// Lặp: phần tử chưa xong (lỗi, đang chạy) trước, phần tử đã xong tải riêng khi bấm, cả hai theo trang. Song song: các nhánh có tên. Không mang nội dung của con.
import { useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { Graph, RunStatus } from '@aris/contracts/workflows'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc, type Rpc } from '../lib/rpc.ts'
import { pollWhileOpen, runErrMsg, runStatusLabel } from './format.ts'
import { branchName } from './run-graph.ts'

type Child = Awaited<ReturnType<Rpc['workflows']['runs']['children']>>['items'][number]
export type ChildKind = 'item' | 'call' | 'branch'
export interface ChildSummary { stepId: string; total: number; ok: number; failed: number; running: number }

/** Con chưa xong (lỗi, đang chạy, đã huỷ): hiện trước. Con đã xong: chỉ tải khi người xem bấm. */
const NOT_DONE: RunStatus[] = ['queued', 'running', 'waiting', 'failed', 'cancelled']
const DONE: RunStatus[] = ['succeeded']

/** Khoá và hàm đọc các nhánh của một bước Song song (không lọc, tối đa 5): RunDetail dùng chung để gom bước của nhánh lên canvas. */
export const branchesQuery = (rpc: Rpc, runId: string, stepId: string, open: boolean) => ({
  queryKey: ['workflow-run-children', runId, stepId, 'all'] as const,
  queryFn: () => rpc.workflows.runs.children({ runId, stepId }),
  refetchInterval: pollWhileOpen(open) as number | false,
})

/** Tóm tắt dòng con: "10 xong, 2 lỗi", "1/2 nhánh xong". */
export function childTitle(stepName: string, kind: ChildKind, s: ChildSummary): string {
  const extra = [s.failed ? `${s.failed} lỗi` : '', s.running ? `${s.running} đang chạy` : ''].filter(Boolean)
  if (kind === 'branch') return [`${stepName} · ${s.ok}/${s.total} nhánh xong`, ...extra].join(', ')
  if (kind === 'call') return `${stepName} · ${s.running ? 'đang gọi workflow con' : s.failed ? 'workflow con lỗi' : 'workflow con đã xong'}`
  return [`${stepName} · ${s.ok} xong`, ...extra].join(', ')
}

const goTo = (href: string) => (e: { preventDefault(): void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; button?: number }) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || (e.button ?? 0) !== 0) return
  e.preventDefault()
  navigate(href)
}

function Row({ c, label, open, href }: { c: Child; label: string; open: string; href: string }) {
  const st = runStatusLabel(c.status)
  const err = c.restricted ? 'Chỉ người trực kênh xem được lỗi.' : [c.error, c.at && c.status !== 'succeeded' ? `ở bước ${c.at.name}` : ''].filter(Boolean).join(' · ')
  return (
    <li className="wf-kid">
      <span className="wf-kid-name">{label}</span>
      <span className={`wf-pill${st.tone ? ` ${st.tone}` : ''}`}>{st.label}</span>
      <a className="btn-text wf-kid-open" href={href} aria-label={open} onClick={goTo(href)}>Mở</a>
      {err && <span className={`wf-kid-err${c.status === 'failed' ? ' neg' : ''}`}>{err}</span>}
    </li>
  )
}

/** Một danh sách con theo trạng thái, có "Xem thêm" theo con trỏ. */
function Page({ runId, stepId, status, live, labelOf, openOf, hrefOf, empty }: {
  runId: string; stepId: string; status: RunStatus[]; live: boolean; labelOf(c: Child): string; openOf(c: Child): string; hrefOf(c: Child): string; empty?: string
}) {
  const rpc = useRpc()
  const q = useInfiniteQuery({
    queryKey: ['workflow-run-children', runId, stepId, status.join(',')],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => rpc.workflows.runs.children({ runId, stepId, status, ...(pageParam != null ? { cursor: pageParam } : {}) }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: pollWhileOpen(live),
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <>
      {q.isPending && <p className="wf-hint" role="status">Đang tải…</p>}
      {q.error != null && <p className="form-error" role="alert">{runErrMsg(q.error, 'Không tải được lần chạy con.')} <button type="button" className="btn-text" onClick={() => void q.refetch()}>Thử lại</button></p>}
      {q.data && items.length === 0 && empty && <p className="wf-hint">{empty}</p>}
      {items.length > 0 && <ul className="wf-kids">{items.map((c) => <Row key={c.id} c={c} label={labelOf(c)} open={openOf(c)} href={hrefOf(c)} />)}</ul>}
      {q.hasNextPage && <button type="button" className="btn-text wf-kid-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Đang tải…' : 'Xem thêm'}</button>}
    </>
  )
}

/** Các nhánh của Song song (dùng chung truy vấn với canvas). */
function Branches({ runId, stepId, live, graph, hrefOf }: { runId: string; stepId: string; live: boolean; graph: Graph; hrefOf(c: Child): string }) {
  const rpc = useRpc()
  const q = useQuery(branchesQuery(rpc, runId, stepId, live))
  if (q.isPending) return <p className="wf-hint" role="status">Đang tải…</p>
  if (q.error != null) return <p className="form-error" role="alert">{runErrMsg(q.error, 'Không tải được các nhánh.')} <button type="button" className="btn-text" onClick={() => void q.refetch()}>Thử lại</button></p>
  return (
    <ul className="wf-kids">
      {q.data.items.map((c) => { const n = branchName(graph, stepId, c.index); return <Row key={c.id} c={c} label={`Nhánh: ${n}`} open={`Mở nhánh ${n}`} href={hrefOf(c)} /> })}
    </ul>
  )
}

export function ChildRuns({ workflowId, runId, stepId, stepName, kind, summary, graph, live }: {
  workflowId: string; runId: string; stepId: string; stepName: string; kind: ChildKind; summary: ChildSummary; graph: Graph
  /** Lần chạy cha còn mở: tự tải lại như trang chi tiết. */ live: boolean
}) {
  const [open, setOpen] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const title = childTitle(stepName, kind, summary)
  const hrefOf = (c: Child) => workflowPath(workflowId, 'runs', c.id)
  const itemLabel = (c: Child) => (kind === 'call' ? 'Lần gọi workflow con' : `Phần tử ${c.index + 1}`)
  const itemOpen = (c: Child) => (kind === 'call' ? 'Mở lần gọi workflow con' : `Mở phần tử ${c.index + 1}`)
  return (
    <details className="wf-kidbox" aria-label={title} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="wf-kidbox-sum">{title}</summary>
      {open && (
        <div className="wf-kidbox-body">
          {kind === 'branch' && <Branches runId={runId} stepId={stepId} live={live} graph={graph} hrefOf={hrefOf} />}
          {kind !== 'branch' && (
            <>
              {summary.total - summary.ok > 0 && <Page runId={runId} stepId={stepId} status={NOT_DONE} live={live} labelOf={itemLabel} openOf={itemOpen} hrefOf={hrefOf} />}
              {summary.ok > 0 && (showDone
                ? <Page runId={runId} stepId={stepId} status={DONE} live={false} labelOf={itemLabel} openOf={itemOpen} hrefOf={hrefOf} />
                : <button type="button" className="btn-text wf-kid-more" onClick={() => setShowDone(true)}>{kind === 'call' ? 'Xem lần gọi đã xong' : `Xem ${summary.ok} phần tử đã xong`}</button>)}
              {summary.total === 0 && <p className="wf-hint">Chưa có lần chạy con nào.</p>}
            </>
          )}
        </div>
      )}
    </details>
  )
}
