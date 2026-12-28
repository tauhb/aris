import { useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

/** Chỉ người nối kênh bỏ chặn được (canEdit); người trực chỉ xem. */
export function BlockedDialog({ channelId, canEdit, onClose }: { channelId: string; canEdit: boolean; onClose(): void }) {
  const rpc = useRpc()
  const [err, setErr] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['channel-blocked', channelId], queryFn: () => rpc.channels.blocked({ channelId }) })
  const unblock = useMutation({ mutationFn: (contactId: string) => rpc.channels.unblock({ contactId }), onSuccess: () => { setErr(null); void q.refetch() }, onError: (e) => setErr(apiErrText(e)) })
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chb-h">
      <div className="ng-head"><h2 id="chb-h">Danh sách chặn</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {q.data && !q.data.length && <p className="group-empty">Chưa chặn ai.</p>}
      {q.data?.map((c) => (
        <div key={c.contactId} className="voice-key"><div className="who"><b>{c.name}</b></div>
          {canEdit && <button type="button" className="kn-btn" disabled={unblock.isPending} onClick={() => unblock.mutate(c.contactId)}>Bỏ chặn</button>}</div>
      ))}
      {err && <p className="form-error" role="alert">{err}</p>}
    </div></div>
  )
}
