import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import '../styles/bot-caps.css'
import { BotSkillPicker } from './BotSkillPicker.tsx'
import { BotSkillsEffective, type SkillsView } from './BotSkillsEffective.tsx'
import { PanelSec } from './PanelSec.tsx'

type CapSkill = SkillsView['assigned'][number]
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

function Sub({ s }: { s: CapSkill }) {
  if (s.reason === 'mandatory') return <span className="bsk-sub"><Icon name="lock" /> <b>Bắt buộc</b> · Công ty · không gỡ được</span>
  if (s.source === 'plugin') return <span className="bsk-sub"><b>Plugin</b> · {s.pluginName ?? 'plugin'}</span>
  if (s.ownerKind === 'org') return <span className="bsk-sub"><b>Công ty</b> · {s.scopeText}</span>
  if (s.source === 'bot') return <span className="bsk-sub"><b>Bot tạo</b> · Của tôi · {s.scopeText}</span>
  return <span className="bsk-sub"><b>Của tôi</b> · {s.scopeText}</span>
}

/** Ngăn bot → Skills (bản vẽ B1): công tắc Chỉ dùng skill được gán, danh sách được gán, Gán skill, xem trước bộ hiệu lực. */
export function BotSkills({ bot, readOnly }: { bot: { id: string; name: string; mascot?: string }; readOnly: boolean }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const key = ['bot-skills', bot.id]
  const q = useQuery({ queryKey: key, queryFn: () => rpc.botCaps.skills({ botId: bot.id }) })
  const [dlg, setDlg] = useState<'pick' | 'effective' | null>(null)
  const put = (v: SkillsView) => qc.setQueryData(key, v)
  const setSkills = useMutation({ mutationFn: (skillIds: string[]) => rpc.botCaps.setSkills({ botId: bot.id, skillIds }), onSuccess: put })
  const setOnly = useMutation({ mutationFn: (on: boolean) => rpc.botCaps.setSkillsOnly({ botId: bot.id, on }), onSuccess: put })
  const v = q.data
  const manual = v?.assigned.filter((s) => s.reason === 'assigned') ?? []
  const must = v?.assigned.filter((s) => s.reason === 'mandatory') ?? []
  const canEdit = !readOnly && !!v?.canEdit
  const locked = manual.length === 0
  const err = setSkills.error ?? setOnly.error
  return (
    <PanelSec title="Skills">
      <div className="bcap">
        {q.isError && <p className="form-error small" role="alert">Không đọc được skill của bot. Mở lại ngăn để thử lại.</p>}
        {v && (<>
          <div className={locked ? 'bc-sw is-locked' : 'bc-sw'}>
            <div className="bc-sw-t">
              <span className="bc-sw-h" id={`sk-sw-${bot.id}`}>Chỉ dùng skill được gán</span>
              <span className="bc-sw-d">{locked ? 'Khoá vì chưa gán skill nào. Gán skill đầu tiên thì công tắc tự bật.'
                : v.only ? `Đang bật: ${bot.name} chỉ dùng skill được gán, cộng skill bắt buộc và Bộ Office.`
                : `Đang tắt: ${bot.name} dùng skill được gán và mọi skill dùng chung có hiệu lực ở space ${v.spaceName}.`}</span>
            </div>
            {locked && <Icon name="lock" />}
            <button type="button" role="switch" className="bc-switch" aria-checked={v.only} aria-label="Chỉ dùng skill được gán"
              disabled={!canEdit || locked || setOnly.isPending} onClick={() => setOnly.mutate(!v.only)} />
          </div>
          <span className="bc-label">{manual.length > 0 ? `Được gán ${manual.length} · bắt buộc ${must.length}` : 'Được gán'}</span>
          <div className="bc-card">
            {manual.length === 0 && <p className="bc-empty">Chưa gán skill nào. {bot.name} tự chọn trong {v.sharedCount} skill dùng chung có hiệu lực ở space {v.spaceName}.</p>}
            {[...manual, ...must].map((s) => (
              <div key={s.id} className="bsk-row">
                <span className="kn-ic"><Icon name="book" /></span>
                <span className="kn-text"><span className="bsk-name">{s.name}</span><Sub s={s} /></span>
                {s.reason === 'mandatory'
                  ? <span className="bsk-lock" title="Bắt buộc, quản trị đặt"><Icon name="lock" /></span>
                  : canEdit && <button type="button" className="kn-act" aria-label={`Gỡ ${s.name}`} disabled={setSkills.isPending}
                    onClick={() => setSkills.mutate(manual.filter((x) => x.id !== s.id).map((x) => x.id))}>Gỡ</button>}
              </div>
            ))}
          </div>
          {canEdit && (
            <button type="button" className={locked ? 'btn-primary bc-assign' : 'ghost bc-assign'} onClick={() => setDlg('pick')}>
              {!locked && <Icon name="plus" />}Gán skill</button>
          )}
          <div className="bc-preview">
            <b>{bot.name} đang dùng {v.effective.length} skill</b>
            <span>{[manual.length > 0 && `${manual.length} skill được gán`, !v.only && `${v.sharedCount} skill dùng chung có hiệu lực ở ${v.spaceName}`, `${must.length} skill bắt buộc`, `Bộ Office ${v.builtinCount} skill`].filter(Boolean).join(', ')}.</span>
            {v.only && v.hidden.length > 0 && <span>+{v.hidden.length} skill dùng chung đang ẩn vì công tắc bật.</span>}
            <button type="button" className="bc-link" onClick={() => setDlg('effective')}>Xem danh sách</button>
          </div>
        </>)}
        {!!err && <p className="form-error small" role="alert">{errText(err)}</p>}
      </div>
      {dlg === 'pick' && <BotSkillPicker bot={bot} assignedIds={manual.map((s) => s.id)} onSaved={put} onClose={() => setDlg(null)} />}
      {dlg === 'effective' && v && <BotSkillsEffective bot={bot} view={v} onClose={() => setDlg(null)} />}
    </PanelSec>
  )
}
