// NC11: mục "Từ API" ở ngăn bot (bản vẽ khung 5): hội thoại do khoá API của chính anh tạo; bấm để xem, duyệt thẻ được, không nhắn.
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'

const STATUS: Record<string, string> = { completed: 'Xong', failed: 'Lỗi', cancelled: 'Đã ngắt', running: 'Đang chạy', queued: 'Đang chờ', waiting: 'Đang chờ' }

export function ApiThreads({ botId, onOpen }: { botId: string; onOpen: (threadId: string) => void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['api-threads', botId], queryFn: () => rpc.threads.apiList({ botId }), refetchInterval: 30_000 })
  if (!q.data?.length) return null
  return (
    <section className="psec api-threads" aria-labelledby="h-api-threads">
      <header className="other-head"><h3 id="h-api-threads">Từ API · {q.data.length}</h3><p>Hội thoại do khoá API của anh tạo. Mở ra để xem và duyệt, không nhắn ở đây.</p></header>
      <div className="other-list">{q.data.map((t) => (
        <button type="button" key={t.threadId} className="other-row" onClick={() => onOpen(t.threadId)}>
          <span className="other-text"><span className="other-name">{t.title}</span><span className="other-sub">{[t.keyPrefix ? `aris_${t.keyPrefix}…` : null, fmtListTime(new Date(t.at)), t.status ? STATUS[t.status] ?? t.status : null].filter(Boolean).join(' · ')}</span></span>
          <Icon name="chevron" />
        </button>
      ))}</div>
    </section>
  )
}
