import { useQuery } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'

/** Dòng phụ của một người: số tin, giờ tin cuối, số thẻ đang chờ. */
export function otherThreadSub(p: { messages: number; lastAt: Date | null; waiting: number }): string {
  const parts = [`${p.messages} tin`]
  if (p.lastAt) parts.push(fmtListTime(new Date(p.lastAt)).replace(/^Hôm qua$/, 'hôm qua'))
  if (p.waiting > 0) parts.push(`${p.waiting} thẻ đang chờ`)
  return parts.join(' · ')
}

/** Mục "Thread của người khác" trong ngăn bot: chủ bot và quản trị space thấy (threads.people trả canView). Bấm tên để đọc thread đó. */
export function OtherThreads({ botId, onOpen }: { botId: string; onOpen: (userId: string) => void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['thread-people', botId], queryFn: () => rpc.threads.people({ botId }), refetchInterval: 30_000 })
  if (!q.data?.canView || q.data.people.length === 0) return null
  return (
    <section className="psec other-threads" aria-labelledby="h-other-threads">
      <header className="other-head">
        <h3 id="h-other-threads">Thread của người khác</h3>
        <p>Chủ bot và quản trị space thấy mục này. Mở ra để đọc, không nhắn thay.</p>
      </header>
      <div className="other-list">
        {q.data.people.map((p) => (
          <button type="button" key={p.userId} className="other-row" onClick={() => onOpen(p.userId)}>
            <Avatar id={p.userId} name={p.name} />
            <span className="other-text"><span className="other-name">{p.name}</span><span className="other-sub">{otherThreadSub(p)}</span></span>
            <Icon name="chevron" />
          </button>
        ))}
      </div>
    </section>
  )
}
