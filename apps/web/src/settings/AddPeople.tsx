import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Avatar } from '../components/Avatar.tsx'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Hộp Thêm người vào space (bản vẽ màn 3): chọn người đã ở trong công ty, chưa ở space, và vai trò khi vào. */
export function AddPeople({ spaceId, spaceName, inSpace, onClose }: { spaceId: string; spaceName: string; inSpace: string[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const org = useQuery({ queryKey: ['members'], queryFn: () => rpc.members.list() })
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const add = useMutation({
    mutationFn: () => rpc.spaces.addMembers({ spaceId, userIds: picked, role }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['spaces'] }); onClose() },
  })
  const boxRef = useRef<HTMLFormElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: add.isPending })
  useEffect(() => { searchRef.current?.focus() }, [])

  const needle = q.trim().toLowerCase()
  const candidates = (org.data ?? []).filter((m) => !inSpace.includes(m.userId))
  const shown = candidates.filter((m) => !needle || m.name.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle))
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const title = `Thêm người vào ${spaceName}`

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog" role="dialog" aria-modal="true" aria-label={title}
        onSubmit={(e) => { e.preventDefault(); if (picked.length && !add.isPending) add.mutate() }}>
        <div className="ng-head"><h2>{title}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <input ref={searchRef} className="sp-search" type="search" aria-label="Tìm theo tên hoặc email" placeholder="Tìm theo tên hoặc email" value={q} onChange={(e) => setQ(e.target.value)} />
        {shown.length ? (
          <div className="ng-list">
            {shown.map((m) => (
              <label key={m.userId} className="ng-pick sp-pick">
                <input type="checkbox" aria-label={m.name} checked={picked.includes(m.userId)} onChange={() => toggle(m.userId)} />
                <Avatar id={m.userId} name={m.name} />
                <span className="sp-text"><span className="sp-name">{m.name}</span><span className="sp-sub">{m.email}</span></span>
              </label>
            ))}
          </div>
        ) : org.data && <p className="ng-empty">{candidates.length ? 'Không thấy ai khớp.' : `Mọi người trong công ty đã ở trong ${spaceName}.`}</p>}
        <div className="sp-roles" role="radiogroup" aria-label="Vai trò">
          <span>Vào với vai trò</span>
          {([['member', 'Thành viên'], ['admin', 'Quản trị']] as const).map(([v, l]) => (
            <label key={v}><input type="radio" name="sp-add-role" checked={role === v} onChange={() => setRole(v)} />{l}</label>
          ))}
        </div>
        <p className="ng-note">{`Người mới thấy bot và nhóm trong ${spaceName}, có thread riêng với từng bot. Họ không thấy tin của người khác.`}</p>
        {add.error && <p className="form-error" role="alert">{(add.error as Error).message}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!picked.length || add.isPending}>{picked.length ? `Thêm ${picked.length} người` : 'Thêm người'}</button>
        </div>
      </form>
    </div>
  )
}
