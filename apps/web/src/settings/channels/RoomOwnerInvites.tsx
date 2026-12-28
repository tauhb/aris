import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ROOM_OWNER_TEXT } from '@aris/contracts'
import { useRpc } from '../../lib/rpc.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

/**
 * GĐ 6E3 (bản vẽ e3-nhan-chu-phong-*, dt-e3-nhan-chu-phong-*): mỗi phòng mình được chọn làm chủ phòng là một khối,
 * khuôn khối cạnh bên. `channelId` lọc theo kênh (trang chi tiết); `hideIds` bỏ các kênh đã có trang riêng hiện khối (danh sách Kênh).
 */
export function RoomOwnerInvites({ channelId, hideIds }: { channelId?: string; hideIds?: string[] }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const q = useQuery({ queryKey: ['room-owner-invites'], queryFn: () => rpc.channels.roomOwnerInvites() })
  const [err, setErr] = useState<string | null>(null)
  const done = { onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: ['room-owner-invites'] }); void qc.invalidateQueries({ queryKey: ['member-groups'] }) }, onError: (e: unknown) => setErr(apiErrText(e)) }
  const accept = useMutation({ mutationFn: (roomId: string) => rpc.channels.acceptRoomOwner({ roomId }), ...done })
  const decline = useMutation({ mutationFn: (roomId: string) => rpc.channels.declineRoomOwner({ roomId }), ...done })
  const rows = (q.data ?? []).filter((r) => (channelId === undefined || r.channelId === channelId) && !(r.channelId && hideIds?.includes(r.channelId)))
  if (!rows.length) return null
  const busy = accept.isPending || decline.isPending
  return (
    <>
      {rows.map((r) => (
        <div key={r.roomId} className="block ch-block ch-invite">
          <h3 className="ch-invite-t">{ROOM_OWNER_TEXT.invite(r.title)}</h3>
          <p className="kn-note">{ROOM_OWNER_TEXT.explain}</p>
          <div className="ch-invite-end">
            <button type="button" className="kn-btn" disabled={busy} onClick={() => decline.mutate(r.roomId)}>{ROOM_OWNER_TEXT.decline}</button>
            <button type="button" className="kn-btn primary" disabled={busy} onClick={() => accept.mutate(r.roomId)}>{ROOM_OWNER_TEXT.accept}</button>
          </div>
        </div>
      ))}
      {err && <p className="form-error" role="alert">{err}</p>}
    </>
  )
}
