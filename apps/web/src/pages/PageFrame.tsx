import type { ReactNode } from 'react'
import { CriticalBanner } from '../notifications/CriticalBanner.tsx'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { MQ, useMedia } from '../lib/useMedia.ts'
import { PaletteButton } from '../shell/PaletteButton.tsx'
import { ListSearch } from '../shell/ListSearch.tsx'

/**
 * Khuôn trang riêng trong tấm (GĐ 7 P1; bản vẽ Main, Memory, Skills): cột danh sách 272px + vùng nội dung có thanh trên 64px.
 * Gốc display: contents như Quản trị. Điện thoại: `list` (chưa chọn mục) là màn danh sách có tiêu đề to và không vẽ vùng nội dung
 * (một h1 mỗi màn); đã chọn thì Shell ẩn cột theo data-phone-list.
 */
export function PageFrame({ label, title, list, col, children }: { label: string; title: string; list: boolean; col: ReactNode; children?: ReactNode }) {
  const phone = useMedia(MQ.phone)
  const listOnly = phone && list
  return (
    <div className="pg">
      <section className="list-col pg-col" aria-label={label}>
        {listOnly && <div className="list-bar"><h1 className="list-title">{title}</h1><PaletteButton /></div>}
        {col}
      </section>
      {!listOnly && <div className="pg-main"><CriticalBanner />{children}</div>}
    </div>
  )
}

/** Đầu cột 56px: ô tìm (⌘K) lọc tại chỗ + nút hành động tuỳ chọn, như cột Bot. */
export function ColHead({ label, value, onChange, children }: { label: string; value: string; onChange(v: string): void; children?: ReactNode }) {
  return <div className="col-head"><ListSearch label={label} value={value} onChange={onChange} hotkey />{children}</div>
}

/** Nhóm trong cột: nhãn nhỏ (lớp .space-head của cột Bot) rồi các dòng. */
export function ColGroup({ title, children }: { title: string; children: ReactNode }) {
  return <div className="pg-group"><div className="space-head"><span>{title}</span></div>{children}</div>
}

/** Một dòng của cột: liên kết đổi trang (không thêm mục lịch sử thừa khi bấm lại), linh vật/icon, tên, dòng phụ (chữ hoặc chữ có tô màu), phần cuối (số, chấm). */
export function ColRow({ href, current, lead, name, sub, end }: { href: string; current: boolean; lead: ReactNode; name: string; sub?: ReactNode; end?: ReactNode }) {
  return (
    <a className={sub ? 'pg-row two' : 'pg-row'} href={href} aria-current={current ? 'page' : undefined}
      onClick={(e) => { e.preventDefault(); if (location.pathname !== href) navigate(href) }}>
      {lead}
      <span className="pg-row-t"><span className="name">{name}</span>{sub && <span className="sub">{sub}</span>}</span>
      {end}
      <span className="pg-row-go"><Icon name="chevron" /></span>
    </a>
  )
}

/** Ô tìm không ra gì (chữ có sẵn của Quản trị 7A). */
export function ColNone({ onClear }: { onClear(): void }) {
  return (
    <div className="list-none-wrap">
      <p className="list-none">Không có mục nào khớp</p>
      <button type="button" className="text-act" onClick={onClear}>Xoá tìm kiếm</button>
    </div>
  )
}

/** Thanh trên 64px của vùng nội dung: (điện thoại) nút quay lại danh sách, linh vật/ô chữ, tên, dòng phạm vi, các nút. */
export function PageTop({ title, lead, sub, back, children }: { title: string; lead?: ReactNode; sub?: string; back?: string; children?: ReactNode }) {
  return (
    <header className="topbar pg-top">
      {back && <button type="button" className="icon-btn top-back" aria-label="Quay lại danh sách" onClick={() => navigate(back)}><Icon name="back" /></button>}
      <div className="pg-head">{lead}<h1>{title}</h1>{sub && <span className="scope">{sub}</span>}</div>
      {children && <div className="pg-acts">{children}</div>}
    </header>
  )
}

/** Ô chữ cái đầu của space (như chip space chân cột Bot). */
export function SpaceMark({ name }: { name: string }) {
  return <span className="space-ic" aria-hidden="true">{name.trim()[0]?.toUpperCase() ?? '?'}</span>
}
