import '../../styles/inbox.css'
import { Fragment, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChannelDetailT, MemberGroupT, RoomPatchT } from '@aris/contracts'
import { Avatar } from '../../components/Avatar.tsx'
import { ROOM_OWNER_TEXT } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { autoLabel } from '../../inbox/labels.ts'
import { RoomFields } from '../../inbox/RoomFields.tsx'
import { apiErrText } from '../ApiKeyDialog.tsx'

/**
 * Cài đặt → Kênh → kênh Slack/Lark Thành viên: "Nhóm bot đang ở" (bản vẽ e3-nhom-thanh-vien-*, dt-e3-nhom-thanh-vien-*). Nhóm bật Phòng mở thêm dòng thụt vào:
 * Chủ phòng, chế độ nghe, Cài đặt phòng. Chọn "Mọi tin" hỏi "Cho bot đọc mọi tin?" (khuôn hộp "Bật chế độ Thành viên?"). Chỉ người nối bật/tắt Phòng, đổi chủ phòng và đổi chế độ nghe.
 */
export function MemberGroups({ d }: { d: ChannelDetailT }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ['member-groups', d.id]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.channels.memberGroups({ channelId: d.id }) })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get(), staleTime: 60_000 })
  const [err, setErr] = useState<string | null>(null)
  const [ask, setAsk] = useState<MemberGroupT | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const done = { onSuccess: () => { setErr(null); void qc.invalidateQueries({ queryKey: key }) }, onError: (e: unknown) => setErr(apiErrText(e)) }
  const toggle = useMutation({ mutationFn: (p: { threadId: string; enabled: boolean; ownerId?: string }) => rpc.channels.setRoom({ channelId: d.id, ...p }), ...done })
  const patch = useMutation({ mutationFn: (p: { roomId: string; patch: RoomPatchT }) => rpc.channels.roomUpdate(p), ...done })
  const unmark = useMutation({ mutationFn: (p: { threadId: string; contactId: string }) => rpc.channels.markAutomated({ ...p, automated: false }), ...done })
  const owners = d.links
  const defOwner = owners.find((o) => o.userId === me.data?.user.id)?.userId ?? owners[0]?.userId
  const busy = toggle.isPending || patch.isPending
  const sheet = q.data?.find((g) => g.threadId === open && g.room)
  return (
    <>
      <h3 className="ch-sub">Nhóm bot đang ở</h3>
      <div className="block ch-block">
        {q.isPending && <p className="psec-empty">Đang tải…</p>}
        {q.data && !q.data.length && <p className="psec-empty">Chưa có nhóm nào. Nhóm hiện ở đây sau tin đầu tiên trong nhóm.</p>}
        {q.data?.map((g) => (
          <Fragment key={g.threadId}>
            <div className="switch-row ch-line">
              <span className="t ch-group">{g.title}</span>
              <span className="ch-room-l">Phòng</span>
              <input type="checkbox" className="switch" role="switch" aria-label={`Phòng ${g.title}`} checked={!!g.room} aria-checked={!!g.room} disabled={!d.canEdit || busy || (!g.room && !defOwner)}
                onChange={(e) => toggle.mutate({ threadId: g.threadId, enabled: e.target.checked, ...(e.target.checked && defOwner ? { ownerId: defOwner } : {}) })} />
            </div>
            {g.room && (
              <>
                <div className="ch-line ch-indent"><span className="l" id={`own-${g.threadId}`}>Chủ phòng</span>
                  {g.room.owner && !g.room.ownerAccepted && <span className="ch-wait">{ROOM_OWNER_TEXT.pending}</span>}
                  <span className="ch-bot-select">
                    {g.room.owner && <Avatar id={g.room.owner.id} name={g.room.owner.name} />}
                    <select aria-labelledby={`own-${g.threadId}`} value={g.room.owner?.id ?? ''} disabled={!d.canEdit || busy} onChange={(e) => patch.mutate({ roomId: g.room!.id, patch: { ownerId: e.target.value } })}>
                      {/* Chưa có chủ phòng (từ chối, mất chủ): option rỗng khoá — không hiện nhầm người đầu danh sách, chọn người đó vẫn bắn onChange. */}
                      {!g.room.owner && <option value="" disabled>{ROOM_OWNER_TEXT.none}</option>}
                      {owners.map((o) => <option key={o.userId} value={o.userId}>{o.name}</option>)}
                    </select>
                  </span>
                </div>
                <div className="ch-line ch-indent"><span className="l" id={`ls-${g.threadId}`}>Chế độ nghe</span>
                  <fieldset className="seg" aria-labelledby={`ls-${g.threadId}`}>
                    {(['mention', 'all'] as const).map((v) => (
                      <button key={v} type="button" aria-pressed={g.room!.listen === v} disabled={!d.canEdit || busy}
                        onClick={() => { if (g.room!.listen === v) return; if (v === 'all') setAsk(g); else patch.mutate({ roomId: g.room!.id, patch: { listen: v } }) }}>{v === 'mention' ? 'Chỉ khi được nhắc' : 'Mọi tin'}</button>
                    ))}
                  </fieldset>
                </div>
                <button type="button" className="ch-line ch-indent ch-link" onClick={() => setOpen(g.threadId)}><span className="l">Cài đặt phòng</span><span className="v">{autoLabel(g.room)}</span><Icon name="chevron" /></button>
              </>
            )}
          </Fragment>
        ))}
      </div>
      {err && <p className="form-error" role="alert">{err}</p>}
      {ask?.room && (
        <div className="ng-overlay"><div className="ng kn-dlg" role="alertdialog" aria-modal="true" aria-labelledby="rl-h">
          <div className="ng-head"><h2 id="rl-h">Cho bot đọc mọi tin?</h2></div>
          <p className="kn-note">Bot sẽ nhắn vào {ask.title} rằng bot đọc mọi tin trong nhóm.</p>
          <div className="kn-end">
            <button type="button" className="kn-btn" onClick={() => setAsk(null)}>Huỷ</button>
            <button type="button" className="kn-btn primary" disabled={patch.isPending} onClick={() => patch.mutate({ roomId: ask.room!.id, patch: { listen: 'all' } }, { onSettled: () => setAsk(null) })}>Bật</button>
          </div>
        </div></div>
      )}
      {sheet?.room && (
        <div className="ng-overlay"><div className="ng kn-dlg ch-room-dlg" role="dialog" aria-modal="true" aria-labelledby="rs-h">
          <div className="ng-head"><h2 id="rs-h">Cài đặt phòng</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={() => setOpen(null)}><Icon name="x" /></button></div>
          <RoomFields room={sheet.room} busy={busy} listen={false} onPatch={(p) => patch.mutate({ roomId: sheet.room!.id, patch: p })} onUnmark={(contactId) => unmark.mutate({ threadId: sheet.threadId, contactId })} />
        </div></div>
      )}
    </>
  )
}
