import { useEffect, useRef } from 'react'
import { MOVED_SETTINGS, replaceRoute } from '../lib/route.ts'
import { openSettings, useSettingsValue } from '../lib/settings-param.ts'
import { type IconName, Icon } from '../components/Icon.tsx'
import { Account } from './Account.tsx'
import { MembersMoved } from './AdminLinkRow.tsx'
import { Approvals } from './Approvals.tsx'
import { Archived } from './Archived.tsx'
import { Channels } from './Channels.tsx'
import { Computers } from './Computers.tsx'
import { General } from './General.tsx'
import { Models } from './Models.tsx'
import { ApiKeys } from './ApiKeys.tsx'
import { Secrets } from './Secrets.tsx'
import { NotificationSettings } from './Notifications.tsx'
import { Spaces } from './Spaces.tsx'
import { Usage } from './Usage.tsx'
import { Voice } from './Voice.tsx'

export type Section = 'account' | 'general' | 'models' | 'voice' | 'channels' | 'usage' | 'members' | 'spaces' | 'secrets' | 'api-keys' | 'computers' | 'approvals' | 'archived' | 'notifications'
export const SETTINGS_NAV: Array<[Section, string, IconName]> = [['account', 'Tài khoản', 'key'], ['general', 'Chung', 'sliders'], ['models', 'Models', 'bot'], ['voice', 'Voice', 'speaker'], ['notifications', 'Thông báo', 'bell'], ['channels', 'Kênh', 'inbox'], ['usage', 'Usage', 'activity'], ['spaces', 'Space', 'space'], ['secrets', 'Bí mật', 'lock'], ['api-keys', 'Khoá API', 'key'], ['computers', 'Máy tính', 'monitor'], ['approvals', 'Duyệt', 'shield'], ['archived', 'Đã lưu trữ', 'box']]

export function useSettingsParam(): [Section | null, (s: Section | null) => void] {
  const v = useSettingsValue('settings')
  // GĐ 7 P1: Skills, Kết nối, Memory, Lịch việc đã thành trang riêng; ?settings= cũ (link trong tin, email, e2e) chuyển sang trang đó, giữ tham số khác (?skill=).
  useEffect(() => {
    const to = v ? MOVED_SETTINGS[v] : undefined
    if (!to) return
    const q = new URLSearchParams(location.search)
    q.delete('settings')
    const s = q.toString()
    replaceRoute(`${to}${s ? `?${s}` : ''}`)
  }, [v])
  // 'members' không còn trong SETTINGS_NAV nhưng ?settings=members cũ vẫn mở được (hiện dòng Quản trị công ty).
  return [v === 'members' || SETTINGS_NAV.some(([k]) => k === v) ? (v as Section) : null, (s) => openSettings(s)]
}

export function Settings({ section, onClose, onSection, onSignOut }: { section: Section; onClose: () => void; onSection?: (s: Section) => void; onSignOut?: () => void }) {
  const nav = useRef<HTMLElement>(null)
  // Màn hẹp: mục là một dải ngang cuộn được; mở thẳng một mục (?settings=computers) hay đổi mục thì cuộn mục đang chọn vào tầm nhìn.
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>(`[data-section="${section}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [section])
  return (
    <div className="settings-overlay" role="dialog" aria-modal="true" aria-label="Cài đặt">
      <div className="settings">
        <header className="settings-top">
          <button type="button" className="icon-btn" aria-label="Quay lại" onClick={onClose}><Icon name="back" /></button>
          <span className="settings-top-t">Cài đặt</span>
        </header>
        <nav className="settings-nav" ref={nav}>{SETTINGS_NAV.map(([k, l, ic]) => (
          <button type="button" key={k} data-section={k} aria-current={k === section ? 'page' : undefined} onClick={() => onSection?.(k)}><Icon name={ic} /><span>{l}</span></button>
        ))}</nav>
        <div className="settings-body">
          <button type="button" className="icon-btn settings-close" aria-label="Đóng cài đặt" onClick={onClose}><Icon name="x" /></button>
          {section === 'account' && <Account onSignOut={onSignOut} />}
          {section === 'general' && <General />}
          {section === 'models' && <Models onClose={onClose} onUsage={() => onSection?.('usage')} onMachines={() => onSection?.('computers')} />}
          {section === 'voice' && <Voice />}
          {section === 'notifications' && <NotificationSettings />}
          {section === 'channels' && <Channels />}
          {section === 'usage' && <Usage />}
          {section === 'members' && <MembersMoved />}
          {section === 'spaces' && <Spaces />}
          {section === 'secrets' && <Secrets />}
          {section === 'api-keys' && <ApiKeys />}
          {section === 'computers' && <Computers />}
          {section === 'approvals' && <Approvals />}
          {section === 'archived' && <Archived />}
        </div>
      </div>
    </div>
  )
}
