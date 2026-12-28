import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { fmtNext, lastLine, type RoutineItem } from './format.ts'
import { RoutineEditor } from './RoutineEditor.tsx'
import { RoutineRuns } from './RoutineRuns.tsx'

function describeLine(r: RoutineItem): string {
  if (!r.enabled) return `${r.describe} · đang tắt`
  if (r.trigger.kind === 'watch' || !r.nextRunAt) return r.describe
  return `${r.describe} · lần tới ${fmtNext(new Date(r.nextRunAt), r.timezone)}`
}

/** Danh sách routine của một bot (ngăn bot) hoặc cả space (Cài đặt, có linh vật từng bot). */
export function RoutineList({ scope, bot, onLeave, defaultOpen = true }: { scope: { botId: string } | { spaceId: string }; bot?: { id: string; name: string; mascot: string }; onLeave?(): void; defaultOpen?: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: ['routines', scope], queryFn: () => rpc.routines.list(scope), refetchInterval: 30_000 })
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => rpc.routines.setEnabled(v),
    onSettled: () => qc.invalidateQueries({ queryKey: ['routines'] }),
  })
  const [open, setOpen] = useState(defaultOpen)
  const [editing, setEditing] = useState<{ id: string | null; bot: { id: string; name: string; mascot: string } } | null>(null)
  const [history, setHistory] = useState<RoutineItem | null>(null)
  const items = q.data?.items ?? []
  const space = 'spaceId' in scope
  const botOf = (r: RoutineItem) => ({ id: r.botId, name: r.botName, mascot: r.botMascot })
  return (
    <section className="block rt-card" aria-labelledby="rt-h">
      <div className="rt-chead">
        <button type="button" className="cmp-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="chevron" /><h3 id="rt-h">Lịch việc tự động</h3></button>
        {open && q.data?.canAdd && bot && <button type="button" className="cmp-btn sm" onClick={() => setEditing({ id: null, bot })}><Icon name="plus" />Thêm</button>}
        {q.data && <span className="rt-count num">{items.length}</span>}
      </div>
      {open && q.data && items.length === 0 && <p className="rt-empty">{bot ? `Chưa có lịch việc. Giao ${bot.name} việc lặp lại, ví dụ mỗi sáng tóm tắt tin.` : 'Space này chưa có lịch việc.'}</p>}
      {open && items.map((r) => {
        const last = lastLine(r)
        return (
          <div className={`rt-item${r.enabled ? '' : ' off'}`} key={r.id}>
            <span className="rt-head">
              {space && <Mascot id={r.botMascot} size={18} label={r.botName} />}
              <button type="button" className="rt-name" onClick={() => setEditing({ id: r.id, bot: botOf(r) })}>{r.name}</button>
            </span>
            {r.createdByName && <span className="rt-by">Do {r.createdByName} đặt</span>}
            <input type="checkbox" role="switch" className="switch" checked={r.enabled} aria-checked={r.enabled} disabled={!r.canEdit} aria-label={`Bật ${r.name}`}
              onChange={(e) => toggle.mutate({ id: r.id, enabled: e.target.checked })} />
            <span className="rt-desc-line">{describeLine(r)}</span>
            {r.last
              ? <button type="button" className="rt-last" aria-label={`Lịch sử chạy ${r.name}: ${last.text}`} onClick={() => setHistory(r)}>{last.dot && <span className={`rt-dot ${last.dot}`} />}<span>{last.text}</span></button>
              : <span className="rt-last">{last.dot && <span className={`rt-dot ${last.dot}`} />}<span>{last.text}</span></span>}
          </div>
        )
      })}
      {toggle.error && <p className="form-error rt-pad" role="alert">{(toggle.error as Error).message}</p>}
      {editing && <RoutineEditor routineId={editing.id} bot={editing.bot} onClose={() => setEditing(null)}
        onHistory={(r) => { setEditing(null); setHistory(r) }} />}
      {history && <RoutineRuns routine={history} onClose={() => setHistory(null)} onLeave={onLeave} />}
    </section>
  )
}
