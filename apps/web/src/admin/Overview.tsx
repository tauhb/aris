import { useQuery } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { type IconName, Icon } from '../components/Icon.tsx'
import { formatMoney, safeMoney } from '../lib/money.ts'
import { adminPath, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { BackupCard } from './BackupCard.tsx'
import { ProactiveCard } from './ProactiveCard.tsx'
import { HelperModelCard } from './HelperModelCard.tsx'
import { KbEmbeddingCard } from './KbEmbeddingCard.tsx'
import { MemoryReviewCard } from './MemoryReviewCard.tsx'
import { VoiceCard } from './VoiceCard.tsx'
import { sentence } from './AuditLog.tsx'
import { LIVE_MS, num, when } from './util.ts'

const link = (path: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(path) }

/** B5a Tổng quan: dải số, Cần bạn xử lý, Bot tự nhớ, Thao tác quản trị gần đây, Chi phí theo người (số là token), bảng phòng ban. */
export function Overview({ org }: { org: string }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => rpc.admin.overview({}), refetchInterval: LIVE_MS })
  const o = q.data
  const budget = useQuery({ queryKey: ['admin-budget'], queryFn: () => rpc.admin.budget.overview({}) })
  const money = safeMoney(budget.data?.money ?? { currency: 'USD', vndPerUsd: null })
  const now = new Date()
  if (!o) return <><h1 className="adm-h">Tổng quan</h1>{q.isPending && <p className="adm-empty">Đang tải…</p>}{q.isError && <p className="form-error" role="alert">{(q.error as Error).message}</p>}</>
  const todo: Array<{ key: string; icon: IconName; text: React.ReactNode; sub: string; go: string; to: string }> = []
  if (o.todo.pendingSkills > 0) todo.push({ key: 'skill', icon: 'book', text: <><b>{o.todo.pendingSkills}</b> đề xuất skill chờ duyệt</>, sub: 'Nhân sự đề xuất nâng skill cá nhân lên công ty', go: 'Xem', to: '/admin/skill' })
  for (const b of o.todo.blockedStillConnected) todo.push({ key: `app-${b.appKey}`, icon: 'apps', text: <>{b.count} kết nối <b>{b.label}</b> cá nhân còn chạy</>, sub: `Công ty không cho tự kết nối ${b.label}`, go: 'Xem', to: '/admin/member-assets' })
  if (o.todo.pendingInstalls > 0) todo.push({ key: 'installs', icon: 'code', text: <><b>{o.todo.pendingInstalls}</b> đề xuất plugin và nguồn API chờ duyệt</>, sub: 'Nhân sự đề xuất đưa đồ cá nhân lên công ty', go: 'Xem', to: '/admin/plugin-api' })
  if (o.todo.personalInstalls > 0) todo.push({ key: 'personal-installs', icon: 'code', text: <>{o.todo.personalInstalls} plugin và nguồn API cá nhân còn chạy</>, sub: 'Công ty đã tắt nhân sự tự cài', go: 'Xem', to: '/admin/plugin-api' })
  if (o.todo.sharedNeedsReauth > 0) todo.push({ key: 'reauth', icon: 'key', text: <>{o.todo.sharedNeedsReauth} kết nối chung cần nối lại</>, sub: 'Kết nối dùng chung của công ty đã hết hạn', go: 'Nối lại', to: '/admin/connections' })
  const people = [...o.byPerson].sort((a, b) => b.tokens - a.tokens).slice(0, 5)
  const top = Math.max(1, ...people.map((p) => p.tokens))
  return (
    <>
      <h1 className="adm-h">Tổng quan</h1>
      <p className="adm-sub">{`${org} · tháng ${now.getMonth() + 1}/${now.getFullYear()}, tính đến hôm nay`}</p>
      <section className="adm-strip has-cost" aria-label="Số liệu tháng này">
        <div className="adm-stat lead"><span className="adm-stat-l">Token tháng này</span><b>{num(o.month.tokens)}</b><span className="adm-stat-s">{`${num(o.month.turns)} lượt`}</span></div>
        <div className="adm-stat"><span className="adm-stat-l">Chi phí tháng</span><b>{formatMoney(o.month.costUsd, money)}</b><a className="adm-go" href={adminPath('budget')} onClick={link(adminPath('budget'))}>Ngân sách</a></div>
        <div className="adm-stat"><span className="adm-stat-l">Thành viên</span><b>{num(o.members)}</b><span className="adm-stat-s">{`${o.departments.length} phòng ban`}</span></div>
        <div className="adm-stat"><span className="adm-stat-l">Bot</span><b>{num(o.bots)}</b></div>
        <div className="adm-stat"><span className="adm-stat-l">Skill công ty</span><b>{num(o.orgSkills)}</b><span className="adm-stat-s">{`${o.todo.pendingSkills} đề xuất chờ duyệt`}</span></div>
        <div className="adm-stat"><span className="adm-stat-l">Kết nối dùng chung</span><b>{num(o.sharedConnections)}</b></div>
      </section>
      <div className="adm-grid">
        <section className="adm-card">
          <header><h2>Cần bạn xử lý</h2>{todo.length > 0 && <span className="adm-faint">{`${todo.length} việc`}</span>}</header>
          {todo.length === 0 ? <p className="adm-empty">Không có việc nào cần xử lý.</p> : (
            <ul className="adm-list">
              {todo.map((t) => (
                <li key={t.key}><a href={t.to} onClick={link(t.to)}>
                  <span className="adm-ic"><Icon name={t.icon} /></span>
                  <span className="adm-li-t"><span>{t.text}</span><span className="adm-faint">{t.sub}</span></span>
                  <span className="adm-go">{t.go}</span>
                </a></li>
              ))}
            </ul>
          )}
        </section>
        <BackupCard />
        <HelperModelCard />
        <ProactiveCard />
        <KbEmbeddingCard />
        <MemoryReviewCard />
        <VoiceCard />
        <section className="adm-card">
          <header><h2>Thao tác quản trị gần đây</h2><a className="adm-go" href="/admin/audit-log" onClick={link('/admin/audit-log')}>Xem nhật ký</a></header>
          {o.recent.length === 0 ? <p className="adm-empty">Chưa có thao tác nào.</p> : (
            <ul className="adm-list">
              {o.recent.slice(0, 5).map((r) => (
                <li key={r.id}><div>
                  <Avatar id={r.actorName} name={r.actorName || '?'} />
                  <span className="adm-li-t"><span>{sentence(r.action, r.targetName, true)}</span><span className="adm-faint">{`${r.actorName} · ${when(r.at, now)}`}</span></span>
                </div></li>
              ))}
            </ul>
          )}
        </section>
        <section className="adm-card">
          <header><h2>Chi phí theo người</h2><span className="adm-faint">{`tháng ${now.getMonth() + 1} · token`}</span><a className="adm-go" href="/admin/usage" onClick={link('/admin/usage')}>Xem tất cả</a></header>
          {people.length === 0 ? <p className="adm-empty">Chưa có lượt dùng nào trong tháng.</p> : (
            <ul className="adm-people">
              {people.map((p) => (
                <li key={p.userId}>
                  <Avatar id={p.userId} name={p.name} />
                  <span className="adm-bar-t"><span>{p.name}</span><span className="adm-bar" style={{ width: `${Math.max(2, (p.tokens / top) * 100)}%` }} /></span>
                  <span className="adm-num">{num(p.tokens)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="adm-card">
          <header><h2>Phòng ban</h2><a className="adm-go" href="/admin/members" onClick={link('/admin/members')}>Quản lý</a></header>
          <table className="adm-table slim">
            <thead><tr><th>Tên</th><th className="r">Người</th><th className="r">Bot</th></tr></thead>
            <tbody>{o.departments.map((d) => <tr key={d.id}><td><b>{d.name}</b></td><td className="r">{d.members}</td><td className="r">{d.bots}</td></tr>)}</tbody>
          </table>
        </section>
      </div>
    </>
  )
}
