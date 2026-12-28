import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Hộp Space mới (bản vẽ thread riêng màn 6): tên, thêm người trong công ty (có thể làm sau). Người tạo là chủ space. */
export function NewSpace({ onClose, onCreated }: { onClose: () => void; onCreated: (s: { id: string; name: string }) => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: () => rpc.me.get() })
  const org = useQuery({ queryKey: ['members'], queryFn: () => rpc.members.list() })
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const create = useMutation({
    mutationFn: () => rpc.spaces.create({ name: name.trim(), userIds: picked }),
    onSuccess: (s) => { void qc.invalidateQueries({ queryKey: ['spaces'] }); onCreated(s) },
  })
  const boxRef = useRef<HTMLFormElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: create.isPending })
  useEffect(() => { nameRef.current?.focus() }, [])

  const people = (org.data ?? []).filter((m) => m.userId !== me.data?.user.id)
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const ready = !!name.trim() && !create.isPending

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog" role="dialog" aria-modal="true" aria-labelledby="ns-title"
        onSubmit={(e) => { e.preventDefault(); if (ready) create.mutate() }}>
        <div className="ng-head"><h2 id="ns-title">Space mới</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        <div className="field sp-field"><label htmlFor="ns-name">Tên space</label><input id="ns-name" ref={nameRef} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></div>
        <fieldset className="ng-bots">
          <legend>Thêm người (có thể làm sau)</legend>
          {people.length ? (
            <div className="ng-list">
              {people.map((m) => (
                <label key={m.userId} className="ng-pick">
                  <input type="checkbox" aria-label={m.name} checked={picked.includes(m.userId)} onChange={() => toggle(m.userId)} />
                  <span className="sp-grow">{m.name}</span><span className="ng-tag">{m.email}</span>
                </label>
              ))}
            </div>
          ) : org.data && <p className="ng-empty">Chưa có ai khác trong công ty. Mời người mới ở Cài đặt → Thành viên.</p>}
        </fieldset>
        <p className="ng-note">Bạn là chủ space. Người được thêm vào với vai trò Thành viên, đổi được sau trong Cài đặt → Space.</p>
        {create.error && <p className="form-error" role="alert">{(create.error as Error).message}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={!ready}>Tạo space</button>
        </div>
      </form>
    </div>
  )
}
