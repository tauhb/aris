import { useSyncExternalStore } from 'react'
import { navigate } from './route.ts'

/** Tham số Cài đặt trên URL (?settings=mục) và ?skill= của trang Skills và Kết nối: đổi bằng openSettings/openSkill, các hook đọc lại ngay. */
const subs = new Set<() => void>()

export function useSettingsValue(key: 'settings' | 'skill'): string | null {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb) }, () => new URLSearchParams(location.search).get(key))
}

/** Mở (hay đóng) Cài đặt ở một mục. */
export function openSettings(section: string | null) {
  const u = new URL(location.href)
  if (section) u.searchParams.set('settings', section); else u.searchParams.delete('settings')
  history.replaceState(null, '', u); for (const f of subs) f()
}

/** Mở skill `name` ở trang Skills và Kết nối (chip `/tên`, dòng "Đã lưu skill", Nhân bản để sửa): Skills của tôi đọc ?skill=; skill có sẵn thì tự sang mục Có sẵn. */
export function openSkill(name: string) {
  navigate(`/app/skills/mine?skill=${encodeURIComponent(name)}`); for (const f of subs) f()
}

/** Bỏ ?skill= sau khi mục Skills đã mở skill đó. */
export function clearSkillParam() {
  const u = new URL(location.href)
  if (!u.searchParams.has('skill')) return
  u.searchParams.delete('skill'); history.replaceState(null, '', u); for (const f of subs) f()
}
