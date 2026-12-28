import '../styles/admin-plugins.css'
import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import type { Rpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import { AddApiSource } from '../settings/AddApiSource.tsx'
import { InstallPlugin } from '../settings/InstallPlugin.tsx'
import { InstallApprove, type InstallRequestT } from './InstallReview.tsx'
import { PolicyCard } from './PolicyCard.tsx'
import { ScopePicker, scopeEmpty, scopeOut } from './ScopePicker.tsx'
import { Dialog, ReasonDialog, Title } from './SkillReview.tsx'
import { type Dept, LIVE_MS, type OrgScope, type SpaceItem, dm } from './util.ts'

type Items = Awaited<ReturnType<Rpc['admin']['pluginsApi']['list']>>
type Item = Items['items'][number]
type Tab = 'using' | 'pending'
type Dlg = { kind: 'plugin' } | { kind: 'source'; api: 'openapi' | 'graphql' } | { kind: 'scope'; item: Item } | { kind: 'approve' | 'reject'; req: InstallRequestT } | null
const ALL: OrgScope = { all: true, spaceIds: [], departmentIds: [] }
const KIND = { plugin: 'Plugin', openapi: 'OpenAPI', graphql: 'GraphQL', mcp: 'MCP' } as const
const EMPTY_SCOPE = 'Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.'

/** Tên kèm dòng phụ (phiên bản · commit của plugin) dưới tên; cột Loại chỉ ghi loại. */
const Name = ({ kind, name, sub }: { kind: Item['kind']; name: string; sub?: string }) => (
  <span className="apa-name"><Icon name={kind === 'plugin' ? 'git' : kind === 'mcp' ? 'server' : 'code'} />
    <span className="apa-name-t">{kind === 'plugin' ? <span className="mono">{name}</span> : <span>{name}</span>}{sub && <span className="adm-faint apa-sub">{sub}</span>}</span>
  </span>
)

/** Hộp Sửa phạm vi của một plugin hay nguồn công ty. */
function ScopeDialog({ item, departments, spaces, onClose }: { item: Item; departments: Dept[]; spaces: SpaceItem[]; onClose(): void }) {
  const rpc = useRpc(); const qc = useQueryClient(); const id = useId()
  const [scope, setScope] = useState<OrgScope>(item.scope)
  const empty = scopeEmpty(scope)
  const save = useMutation({ mutationFn: () => rpc.admin.pluginsApi.setScope({ kind: item.kind === 'plugin' ? 'plugin' : 'source', id: item.id, scope: scopeOut(scope) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  return (
    <Dialog labelId={id} title={<Title verb="Sửa phạm vi" name={item.name} />} busy={save.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={empty || save.isPending} onClick={() => save.mutate()}>Lưu</button>
      </>}>
      <ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />
      {empty && <p className="form-error small" role="alert">{EMPTY_SCOPE}</p>}
      {save.error && <p className="form-error" role="alert">{(save.error as Error).message}</p>}
    </Dialog>
  )
}

/** Menu ba chấm của một dòng: Sửa phạm vi, Gỡ (bấm lần nữa Gỡ hẳn). */
function RowMenu({ item, busy, onScope, onRemove }: { item: Item; busy: boolean; onScope(): void; onRemove(): void }) {
  const pop = usePopover()
  const [sure, setSure] = useState(false)
  if (sure) {
    return (
      <span className="apa-acts">
        <button type="button" className="adm-ghost sm danger" disabled={busy} onClick={onRemove}>Gỡ hẳn</button>
        <button type="button" className="adm-ghost sm" disabled={busy} onClick={() => setSure(false)}>Huỷ</button>
      </span>
    )
  }
  return (
    <div className="apa-more" ref={pop.ref}>
      <button type="button" className="icon-btn" aria-label={`Thao tác với ${item.name}`} aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onScope() }}><span>Sửa phạm vi</span></button>
          <button type="button" role="menuitem" className="menu-none" onClick={() => { pop.setOpen(false); setSure(true) }}><span>Gỡ</span></button>
        </div>
      )}
    </div>
  )
}

/** Cài plugin cho công ty: hộp cài của Cài đặt, thêm "Có hiệu lực ở". */
function InstallForCompany({ departments, spaces, onClose }: { departments: Dept[]; spaces: SpaceItem[]; onClose(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [scope, setScope] = useState<OrgScope>(ALL)
  return (
    <InstallPlugin onClose={() => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() }}
      preview={(i) => rpc.admin.pluginsApi.preview(i)}
      install={async (i) => { if (scopeEmpty(scope)) throw new Error(EMPTY_SCOPE); return rpc.admin.pluginsApi.install({ ...i, scope: scopeOut(scope) }) }}
      extra={<ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />} />
  )
}

function AddSourceForCompany({ kind, departments, spaces, onClose }: { kind: 'openapi' | 'graphql'; departments: Dept[]; spaces: SpaceItem[]; onClose(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [scope, setScope] = useState<OrgScope>(ALL)
  return (
    <AddApiSource kind={kind} onClose={() => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() }}
      save={async (i) => { if (scopeEmpty(scope)) throw new Error(EMPTY_SCOPE); return rpc.admin.pluginsApi.addSource({ ...i, scope: scopeOut(scope) }) }}
      extra={<ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />} />
  )
}

function AddMenu({ onPick }: { onPick(kind: 'openapi' | 'graphql'): void }) {
  const pop = usePopover()
  const pick = (k: 'openapi' | 'graphql') => () => { pop.setOpen(false); onPick(k) }
  return (
    <div className="apa-more" ref={pop.ref}>
      <button type="button" className="btn-primary" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="plus" />Thêm nguồn cho công ty</button>
      {pop.open && (
        <div className="menu" role="menu">
          <button type="button" role="menuitem" onClick={pick('openapi')}><span>API OpenAPI</span></button>
          <button type="button" role="menuitem" onClick={pick('graphql')}><span>API GraphQL</span></button>
        </div>
      )}
    </div>
  )
}

/** Mục quản trị Plugin và API (admin-plugin-api-*): Đang dùng, Chờ duyệt, Chính sách. */
export function PluginsApi() {
  const rpc = useRpc(); const qc = useQueryClient()
  const list = useQuery({ queryKey: ['admin', 'plugins-api'], queryFn: () => rpc.admin.pluginsApi.list({}), refetchInterval: LIVE_MS })
  const reqs = useQuery({ queryKey: ['admin', 'install-requests'], queryFn: () => rpc.admin.installRequests.list({}), refetchInterval: LIVE_MS })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const [tab, setTab] = useState<Tab>('using')
  const [dlg, setDlg] = useState<Dlg>(null)
  const remove = useMutation({ mutationFn: (i: Item) => rpc.admin.pluginsApi.remove({ kind: i.kind === 'plugin' ? 'plugin' : 'source', id: i.id }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }) } })
  const items = list.data?.items ?? []
  const personal = list.data?.personal ?? []
  const pending = reqs.data ?? []
  const D = depts.data ?? []
  const S = spaces.data ?? []
  const close = () => setDlg(null)
  const tabBtn = (k: Tab, text: string, n?: number) => (
    <button type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{text}{n ? <span className="adm-faint"> {n}</span> : null}</button>
  )
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Plugin và API</h1><p className="adm-sub">Plugin và nguồn API dùng chung cho bot của công ty, giới hạn theo phòng ban và space</p></div>
        <div className="apa-top">
          <button type="button" className="adm-line" onClick={() => setDlg({ kind: 'plugin' })}><Icon name="git" />Cài plugin cho công ty</button>
          <AddMenu onPick={(api) => setDlg({ kind: 'source', api })} />
        </div>
      </div>
      <div className="adm-tabs" role="tablist" aria-label="Plugin và API">{tabBtn('using', 'Đang dùng')}{tabBtn('pending', 'Chờ duyệt', pending.length)}</div>
      {(list.isError || reqs.isError) && <p className="form-error" role="alert">{((list.error ?? reqs.error) as Error).message}</p>}
      {remove.error && <p className="form-error" role="alert">{(remove.error as Error).message}</p>}
      {tab === 'using' && (
        <div className="adm-cols">
          <div className="apa-main">
            <section className="adm-card" aria-label="Của công ty">
              {list.isPending ? <p className="adm-empty">Đang tải…</p> : items.length === 0 ? <p className="adm-empty">Công ty chưa có plugin hay nguồn API nào.</p> : (
                <table className="adm-table">
                  <thead><tr><th>Tên</th><th>Loại</th><th>Phạm vi</th><th><span className="adm-sr">Thao tác</span></th></tr></thead>
                  <tbody>
                    {items.map((k) => (
                      <tr key={`${k.kind}:${k.id}`}>
                        <td><Name kind={k.kind} name={k.name} sub={k.kind === 'plugin' ? k.detail : undefined} /></td>
                        <td><b>{KIND[k.kind]}</b></td>
                        <td>{k.scopeText}</td>
                        <td className="r"><RowMenu item={k} busy={remove.isPending} onScope={() => setDlg({ kind: 'scope', item: k })} onRemove={() => remove.mutate(k)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
            {personal.length > 0 && (
              <section className="adm-card" aria-label="Của nhân sự">
                <header><h2>Của nhân sự</h2><span className="adm-faint">chỉ xem</span></header>
                <table className="adm-table">
                  <thead><tr><th>Tên</th><th>Loại</th><th>Chủ</th></tr></thead>
                  <tbody>
                    {personal.map((k) => (
                      <tr key={`${k.kind}:${k.id}`}>
                        <td><Name kind={k.kind} name={k.name} /></td>
                        <td><b>{KIND[k.kind]}</b></td>
                        <td>{k.ownerName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
          </div>
          <PolicyCard />
        </div>
      )}
      {tab === 'pending' && (
        <div className="adm-cols">
          <div className="apa-main">
            {reqs.isPending ? <section className="adm-card"><p className="adm-empty">Đang tải…</p></section> : pending.length === 0 ? <section className="adm-card"><p className="adm-empty">Không có đề xuất nào chờ duyệt.</p></section> : pending.map((p) => (
              <section key={p.requestId} className="adm-card adm-pending">
                <div className="adm-li-t">
                  <span className={p.targetKind === 'plugin' ? 'mono adm-pname' : 'adm-pname'}>{p.name}</span>
                  <span className="adm-faint adm-pmeta"><Avatar id={p.requesterId} name={p.requesterName} />{`${p.kindLabel} · ${p.requesterName} đề xuất ${dm(p.createdAt)}`}</span>
                  <span className="adm-faint">{p.targetKind === 'plugin' ? `${p.skills} skill · ${p.mcp} nguồn MCP` : p.kindLabel === 'MCP' ? 'Máy chủ MCP từ xa' : `${p.operations} thao tác`}</span>
                </div>
                <div className="adm-acts">
                  <button type="button" className="adm-ghost danger" onClick={() => setDlg({ kind: 'reject', req: p })}>Từ chối</button>
                  <button type="button" className="adm-line" onClick={() => setDlg({ kind: 'approve', req: p })}>Duyệt</button>
                </div>
              </section>
            ))}
            <p className="adm-note">Duyệt thì đồ chuyển hẳn thành đồ của công ty, người đề xuất không còn bản cá nhân.</p>
          </div>
          <PolicyCard />
        </div>
      )}
      {dlg?.kind === 'plugin' && <InstallForCompany departments={D} spaces={S} onClose={close} />}
      {dlg?.kind === 'source' && <AddSourceForCompany kind={dlg.api} departments={D} spaces={S} onClose={close} />}
      {dlg?.kind === 'scope' && <ScopeDialog item={dlg.item} departments={D} spaces={S} onClose={close} />}
      {dlg?.kind === 'approve' && <InstallApprove item={dlg.req} departments={D} spaces={S} onClose={close} />}
      {dlg?.kind === 'reject' && (
        <ReasonDialog title={<Title verb="Từ chối" name={dlg.req.name} />} sub={`${dlg.req.requesterName} đề xuất ${dm(dlg.req.createdAt)}`} onClose={close}
          onReject={(reason) => rpc.admin.installRequests.reject({ requestId: dlg.req.requestId, reason })}
          note={`${dlg.req.requesterName} thấy lý do này ở Skills và Kết nối → Kết nối của tôi, sửa rồi đề xuất lại được.`}
          after={`Vẫn là đồ cá nhân của ${dlg.req.requesterName}, bot của họ dùng như trước.`} />
      )}
    </>
  )
}
