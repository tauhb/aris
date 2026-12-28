import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ISSUE_WORK_LIMITS } from '@aris/contracts/issues'
import type { Row, TableDetail } from '@aris/contracts/tables'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { rpcErrInfo } from './GridDialogs.tsx'

const text = (v: unknown) => (typeof v === 'string' ? v : '')

/** GĐ 4: người giao đọc và sửa đúng đoạn chữ sẽ gửi cho bot; sửa ở đây không đổi dòng. */
export function StartWorkDialog({ table, row, onClose, onStarted }: { table: TableDetail; row: Row; onClose(): void; onStarted(): void }) {
  const rpc = useRpc()
  const map = table.issues!
  const bots = useQuery({ queryKey: ['bots'], queryFn: () => rpc.bots.list({}) })
  const usable = (bots.data ?? []).filter((b) => b.spaceId === table.spaceId && b.engine !== 'agent')
  const assignee = text(row.values[map.columns.assignee])
  const [picked, setPicked] = useState<string | null>(null)
  const botId = picked ?? (usable.find((b) => `bot:${b.id}` === assignee) ?? usable[0])?.id ?? ''
  const [title, setTitle] = useState(() => text(row.values[map.columns.title]).slice(0, ISSUE_WORK_LIMITS.titleChars))
  const [description, setDescription] = useState(() => text(row.values[map.columns.description]).slice(0, ISSUE_WORK_LIMITS.descriptionChars))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLFormElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })

  async function submit() {
    setBusy(true); setError(null)
    try {
      await rpc.tables.work.start({ tableId: table.id, rowId: row.id, botId, title: title.trim(), description })
      onStarted()
    } catch (e) { setError(rpcErrInfo(e).message || 'Chưa giao được việc. Thử lại sau.'); setBusy(false) }
  }

  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog tb-dlg" role="dialog" aria-modal="true" aria-labelledby="tb-work-dlg" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <h2 id="tb-work-dlg">Nhờ bot làm</h2>
        <div className="ng-fields">
          <div className="field">
            <label htmlFor="tb-work-bot">Bot</label>
            <select id="tb-work-bot" value={botId} onChange={(e) => setPicked(e.target.value)}>{usable.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            {bots.data && !usable.length && <span className="hint">Space này chưa có bot làm nền được.</span>}
          </div>
          <div className="field">
            <label htmlFor="tb-work-name">Tiêu đề</label>
            <input id="tb-work-name" value={title} maxLength={ISSUE_WORK_LIMITS.titleChars} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="tb-work-desc">Mô tả</label>
            <textarea id="tb-work-desc" value={description} maxLength={ISSUE_WORK_LIMITS.descriptionChars} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </div>
        <p className="tb-pop-note">Cả space đọc được kết quả. Sửa chữ ở đây không đổi issue.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Huỷ</button>
          <button type="submit" className="btn-primary" disabled={busy || !botId || !title.trim()}>Bắt đầu</button>
        </div>
      </form>
    </div>
  )
}
