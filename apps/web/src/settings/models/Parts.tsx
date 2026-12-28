import type { ReactNode } from 'react'
import { Icon } from '../../components/Icon.tsx'

export type Scope = 'org' | 'personal'

export function Head({ title, sum, action, back }: { title: ReactNode; sum?: ReactNode; action?: ReactNode; back?: { label: string; onClick: () => void } }) {
  return (<>
    {back && <button type="button" className="back" onClick={back.onClick}><Icon name="back" />{back.label}</button>}
    <div className="st-head"><div><h2>{title}</h2>{sum && <p className="sum">{sum}</p>}</div>{action}</div>
  </>)
}

export function ScopePicker({ scope, allowPersonal, orgNote, onScope }: { scope: Scope | null; allowPersonal: boolean; orgNote: string; onScope: (s: Scope) => void }) {
  return (
    <fieldset className="scope-list">
      <legend>Dùng cho</legend>
      <label><input type="radio" name="mdl-scope" checked={scope === 'org'} onChange={() => onScope('org')} /><span className="t">Cho cả công ty</span><span className="d">Mọi bot trong công ty chọn được. {orgNote}</span></label>
      <label className={allowPersonal ? undefined : 'off'}><input type="radio" name="mdl-scope" checked={scope === 'personal'} disabled={!allowPersonal} onChange={() => onScope('personal')} /><span className="t">Chỉ cho tôi</span><span className="d">{allowPersonal ? 'Chỉ bot trong space Cá nhân của bạn dùng được.' : 'Công ty đang tắt nhà cung cấp riêng.'}</span></label>
    </fieldset>
  )
}
