// Thẻ trong chat sau khi bot ghi nháp workflow: "Nháp: <tên>, 7 bước, còn 2 chỗ thiếu" và nút Mở canvas.
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowPath } from '../lib/route.ts'

export interface WorkflowDraftData { kind: 'workflow-draft'; id: string; name: string; steps: number; missing: number }

export function WorkflowDraftCard({ card }: { card: WorkflowDraftData }) {
  const href = workflowPath(card.id)
  const text = `Nháp: ${card.name}, ${card.steps} bước${card.missing > 0 ? `, còn ${card.missing} chỗ thiếu` : ''}`
  return (
    <div className="wf-chatcard">
      <Icon name="git" />
      <span className="wf-chatcard-t">{text}</span>
      <a className="btn-text wf-chatcard-a" href={href} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); navigate(href) }}>Mở canvas</a>
    </div>
  )
}
