import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc, type Rpc } from '../lib/rpc.ts'

type Data = Awaited<ReturnType<Rpc['approvals']['delegate']['get']>>

/** Người duyệt thay của chính mình trong space đang chọn. */
export function ApprovalDelegate({ spaceId }: { spaceId: string }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['approvals', 'delegate', spaceId], queryFn: () => rpc.approvals.delegate.get({ spaceId }) })
  return (
    <section className="apm-sec" aria-labelledby="aps-delegate">
      <h3 id="aps-delegate">Người duyệt thay bạn</h3>
      {q.data && <Form key={JSON.stringify(q.data.delegate)} spaceId={spaceId} data={q.data} />}
      {q.isError && <p className="form-error" role="alert">{(q.error as Error).message}</p>}
    </section>
  )
}

function Form({ spaceId, data }: { spaceId: string; data: Data }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const d = data.delegate
  const [to, setTo] = useState(d?.toUserId ?? '')
  const [from, setFrom] = useState(d?.awayFrom ?? '')
  const [until, setUntil] = useState(d?.awayUntil ?? '')
  const [reminder, setReminder] = useState(d?.onReminder ?? true)
  const [critical, setCritical] = useState(d?.includeCritical ?? false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['approvals', 'delegate', spaceId] })
  const save = useMutation({ mutationFn: () => rpc.approvals.delegate.set({ spaceId, toUserId: to, awayFrom: from || null, awayUntil: until || null, onReminder: reminder, includeCritical: critical }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => rpc.approvals.delegate.remove({ spaceId }), onSuccess: refresh })
  const badDates = !from !== !until || (!!from && from > until)
  const name = data.members.find((m) => m.id === to)?.name ?? d?.toName
  const error = save.error ?? remove.error
  return (
    <>
      <div className="field">
        <label htmlFor="apd-to">Người duyệt thay</label>
        <select id="apd-to" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Chưa chọn</option>
          {data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      {to && <>
        <p className="muted small">{name} sẽ đọc được tóm tắt trên thẻ, kể cả thẻ từ chat riêng của bạn.</p>
        <div className="field"><label htmlFor="apd-from">Khi tôi vắng, từ ngày</label><input id="apd-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="field"><label htmlFor="apd-until">đến ngày</label><input id="apd-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></div>
        {badDates && <p className="form-error" role="alert">Cần đủ từ ngày, đến ngày và đúng thứ tự.</p>}
        <label className="apm-check"><input type="checkbox" checked={reminder} onChange={(e) => setReminder(e.target.checked)} /> Khi thẻ chờ quá 4 giờ</label>
        <label className="apm-check"><input type="checkbox" checked={critical} onChange={(e) => setCritical(e.target.checked)} /> Cả việc quan trọng</label>
        <p className="muted small">Thẻ bí mật, kết nối riêng và máy cá nhân không bao giờ chuyển.</p>
      </>}
      <div className="apv-acts">
        <button type="button" className="btn-primary" disabled={!to || badDates || save.isPending} onClick={() => save.mutate()}>Lưu người duyệt thay</button>
        {d && <button type="button" className="cmp-btn danger" disabled={remove.isPending} onClick={() => remove.mutate()}>Gỡ</button>}
      </div>
      {!!error && <p className="form-error" role="alert">{(error as Error).message}</p>}
    </>
  )
}
