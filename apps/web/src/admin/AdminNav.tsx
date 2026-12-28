import { useState } from 'react'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { ADMIN_SECTIONS, type AdminSection, adminPath, navigate } from '../lib/route.ts'
import { matches } from '../lib/fold.ts'
import { ListSearch } from '../shell/ListSearch.tsx'

export interface AdminCounts { members?: number; pending?: number; installs?: number; /** NC20: số bot cần xem ở mục Đánh giá. */ review?: number }
const countOf = (k: AdminSection, c: AdminCounts) => (k === 'members' ? c.members : k === 'skill' ? c.pending : k === 'plugin-api' ? c.installs : k === 'ratings' ? c.review : undefined)
const go = (path: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(path) }

/** Cột danh sách của Quản trị trong khung chung (GĐ 7A, bản vẽ QuanTri): ô "Tìm trong quản trị…" và tám mục; dải icon đã có đường về aris. */
export function AdminNav({ section, counts, query, onQuery }: { section: AdminSection; counts: AdminCounts; query: string; onQuery(q: string): void }) {
  const shown = ADMIN_SECTIONS.filter(([, label]) => matches(label, query))
  return (
    <section className="list-col adm-side" aria-label="Quản trị">
      <div className="col-head"><ListSearch label="Tìm trong quản trị…" value={query} onChange={onQuery} hotkey /></div>
      <nav aria-label="Mục quản trị">
        {shown.map(([k, label, icon]) => {
          const n = countOf(k, counts)
          return (
            <a key={k} href={adminPath(k)} aria-current={k === section ? 'page' : undefined} onClick={go(adminPath(k))}>
              <Icon name={icon} /><span className="adm-nav-t">{label}</span>{n ? <span className="adm-nav-n">{n}</span> : null}
            </a>
          )
        })}
      </nav>
      {!shown.length && (
        <div className="list-none-wrap"><p className="list-none">Không có mục nào khớp</p><button type="button" className="text-act" onClick={() => onQuery('')}>Xoá tìm kiếm</button></div>
      )}
    </section>
  )
}

/** Điện thoại: nút tiêu đề hai dòng "Quản trị {công ty} / {mục} ⌄" ở đầu màn; bấm ra danh sách tám mục và Về aris. */
export function AdminTopMenu({ org, section, counts, me }: { org: string; section: AdminSection; counts: AdminCounts; me: { id: string; name: string } }) {
  const [open, setOpen] = useState(false)
  const label = ADMIN_SECTIONS.find(([k]) => k === section)?.[1] ?? ''
  const pick = (path: string) => (e: React.MouseEvent) => { e.preventDefault(); setOpen(false); navigate(path) }
  return (
    <header className="adm-top">
      <button type="button" className="adm-top-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="adm-top-org">{`Quản trị ${org}`}</span>
        <span className="adm-top-sec">{label}<Icon name={open ? 'up' : 'down'} /></span>
      </button>
      <Avatar id={me.id} name={me.name} />
      {open && (
        <>
          <button type="button" className="adm-top-scrim" aria-label="Đóng danh sách mục" tabIndex={-1} onClick={() => setOpen(false)} />
          <div className="adm-top-menu" role="menu" aria-label="Các mục quản trị">
            {ADMIN_SECTIONS.map(([k, text, icon]) => {
              const n = countOf(k, counts)
              return (
                <a key={k} role="menuitem" href={adminPath(k)} aria-current={k === section ? 'page' : undefined} onClick={pick(adminPath(k))}>
                  <Icon name={icon} /><span className="adm-nav-t">{text}</span>{n ? <span className="adm-nav-n">{n}</span> : null}{k === section && <Icon name="check" />}
                </a>
              )
            })}
            <hr className="menu-sep" />
            <a role="menuitem" href="/app" onClick={pick('/app')}><Icon name="back" /><span className="adm-nav-t">Về aris</span></a>
          </div>
        </>
      )}
    </header>
  )
}
