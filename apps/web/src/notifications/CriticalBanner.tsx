import { useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { useNotifications } from './useNotifications.ts'

const KEY = 'aris.banner.hidden'
const hiddenIds = (): string[] => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as string[] } catch { return [] } }

export function CriticalBanner() {
  const { critical } = useNotifications()
  const [hidden, setHidden] = useState<string[]>(hiddenIds)
  const open = critical.filter((n) => !hidden.includes(n.id))
  const top = open[0]
  if (!top) return null
  const act = top.actions[0]
  const hide = () => { const next = [...hidden, ...open.map((n) => n.id)]; setHidden(next); try { sessionStorage.setItem(KEY, JSON.stringify(next)) } catch { /* trình duyệt chặn lưu: chỉ ẩn trong lần xem này */ } }
  return (
    <div className="nt-banner" role="alert">
      <Icon name="warn" />
      <span className="nt-banner-main"><b>{top.title}</b><span>{top.body}</span></span>
      {open.length > 1 && <span className="nt-banner-more">+{open.length - 1} cảnh báo khác</span>}
      {act?.link && <a className="btn-primary nt-banner-act" href={act.link} onClick={(e) => { e.preventDefault(); navigate(act.link!) }}>{act.label}</a>}
      <button type="button" className="icon-btn" aria-label="Ẩn trong phiên này" onClick={hide}><Icon name="x" /></button>
    </div>
  )
}
