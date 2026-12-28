import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate, tablePath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'

/** GĐ 4: dải đầu cuộc chat việc nền: issue nào, đường về đúng dòng của bảng. */
export function WorkNotice({ botId, threadId, onBack }: { botId: string; threadId: string; onBack(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['work-thread', botId, threadId], queryFn: () => rpc.threads.history({ botId, workThreadId: threadId, limit: 1 }) })
  const work = q.data?.work
  return (
    <div className="sealed-notice work-notice">
      <Icon name="activity" />
      <p>{work ? `Việc nền: ${work.title}` : 'Việc nền'}</p>
      <div className="sealed-acts">
        {work && <button type="button" className="readonly-back" onClick={() => navigate(tablePath(work.tableId, null, work.rowId))}>Về bảng</button>}
        <button type="button" className="readonly-back" onClick={onBack}>Về chat thường</button>
      </div>
    </div>
  )
}
