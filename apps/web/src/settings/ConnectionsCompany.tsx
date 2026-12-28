import { useQuery } from '@tanstack/react-query'
import { permText } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { iconOfKind } from '../lib/connect.ts'
import { useRpc } from '../lib/rpc.ts'
import '../styles/settings-company.css'

/** Plugin và nguồn API của công ty mà người xem thấy (đã lọc theo phạm vi ở máy chủ); dùng chung cho số đếm của tab Công ty. */
export function useCompanyExtras() {
  const rpc = useRpc()
  const list = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}) })
  const plugins = useQuery({ queryKey: ['plugins'], queryFn: () => rpc.plugins.list({}) })
  const sources = (list.data?.apiSources ?? []).filter((r) => r.company)
  const plgs = (plugins.data ?? []).filter((r) => r.company)
  return { sources, plugins: plgs, ready: list.isSuccess && plugins.isSuccess }
}

/** Tab Công ty của trang Kết nối (bản vẽ cd-ket-noi): kết nối chung được dùng, plugin và nguồn API của công ty, quy định app của công ty. */
export function ConnectionsCompany() {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['connections', 'company'], queryFn: () => rpc.connections.company({}) })
  const extra = useCompanyExtras()
  const shared = q.data?.shared ?? []
  const none = shared.length + extra.sources.length + extra.plugins.length === 0
  const rules = (q.data?.policies ?? []).filter((p) => p.blocked || p.companyOnly || p.noMemberConnect)
  return (
    <div className="sc-body">
      <h3 className="kn-h">Kết nối chung bạn được dùng</h3>
      {q.isPending && <p className="kn-empty">Đang tải…</p>}
      {q.isSuccess && extra.ready && none && <p className="kn-empty">Chưa có kết nối chung nào mở cho bạn.</p>}
      {(shared.length > 0 || extra.sources.length > 0 || extra.plugins.length > 0) && (
        <div className="kn-card">
          {shared.map((c) => (
            <div key={c.id} className="kn-row">
              <span className="kn-ic"><Icon name={iconOfKind(c.kind)} /></span>
              <span className="kn-text">
                <span className="kn-name">{c.label}</span>
                <span className="kn-sub"><b>{permText(c.permissions)}</b> · {c.account} · {c.scopeText}</span>
              </span>
            </div>
          ))}
          {extra.sources.map((r) => (
            <div key={r.connectorId} className="kn-row">
              <span className="kn-ic"><Icon name="code" /></span>
              <span className="kn-text">
                <span className="kn-name">{r.label}</span>
                <span className="kn-sub"><b>{r.kind === 'graphql' ? 'GraphQL' : 'OpenAPI'}</b> · {`${r.operations} thao tác`}</span>
              </span>
            </div>
          ))}
          {extra.plugins.map((r) => (
            <div key={r.id} className="kn-row">
              <span className="kn-ic"><Icon name="git" /></span>
              <span className="kn-text">
                <span className="kn-name">{r.name}</span>
                <span className="kn-sub"><b>Plugin</b> · {`${r.version ? `v${r.version} · ` : ''}${r.commitShort} · ${r.skills} skill${r.sources > 0 ? ` · ${r.sources} nguồn` : ''}`}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {rules.length > 0 && (
        <>
          <h3 className="kn-h">Quy định của công ty</h3>
          <div className="kn-card">
            {rules.map((p) => {
              const blocked = p.blocked
              return (
                <div key={p.appKey} className={`kn-row sc-rule${blocked ? ' off' : ''}`}>
                  <span className="kn-ic"><Icon name={iconOfKind(p.kind)} /></span>
                  <span className="kn-text">
                    <span className="kn-name">{p.label}</span>
                    {blocked && <span className="kn-sub"><Icon name="lock" /><b>Admin chặn</b> · bot không dùng được ở mọi space</span>}
                    {!blocked && p.companyOnly && <>
                      <span className="kn-sub"><Icon name="lock" /><b>Chỉ dùng kết nối của công ty</b></span>
                      <span className="kn-sub">{`Bot dùng ${p.label} chung của công ty, không dùng ${p.label} riêng của bạn.`}</span>
                    </>}
                    {!blocked && !p.companyOnly && p.noMemberConnect && <>
                      <span className="kn-sub"><Icon name="lock" /><b>{`Công ty không cho tự kết nối ${p.label}`}</b></span>
                      <span className="kn-sub">{`Kết nối ${p.label} cũ của bạn vẫn dùng được đến khi quản trị thu hồi.`}</span>
                    </>}
                  </span>
                  <Icon name="lock" />
                </div>
              )
            })}
          </div>
        </>
      )}
      <p className="ske-note">Bot không thấy mật khẩu hay token của kết nối chung. Cần thêm quyền thì nhắn quản trị.</p>
    </div>
  )
}
