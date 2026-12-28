import { useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

/** Thành viên space chưa trực; bấm tên để thêm. */
export function StaffPicker({ channelId, onClose }: { channelId: string; onClose(): void }) {
  const rpc = useRpc()
  const [err, setErr] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['channel-staff-cand', channelId], queryFn: () => rpc.channels.staffCandidates({ channelId }) })
  const add = useMutation({ mutationFn: (userId: string) => rpc.channels.addStaff({ channelId, userId }), onSuccess: onClose, onError: (e) => setErr(apiErrText(e)) })
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chs-h">
      <div className="ng-head"><h2 id="chs-h">Người trực</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {q.data?.map((u) => <button key={u.id} type="button" className="voice-key ch-pick" disabled={add.isPending} onClick={() => add.mutate(u.id)}><div className="who"><b>{u.name}</b></div><Icon name="plus" /></button>)}
      {err && <p className="form-error" role="alert">{err}</p>}
    </div></div>
  )
}
