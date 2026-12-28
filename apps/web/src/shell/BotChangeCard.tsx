import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useThreadAccess } from './ThreadAccess.tsx'

export interface BotChange { kind: 'bot-change'; botId: string; revisionIds: string[]; summary: string; state: 'applied' | 'undone' }

/** "Đã đổi tên thành Lan, model thành x": tô đậm tên trường. */
function Summary({ text }: { text: string }) {
  const parts = text.split(/(\btên\b|\blinh vật\b|\bmodel\b|chỉ dẫn|\bmô tả\b)/u)
  // biome-ignore lint/suspicious/noArrayIndexKey: mảng cắt từ một chuỗi cố định, không đổi thứ tự
  return <>{parts.map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p))}</>
}

/** Dòng "Đã đổi … · Hoàn tác" trong chat. Trường đã đổi tiếp thì báo và mở lịch sử, không ghi đè. */
export function BotChangeCard({ card, messageId, onHistory }: { card: BotChange; messageId: string; onHistory?(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const { readOnly, canControl } = useThreadAccess()
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'applied', staleTime: 30_000 })
  const undo = useMutation({
    mutationFn: () => rpc.bots.undo({ botId: card.botId, messageId }),
    onSuccess: (r) => { if (r.ok) void qc.invalidateQueries({ queryKey: ['bots'] }) },
  })
  const undone = card.state === 'undone' || undo.data?.ok === true
  const newer = undo.data?.ok === false
  if (undone) return <p className="chg undone"><Icon name="history" /><span>Đã hoàn tác: <Summary text={card.summary.replace(/^Đã đổi /, 'đổi ')} /></span></p>
  const later = /\bmodel\b/u.test(card.summary) ? ', có hiệu lực từ lượt sau' : ''
  return (
    <div className="chg-wrap">
      <p className="chg"><Icon name="check" /><span><Summary text={card.summary} />{later}</span>
        {newer
          ? <button type="button" className="cmp-btn sm" onClick={onHistory}>Xem lịch sử</button>
          : apv.data?.canEdit && (!readOnly || !!canControl) && <button type="button" className="cmp-btn sm" disabled={undo.isPending} onClick={() => undo.mutate()}>Hoàn tác</button>}
      </p>
      {newer && <p className="chg-note">Đã có thay đổi mới hơn nên không hoàn tác được.</p>}
      {undo.error && <p className="form-error small" role="alert">{(undo.error as Error).message}</p>}
    </div>
  )
}
