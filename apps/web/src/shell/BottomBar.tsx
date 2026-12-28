import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { navigate, todayPath, waitingPath } from '../lib/route.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import type { Section } from '../settings/Settings.tsx'
import { badgeText } from '../notifications/useNotifications.ts'
import { canAdmin, needsText, type RailProps } from './NavRail.tsx'

const go = (path: string) => (e: MouseEvent) => { e.preventDefault(); navigate(path) }
/** Thanh dưới chỉ hiện ở màn danh sách: đang ở đúng khu đó thì bấm lại không thêm mục lịch sử (như `stay` của dải icon). */
const stayOr = (here: boolean, path: string) => (here ? (e: MouseEvent) => e.preventDefault() : go(path))

/** Thanh dưới điện thoại (< 768px): đúng 5 mục, chỉ hiện ở màn danh sách. Có kênh khách thì Khách lấy chỗ của Lịch việc.
 *  "Thêm" mở tấm từ dưới lên với các trang còn lại; đăng xuất ở Cài đặt → Tài khoản. */
export function BottomBar(p: RailProps) {
  const [more, setMore] = useState(false)
  const n = p.inbox?.needs ?? 0
  const w = p.waiting ?? 0
  return (
    <>
      <nav className="tabbar" aria-label="Điều hướng chính">
        <a className="tab-btn" href="/app" aria-current={p.area === 'bot' ? 'page' : undefined} onClick={stayOr(p.area === 'bot', '/app')}><Icon name="bot" /><span>Bot</span></a>
        <a className="tab-btn" href={todayPath()} aria-current={p.area === 'today' ? 'page' : undefined} onClick={stayOr(p.area === 'today', todayPath())}><Icon name="sun" /><span>Hôm nay</span></a>
        <a className="tab-btn" href={waitingPath()} aria-label={w ? `Chờ bạn, ${w} việc chờ` : 'Chờ bạn'} aria-current={p.area === 'waiting' ? 'page' : undefined} onClick={stayOr(p.area === 'waiting', waitingPath())}>
          <Icon name="hand" />{w > 0 && <span className="rail-badge num" aria-hidden="true">{needsText(w)}</span>}<span>Chờ bạn</span>
        </a>
        {p.inbox ? (
          <a className="tab-btn" href="/app/inbox" aria-label={n ? `Khách, ${n} cần người` : 'Khách'} aria-current={p.area === 'inbox' ? 'page' : undefined} onClick={go('/app/inbox')}>
            <Icon name="inbox" />{n > 0 && <span className="rail-badge num" aria-hidden="true">{needsText(n)}</span>}<span>Khách</span>
          </a>
        ) : <a className="tab-btn" href="/app/routines" aria-current={p.area === 'routines' ? 'page' : undefined} onClick={stayOr(p.area === 'routines', '/app/routines')}><Icon name="clock" /><span>Lịch việc</span></a>}
        <button type="button" className="tab-btn" aria-haspopup="dialog" aria-expanded={more} aria-current={(!!p.inbox && p.area === 'routines') || p.area === 'memory' || p.area === 'kb' || p.area === 'apps' || p.area === 'tables' || p.area === 'workflows' || p.area === 'skills' ? 'page' : undefined} onClick={() => setMore(true)}><Icon name="more" /><span>Thêm</span></button>
      </nav>
      {more && <MoreSheet area={p.area} routines={!!p.inbox} admin={canAdmin(p.role)} notices={p.notices ?? 0} onNotices={p.onNotices ?? (() => {})} onSettings={p.onSettings} onClose={() => setMore(false)} />}
    </>
  )
}

function MoreSheet({ area, routines, admin, notices, onNotices, onSettings, onClose }: { area: RailProps['area']; routines: boolean; admin: boolean; notices: number; onNotices(): void; onSettings(s: Section): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose })
  useEffect(() => { box.current?.querySelector<HTMLElement>('button')?.focus() }, [])
  const pick = (fn: () => void) => () => { onClose(); fn() }
  const page = (here: boolean, path: string) => pick(() => { if (!here) navigate(path) })
  return (
    <>
      <button type="button" className="sheet-scrim" aria-label="Đóng" tabIndex={-1} onClick={requestClose} />
      <div className="more-sheet" role="dialog" aria-modal="true" aria-label="Thêm" ref={box}>
        {routines && <button type="button" onClick={page(area === 'routines', '/app/routines')}><Icon name="clock" /><span>Lịch việc</span></button>}
        <button type="button" onClick={page(area === 'memory', '/app/memory')}><Icon name="book" /><span>Memory</span></button>
        <button type="button" onClick={page(area === 'kb', '/app/knowledge')}><Icon name="library" /><span>Kho kiến thức</span></button>
        <button type="button" onClick={page(area === 'workflows', '/app/workflow')}><Icon name="flow" /><span>Workflow</span></button>
        <button type="button" onClick={page(area === 'tables', '/app/tables')}><Icon name="table" /><span>Bảng</span></button>
        <button type="button" onClick={page(area === 'apps', '/app/app-pages')}><Icon name="panel" /><span>Trang App</span></button>
        <button type="button" onClick={page(area === 'skills', '/app/skills')}><Icon name="apps" /><span>Skills và Kết nối</span></button>
        {admin && <button type="button" onClick={pick(() => navigate('/admin'))}><Icon name="admin" /><span>Quản trị</span></button>}
        <button type="button" onClick={pick(onNotices)}><Icon name="bell" /><span>Thông báo</span>{notices > 0 && <span className="rail-badge alert num" aria-hidden="true">{badgeText(notices)}</span>}</button>
        <button type="button" onClick={pick(() => onSettings('account'))}><Icon name="gear" /><span>Cài đặt</span></button>
      </div>
    </>
  )
}
