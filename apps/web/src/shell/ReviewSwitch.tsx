import '../styles/memory-review.css'
import { useId } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'

/** Công tắc "Tự nhớ điều bạn nói" (bản vẽ ngan-memory): chỉ chủ bot thấy và đổi; công ty tắt thì khoá, dòng phụ "Quản trị đã tắt". */
export function ReviewSwitch({ botId }: { botId: string }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const key = ['memory-review', botId]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.memory.reviewSetting({ botId }) })
  const set = useMutation({ mutationFn: (on: boolean) => rpc.memory.setReview({ botId, on }), onSuccess: (v) => qc.setQueryData(key, v) })
  const d = q.data
  if (!d?.canChange) return null
  const locked = !d.orgOn
  return (
    <div className={`switch-row mrv-row${locked ? ' is-locked' : ''}`}>
      <span className="t" id={`${id}-t`}>Tự nhớ điều bạn nói</span>
      <span className="d">{locked ? <><Icon name="lock" />Quản trị đã tắt</> : 'Bot tự ghi sở thích và cách làm việc của bạn'}</span>
      <input type="checkbox" className="switch" role="switch" aria-labelledby={`${id}-t`} aria-checked={!locked && d.on} checked={!locked && d.on} disabled={locked || set.isPending} onChange={(e) => set.mutate(e.target.checked)} />
      {set.isError && <p className="form-error small" role="alert">{(set.error as Error).message}</p>}
    </div>
  )
}
