import { useEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ownerBlockText, type SpaceMember } from '@aris/contracts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/**
 * Hộp gỡ người khỏi space (bản vẽ màn 4). Người còn là chủ bot trong space: chỉ báo không gỡ được.
 * Người khác: xác nhận; thread riêng của họ được giữ. API vẫn chặn nếu trạng thái đổi giữa chừng, lời lỗi hiện trong hộp.
 */
export function RemovePerson({ spaceId, spaceName, person, onClose }: { spaceId: string; spaceName: string; person: SpaceMember; onClose: () => void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const blocked = person.bots.length > 0
  const remove = useMutation({
    mutationFn: () => rpc.spaces.removeMember({ spaceId, userId: person.userId }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['spaces'] }); onClose() },
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLButtonElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy: remove.isPending })
  useEffect(() => { firstRef.current?.focus() }, [])
  const name = person.name
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng sp-dialog sp-confirm" role="dialog" aria-modal="true" aria-labelledby="sp-rm-title">
        <h2 id="sp-rm-title">{`Gỡ ${name} khỏi ${spaceName}?`}</h2>
        <p className="sp-body">{blocked
          ? ownerBlockText(name, person.bots, spaceName)
          : `${name} không còn thấy bot và nhóm trong ${spaceName}. Thread riêng của ${name} với các bot được giữ lại, quản trị vẫn đọc được; thêm lại thì ${name} thấy lại thread của mình.`}</p>
        {remove.error && <p className="form-error" role="alert">{(remove.error as Error).message}</p>}
        <div className="ng-foot">
          <button type="button" ref={firstRef} className="btn-text" onClick={onClose}>{blocked ? 'Đã hiểu' : 'Huỷ'}</button>
          {!blocked && <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>{`Gỡ ${name}`}</button>}
        </div>
      </div>
    </div>
  )
}
