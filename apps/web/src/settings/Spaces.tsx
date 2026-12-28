import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type SpaceListItem, type SpaceMember, spaceRoleLabel } from '@aris/contracts'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { NewSpace } from '../shell/NewSpace.tsx'
import { AddPeople } from './AddPeople.tsx'
import { RemovePerson } from './RemovePerson.tsx'

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không lưu được. Thử lại sau.')

/** Dòng phụ ở danh sách: số người, bot, nhóm; Cá nhân chỉ có bạn. */
function spaceSub(s: SpaceListItem): string {
  const head = s.isPersonal ? 'Chỉ bạn' : `${s.people} người`
  return `${head} · ${s.bots} bot${s.groups ? ` · ${s.groups} nhóm` : ''}`
}

/** Cài đặt → Space (bản vẽ thread riêng màn 1): space của mình, vai trò ở từng space; chỉ space mình quản trị mới mở được. */
export function Spaces() {
  const rpc = useRpc()
  const spaces = useQuery({ queryKey: ['spaces'], queryFn: () => rpc.spaces.list() })
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const open = spaces.data?.find((s) => s.id === openId)
  if (open) return <SpaceDetail key={open.id} space={open} onBack={() => setOpenId(null)} />
  // Space chung trước, Cá nhân cuối như bản vẽ.
  const list = [...(spaces.data ?? []).filter((s) => !s.isPersonal), ...(spaces.data ?? []).filter((s) => s.isPersonal)]
  return (
    <section className="cmp sp">
      <header className="cmp-head">
        <div>
          <h2>Space</h2>
          <p className="sum">Space chung là chỗ nhiều người cùng dùng bot. Mỗi người có thread riêng với từng bot. Space Cá nhân chỉ có bạn.</p>
        </div>
      </header>
      {spaces.isPending && <p className="kn-empty">Đang tải…</p>}
      {list.length > 0 && (
        <div className="sp-card">
          {list.map((s) => {
            const body = (<>
              <Icon name="space" />
              <span className="sp-text"><span className="sp-name">{s.name}</span><span className="sp-sub">{spaceSub(s)}</span></span>
              <span className="sp-role">{spaceRoleLabel(s)}</span>
            </>)
            return !s.isPersonal && s.role !== 'member'
              ? <button type="button" key={s.id} className="sp-row" onClick={() => setOpenId(s.id)}>{body}<Icon name="chevron" /></button>
              : <div key={s.id} className="sp-row">{body}</div>
          })}
        </div>
      )}
      <div><button type="button" className="btn-primary" onClick={() => setCreating(true)}>Space mới</button></div>
      {creating && <NewSpace onClose={() => setCreating(false)} onCreated={() => setCreating(false)} />}
    </section>
  )
}

/** Chi tiết space (màn 2): đổi tên, người trong space, vai trò, Gỡ. Chủ space không đổi vai trò, không gỡ được. */
function SpaceDetail({ space, onBack }: { space: SpaceListItem; onBack: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const people = useQuery({ queryKey: ['spaces', space.id, 'members'], queryFn: () => rpc.spaces.members({ spaceId: space.id }) })
  const [name, setName] = useState(space.name)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<SpaceMember | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['spaces'] })
  const rename = useMutation({ mutationFn: (n: string) => rpc.spaces.rename({ spaceId: space.id, name: n }), onSuccess: refresh })
  const setRole = useMutation({ mutationFn: (v: { userId: string; role: 'member' | 'admin' }) => rpc.spaces.setRole({ spaceId: space.id, ...v }), onSuccess: refresh })
  const save = () => {
    const n = name.trim()
    if (!n) { setName(space.name); return }
    if (n !== space.name && !rename.isPending) rename.mutate(n)
  }
  const list = people.data ?? []
  return (
    <section className="cmp sp">
      <div className="sp-top">
        <button type="button" className="icon-btn" aria-label="Về danh sách space" onClick={onBack}><Icon name="back" /></button>
        <h2>{space.name}</h2>
      </div>
      <div className="field sp-field">
        <label htmlFor="sp-name">Tên space</label>
        <input id="sp-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } }} />
      </div>
      {rename.error && <p className="form-error" role="alert">{errText(rename.error)}</p>}
      <div className="sp-people">
        <div className="sp-people-head">
          <span className="sp-h">{people.data ? `Người trong space · ${list.length}` : 'Người trong space'}</span>
          <span className="sp-sub">Quản trị thêm, gỡ người, đặt vai trò và đọc được thread của người khác.</span>
        </div>
        <button type="button" className="btn-primary sp-add" onClick={() => setAdding(true)}>Thêm người</button>
        {list.length > 0 && (
          <div className="sp-card sp-list">
            {list.map((m) => {
              const self = m.userId === me.data?.user.id
              return (
                <div key={m.userId} className="sp-row sp-person">
                  <Avatar id={m.userId} name={m.name} />
                  <span className="sp-text"><span className="sp-name">{m.name}</span><span className="sp-sub">{m.bots.length ? `${m.email} · chủ ${m.bots.join(', ')}` : m.email}</span></span>
                  {m.role === 'owner' ? <span className="sp-role">Chủ space</span> : (
                    <span className="sp-acts">
                      <select aria-label="Vai trò" className="sp-select" value={m.role} disabled={self || setRole.isPending}
                        onChange={(e) => setRole.mutate({ userId: m.userId, role: e.target.value as 'member' | 'admin' })}>
                        <option value="member">Thành viên</option>
                        <option value="admin">Quản trị</option>
                      </select>
                      {!self && <button type="button" className="sp-del" aria-label={`Gỡ ${m.name}`} onClick={() => setRemoving(m)}>Gỡ</button>}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      {setRole.error && <p className="form-error" role="alert">{errText(setRole.error)}</p>}
      <p className="sp-note">Chỉ thêm được người đã ở trong công ty; mời người mới ở mục Thành viên. Người còn là chủ bot trong space thì phải chuyển hoặc xoá bot trước khi gỡ.</p>
      {adding && <AddPeople spaceId={space.id} spaceName={space.name} inSpace={list.map((m) => m.userId)} onClose={() => setAdding(false)} />}
      {removing && <RemovePerson spaceId={space.id} spaceName={space.name} person={removing} onClose={() => setRemoving(null)} />}
    </section>
  )
}
