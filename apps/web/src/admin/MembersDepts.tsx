import { useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { usePopover } from '../lib/usePopover.ts'
import { RemoveMember } from './RemoveMember.tsx'
import type { Dept, Member } from './util.ts'
import { dmy } from './util.ts'

const PAGE = 9

/** Hộp Mời thành viên: email và vai trò Thành viên/Quản trị. */
function InviteDialog({ onClose }: { onClose: () => void }) {
  const rpc = useRpc()
  const uid = useId()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [link, setLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const done = link !== null
  const invite = useMutation({ mutationFn: () => rpc.members.invite({ email: email.trim(), role }), onSuccess: (r) => setLink(r.inviteUrl) })
  // Trình duyệt không cho chép (http, quyền bị chặn): liên kết vẫn nằm trong ô để chọn tay.
  const copy = () => { void navigator.clipboard?.writeText(link!).then(() => setCopied(true), () => {}) }
  const ref = useRef<HTMLDivElement>(null)
  useDialogTrap(ref, { onClose, busy: invite.isPending })
  return (
    <div className="settings-overlay">
      <div ref={ref} className="adm-dlg" role="dialog" aria-modal="true" aria-labelledby={`${uid}-h`}>
        <header className="adm-dlg-head"><h2 id={`${uid}-h`}>Mời thành viên</h2></header>
        {done ? (
          <div className="adm-form">
            <p className="adm-note" role="status">{`Gửi liên kết này cho ${email.trim()}. Liên kết chỉ hiện một lần, hạn 7 ngày.`}</p>
            <label htmlFor={`${uid}-l`}>Liên kết mời</label>
            <input id={`${uid}-l`} readOnly value={link} onFocus={(e) => e.target.select()} />
          </div>
        ) : (
          <form className="adm-form" onSubmit={(e) => { e.preventDefault(); if (email.trim()) invite.mutate() }}>
            <label htmlFor={`${uid}-e`}>Email</label>
            <input id={`${uid}-e`} type="email" value={email} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
            <label htmlFor={`${uid}-r`}>Vai trò</label>
            <select id={`${uid}-r`} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}><option value="member">Thành viên</option><option value="admin">Quản trị</option></select>
            {invite.error && <p className="form-error" role="alert">{(invite.error as Error).message}</p>}
          </form>
        )}
        <footer className="adm-dlg-end">
          <button type="button" className="adm-ghost" disabled={invite.isPending} onClick={onClose}>{done ? 'Đóng' : 'Huỷ'}</button>
          {done && <button type="button" className="btn-primary" onClick={copy}>{copied ? 'Đã chép' : 'Chép liên kết'}</button>}
          {!done && <button type="button" className="btn-primary" disabled={!email.trim() || invite.isPending} onClick={() => invite.mutate()}>Mời</button>}
        </footer>
      </div>
    </div>
  )
}

/** Ô phòng ban của một người: tên các phòng ban, nút "+" mở menu tích; mỗi lần tích lưu ngay. */
function DeptCell({ userId, name, ids, departments, onSave }: { userId: string; name: string; ids: string[]; departments: Dept[]; onSave: (userId: string, ids: string[]) => void }) {
  const pop = usePopover()
  const names = departments.filter((d) => ids.includes(d.id)).map((d) => d.name)
  return (
    <div className="adm-dept-cell" ref={pop.ref}>
      <span className="adm-dept-names">{names.join(', ') || <span className="adm-faint">Chưa có</span>}</span>
      <button type="button" className="adm-mini" aria-label={`Phòng ban của ${name}`} aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}><Icon name="plus" /></button>
      {pop.open && (
        <fieldset className="adm-pop"><legend className="adm-sr">{`Phòng ban của ${name}`}</legend>
          {departments.length === 0 && <p className="adm-note">Chưa có phòng ban.</p>}
          {departments.map((d) => (
            <label key={d.id}>
              <input type="checkbox" aria-label={d.name} checked={ids.includes(d.id)} onChange={(e) => onSave(userId, e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id))} />{d.name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  )
}

/** Khối "Phòng ban" bên phải: danh sách tên · số người, Phòng ban mới, Đổi tên tại chỗ (ô nhập, Huỷ, Lưu). */
function DeptPanel({ departments, onError }: { departments: Dept[]; onError: (m: string) => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [edit, setEdit] = useState<{ id: string | null; name: string } | null>(null)
  const save = useMutation({
    mutationFn: async (e: { id: string | null; name: string }) => { if (e.id) await rpc.admin.departments.rename({ id: e.id, name: e.name }); else await rpc.admin.departments.create({ name: e.name }) },
    onSuccess: () => { setEdit(null); void qc.invalidateQueries({ queryKey: ['admin'] }) },
    onError: (e) => onError((e as Error).message),
  })
  const cur = edit?.id ? departments.find((d) => d.id === edit.id) : undefined
  const editor = (e: { id: string | null; name: string }) => (
    <li className="adm-dept-edit">
      <input aria-label={e.id ? 'Tên mới của phòng ban' : 'Tên phòng ban mới'} value={e.name} maxLength={60} ref={(el) => el?.focus()} onChange={(ev) => setEdit({ ...e, name: ev.target.value })}
        onKeyDown={(ev) => { if (ev.key === 'Enter' && e.name.trim()) save.mutate({ id: e.id, name: e.name.trim() }); if (ev.key === 'Escape') setEdit(null) }} />
      <span className="adm-dept-edit-row">
        <span className="adm-faint">{cur ? `Đang đổi tên từ ${cur.name} · ${cur.members} người` : 'Phòng ban mới'}</span>
        <button type="button" className="adm-ghost sm" disabled={save.isPending} onClick={() => setEdit(null)}>Huỷ</button>
        <button type="button" className="adm-line sm" disabled={!e.name.trim() || save.isPending} onClick={() => save.mutate({ id: e.id, name: e.name.trim() })}>Lưu</button>
      </span>
    </li>
  )
  return (
    <aside className="adm-card adm-depts">
      <header><h2>Phòng ban</h2><button type="button" className="adm-line sm" onClick={() => setEdit({ id: null, name: '' })}><Icon name="plus" />Phòng ban mới</button></header>
      <ul className="adm-dept-list">
        {departments.map((d) => (edit?.id === d.id ? <li key={d.id}>{editor(edit)}</li> : (
          <li key={d.id}><span className="adm-li-t"><b>{d.name}</b><span className="adm-faint">{`${d.members} người`}</span></span>
            <button type="button" className="adm-link" aria-label={`Đổi tên ${d.name}`} onClick={() => setEdit({ id: d.id, name: d.name })}>Đổi tên</button></li>
        )))}
        {edit && edit.id === null && <li key="new">{editor(edit)}</li>}
      </ul>
      <p className="adm-note">Một người thuộc được nhiều phòng ban. Skill và kết nối công ty chọn phạm vi theo các phòng ban này.</p>
    </aside>
  )
}

/** B5b Thành viên và phòng ban. */
export function MembersDepts() {
  const rpc = useRpc()
  const qc = useQueryClient()
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => rpc.admin.members.list({}) })
  const depts = useQuery({ queryKey: ['admin', 'departments'], queryFn: () => rpc.admin.departments.list({}) })
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const [removing, setRemoving] = useState<Member | null>(null)
  const [inviting, setInviting] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [error, setError] = useState<string | null>(null)
  const done = () => { setError(null); void qc.invalidateQueries({ queryKey: ['admin'] }) }
  const fail = (e: unknown) => setError((e as Error).message)
  const setRole = useMutation({ mutationFn: (i: { userId: string; role: 'admin' | 'member' }) => rpc.admin.members.setRole(i), onSuccess: done, onError: fail })
  const setDepts = useMutation({ mutationFn: (i: { userId: string; departmentIds: string[] }) => rpc.admin.members.setDepartments(i), onSuccess: done, onError: fail })
  const list = members.data ?? []
  const departments = depts.data ?? []
  return (
    <>
      <div className="adm-head">
        <div><h1 className="adm-h">Thành viên và phòng ban</h1>{!members.isPending && <p className="adm-sub">{`${list.length} thành viên · ${departments.length} phòng ban`}</p>}</div>
        <button type="button" className="btn-primary" onClick={() => setInviting(true)}><Icon name="plus" />Mời thành viên</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="adm-cols">
        <section className="adm-card">
          {members.isPending ? <p className="adm-empty">Đang tải…</p> : <>
          <table className="adm-table adm-members">
            <thead><tr><th>Người</th><th>Vai trò</th><th>Phòng ban</th><th className="r">Bot</th><th>Tham gia</th><th><span className="adm-sr">Gỡ khỏi công ty</span></th></tr></thead>
            <tbody>
              {list.slice(0, shown).map((m) => (
                <tr key={m.userId}>
                  <td><span className="adm-person"><Avatar id={m.userId} name={m.name} /><span className="adm-li-t"><b>{m.name}</b><span className="adm-faint">{m.email}</span></span></span></td>
                  <td>
                    {m.role === 'owner'
                      ? <select aria-label={`Vai trò của ${m.name}`} value="owner" disabled><option value="owner">Chủ sở hữu</option></select>
                      : <select aria-label={`Vai trò của ${m.name}`} value={m.role} onChange={(e) => setRole.mutate({ userId: m.userId, role: e.target.value as 'admin' | 'member' })}><option value="admin">Quản trị</option><option value="member">Thành viên</option></select>}
                  </td>
                  <td><DeptCell userId={m.userId} name={m.name} ids={m.departmentIds} departments={departments} onSave={(userId, departmentIds) => setDepts.mutate({ userId, departmentIds })} /></td>
                  <td className="r">{m.bots}</td>
                  <td>{dmy(m.joinedAt)}</td>
                  <td className="r">{me.data && m.role !== 'owner' && m.userId !== me.data.user.id && <button type="button" className="adm-ghost sm danger" aria-label={`Gỡ ${m.name}`} onClick={() => setRemoving(m)}>Gỡ</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <footer className="adm-table-foot">
            <span className="adm-faint">{`1–${Math.min(shown, list.length)} trong ${list.length} người`}</span>
            {shown < list.length && <button type="button" className="adm-link" onClick={() => setShown(shown + PAGE)}>Xem thêm</button>}
          </footer>
          </>}
        </section>
        <DeptPanel departments={departments} onError={setError} />
      </div>
      {removing && <RemoveMember member={removing} members={list} onClose={() => setRemoving(null)} />}
      {inviting && <InviteDialog onClose={() => { setInviting(false); void qc.invalidateQueries({ queryKey: ['admin'] }) }} />}
    </>
  )
}
