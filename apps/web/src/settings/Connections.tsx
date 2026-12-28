import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { connectorBlurb, connectStartUrl, dayLabel, iconOfKind, openConnectWindow, POPUP_BLOCKED, useConnectedListener } from '../lib/connect.ts'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { navigate, skillsPath } from '../lib/route.ts'
import { usePopover } from '../lib/usePopover.ts'
import { PageTop } from '../pages/PageFrame.tsx'
import { AddApiSource } from './AddApiSource.tsx'
import { AddMcp } from './AddMcp.tsx'
import { McpKeyDialog, type KeyTarget } from './McpKeyDialog.tsx'
import { AddSourceMenu } from './AddSourceMenu.tsx'
import { ApiSourceRows } from './ApiSourceRows.tsx'
import { AdminLinkRow } from './AdminLinkRow.tsx'
import { type CompanyTab, CompanyTabs } from './CompanyTabs.tsx'
import { ConnectionsCompany, useCompanyExtras } from './ConnectionsCompany.tsx'

type List = Awaited<ReturnType<Rpc['connections']['list']>>
type Mine = List['mine'][number]
type Available = List['available'][number]

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
/** Câu của máy chủ (apps/api/src/policy.ts POLICY_MSG) khi app bị khoá với người xem. */
const lockMsg = (locked: 'blocked' | 'no_member_connect', label: string) =>
  locked === 'blocked' ? 'Công ty đã chặn ứng dụng này.' : `Công ty không cho tự kết nối ${label}. Nhờ quản trị dùng kết nối của công ty.`
const lockSub = (locked: 'blocked' | 'no_member_connect') => (locked === 'blocked' ? 'công ty đã chặn' : 'công ty không cho tự kết nối')

const ops = (n: number) => (n > 0 ? ` · ${n} thao tác` : '')

/** Trạng thái đề xuất lên công ty của máy chủ MCP cá nhân (như dòng nguồn API). */
const promoTail = (p: Mine['promotion']) => (p?.status === 'pending' ? ' · đang chờ duyệt' : p?.status === 'rejected' ? ` · bị từ chối: ${p.reason ?? ''}` : '')

/** Dòng phụ của kết nối của bạn (bản vẽ K1): tài khoản (hay "qua Composio"), ngày nối, số thao tác; cần nối lại thì nói vì sao. */
function mineSub(k: Mine): string {
  const who = k.kind === 'composio_app' ? 'qua Composio' : k.pluginName ? `${k.accountLabel} · từ plugin ${k.pluginName}` : k.accountLabel
  if (k.status === 'revoked') return `${who} · ${k.kind.startsWith('google_') ? 'Google' : k.label} đã thu hồi quyền`
  if (k.status === 'needs_reauth') return `${who} · ${k.keyHeader ? 'cần nhập lại khoá' : 'cần đăng nhập lại'}`
  return `${who} · nối ${dayLabel(k.createdAt)}${ops(k.operations)}${promoTail(k.promotion)}`
}
const reconnectText = (k: Mine) => (k.keyHeader ? 'Cần nhập lại khoá' : 'Cần nối lại')
/** Dòng phụ ngắn ở màn hẹp (bản vẽ dt-ketnoi). */
function mineSubNarrow(k: Mine): string {
  if (k.status !== 'ok') return reconnectText(k)
  return `${k.kind === 'composio_app' ? 'qua Composio' : k.accountLabel}${ops(k.operations)}`
}
function availSub(a: Available): string {
  if (a.kind === 'mcp' && a.pluginName) return `MCP · từ plugin ${a.pluginName}`
  if (a.kind === 'mcp') return a.company ? 'Máy chủ MCP của công ty' : `Máy chủ MCP bạn thêm${promoTail(a.promotion)}`
  if (a.kind === 'composio_app') return 'qua Composio'
  if (a.kind === 'google_drive') return connectorBlurb('google_drive')
  return 'Ứng dụng Google của công ty'
}

/** Nút Đề xuất lên công ty (hay Rút đề xuất) của máy chủ MCP cá nhân. */
function PromoAct({ promo, label, busy }: { promo?: { label: string; run(): void }; label: string; busy: boolean }) {
  return promo ? <button type="button" className="kn-act" disabled={busy} aria-label={`${promo.label} ${label}`} onClick={promo.run}>{promo.label}</button> : null
}

/** Nút Đổi khoá (nguồn dùng khoá API), Làm mới, Ngắt; màn hẹp gộp vào menu ba chấm. Ngắt cần bấm lần nữa để chắc. */
function MineActs({ k, busy, onRefresh, onDisconnect, onRekey, promo }: { k: Mine; busy: boolean; onRefresh(): void; onDisconnect(): void; onRekey?(): void; promo?: { label: string; run(): void } }) {
  const [sure, setSure] = useState(false)
  const pop = usePopover()
  if (sure) {
    return (
      <span className="kn-acts">
        <button type="button" className="kn-act neg" disabled={busy} onClick={onDisconnect}>Ngắt hẳn</button>
        <button type="button" className="kn-act" disabled={busy} onClick={() => setSure(false)}>Huỷ</button>
      </span>
    )
  }
  return (
    <>
      <span className="kn-acts wide">
        <PromoAct promo={promo} label={k.label} busy={busy} />
        {onRekey && <button type="button" className="kn-act" disabled={busy} aria-label={`Đổi khoá ${k.label}`} onClick={onRekey}>Đổi khoá</button>}
        <button type="button" className="kn-act" disabled={busy} aria-label={`Làm mới ${k.label}`} onClick={onRefresh}>Làm mới</button>
        <button type="button" className="kn-act neg" disabled={busy} aria-label={`Ngắt ${k.label}`} onClick={() => setSure(true)}>Ngắt</button>
      </span>
      <div className="kn-more" ref={pop.ref}>
        <button type="button" className="icon-btn" aria-label={`Thao tác với ${k.label}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
        {pop.open && (
          <div className="menu" role="menu">
            {promo && <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); promo.run() }}><span>{promo.label}</span></button>}
            {onRekey && <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onRekey() }}><span>Đổi khoá</span></button>}
            <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onRefresh() }}><span>Làm mới</span></button>
            <button type="button" role="menuitem" className="menu-none" onClick={() => { pop.setOpen(false); setSure(true) }}><span>Ngắt</span></button>
          </div>
        )}
      </div>
    </>
  )
}

/**
 * Trang Kết nối của tôi (bản vẽ K1): kết nối của bạn, thêm kết nối (nguồn của công ty, app Composio có ô tìm), thêm máy chủ MCP. Quản trị mở Kết nối của công ty từ dòng đầu trang.
 * GĐ 7 P1: mục Kết nối của tôi của trang Skills và Kết nối; Thêm nguồn ở thanh trên; plugin sang mục riêng.
 */
export function Connections() {
  const rpc = useRpc(); const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const list = useQuery({ queryKey: ['connections'], queryFn: () => rpc.connections.list({}) })
  const [tab, setTab] = useState<CompanyTab>('mine')
  const company = useQuery({ queryKey: ['connections', 'company'], queryFn: () => rpc.connections.company({}) })
  const extras = useCompanyExtras()
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(t) }, [q])
  const ready = !!list.data?.composioReady
  const apps = useQuery({ queryKey: ['connections', 'composio', term], queryFn: () => rpc.connections.composioApps(term ? { q: term } : {}), enabled: ready, staleTime: 60_000, placeholderData: (prev) => prev })
  const [adding, setAdding] = useState(false)
  const [keying, setKeying] = useState<KeyTarget | null>(null)
  const [api, setApi] = useState<{ kind: 'openapi' | 'graphql'; edit?: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState<string | null>(null)
  useConnectedListener(() => setNote(null))
  const refresh = () => qc.invalidateQueries({ queryKey: ['connections'] })
  const refreshTools = useMutation({ mutationFn: (id: string) => rpc.connections.refreshTools({ id }), onSuccess: (r) => { setNote(r.note ?? null); void refresh() }, onError: (e) => setNote(errText(e)) })
  const disconnect = useMutation({ mutationFn: (id: string) => rpc.connections.disconnect({ id }), onSuccess: refresh, onError: (e) => setNote(errText(e)) })
  const composio = useMutation({ mutationFn: (app: string) => rpc.connections.connectComposio({ app }) })
  // Máy chủ MCP cá nhân (không thuộc plugin): đề xuất lên công ty, hay rút đề xuất đang chờ.
  const propose = useMutation({
    mutationFn: (v: { id: string; withdraw: boolean }) => (v.withdraw ? rpc.promotions.withdraw : rpc.promotions.propose)({ targetKind: 'connector', targetId: v.id }),
    onSuccess: () => { setNote(null); void refresh() }, onError: (e) => setNote(errText(e)),
  })
  const promoOf = (x: { promotable?: boolean; promotion?: Mine['promotion'] }, connectorId: string) => (x.promotable
    ? x.promotion?.status === 'pending'
      ? { label: 'Rút đề xuất', run: () => propose.mutate({ id: connectorId, withdraw: true }) }
      : { label: 'Đề xuất lên công ty', run: () => propose.mutate({ id: connectorId, withdraw: false }) }
    : undefined)
  const admin = !!me.data && me.data.role !== 'member'

  /** Nối nguồn có sẵn (Google, MCP): mở cửa sổ đăng nhập ngay trong lúc bấm; máy chủ dùng khoá API thì mở hộp nhập khoá. */
  const connect = (connectorId: string) => {
    setNote(null)
    const keyed = [...(list.data?.mine ?? []), ...(list.data?.available ?? []).map((a) => ({ ...a, connectorId: a.id }))].find((x) => x.connectorId === connectorId && x.keyHeader)
    if (keyed) { setKeying({ connectorId, label: keyed.label, headerName: keyed.keyHeader! }); return }
    if (!openConnectWindow(connectStartUrl(connectorId))) setNote(POPUP_BLOCKED)
  }
  /** App Composio: mở cửa sổ trống trước (trình duyệt chỉ cho mở lúc bấm), hỏi máy chủ liên kết nối rồi chuyển cửa sổ sang đó. */
  const connectApp = (slug: string) => {
    setNote(null)
    const w = openConnectWindow()
    if (!w) { setNote(POPUP_BLOCKED); return }
    composio.mutate(slug, { onSuccess: (r) => w.go(r.redirectUrl), onError: (e) => { w.close(); setNote(errText(e)) } })
  }

  const mine = list.data?.mine ?? []
  const apiRows = list.data?.apiSources ?? []
  const match = (s: string) => !term || s.toLowerCase().includes(term.toLowerCase())
  const avail = (list.data?.available ?? []).filter((a) => match(a.label))
  const appRows = (apps.data ?? []).filter((a) => !a.connected).slice(0, term ? 20 : 6)
  const busy = refreshTools.isPending || disconnect.isPending || propose.isPending
  return (<>
    <PageTop title="Kết nối của tôi" back={skillsPath()}>
      {tab === 'mine' && <AddSourceMenu canAddMcp={!!list.data?.canAddMcp} canInstall={!!list.data?.canInstall}
        onApps={() => { searchRef.current?.scrollIntoView?.({ block: 'center' }); searchRef.current?.focus() }}
        onMcp={() => setAdding(true)} onApi={(kind) => setApi({ kind })} />}
    </PageTop>
    <section className="pg-body kn" aria-label="Kết nối của tôi">
      <p className="sum">Bot dùng kết nối của bạn khi làm việc trong thread của bạn. Mật khẩu và token không đi qua bot.</p>
      <CompanyTabs tab={tab} onTab={setTab} mine={list.data ? mine.length : null} company={company.data && extras.ready ? company.data.shared.length + extras.sources.length + extras.plugins.length : null} label="Kết nối của tôi hay của công ty" />
      {tab === 'company' ? <ConnectionsCompany /> : (
        <>
      <AdminLinkRow to="/admin/connections" />
      <h3 className="kn-h">Của bạn</h3>
      {list.isPending && <p className="kn-empty">Đang tải…</p>}
      {list.data?.canAddMcp && <p className="kn-hint">{admin ? 'Máy chủ quản trị thêm ở đây là của công ty, mọi người nối được.' : 'Máy chủ bạn tự thêm chỉ bạn dùng.'}</p>}
      {list.isSuccess && mine.length === 0 && apiRows.length === 0 && <p className="kn-empty">Bạn chưa nối gì. Chọn một kết nối ở dưới để bot dùng khi làm việc với bạn.</p>}
      {(mine.length > 0 || apiRows.length > 0) && (
        <div className="kn-card">
          {mine.map((k) => (
            <div key={k.id} className="kn-row">
              <span className="kn-ic"><Icon name={iconOfKind(k.kind)} /></span>
              <span className="kn-text"><span className="kn-name">{k.label}</span>
                <span className="kn-sub wide">{mineSub(k)}</span>
                <span className={k.status === 'ok' ? 'kn-sub narrow' : 'kn-sub narrow warn'}>{mineSubNarrow(k)}</span>
              </span>
              {k.status === 'ok'
                ? <MineActs k={k} busy={busy} promo={promoOf(k, k.connectorId)} onRefresh={() => refreshTools.mutate(k.id)} onDisconnect={() => disconnect.mutate(k.id)} onRekey={k.keyHeader ? () => connect(k.connectorId) : undefined} />
                : <span className="kn-acts"><span className="kn-warn wide"><Icon name="warn" />{reconnectText(k)}</span>
                  <button type="button" className="kn-btn primary" aria-label={`Nối lại ${k.label}`} onClick={() => connect(k.connectorId)}>Nối lại</button></span>}
            </div>
          ))}
          <ApiSourceRows rows={apiRows} admin={admin} canInstall={!!list.data?.canInstall} onEdit={(id) => setApi({ kind: apiRows.find((r) => r.connectorId === id)?.kind ?? 'openapi', edit: id })} />
        </div>
      )}
      <div className="kn-addhead">
        <h3 className="kn-h">Thêm kết nối</h3>
        {ready && (
          <label className="kn-search"><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm app, ví dụ Slack, HubSpot" aria-label="Tìm app" ref={searchRef} /></label>
        )}
      </div>
      {(avail.length > 0 || appRows.length > 0) && (
        <div className="kn-card">
          {avail.map((a) => a.locked ? (
            <div key={a.id} className="kn-row locked" title={lockMsg(a.locked, a.label)} aria-disabled="true">
              <span className="kn-ic"><Icon name={iconOfKind(a.kind)} /></span>
              <span className="kn-text"><span className="kn-name">{a.label}</span><span className="kn-sub"><Icon name="lock" /><b>{availSub(a)}</b> · {lockSub(a.locked)}</span></span>
              <Icon name="lock" />
            </div>
          ) : (
            <div key={a.id} className="kn-row">
              <span className="kn-ic"><Icon name={iconOfKind(a.kind)} /></span>
              <span className="kn-text"><span className="kn-name">{a.label}</span><span className="kn-sub">{availSub(a)}</span></span>
              <PromoAct promo={promoOf(a, a.id)} label={a.label} busy={busy} />
              <button type="button" className="kn-btn" aria-label={`Nối ${a.label}`} onClick={() => connect(a.id)}>Nối</button>
            </div>
          ))}
          {appRows.map((a) => a.locked ? (
            <div key={a.slug} className="kn-row locked" title={lockMsg(a.locked, a.name)} aria-disabled="true">
              <span className="kn-ic"><Icon name="apps" /></span>
              <span className="kn-text"><span className="kn-name">{a.name}</span><span className="kn-sub"><Icon name="lock" /><b>Composio</b> · {lockSub(a.locked)}</span></span>
              <Icon name="lock" />
            </div>
          ) : (
            <div key={a.slug} className="kn-row">
              <span className="kn-ic"><Icon name="apps" /></span>
              <span className="kn-text"><span className="kn-name">{a.name}</span><span className="kn-sub">qua Composio</span></span>
              <button type="button" className="kn-btn" aria-label={`Nối ${a.name}`} disabled={composio.isPending} onClick={() => connectApp(a.slug)}>Nối</button>
            </div>
          ))}
        </div>
      )}
      {list.isSuccess && ready && term && avail.length === 0 && apps.isSuccess && appRows.length === 0 && <p className="kn-empty">Không tìm thấy app nào khớp “{term}”.</p>}
      {apps.isError && <p className="form-error" role="alert">{errText(apps.error)}</p>}
      {list.isSuccess && !ready && (
        <p className="kn-note"><Icon name="apps" />
          {admin
            ? <span>Công ty chưa bật Composio nên chưa nối được Slack, HubSpot và các app khác. <button type="button" className="text-act" onClick={() => navigate('/admin/connections')}>Thêm khoá Composio</button> ở trang quản trị.</span>
            : <span>Công ty chưa bật Composio nên chưa nối được Slack, HubSpot và các app khác. Nhờ quản trị thêm khoá Composio.</span>}
        </p>
      )}
      {note && <p className="form-error" role="alert">{note}</p>}
      {adding && <AddMcp admin={admin} onClose={() => setAdding(false)} />}
      {keying && <McpKeyDialog {...keying} onClose={() => setKeying(null)} />}
      {api && <AddApiSource kind={api.kind} edit={api.edit ? { connectorId: api.edit } : undefined} onClose={() => setApi(null)} />}
        </>
      )}
    </section>
  </>)
}
