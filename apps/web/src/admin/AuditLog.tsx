import { type ReactNode, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { useRpc } from '../lib/rpc.ts'
import { AUDIT_VERB, dmy, hm } from './util.ts'

const B = ({ t }: { t: string }) => <b>{t}</b>

/** Tên thao tác trong ô lọc: câu bỏ đối tượng. */
const labelOf = (k: string) => { const v = AUDIT_VERB[k]!; const t = typeof v === 'string' ? v : `${v[0]}…${v[1]}`.trim(); return t.charAt(0).toUpperCase() + t.slice(1) }
const KIND_OF: Record<string, string> = { member: 'Thành viên', department: 'Thành viên', skill: 'Skill công ty', connection: 'Kết nối công ty', policy: 'Chính sách app', bot: 'Bot', plugin: 'Plugin và API', source: 'Plugin và API', install_promotion: 'Plugin và API', org: 'Kết nối công ty', api_key: 'Khoá API', budget: 'Chi phí', price: 'Chi phí', channel: 'Kênh khách', channels: 'Kênh khách', chat_share: 'Chia sẻ hội thoại', feature: 'Module', notification_pref: 'Thông báo', notification_digest_hour: 'Thông báo', tables: 'Bảng dữ liệu', workflows: 'Workflow', voice_credential: 'Giọng nói' }
export const kindOf = (action: string) => KIND_OF[action.split('.')[0] ?? ''] ?? 'Khác'
/** Câu thao tác của một dòng nhật ký (đối tượng in đậm); `cap` viết hoa chữ đầu khi câu đứng đầu dòng (Tổng quan). */
export function sentence(action: string, target: string, cap = false): ReactNode {
  const v = AUDIT_VERB[action]
  const up = (t: string) => (cap ? t.charAt(0).toUpperCase() + t.slice(1) : t)
  if (v === undefined) return <>{action} {target && <B t={target} />}</>
  if (typeof v === 'string') return up(v)
  return <>{up(v[0])}{target ? <B t={target} /> : null}{v[1]}</>
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
function dayTitle(d: Date, now = new Date()) {
  if (dayKey(d) === dayKey(now)) return 'Hôm nay'
  if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return 'Hôm qua'
  return dmy(d)
}

const RANGES: Array<[string, string, number | null]> = [['7', '7 ngày qua', 7], ['30', '30 ngày qua', 30], ['all', 'Tất cả', null]]

/** B5g Nhật ký quản trị: lọc theo người làm, thao tác, thời gian; nhóm theo ngày; Tải thêm. */
export function AuditLog() {
  const rpc = useRpc()
  const [actorId, setActorId] = useState('')
  const [action, setAction] = useState('')
  const [range, setRange] = useState('7')
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => rpc.admin.members.list({}) })
  const days = RANGES.find(([k]) => k === range)?.[2] ?? null
  const from = days === null ? undefined : new Date(new Date().setHours(0, 0, 0, 0) - (days - 1) * 86_400_000).toISOString()
  const log = useInfiniteQuery({
    queryKey: ['admin', 'audit', actorId, action, range],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => rpc.admin.audit({ actorId: actorId || undefined, action: action || undefined, from, before: pageParam, limit: 50 }),
    getNextPageParam: (last) => last.next ?? undefined,
  })
  const items = log.data?.pages.flatMap((p) => p.items) ?? []
  const groups: Array<{ title: string; rows: typeof items }> = []
  for (const it of items) {
    const t = dayTitle(new Date(it.at))
    const g = groups.at(-1)
    if (g && g.title === t) g.rows.push(it)
    else groups.push({ title: t, rows: [it] })
  }
  const sel = (label: string, value: string, set: (v: string) => void, options: Array<[string, string]>, all = true) => (
    <label className="adm-filter"><span>{label}</span>
      <select value={value} aria-label={label} onChange={(e) => set(e.target.value)}>{all && <option value="">Tất cả</option>}{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </label>
  )
  return (
    <>
      <div className="adm-head"><div><h1 className="adm-h">Nhật ký quản trị</h1><p className="adm-sub">Mọi thao tác ghi trong trang quản trị, mới nhất trước</p></div></div>
      <div className="adm-filters">
        {sel('Người làm', actorId, setActorId, (members.data ?? []).map((m) => [m.userId, m.name]))}
        {sel('Thao tác', action, setAction, Object.keys(AUDIT_VERB).map((k) => [k, labelOf(k)]))}
        {sel('Thời gian', range, setRange, RANGES.map(([k, t]) => [k, t]), false)}
      </div>
      {log.isError && <p className="form-error" role="alert">{(log.error as Error).message}</p>}
      <section className="adm-card adm-audit">
        {log.isPending && <p className="adm-empty">Đang tải…</p>}
        {log.isSuccess && items.length === 0 && <p className="adm-empty">Chưa có thao tác nào khớp.</p>}
        {groups.map((g) => (
          <div key={g.title} className="adm-day">
            <h2 className="adm-day-h">{g.title}</h2>
            <ul className="adm-audit-list">
              {g.rows.map((it) => (
                <li key={it.id}>
                  <time className="adm-faint" dateTime={new Date(it.at).toISOString()}>{hm(it.at)}</time>
                  <span className="adm-person"><Avatar id={it.actorName} name={it.actorName} />{it.actorName}</span>
                  <span className="adm-sent">{sentence(it.action, it.targetName)}</span>
                  <span className="adm-faint adm-kind">{kindOf(it.action)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {log.hasNextPage && <button type="button" className="adm-link adm-more" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>Tải thêm</button>}
      </section>
    </>
  )
}
