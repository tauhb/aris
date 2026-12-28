// Thẻ trong chat khi bot gọi workflow mà lần chạy chưa xong lúc bot trả lời: tên, trạng thái (cập nhật khi xong) và đường tới lần chạy.
// Thẻ không mang kết quả hay giá trị đầu vào; xem chi tiết ở lịch sử chạy.
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'

export interface WorkflowRunData { kind: 'workflow-run'; runId: string; workflowId: string; name: string; status: string }

const STATUS: Record<string, { text: string; pill: string; tone: '' | 'pos' | 'neg' | 'warn' }> = {
  queued: { text: 'đang chờ tới lượt chạy', pill: 'Đang chờ', tone: '' },
  running: { text: 'đang chạy', pill: 'Đang chạy', tone: '' },
  waiting: { text: 'đang chờ', pill: 'Đang chờ', tone: 'warn' },
  succeeded: { text: 'đã chạy xong', pill: 'Xong', tone: 'pos' },
  failed: { text: 'báo lỗi', pill: 'Lỗi', tone: 'neg' },
  cancelled: { text: 'đã huỷ', pill: 'Đã huỷ', tone: '' },
}

const ENDED = ['succeeded', 'failed', 'cancelled']

export function WorkflowRunCard({ card }: { card: WorkflowRunData }) {
  const rpc = useRpc()
  // Thẻ lưu trạng thái lúc đăng; runtime khởi động lại giữa chừng thì không ai cập nhật nó. Chưa kết thúc thì đọc lần chạy (quyền của người xem); lỗi hay không có quyền thì giữ trạng thái thẻ.
  const live = useQuery({
    queryKey: ['workflow-run-card', card.runId], enabled: !ENDED.includes(card.status), retry: false, staleTime: 30_000, refetchOnWindowFocus: true,
    queryFn: async () => (await rpc.workflows.runs.get({ runId: card.runId })).status,
  })
  const status = live.data ?? card.status
  const st = STATUS[status] ?? { text: 'chưa rõ trạng thái', pill: 'Chưa rõ', tone: '' as const }
  const href = workflowPath(card.workflowId, 'runs', card.runId)
  return (
    <div className="wf-chatcard" role="status">
      <Icon name="git" />
      <span className="wf-chatcard-t">{`Quy trình "${card.name}" ${st.text}`}</span>
      <span className={`wf-pill ${st.tone}`.trim()} aria-hidden="true">{st.pill}</span>
      <a className="btn-text wf-chatcard-a" href={href} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(href) }}>Xem lần chạy</a>
    </div>
  )
}
