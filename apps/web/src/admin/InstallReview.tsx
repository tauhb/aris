import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Rpc } from '../lib/rpc.ts'
import { useRpc } from '../lib/rpc.ts'
import { ScopePicker, scopeEmpty, scopeOut } from './ScopePicker.tsx'
import { Dialog, Title } from './SkillReview.tsx'
import { type Dept, type OrgScope, type SpaceItem, dm } from './util.ts'

export type InstallRequestT = Awaited<ReturnType<Rpc['admin']['installRequests']['list']>>[number]
const ALL: OrgScope = { all: true, spaceIds: [], departmentIds: [] }

/** Hộp Duyệt plugin hay nguồn API (admin-duyet-plugin-*): phạm vi, ghi chú Sau khi duyệt; Duyệt mờ khi phạm vi rỗng. */
export function InstallApprove({ item, departments, spaces, onClose }: { item: InstallRequestT; departments: Dept[]; spaces: SpaceItem[]; onClose(): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const id = useId()
  const [scope, setScope] = useState<OrgScope>(ALL)
  const empty = scopeEmpty(scope)
  const plugin = item.targetKind === 'plugin'
  const approve = useMutation({ mutationFn: () => rpc.admin.installRequests.approve({ requestId: item.requestId, scope: scopeOut(scope) }), onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin'] }); onClose() } })
  const who = item.requesterName
  return (
    <Dialog labelId={id} title={<Title verb={plugin ? 'Duyệt plugin' : 'Duyệt nguồn'} name={item.name} />} sub={`${who} đề xuất ${dm(item.createdAt)}`} busy={approve.isPending} onClose={onClose}
      end={<>
        <button type="button" className="adm-ghost" disabled={approve.isPending} onClick={onClose}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={empty || approve.isPending} onClick={() => approve.mutate()}>Duyệt</button>
      </>}>
      <p className="adm-note">{plugin ? `${item.skills} skill · ${item.mcp} nguồn MCP` : `${item.operations} thao tác`}</p>
      <ScopePicker value={scope} onChange={setScope} departments={departments} spaces={spaces} />
      {empty && <p className="form-error small" role="alert">Tích ít nhất một phòng ban hoặc space, hoặc chọn Toàn công ty.</p>}
      <div className="adm-after" aria-live="polite"><b>Sau khi duyệt:</b>{` thành đồ của công ty, ${who} không còn bản cá nhân`}</div>
      {approve.error && <p className="form-error" role="alert">{(approve.error as Error).message}</p>}
    </Dialog>
  )
}
