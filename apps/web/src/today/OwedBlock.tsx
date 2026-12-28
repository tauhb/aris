import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { OpenWorkRow } from '@aris/contracts'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { fmtListTime } from '../lib/time.ts'

/** GĐ 4: việc bot hứa mà trễ, đã báo người. Bấm Xong để đóng, hay mở chat hỏi bot. */
export function OwedBlock({ items }: { items: OpenWorkRow[] }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const done = useMutation({
    mutationFn: (w: OpenWorkRow) => rpc.openWork.update({ botId: w.botId, id: w.id, state: 'done' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['today'] }),
  })
  return (
    <section className="today-sec" aria-label="Bot còn nợ bạn">
      <div className="today-h"><h2>Bot còn nợ bạn</h2><span className="today-n num">{items.length}</span></div>
      <ul className="today-work today-owed">
        {items.map((w) => {
          const chat = `/app/${w.botId}`
          return (
            <li key={w.id}>
              <span className="t">{w.title}</span>
              <span className="b">{w.botName}</span>
              {w.dueAt && <span className="today-pill warn">trễ từ {fmtListTime(new Date(w.dueAt))}</span>}
              <span className="acts">
                <a className="text-act" href={chat} onClick={(e) => { e.preventDefault(); navigate(chat) }}>Mở chat</a>
                <button type="button" className="btn-secondary" aria-label={`Xong: ${w.title}`} disabled={done.isPending && done.variables?.id === w.id} onClick={() => done.mutate(w)}>Xong</button>
              </span>
            </li>
          )
        })}
      </ul>
      {done.error && <p className="form-error small" role="alert">{(done.error as Error).message}</p>}
    </section>
  )
}
