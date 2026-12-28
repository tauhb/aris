import '../styles/admin-memory-review.css'
import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'

const KEY = ['admin', 'memory-review']

/** Thẻ "Bot tự nhớ" (admin-tu-nho-*): chỉ còn công tắc "Bật cho cả công ty" (Model phụ có thẻ riêng, HelperModelCard). Đổi là lưu ngay. */
export function MemoryReviewCard() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const q = useQuery({ queryKey: KEY, queryFn: () => rpc.admin.memoryReview.get({}) })
  const set = useMutation({
    mutationFn: (on: boolean) => rpc.admin.memoryReview.set({ on }),
    onSuccess: (r) => { qc.setQueryData(KEY, r); void qc.invalidateQueries({ queryKey: ['admin', 'overview'] }) },
  })
  const d = q.data
  return (
    <section className="adm-card mrv-card" aria-label="Bot tự nhớ">
      <header><h2>Bot tự nhớ</h2></header>
      <div className="mrv-adm-row">
        <span className="adm-li-t"><b id={`${id}-on`}>Bật cho cả công ty</b><span className="adm-faint">Bot rà lượt chat riêng của chủ bot để nhớ sở thích</span></span>
        <input type="checkbox" className="switch" role="switch" aria-checked={d?.on ?? false} aria-labelledby={`${id}-on`} checked={d?.on ?? false} disabled={!d || set.isPending} onChange={(e) => set.mutate(e.target.checked)} />
      </div>
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </section>
  )
}
