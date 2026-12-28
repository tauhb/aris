import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { fmtDayLine } from '../lib/time.ts'

/** Quyền đã duyệt trước của một routine: gỡ từng dòng, duyệt lại sau khi đổi chỉ dẫn hay lịch. */
export function RoutinePermits({ routineId }: { routineId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const key = ['routine-permits', routineId]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.routines.permits.list({ routineId }) })
  const [review, setReview] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: key })
  const remove = useMutation({ mutationFn: (id: string) => rpc.routines.permits.remove({ id }), onSuccess: refresh })
  const redo = useMutation({
    mutationFn: (v: { epoch: number; ids: string[] }) => rpc.routines.permits.reapprove({ routineId, ...v }),
    // Lỗi (chỉ dẫn lại đổi) thì tải lại và bắt xem lại danh sách.
    onSettled: () => { setReview(false); void refresh() },
  })
  if (!q.data?.items.length) return null
  const waiting = q.data.items.filter((x) => x.suspended && x.canReapprove)
  const error = remove.error ?? redo.error
  return (
    <div className="rt-f">
      <span className="rt-lbl">Quyền đã duyệt trước</span>
      {q.data.items.some((x) => x.suspended)
        ? <p className="rt-warn" role="status">Chỉ dẫn hoặc lịch đã đổi nên các quyền này tạm ngưng.</p>
        : <p className="rt-faint rt-small">Đổi chỉ dẫn hoặc lịch thì các quyền này tạm ngưng cho tới khi duyệt lại.</p>}
      <ul className="rt-permits">
        {q.data.items.map((x) => (
          <li key={x.id}>
            <span>{x.label}{x.suspended && <b> · tạm ngưng</b>}</span>
            <span className="rt-faint rt-small">{x.createdByName} duyệt · {x.lastUsedAt ? `dùng lần cuối ${fmtDayLine(new Date(x.lastUsedAt))}` : 'chưa dùng'}</span>
            {x.canRemove && <button type="button" className="cmp-btn sm danger" disabled={remove.isPending} aria-label={`Gỡ quyền ${x.label}`} onClick={() => remove.mutate(x.id)}>Gỡ</button>}
          </li>
        ))}
      </ul>
      {waiting.length > 0 && (review
        ? <><p>Duyệt lại đúng {waiting.length} quyền này: {waiting.map((x) => x.label).join('; ')}</p>
          <button type="button" className="btn-primary" disabled={redo.isPending} onClick={() => redo.mutate({ epoch: q.data.epoch, ids: waiting.map((x) => x.id) })}>Xác nhận duyệt lại</button></>
        : <button type="button" className="cmp-btn" onClick={() => setReview(true)}>Duyệt lại {waiting.length} quyền</button>)}
      {!!error && <p className="form-error" role="alert">{(error as Error).message}</p>}
    </div>
  )
}
