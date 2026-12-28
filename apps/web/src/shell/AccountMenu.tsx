import { useEffect, useRef } from 'react'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { usePopover } from '../lib/usePopover.ts'

export type OrgRole = 'owner' | 'admin' | 'member'
export const ROLE_TEXT: Record<OrgRole, string> = { owner: 'Chủ sở hữu', admin: 'Quản trị', member: 'Thành viên' }

/**
 * Menu tài khoản: bấm avatar ở chân dải icon (hay mục Tài khoản ở thanh dưới điện thoại).
 * Hai dòng đầu (tên, vai trò) không bấm; Cài đặt; Quản trị công ty (chỉ chủ sở hữu và quản trị); đổi giao diện; Đăng xuất.
 */
export function AccountMenu({ me, role, theme, caption, tip, onSettings, onToggleTheme, onSignOut }: {
  me: { id?: string; name: string } | undefined; role?: OrgRole; theme?: 'dark' | 'light'
  /** Nhãn dưới avatar (thanh dưới điện thoại). */
  caption?: string
  /** Tooltip của nút (dải icon). */
  tip?: string
  onSettings: () => void; onToggleTheme?: () => void; onSignOut?: () => void
}) {
  const pop = usePopover()
  const btn = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const name = me?.name ?? ''
  useEffect(() => { if (pop.open) box.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus() }, [pop.open])
  const pick = (fn: () => void) => { pop.setOpen(false); fn() }
  const keys = (e: React.KeyboardEvent) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(at + 1) % items.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(at - 1 + items.length) % items.length]?.focus() }
    else if (e.key === 'Escape') { e.preventDefault(); pop.setOpen(false); btn.current?.focus() }
  }
  return (
    <div className="account-wrap" ref={pop.ref}>
      <button type="button" ref={btn} className={caption ? 'account tab-btn' : 'account'} aria-label={`Tài khoản ${name}`} data-tip={tip} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Avatar id={me?.id ?? name} name={name || '?'} />{caption && <span>{caption}</span>}
      </button>
      {pop.open && (
        <div className="acct-menu" role="menu" aria-label="Tài khoản" ref={box} onKeyDown={keys}>
          <div className="acct-who"><b>{name}</b>{role && <small>{ROLE_TEXT[role]}</small>}</div>
          <hr className="menu-sep" />
          <button type="button" role="menuitem" onClick={() => pick(onSettings)}><Icon name="panel" /><span>Cài đặt</span></button>
          {(role === 'owner' || role === 'admin') && <button type="button" role="menuitem" onClick={() => pick(() => navigate('/admin'))}><Icon name="shield" /><span>Quản trị công ty</span></button>}
          {onToggleTheme && <button type="button" role="menuitem" onClick={() => pick(onToggleTheme)}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /><span>{theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}</span></button>}
          {onSignOut && <button type="button" role="menuitem" onClick={() => pick(onSignOut)}><Icon name="logout" /><span>Đăng xuất</span></button>}
        </div>
      )}
    </div>
  )
}
