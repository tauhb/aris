import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import type { Section } from '../settings/Settings.tsx'
import { LIST_KEY, UNREAD_KEY } from './useNotifications.ts'

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (m < 1) return 'vừa xong'
  if (m < 60) return `${m} phút trước`
  if (m < 24 * 60) return `${Math.round(m / 60)} giờ trước`
  return new Date(iso).toLocaleDateString('vi-VN', { day: 'numeric', month: 'numeric' })
}
const SEV_ICON = { critical: 'warn', warning: 'clock', info: 'check' } as const

export function NotificationDrawer({ open, onClose, onSettings }: { open: boolean; onClose(): void; onSettings(s: Section): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: LIST_KEY, enabled: open, queryFn: () => rpc.notifications.list({}) })
  const refresh = () => { void qc.invalidateQueries({ queryKey: LIST_KEY }); void qc.invalidateQueries({ queryKey: UNREAD_KEY }) }
  const read = useMutation({ mutationFn: (i: { ids?: string[]; all?: boolean }) => rpc.notifications.markRead(i), onSuccess: refresh })
  const [older, setOlder] = useState<NonNullable<typeof list.data>['items']>([])
  const [more, setMore] = useState(true)
  const box = useRef<HTMLElement>(null)
  useEffect(() => { if (open) box.current?.focus() }, [open])
  if (!open) return null
  const first = list.data?.items ?? []
  const items = [...first, ...older.filter((o) => !first.some((f) => f.id === o.id))]
  const loadOlder = async () => {
    const last = items.at(-1)
    if (!last) return
    const r = await rpc.notifications.list({ before: last.createdAt })
    setOlder((x) => [...x, ...r.items]); if (r.items.length < 30) setMore(false)
  }
  const openItem = (id: string, link: string | null) => { read.mutate({ ids: [id] }); if (link) { navigate(link); onClose() } }
  return (
    <section className="nt-drawer" aria-label="Thông báo" ref={box} tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose() } }}>
      <header className="nt-head">
        <button type="button" className="icon-btn nt-close" aria-label="Đóng" onClick={onClose}><Icon name="back" /></button>
        <h2>Thông báo</h2>
        <button type="button" className="text-act" onClick={() => read.mutate({ all: true })}>Đánh dấu đã đọc hết</button>
        <button type="button" className="icon-btn" aria-label="Cài đặt thông báo" onClick={() => { onClose(); onSettings('notifications') }}><Icon name="gear" /></button>
      </header>
      {list.data && !items.length && <p className="nt-empty">Chưa có thông báo nào</p>}
      <ul className="nt-list">
        {items.map((n) => (
          <li key={n.id}>
            <button type="button" className={`nt-row${n.resolved ? ' resolved' : ''}`} onClick={() => openItem(n.id, n.link)}>
              <span className={`nt-sev ${n.severity}`}><Icon name={n.resolved ? 'check' : SEV_ICON[n.severity]} /></span>
              <span className="nt-main">
                <span className={n.read ? 'nt-title' : 'nt-title unread'}>{n.title}</span>
                <span className="nt-body">{n.body}</span>
                <span className="nt-meta">
                  {n.resolved && <span className="tag pos">Đã xử lý</span>}
                  <span>{ago(n.createdAt)}</span>
                </span>
              </span>
              {!n.read && <span className="nt-dot" role="img" aria-label="Chưa đọc" />}
            </button>
            {!n.resolved && n.actions.length > 0 && (
              <span className="nt-acts">{n.actions.map((a) => <a key={a.id} className="nt-act" href={a.link ?? '#'} onClick={(e) => { e.preventDefault(); read.mutate({ ids: [n.id] }); if (a.link) { navigate(a.link); onClose() } }}>{a.label}</a>)}</span>
            )}
          </li>
        ))}
      </ul>
      {more && items.length >= 30 && <button type="button" className="text-act nt-older" onClick={() => void loadOlder()}>Xem cũ hơn</button>}
    </section>
  )
}
