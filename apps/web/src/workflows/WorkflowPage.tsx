import { lazy, Suspense, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath, workflowsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useSaving } from './save-registry.ts'
import { CanvasBoundary } from './CanvasBoundary.tsx'
import { RunsTab } from './RunsTab.tsx'
import { TopSlotCtx } from './top-slot.ts'

export { CanvasBoundary }

// @xyflow/react chỉ nằm trong chunk này: danh sách và các trang khác không phải tải nó.
const Editor = lazy(() => import('./Editor.tsx'))

/**
 * Vỏ một workflow (NC19): thanh trên có tên, tab Canvas và Lịch sử chạy. Nội dung canvas do Editor (Task 23) dựng, nạp lười.
 * Tab Lịch sử chạy do RunsTab dựng (Task 26).
 */
export function WorkflowPage({ id, tab, runId }: { id: string; tab: 'canvas' | 'runs'; runId: string | null }) {
  const rpc = useRpc()
  const wf = useQuery({ queryKey: ['workflow', id], queryFn: () => rpc.workflows.get({ id }) })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  // Không biết người dùng thì chưa dựng canvas (bản giữ khoá theo người, không được dọn nhầm theo mã tạm).
  const uid = me.data?.user.id
  const saving = useSaving(id)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  // Editor đã dựng thì giữ (ẩn khi sang tab khác) để không mất đồ đang sửa; dựng mới thì đợi lần lưu còn bay của lần trước.
  const built = useRef(false)
  // Chỉ dựng khi đã vào tab canvas, dữ liệu không còn đang tải lại, và không còn lần lưu bay của lần mở trước.
  // Bản sửa được giữ khoá theo người nên phải biết người dùng trước khi dựng.
  if (tab === 'canvas' && wf.data && !wf.isFetching && !!uid && (!saving || built.current)) built.current = true
  const go = (to: 'canvas' | 'runs') => (e: { preventDefault(): void }) => { e.preventDefault(); navigate(workflowPath(id, to)) }
  return (
    <div className="pg wf-pg">
      <div className="pg-main wf-main">
        <header className="wf-top">
          <a className="icon-btn" href={workflowsPath()} aria-label="Về danh sách workflow" onClick={(e) => { e.preventDefault(); navigate(workflowsPath()) }}><Icon name="back" /></a>
          {tab === 'runs' && <h1 className="wf-title">{wf.data?.name ?? 'Workflow'}</h1>}
          <div className="wf-top-slot" ref={setSlot} />
          <nav className="wf-tabs" aria-label="Phần của workflow">
            <a href={workflowPath(id)} aria-current={tab === 'canvas' ? 'page' : undefined} onClick={go('canvas')}>Canvas</a>
            <a href={workflowPath(id, 'runs')} aria-current={tab === 'runs' ? 'page' : undefined} onClick={go('runs')}>Lịch sử chạy</a>
          </nav>
        </header>
        {/* Lỗi lúc tải nền (đã có dữ liệu cũ) chỉ là một dòng báo, không thay canvas đang hiện. */}
        {wf.error != null && !wf.data && <p className="form-error" role="alert">{wf.error instanceof Error && wf.error.message ? wf.error.message : 'Không mở được workflow.'}</p>}
        {wf.error != null && wf.data && <p className="wf-hint" role="status">Chưa làm mới được workflow, đang hiện bản đã tải trước đó.</p>}
        {(wf.isPending || (wf.isFetching && !built.current && tab === 'canvas')) && <p className="pg-empty" role="status">Đang tải…</p>}
        {tab === 'canvas' && wf.data && !uid && me.isError && <div className="wf-loaderr"><p className="form-error" role="alert">Chưa biết bạn là ai nên chưa mở được canvas.</p><button type="button" className="btn-text" onClick={() => void me.refetch()}>Thử lại</button></div>}
        {tab === 'canvas' && wf.data && !uid && me.isPending && <p className="pg-empty" role="status">Đang tải…</p>}
        {wf.data && !built.current && tab === 'canvas' && !wf.isFetching && !!uid && <p className="pg-empty" role="status">Đang lưu thay đổi trước đó…</p>}
        {wf.data && built.current && uid && (
          <div className="wf-pane" hidden={tab !== 'canvas'}>
            <CanvasBoundary>
              <Suspense fallback={<p className="pg-empty" role="status">Đang mở canvas…</p>}>
                <TopSlotCtx.Provider value={slot}><Editor key={uid} workflow={wf.data} active={tab === 'canvas'} uid={uid} /></TopSlotCtx.Provider>
              </Suspense>
            </CanvasBoundary>
          </div>
        )}
        {tab === 'runs' && wf.data && <RunsTab workflow={wf.data} runId={runId} />}
      </div>
    </div>
  )
}
