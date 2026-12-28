import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PERM_LABEL, type ToolPerm } from '@aris/contracts'
import { useRpc } from '../lib/rpc.ts'
import { ScopePicker, scopeEmpty, scopeOut } from './ScopePicker.tsx'
import { Dialog } from './SkillReview.tsx'
import type { Dept, OrgScope, SpaceItem } from './util.ts'

const ALL: OrgScope = { all: true, spaceIds: [], departmentIds: [] }
const PERMS: ToolPerm[] = ['read', 'write', 'send']

export type SharedRow = Awaited<ReturnType<ReturnType<typeof useRpc>['admin']['connections']['shared']>>[number]

/** Hộp "Thêm kết nối dùng chung" (chọn kết nối của bạn, quyền, phạm vi) hoặc, có `existing`, "Sửa phạm vi" của một kết nối đang dùng chung. */
export function SharedConnectionDialog({ existing, departments, spaces, onClose }: { existing?: SharedRow; departments: Dept[]; spaces: SpaceItem[]; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const shareable = useQuery({ queryKey: ['admin', 'shareable'], queryFn: () => rpc.admin.connections.shareable({}), enabled: !existing })
  const [pick, setPick] = useState<string | null>(null)
  const [perms, setPerms] = useState<ToolPerm[]>(existing?.permissions ?? ['read'])
  const [scope, setScope] = useState<OrgScope>(existing?.scope ?? ALL)
  const list = shareable.data ?? []
  const chosen = existing ? { id: existing.id, canSend: existing.canSend } : (list.find((c) => c.id === (pick ?? list[0]?.id)) ?? null)
  const empty = scopeEmpty(scope)
  const save = useMutation({
    mutationFn: () => rpc.admin.connections.setShared({ connectionId: chosen!.id, shared: true, permissions: PERMS.filter((p) => perms.includes(p) && (p !== 'send' || chosen!.canSend)), scope: scopeOut(scope) }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() },
  })
  const tick = (p: ToolPerm, on: boolean) => setPerms(on ? [...perms, p] : perms.filter((x) => x !== p))
  const effective = perms.filter((p) => p !== 'send' || chosen?.canSend)
  const ready = !!chosen && effective.length > 0 && !empty
  return (
    <Dialog labelId={id} title={existing ? `Sửa phạm vi ${existing.label}` : 'Thêm kết nối dùng chung'} sub={existing ? existing.account : 'Bot dùng kết nối này khi người nhắn chưa có kết nối riêng.'} busy={save.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={save.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!ready || save.isPending} onClick={() => save.mutate()}>Lưu</button>
      </>}>
      {!existing && (
        <div className="adm-form">
          <label htmlFor={`${id}-c`}>Kết nối của bạn</label>
          {shareable.isSuccess && list.length === 0
            ? <p className="adm-note">Bạn chưa có kết nối nào chưa dùng chung. Nối Gmail, Lịch hay app khác ở Skills và Kết nối → Kết nối của tôi trước.</p>
            : <select id={`${id}-c`} value={chosen?.id ?? ''} onChange={(e) => setPick(e.target.value)}>{list.map((c) => <option key={c.id} value={c.id}>{`${c.label} · ${c.account}`}</option>)}</select>}
        </div>
      )}
      {!existing && (
        <fieldset className="adm-scope">
          <legend>Quyền của bot</legend>
          <div className="adm-scope-box adm-permrow">
            {PERMS.map((p) => (
              <label key={p} className={p === 'send' && !chosen?.canSend ? 'adm-check is-off' : 'adm-check'}>
                <input type="checkbox" checked={effective.includes(p)} disabled={p === 'send' && !chosen?.canSend} onChange={(e) => tick(p, e.target.checked)} />{PERM_LABEL[p]}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />
      {empty && <p className="form-error small" role="alert">Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.</p>}
      {save.error && <p className="form-error" role="alert">{(save.error as Error).message}</p>}
    </Dialog>
  )
}
