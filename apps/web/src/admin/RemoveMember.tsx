import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { Dialog } from './SkillReview.tsx'
import type { Member } from './util.ts'

/** Hộp "Gỡ X khỏi công ty": nói rõ điều sẽ xảy ra, chọn người nhận khi người đi còn đứng tên bot, space hay kênh. */
export function RemoveMember({ member, members, onClose }: { member: Member; members: Member[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [to, setTo] = useState('')
  const preview = useQuery({ queryKey: ['admin', 'remove-preview', member.userId], queryFn: () => rpc.admin.members.removePreview({ userId: member.userId }), gcTime: 0 })
  const go = useMutation({
    mutationFn: () => rpc.admin.members.remove({ userId: member.userId, ...(preview.data?.needsReceiver ? { receiverId: to } : {}) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() },
  })
  const p = preview.data
  const names = (list: Array<{ name: string }>) => list.map((x) => x.name).join(', ')
  return (
    <Dialog labelId={id} title={`Gỡ ${member.name} khỏi công ty`} sub={member.email} busy={go.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={go.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-danger" disabled={!p || (p.needsReceiver && !to) || go.isPending} onClick={() => go.mutate()}>{`Gỡ ${member.name}`}</button>
      </>}>
      {preview.isError && <p className="form-error" role="alert">{(preview.error as Error).message}</p>}
      {!p && !preview.isError && <p className="adm-note">Đang tải…</p>}
      {p?.needsReceiver && (
        <div className="adm-form">
          <label htmlFor={`${id}-r`}>Người nhận</label>
          <select id={`${id}-r`} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Chọn người</option>
            {members.filter((m) => m.userId !== member.userId).map((m) => <option key={m.userId} value={m.userId}>{`${m.name} ${m.email}`}</option>)}
          </select>
        </div>
      )}
      {p && (
        <div className="adm-after adm-when">
          <b>Khi gỡ</b>
          <ul>
            <li><Icon name="x" /><span>Mất quyền vào công ty ngay: bị đăng xuất; khoá API, link chia sẻ, thiết bị và tài khoản chat đã gắn ngừng.</span></li>
            <li><Icon name="x" /><span>Bot trong space Cá nhân ngừng chạy. Dữ liệu vẫn giữ; mời lại thì phải bật lại lịch, workflow, kết nối và kênh.</span></li>
            {p.bots.length > 0 && <li><Icon name="check" /><span>{`Chuyển ${p.bots.length} bot cho người nhận`}<span className="adm-faint">{`: ${names(p.bots)}`}</span></span></li>}
            {p.spaces.length > 0 && <li><Icon name="check" /><span>{`Chuyển quyền chủ ${p.spaces.length} space`}<span className="adm-faint">{`: ${names(p.spaces)}`}</span></span></li>}
            {p.channels.length > 0 && <li><Icon name="check" /><span>{`Chuyển ${p.channels.length} kênh`}<span className="adm-faint">{`: ${names(p.channels)}`}</span></span></li>}
            {p.sharedConnections > 0 && <li><Icon name="apps" /><span>{`Tắt ${p.sharedConnections} kết nối dùng chung của họ`}</span></li>}
            {p.workflows > 0 && <li><Icon name="x" /><span>{`Tắt ${p.workflows} workflow đang chạy dưới tên họ`}</span></li>}
            {p.closedChannels.map((c) => <li key={c.id}><Icon name="x" /><span>{`Zalo cá nhân ${c.name} bị ngắt, hội thoại được giữ nhưng không ai trong công ty xem được`}</span></li>)}
            {p.pausedMachines > 0 && <li><Icon name="x" /><span>{`Tạm dừng ${p.pausedMachines} máy dùng chung`}</span></li>}
            {p.webhooks.length > 0 && <li><Icon name="key" /><span>{`${p.webhooks.length} webhook vẫn bật, nên đổi khoá`}<span className="adm-faint">{`: ${names(p.webhooks)}`}</span></span></li>}
            {p.companyModelKeys > 0 && <li><Icon name="key" /><span>{`${p.companyModelKeys} khoá model họ thêm cho công ty vẫn chạy`}</span></li>}
          </ul>
        </div>
      )}
      {go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </Dialog>
  )
}
