import type { MouseEvent } from 'react'
import { type IconName, Icon } from '../components/Icon.tsx'
import { BrandMark } from '../components/BrandMark.tsx'
import { navigate, todayPath, waitingPath } from '../lib/route.ts'
import type { Section } from '../settings/Settings.tsx'
import { badgeText } from '../notifications/useNotifications.ts'
import { AccountMenu, type OrgRole } from './AccountMenu.tsx'

export type RailArea = 'today' | 'waiting' | 'bot' | 'inbox' | 'admin' | 'routines' | 'memory' | 'skills' | 'kb' | 'apps' | 'tables' | 'workflows'
export interface RailProps {
  area: RailArea
  /** Bot Aris của người dùng: dấu aris dẫn về đó; chưa biết thì /app. */
  arisBotId?: string
  /** Bot hay nhóm mở gần nhất (/app/...): mục Bot dẫn về đó khi đang ở khu khác. Trên thanh dưới điện thoại không dùng. */
  botPath?: string
  /** Có kênh khách: số hội thoại Cần người; null thì không có mục. */
  inbox: { needs: number } | null
  role?: OrgRole
  me: { id?: string; name: string } | undefined
  theme: 'dark' | 'light'; onToggleTheme(): void
  /** Thông báo chung (NC15a): số chưa đọc, ngăn đang mở, bấm để bật tắt ngăn. */
  notices?: number; noticesOpen?: boolean; onNotices?(): void
  /** GĐ 1: số việc đang chờ ở hộp "Chờ bạn". */
  waiting?: number
  onSettings(s: Section): void
  onSignOut(): void
  /** 768–1023: nút mở cột danh sách trượt. */
  listOpen?: boolean; onList?(): void
}

export const canAdmin = (role?: OrgRole) => role === 'owner' || role === 'admin'
export const needsText = (n: number) => (n > 99 ? '99+' : String(n))
const go = (path: string) => (e: MouseEvent) => { e.preventDefault(); navigate(path) }

/**
 * Thanh icon 64px bên trái (khung Vịnh; GĐ 7 P1: Lịch việc, Memory, Skills và Kết nối là trang riêng). Mục đổi trang là liên kết có aria-current;
 * Cài đặt mở hộp Cài đặt. Quản trị chỉ hiện với chủ sở hữu và quản trị (chỉ ẩn giao diện, API tự kiểm quyền).
 */
export function NavRail(p: RailProps) {
  const home = p.arisBotId ? `/app/${p.arisBotId}` : '/app'
  // Đang ở khu đó thì bấm lại không đổi trang (Bot không nhảy sang bot đầu; trang riêng không bỏ mục đang mở).
  const stay = (a: RailArea) => a === 'today' || a === 'waiting' || a === 'bot' || a === 'routines' || a === 'memory' || a === 'kb' || a === 'skills' || a === 'apps' || a === 'tables' || a === 'workflows'
  const link = (area: RailArea, path: string, label: string, icon: IconName, badge = 0) => (
    <a className="rail-btn" href={path} aria-label={badge ? `${label}, ${badge} ${area === 'waiting' ? 'việc chờ' : 'cần người'}` : label} data-tip={label}
      aria-current={p.area === area ? 'page' : undefined} onClick={p.area === area && stay(area) ? (e) => e.preventDefault() : go(path)}>
      <Icon name={icon} />{badge > 0 && <span className="rail-badge num" aria-hidden="true">{needsText(badge)}</span>}
    </a>
  )
  const notices = p.notices ?? 0
  return (
    <nav className="rail" aria-label="Điều hướng chính">
      <a className="rail-home" href={home} aria-label="Về chat Aris" data-tip="Về chat Aris" onClick={go(home)}><BrandMark /><span aria-hidden="true">Aris</span></a>
      <div className="rail-items">
        {p.onList && <button type="button" className="rail-btn rail-list" aria-label="Danh sách" data-tip="Danh sách" aria-expanded={p.listOpen} onClick={p.onList}><Icon name="menu" /></button>}
        {link('today', todayPath(), 'Hôm nay', 'sun')}
        {link('waiting', waitingPath(), 'Chờ bạn', 'hand', p.waiting ?? 0)}
        {link('bot', p.botPath ?? '/app', 'Bot', 'bot')}
        {p.inbox && link('inbox', '/app/inbox', 'Hội thoại khách', 'inbox', p.inbox.needs)}
        <button type="button" className="rail-btn" aria-label={notices ? `Thông báo, ${notices} chưa đọc` : 'Thông báo'} data-tip="Thông báo"
          aria-expanded={p.noticesOpen} onClick={p.onNotices}>
          <Icon name="bell" />{notices > 0 && <span className="rail-badge alert num" aria-hidden="true">{badgeText(notices)}</span>}
        </button>
        {link('routines', '/app/routines', 'Lịch việc tự động', 'clock')}
        {link('memory', '/app/memory', 'Memory', 'book')}
        {link('kb', '/app/knowledge', 'Kho kiến thức', 'library')}
        {link('workflows', '/app/workflow', 'Workflow', 'flow')}
        {link('tables', '/app/tables', 'Bảng', 'table')}
        {link('apps', '/app/app-pages', 'Trang App', 'panel')}
        {link('skills', '/app/skills', 'Skills và Kết nối', 'apps')}
      </div>
      {canAdmin(p.role) && link('admin', '/admin', 'Quản trị', 'admin')}
      <button type="button" className="rail-btn" aria-label="Cài đặt" data-tip="Cài đặt" onClick={() => p.onSettings('account')}><Icon name="gear" /></button>
      <AccountMenu tip="Tài khoản" me={p.me} role={p.role} theme={p.theme} onSettings={() => p.onSettings('account')} onToggleTheme={p.onToggleTheme} onSignOut={p.onSignOut} />
    </nav>
  )
}
