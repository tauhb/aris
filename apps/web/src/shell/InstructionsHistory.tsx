import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useRpc } from '../lib/rpc.ts'
import { fmtDayTime } from '../lib/time.ts'

export const revisionsKey = (botId: string) => ['bot-revisions', botId, 'instructions']

/** Các bản Instructions đã đổi; khôi phục tạo một bản mới, không xoá lịch sử. */
export function InstructionsHistory({ botId, current, canRestore }: { botId: string; current: string; canRestore: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: revisionsKey(botId), queryFn: () => rpc.bots.revisions({ botId, field: 'instructions' }) })
  const [open, setOpen] = useState<string | null>(null)
  const restore = useMutation({
    mutationFn: (v: { revisionId: string; side?: 'before' | 'after' }) => rpc.bots.restoreRevision({ botId, ...v }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ['bots'] }), qc.invalidateQueries({ queryKey: revisionsKey(botId) })]),
  })
  const revs = q.data ?? []
  if (!revs.length) return null
  const oldest = revs.at(-1)!
  const rows = [
    ...revs.map((r) => ({ key: r.id, text: r.after, label: `Bản ${r.revision}`, by: r.by.me ? 'Bạn' : r.by.name, at: new Date(r.createdAt), v: { revisionId: r.id } })),
    { key: `${oldest.id}-original`, text: oldest.before, label: 'Bản gốc', by: '', at: null as Date | null, v: { revisionId: oldest.id, side: 'before' as const } },
  ]
  // Nhiều bản có thể cùng nội dung: chỉ bản mới nhất là bản đang dùng.
  const inUse = rows.find((r) => r.text === current)?.key
  return (
    <section className="ins-hist" aria-label="Lịch sử chỉ dẫn">
      {rows.map((r) => (
        <div key={r.key} className="ins-rev">
          <div className="ins-row">
            <button type="button" className="t" aria-expanded={open === r.key} onClick={() => setOpen(open === r.key ? null : r.key)}>{[r.label, r.by, r.at && fmtDayTime(r.at)].filter(Boolean).join(' · ')}</button>
            {r.key === inUse ? <span className="faint small">Đang dùng</span>
              : r.text !== current && canRestore && <button type="button" className="p-all" disabled={restore.isPending} onClick={() => restore.mutate(r.v)}>Khôi phục</button>}
          </div>
          {open === r.key && <pre className="ins-text">{r.text || '(trống)'}</pre>}
        </div>
      ))}
      {restore.error && <p className="form-error small" role="alert">{(restore.error as Error).message}</p>}
    </section>
  )
}
