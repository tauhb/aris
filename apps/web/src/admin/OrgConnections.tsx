import { type FormEvent, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PERM_LABEL, type ToolPerm } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { usePopover } from '../lib/usePopover.ts'
import { OrgConnect } from '../settings/OrgConnect.tsx'
import { SearchSettings } from '../settings/SearchSettings.tsx'
import { type SharedRow, SharedConnectionDialog } from './SharedConnectionDialog.tsx'
import { Dialog } from './SkillReview.tsx'
import { KIND_ICON } from './util.ts'

const PERMS: ToolPerm[] = ['read', 'write', 'send']
type Policy = Awaited<ReturnType<ReturnType<typeof useRpc>['admin']['policies']['list']>>[number]

function RowMenu({ row, onEdit, onUnshare }: { row: SharedRow; onEdit: () => void; onUnshare: () => void }) {
  const pop = usePopover()
  return (
    <div className="adm-dept-cell adm-menu-wrap" ref={pop.ref}>
      <button type="button" className="adm-mini" aria-label={`Tuỳ chọn ${row.label}`} aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="more" /></button>
      {pop.open && (
        <div className="adm-pop adm-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); onEdit() }}>Sửa phạm vi</button>
          <button type="button" role="menuitem" className="danger" onClick={() => { pop.setOpen(false); onUnshare() }}>Thôi dùng chung</button>
        </div>
      )}
    </div>
  )
}

/** Hộp "Thêm app": thêm chính sách cho một app Composio chưa có trong bảng. */
function AddPolicyDialog({ onClose }: { onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [name, setName] = useState('')
  const [flags, setFlags] = useState({ blocked: false, companyOnly: false, noMemberConnect: false })
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const save = useMutation({ mutationFn: () => rpc.admin.policies.set({ appKey: `composio:${slug}`, label: name.trim(), ...flags }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (slug && !save.isPending) save.mutate() }
  const sw = (k: keyof typeof flags, text: string) => (
    <label className="adm-check"><input type="checkbox" checked={flags[k]} onChange={(e) => setFlags({ ...flags, [k]: e.target.checked })} />{text}</label>
  )
  return (
    <Dialog labelId={id} title="Thêm app" sub="Đặt chính sách cho một app Composio trước khi có người nối." busy={save.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!slug || save.isPending} onClick={() => save.mutate()}>Lưu</button>
      </>}>
      <form className="adm-form" onSubmit={submit}>
        <label htmlFor={`${id}-n`}>Tên app</label>
        <input id={`${id}-n`} value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
        <div className="adm-scope-box">{sw('blocked', 'Chặn')}{sw('companyOnly', 'Bắt buộc dùng kết nối công ty')}{sw('noMemberConnect', 'Không cho nhân sự tự kết nối')}</div>
      </form>
      {save.error && <p className="form-error" role="alert">{(save.error as Error).message}</p>}
    </Dialog>
  )
}

/** B5d Kết nối công ty. */
export function OrgConnections() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const shared = useQuery({ queryKey: ['admin', 'shared'], queryFn: () => rpc.admin.connections.shared({}) })
  const policies = useQuery({ queryKey: ['admin', 'policies'], queryFn: () => rpc.admin.policies.list({}) })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const spaces = useQuery({ queryKey: ['admin', 'spaces'], queryFn: () => rpc.admin.spaces.list({}) })
  const [dlg, setDlg] = useState<null | { kind: 'add' } | { kind: 'scope'; row: SharedRow } | { kind: 'policy' }>(null)
  const [error, setError] = useState<string | null>(null)
  const done = () => { setError(null); void qc.invalidateQueries({ queryKey: ['admin'] }) }
  const fail = (e: unknown) => { setError((e as Error).message); void qc.invalidateQueries({ queryKey: ['admin'] }) }
  const setShared = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.connections.setShared>[0]) => rpc.admin.connections.setShared(i), onSuccess: done, onError: fail })
  const setPolicy = useMutation({ mutationFn: (i: Parameters<typeof rpc.admin.policies.set>[0]) => rpc.admin.policies.set(i), onSuccess: done, onError: fail })
  const rows = shared.data ?? []
  const pol = policies.data ?? []
  const togglePerm = (r: SharedRow, p: ToolPerm, on: boolean) => {
    const next = PERMS.filter((x) => (x === p ? on : r.permissions.includes(x)))
    if (next.length > 0) setShared.mutate({ connectionId: r.id, shared: true, permissions: next, scope: r.scope })
  }
  const flip = (p: Policy, k: 'blocked' | 'companyOnly' | 'noMemberConnect', on: boolean) =>
    setPolicy.mutate({ appKey: p.appKey, label: p.label, blocked: p.blocked, companyOnly: p.companyOnly, noMemberConnect: p.noMemberConnect, [k]: on })
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Kết nối công ty</h1><p className="adm-sub">Kết nối dùng chung, chính sách từng app và tìm kiếm web</p></div>
        <button type="button" className="btn-primary" onClick={() => setDlg({ kind: 'add' })}><Icon name="plus" />Thêm kết nối dùng chung</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="adm-narrow">
        <section className="adm-card">
          <header><h2>Kết nối dùng chung</h2><span className="adm-faint">bot dùng khi người nhắn chưa có kết nối riêng</span></header>
          {shared.isPending ? <p className="adm-empty">Đang tải…</p> : rows.length === 0 ? <p className="adm-empty tight">Chưa có kết nối nào dùng chung. Bấm Thêm kết nối dùng chung để chọn một kết nối của bạn.</p> : (
            <table className="adm-table adm-conns">
              <thead><tr><th>App · tài khoản</th><th>Phạm vi</th><th>Quyền</th><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <span className="adm-person"><span className="adm-ic"><Icon name={KIND_ICON[r.kind]} /></span>
                        <span className="adm-li-t"><b>{r.label}</b>
                          <span className={r.status === 'ok' ? 'adm-faint' : 'adm-faint adm-warn'}>{r.status === 'needs_reauth' ? `${r.account} · cần nối lại` : r.status === 'revoked' ? `${r.account} · đã thu hồi` : `${r.account} · ${r.creatorName} tạo`}</span></span></span>
                    </td>
                    <td>{r.scopeText}</td>
                    <td>
                      <span className="adm-perms">
                        {PERMS.map((p) => (
                          <label key={p} className={p === 'send' && !r.canSend ? 'adm-check is-off' : 'adm-check'}>
                            <input type="checkbox" aria-label={`${PERM_LABEL[p]} ${r.label}`} checked={r.permissions.includes(p)}
                              disabled={(p === 'send' && !r.canSend) || setShared.isPending || (r.permissions.length === 1 && r.permissions.includes(p))}
                              onChange={(e) => togglePerm(r, p, e.target.checked)} />{PERM_LABEL[p]}
                          </label>
                        ))}
                      </span>
                    </td>
                    <td className="r"><RowMenu row={r} onEdit={() => setDlg({ kind: 'scope', row: r })} onUnshare={() => setShared.mutate({ connectionId: r.id, shared: false, permissions: r.permissions, scope: r.scope })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="adm-card adm-embed"><SearchSettings /></section>
        <section className="adm-card">
          <header><h2>Chính sách app</h2><button type="button" className="adm-link" onClick={() => setDlg({ kind: 'policy' })}>Thêm app</button></header>
          {policies.isPending && <p className="adm-empty">Đang tải…</p>}
          {policies.isSuccess && pol.length === 0 && <p className="adm-empty tight">Chưa đặt chính sách cho app nào. Bấm Thêm app để chặn, bắt buộc dùng kết nối công ty hoặc không cho nhân sự tự kết nối.</p>}
          {pol.length > 0 && (
            <table className="adm-table adm-policies">
              <thead><tr><th>App</th><th className="c">Chặn</th><th className="c">Bắt buộc dùng kết nối công ty</th><th className="c">Không cho nhân sự tự kết nối</th></tr></thead>
              <tbody>
                {pol.map((p) => (
                  <tr key={p.appKey}>
                    <td><span className="adm-person"><Icon name={KIND_ICON[p.kind]} /><b>{p.label}</b>{p.kind === 'composio_app' && <span className="adm-faint">Composio</span>}</span></td>
                    <td className="c"><input type="checkbox" className="switch" role="switch" aria-label={`Chặn ${p.label}`} aria-checked={p.blocked} checked={p.blocked} onChange={(e) => flip(p, 'blocked', e.target.checked)} /></td>
                    {p.blocked ? <><td className="c adm-faint">–</td><td className="c adm-faint">–</td></> : <>
                      <td className="c"><input type="checkbox" className="switch" role="switch" aria-label={`Bắt buộc dùng kết nối công ty ${p.label}`} aria-checked={p.companyOnly} checked={p.companyOnly} onChange={(e) => flip(p, 'companyOnly', e.target.checked)} /></td>
                      <td className="c"><input type="checkbox" className="switch" role="switch" aria-label={`Không cho nhân sự tự kết nối ${p.label}`} aria-checked={p.noMemberConnect} checked={p.noMemberConnect} onChange={(e) => flip(p, 'noMemberConnect', e.target.checked)} /></td>
                    </>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="adm-note">Không cho tự kết nối: kết nối cũ của nhân sự vẫn còn đến khi bạn thu hồi ở Đồ của nhân sự.</p>
        </section>
        <section className="adm-card adm-embed"><h2>Thiết lập kết nối</h2><OrgConnect embedded /></section>
        <p className="adm-note">Bạn quản lý kết nối nhưng không xem được token. Bot chỉ thấy công cụ trong quyền của kết nối: kết nối chỉ đọc thì không gửi thư, không sửa tệp.</p>
      </div>
      {dlg?.kind === 'add' && <SharedConnectionDialog departments={depts.data ?? []} spaces={spaces.data ?? []} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'scope' && <SharedConnectionDialog existing={dlg.row} departments={depts.data ?? []} spaces={spaces.data ?? []} onClose={() => setDlg(null)} />}
      {dlg?.kind === 'policy' && <AddPolicyDialog onClose={() => setDlg(null)} />}
    </>
  )
}
