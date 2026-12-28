import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { kbPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import type { KbCollection } from './types.ts'

const WEEK_MS = 7 * 86_400_000

/**
 * Thẻ "Lỗ hổng 7 ngày qua" ở trang Kho (bản vẽ "1. Trang Kho kiến thức"): đếm chủ đề đang mở mới tạo trong 7 ngày của space.
 * Bấm vào sang tab Lỗ hổng của bộ có nhiều chủ đề mới nhất. Ẩn khi không có chủ đề mới; chủ đề không gắn bộ nào thì thẻ chỉ báo, không có link.
 */
export function GapsCard({ spaceId, collections }: { spaceId: string | undefined; collections: KbCollection[] }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['kb-gaps', spaceId, 'recent'], queryFn: () => rpc.kb.gaps.list({ spaceId: spaceId!, status: 'open', createdSince: new Date(Date.now() - WEEK_MS).toISOString(), limit: 500 }), enabled: !!spaceId })
  const since = Date.now() - WEEK_MS
  const recent = (q.data?.topics ?? []).filter((t) => new Date(t.createdAt).getTime() >= since)
  if (recent.length === 0) return null
  const questions = recent.reduce((n, t) => n + t.questionCount, 0)
  const per = new Map<string, number>()
  for (const t of recent) for (const id of t.collectionIds) if (collections.some((c) => c.id === id)) per.set(id, (per.get(id) ?? 0) + 1)
  // Nhiều chủ đề nhất; hòa thì bộ đứng trước trong danh sách.
  const top = collections.filter((c) => per.has(c.id)).sort((a, b) => per.get(b.id)! - per.get(a.id)!)[0]
  const text = (<>
    <span className="kb-gapcard-t">{`Lỗ hổng 7 ngày qua: ${recent.length} chủ đề mới`}</span>
    <span className="kb-gapcard-d">{` · bot không trích được nguồn cho ${questions} câu hỏi${top ? `, nhiều nhất ở ${top.name}` : ''}`}</span>
  </>)
  if (!top) return <div className="kb-gapcard" role="status"><Icon name="warn" /><span className="kb-gapcard-b">{text}</span></div>
  const href = kbPath({ collectionId: top.id, tab: 'gaps' })
  return (
    <a className="kb-gapcard" href={href} onClick={(e) => { e.preventDefault(); navigate(href) }}>
      <Icon name="warn" /><span className="kb-gapcard-b">{text}</span><span className="kb-gapcard-go">Xem lỗ hổng</span>
    </a>
  )
}
