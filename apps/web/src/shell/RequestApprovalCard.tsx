import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { useThreadAccess } from './ThreadAccess.tsx'
import { ApprovalDone, cancelNote, type DoneState, hhmm, mins, type ToolApproval } from './ToolApprovalCard.tsx'

/** Người xem thẻ ở hộp "Chờ bạn" hay trang Hôm nay: `named`, `delegate` là người không đọc được cuộc chat. */
export interface Listed { role: 'assignee' | 'named' | 'delegate'; forName: string | null }

/** Thẻ `request_approval`: bot xin người quyết một việc. Nội dung là chữ thuần, không dựng link hay ảnh. */
export function RequestApprovalCard({ card, botName, shared, listed }: { card: ToolApproval; botName: string; shared: boolean; listed?: Listed }) {
  const rpc = useRpc()
  const { readOnly, personName, canControl } = useThreadAccess()
  const req = card.request!
  const delegate = listed?.role === 'delegate'
  const named = req.approvers.length > 0
  const [sentTo, setSentTo] = useState(false)
  const [done, setDone] = useState<null | DoneState>(null)
  const [note, setNote] = useState('')
  const forwarded = req.forwarded || sentTo
  const apv = useQuery({ queryKey: ['approvals', card.botId], queryFn: () => rpc.approvals.get({ botId: card.botId }), enabled: card.state === 'waiting' && !named && !delegate, staleTime: 30_000 })
  const go = useMutation({
    mutationFn: (decision: 'once' | 'deny') => rpc.approvals.answer({ botId: card.botId, cardId: card.id, decision, ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (_r, v) => setDone(v === 'deny' ? 'denied' : 'allowed'),
  })
  const send = useMutation({ mutationFn: () => rpc.approvals.forward({ botId: card.botId, cardId: card.id }), onSuccess: () => setSentTo(true) })

  const state = done ?? card.state
  if (state !== 'waiting') return <ApprovalDone state={state} subject={req.title} note={(state === 'cancelled' && cancelNote(card.cancelReason)) || hhmm(card.doneAt) || undefined} />

  const who = req.approvers.join(', ')
  // Đã gửi mà thẻ nằm trong danh sách của người xem thì người đó là người được xin; trong cuộc chat thì chỉ báo đang chờ.
  const mayDecide = delegate || (named ? forwarded && !!listed : (!readOnly || !!canControl) && (!shared || !!apv.data?.canEdit))
  const maySend = named && !forwarded && !readOnly
  const busy = go.isPending || send.isPending
  const error = go.error ?? send.error
  return (
    <article className="apv apv-req" aria-labelledby={`apv-${card.id}`}>
      <h2 id={`apv-${card.id}`}><span className="apv-title">{botName} xin duyệt: {req.title}</span><span className="apv-meta">đang chờ · {mins(card.since)} phút</span></h2>
      {delegate && <p className="apv-where"><span>Duyệt thay <b>{listed!.forName}</b></span></p>}
      <p className="apv-detail">{req.detail}</p>
      {named && <p className="apv-where"><span>Người duyệt <b>{who}</b></span></p>}
      {(mayDecide || maySend) && (
        <div className="field">
          {mayDecide && <>
            <label htmlFor={`apv-note-${card.id}`}>Ghi chú cho bot (không bắt buộc)</label>
            <textarea id={`apv-note-${card.id}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </>}
          {maySend && <p className="muted small">Người nhận sẽ đọc được nội dung thẻ này, không đọc được cuộc chat.</p>}
          <div className="apv-acts">
            {maySend
              ? <button type="button" className="btn-primary" disabled={busy} onClick={() => send.mutate()}>Gửi cho {who}</button>
              : <button type="button" className="btn-primary" disabled={busy} onClick={() => go.mutate('once')}>{delegate ? 'Cho phép lần này' : 'Duyệt'}</button>}
            <button type="button" className="cmp-btn danger" disabled={busy} onClick={() => go.mutate('deny')}>Từ chối</button>
          </div>
        </div>
      )}
      {!mayDecide && !maySend && (
        <p className="muted small" role="status">{named && forwarded ? `Đã gửi cho ${who}, đang chờ.` : `Chờ ${personName ?? 'chủ bot hoặc quản trị space'} quyết. Không ai bấm trong 24 giờ thì việc này bị từ chối.`}</p>
      )}
      {!!error && <p className="form-error" role="alert">{(error as Error).message}</p>}
    </article>
  )
}
