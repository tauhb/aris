import { useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { fmtDay } from '../lib/time.ts'
import type { Rpc } from '../lib/rpc.ts'
import { CapsDialog } from './CapsDialog.tsx'

export type SkillsView = Awaited<ReturnType<Rpc['botCaps']['skills']>>
type CapSkill = SkillsView['assigned'][number]

const SHARED_SHOWN = 4

/** Lý do một skill dùng chung khớp với bot (B1d). */
function whyText(s: CapSkill, botName: string, ownerName: string): string {
  if (s.ownerKind === 'user') return `Của ${s.authorName ?? ownerName} · ${s.scopeText}`
  if (s.match?.kind === 'department') return `khớp vì ${ownerName} thuộc phòng ${s.match.name}`
  if (s.match?.kind === 'space') return `khớp vì ${botName} ở space ${s.match.name}`
  return 'Toàn công ty'
}

/** Hộp chỉ xem "Bot đang dùng N skill" (bản vẽ B1d): được gán, bắt buộc, có sẵn, dùng chung. */
export function BotSkillsEffective({ bot, view, onClose }: { bot: { name: string; mascot?: string }; view: SkillsView; onClose(): void }) {
  const [all, setAll] = useState(false)
  const assigned = view.effective.filter((s) => s.reason === 'assigned')
  const mandatory = view.effective.filter((s) => s.reason === 'mandatory')
  const shared = view.only ? view.hidden : view.effective.filter((s) => s.reason === 'org' || s.reason === 'own')
  const ownerName = view.effective.concat(view.hidden).find((s) => s.reason === 'own' && s.authorName)?.authorName ?? 'chủ bot'
  const shown = all ? shared : shared.slice(0, SHARED_SHOWN)
  return (
    <CapsDialog title={`${bot.name} đang dùng ${view.effective.length} skill`} mascot={bot.mascot} onClose={onClose}
      sub={`Space ${view.spaceName}${view.only ? ' · công tắc "Chỉ dùng skill được gán" đang bật' : ''}`}>
      {assigned.length > 0 && (
        <section className="bc-grp"><h3>Được gán · {assigned.length}</h3>
          <div className="bc-list">{assigned.map((s) => (
            <div key={s.id} className="bc-item"><span className="bsk-name">{s.name}</span>
              <span className="bsk-sub"><b>{s.ownerKind === 'org' ? 'Công ty' : s.source === 'bot' ? 'Bot tạo' : 'Của tôi'}</b>{s.scopeText && ` · ${s.scopeText}`}
                {' · '}<span>{s.assigned?.byName ? `Gán bởi ${s.assigned.byName} · ${fmtDay(new Date(s.assigned.at))}` : `Bot tạo · ${s.assigned ? fmtDay(new Date(s.assigned.at)) : ''}`}</span></span></div>
          ))}</div></section>
      )}
      {mandatory.length > 0 && (
        <section className="bc-grp"><h3>Bắt buộc · {mandatory.length}</h3>
          <div className="bc-list">{mandatory.map((s) => (
            <div key={s.id} className="bc-item"><span className="bsk-name">{s.name}</span>
              <span className="bsk-sub"><Icon name="lock" /> <b>Bắt buộc</b> · Toàn công ty · quản trị đặt</span></div>
          ))}</div></section>
      )}
      <section className="bc-grp"><h3>Có sẵn · {view.builtinCount}</h3>
        <div className="bc-list"><div className="bc-item"><span className="bsk-name plain">Bộ Office · {view.builtinCount} skill</span>
          <span className="bsk-sub"><b>Có sẵn</b> · mọi bot, mọi space</span></div></div></section>
      {shared.length > 0 && (
        <section className="bc-grp"><h3>Dùng chung · {shared.length}{view.only && <span className="bc-dim"> · đang ẩn vì công tắc bật</span>}</h3>
          <div className={view.only ? 'bc-list is-off' : 'bc-list'}>
            {shown.map((s) => (
              <div key={s.id} className="bc-item"><span className="bsk-name">{s.name}</span>
                <span className="bsk-sub"><b>{s.ownerKind === 'org' ? 'Công ty' : 'Của tôi'}</b> · <span>{whyText(s, bot.name, ownerName)}</span></span></div>
            ))}
            {!all && shared.length > SHARED_SHOWN && (
              <button type="button" className="bc-more" onClick={() => setAll(true)}>
                <span>và {shared.length - SHARED_SHOWN} skill khác</span><span className="bc-more-go">Xem</span></button>
            )}
          </div></section>
      )}
    </CapsDialog>
  )
}
