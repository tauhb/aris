import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { Mascot } from '../components/Mascot.tsx'
import { useRpc } from '../lib/rpc.ts'
import { Dialog } from './SkillReview.tsx'
import type { Dept, Member, PeopleBot } from './util.ts'

/** Hộp "Chuyển chủ bot X" (admin-chuyen-chu-*): chọn chủ mới, khối "Khi chuyển" tính từ transferPreview. */
export function TransferBot({ bot, members, departments, onClose }: { bot: PeopleBot; members: Member[]; departments: Dept[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [to, setTo] = useState('')
  const next = members.find((m) => m.userId === to)
  const preview = useQuery({ queryKey: ['admin', 'transfer-preview', bot.id, to], queryFn: () => rpc.admin.bots.transferPreview({ botId: bot.id, newOwnerId: to }), enabled: !!next })
  const go = useMutation({ mutationFn: () => rpc.admin.bots.transfer({ botId: bot.id, newOwnerId: to }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  const p = preview.data
  const old = bot.ownerName
  const deptNames = (m: Member) => departments.filter((d) => m.departmentIds.includes(d.id)).map((d) => d.name).join(', ')
  return (
    <Dialog labelId={id} title={<span className="adm-dlg-bot"><Mascot id={bot.mascot} size={30} />{`Chuyển chủ bot ${bot.name}`}</span>} sub={`Space ${bot.spaceName} · chủ hiện tại ${old}`} busy={go.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={go.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!next || !p || go.isPending} onClick={() => go.mutate()}>{next ? `Chuyển cho ${next.name}` : 'Chuyển chủ'}</button>
      </>}>
      <div className="adm-form">
        <label htmlFor={`${id}-o`}>Chủ mới</label>
        <select id={`${id}-o`} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Chọn người</option>
          {members.filter((m) => m.userId !== bot.ownerId).map((m) => <option key={m.userId} value={m.userId}>{[`${m.name} ${m.email}`, deptNames(m)].filter(Boolean).join(' · ')}</option>)}
        </select>
      </div>
      {preview.isError && <p className="form-error" role="alert">{(preview.error as Error).message}</p>}
      {next && p && (
        <div className="adm-after adm-when" aria-live="polite">
          <b>Khi chuyển</b>
          <ul>
            {p.removeConnections.map((c) => <li key={`${c.label}-${c.account}`}><Icon name="apps" /><span>{`Gỡ ${c.label} cá nhân của ${old} (${c.account})`}</span></li>)}
            {p.removeSkills.length > 0 && <li><Icon name="book" /><span>{`Gỡ ${p.removeSkills.length} skill cá nhân của ${old}`}<span className="adm-faint">{`: ${p.removeSkills.join(', ')}`}</span></span></li>}
            <li><Icon name="check" /><span>{p.joinSpace ? `Thêm ${next.name} vào space ${p.spaceName}` : `${next.name} đã ở space ${p.spaceName}`}</span></li>
            <li><Icon name="check" /><span>Giữ skill công ty, kết nối chung, lịch việc</span></li>
          </ul>
        </div>
      )}
      {go.error && <p className="form-error" role="alert">{(go.error as Error).message}</p>}
    </Dialog>
  )
}
