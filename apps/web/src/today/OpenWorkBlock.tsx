import type { OpenWorkRow } from '@aris/contracts'
import { fmtListTime } from '../lib/time.ts'

/** Việc dở của bot (bản vẽ Main): nhãn "lâu · N ngày" khi quá hạn, còn lại ghi lần cập nhật cuối. */
export function OpenWorkBlock({ items }: { items: OpenWorkRow[] }) {
  return (
    <section className="today-sec" aria-label="Việc dở">
      <div className="today-h"><h2>Việc dở</h2><span className="today-n num">{items.length}</span></div>
      <ul className="today-work">
        {items.map((w) => {
          const days = Math.max(1, Math.floor((Date.now() - new Date(w.updatedAt).getTime()) / 86_400_000))
          return (
            <li key={w.id}>
              <span className="t">{w.title}</span>
              <span className="b">{w.botName}</span>
              {w.stale ? <span className="today-pill warn">lâu · {days} ngày</span> : <span className="today-when">{fmtListTime(new Date(w.updatedAt))}</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
