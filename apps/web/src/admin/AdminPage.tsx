import '../styles/admin.css'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { type AdminSection, navigate } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { CriticalBanner } from '../notifications/CriticalBanner.tsx'
import { AdminNav, AdminTopMenu } from './AdminNav.tsx'
import { Budget } from './Budget.tsx'
import { Ratings } from './Ratings.tsx'
import { Prices } from './Prices.tsx'
import { AuditLog } from './AuditLog.tsx'
import { NotificationsAdmin } from './NotificationsAdmin.tsx'
import { MembersDepts } from './MembersDepts.tsx'
import { OrgConnections } from './OrgConnections.tsx'
import { OrgKnowledge } from './OrgKnowledge.tsx'
import { OrgSkills } from './OrgSkills.tsx'
import { Overview } from './Overview.tsx'
import { PluginsApi } from './PluginsApi.tsx'
import { PeopleStuff } from './PeopleStuff.tsx'
import { PeopleUsage } from './PeopleUsage.tsx'
import { ModulesAdmin } from './ModulesAdmin.tsx'
import { LIVE_MS } from './util.ts'

/** Trang quản trị /admin trong khung chung (GĐ 7A): `.adm` là display: contents; cột mục + vùng nội dung là hai ô của tấm. Chỉ chủ sở hữu và quản trị. */
export function AdminPage({ section }: { section: AdminSection }) {
  const rpc = useRpc()
  const [query, setQuery] = useState('')
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const allowed = !!me.data && me.data.role !== 'member'
  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => rpc.admin.overview({}), enabled: allowed, refetchInterval: LIVE_MS })
  // NC20: số bot cần xem cho chấm ở cột mục; cùng khoá với trang Đánh giá khi chọn 30 ngày.
  const ratings = useQuery({ queryKey: ['admin', 'ratings', 'summary', 30], queryFn: () => rpc.admin.ratings.summary({ days: 30 }), enabled: allowed })
  if (!me.data) return null
  if (!allowed) {
    return (
      <div className="adm-blocked">
        <p>Chỉ chủ sở hữu và quản trị mới vào trang quản trị.</p>
        <button type="button" className="btn-primary" onClick={() => navigate('/app')}>Về aris</button>
      </div>
    )
  }
  const org = me.data.org.name
  const counts = { members: overview.data?.members, pending: overview.data?.todo.pendingSkills, installs: overview.data?.todo.pendingInstalls, review: ratings.data?.needsReviewBots }
  return (
    <div className="adm">
      <AdminNav section={section} counts={counts} query={query} onQuery={setQuery} />
      <main className="adm-main">
        <CriticalBanner />
        <AdminTopMenu org={org} section={section} counts={counts} me={me.data.user} />
        {section === 'overview' && <Overview org={org} />}
        {section === 'module' && <ModulesAdmin />}
        {section === 'members' && <MembersDepts />}
        {section === 'skill' && <OrgSkills org={org} />}
        {section === 'knowledge' && <OrgKnowledge />}
        {section === 'connections' && <OrgConnections />}
        {section === 'plugin-api' && <PluginsApi />}
        {section === 'member-assets' && <PeopleStuff />}
        {section === 'usage' && <PeopleUsage />}
        {section === 'ratings' && <Ratings />}
        {section === 'budget' && <Budget />}
        {section === 'pricing' && <Prices />}
        {section === 'notifications' && <NotificationsAdmin />}
        {section === 'audit-log' && <AuditLog />}
      </main>
    </div>
  )
}
