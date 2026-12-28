import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

/** Nút "Đề xuất lên công ty" ở chi tiết plugin cá nhân: đang chờ thì mờ kèm "Rút đề xuất"; bị từ chối thì hiện lý do. */
export function ProposeAction({ id }: { id: string }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: ['plugins', id], queryFn: () => rpc.plugins.get({ id }) })
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['plugins', id] }); void qc.invalidateQueries({ queryKey: ['plugins'] }) }
  const propose = useMutation({ mutationFn: () => rpc.promotions.propose({ targetKind: 'plugin', targetId: id }), onSuccess: refresh })
  const withdraw = useMutation({ mutationFn: () => rpc.promotions.withdraw({ targetKind: 'plugin', targetId: id }), onSuccess: refresh })
  const d = q.data
  if (!d || d.company || !d.canManage) return null
  const pending = d.promotion?.status === 'pending'
  const busy = propose.isPending || withdraw.isPending
  const err = propose.error ?? withdraw.error
  return (
    <>
      {pending ? (<>
        <button type="button" className="kn-btn" disabled>Đang chờ duyệt</button>
        <button type="button" className="kn-act" disabled={busy} onClick={() => withdraw.mutate()}>Rút đề xuất</button>
      </>) : <button type="button" className="kn-btn" disabled={busy} onClick={() => propose.mutate()}>Đề xuất lên công ty</button>}
      {d.promotion?.status === 'rejected' && <span className="kn-sub plg-rej">{`Bị từ chối: ${d.promotion.reason ?? ''}`}</span>}
      {err && <span className="form-error small" role="alert">{errText(err)}</span>}
    </>
  )
}
