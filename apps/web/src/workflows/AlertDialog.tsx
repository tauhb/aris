// Hộp "Báo lỗi" của workflow (workflows.setAlert): khi nào báo (lần đầu / mỗi lần / tắt) và báo thêm cho ai. Người chạy luôn được báo.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Alert } from '@aris/contracts/workflows'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { MemberPicker, useInitialFocus } from './forms/shared.tsx'

const MODES: Array<{ mode: Alert['mode']; label: string; hint: string }> = [
  { mode: 'first', label: 'Lần đầu và khi lỗi liên tiếp 5 lần', hint: 'Báo khi workflow vừa chuyển từ chạy tốt sang lỗi, và nhắc lại khi lỗi liên tiếp tới lần thứ 5.' },
  { mode: 'every', label: 'Mỗi lần lỗi', hint: 'Báo mỗi lần chạy thật bị lỗi, gộp lại tối đa 1 tin trong 10 phút.' },
  { mode: 'off', label: 'Tắt', hint: 'Không báo cho ai, kể cả người chạy. Danh sách người báo thêm vẫn được giữ để bật lại.' },
]
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

export function AlertDialog({ workflowId, onClose }: { workflowId: string; onClose(): void }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const boxRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useInitialFocus(boxRef)
  // Truy vấn riêng, luôn lấy mới: không điền từ bản cũ trong bộ nhớ đệm của trình soạn.
  const wf = useQuery({ queryKey: ['workflow-alert', workflowId], queryFn: () => rpc.workflows.get({ id: workflowId }), staleTime: 0, gcTime: 0, retry: false })
  const [mode, setMode] = useState<Alert['mode']>('first')
  const [users, setUsers] = useState<string[]>([])
  const seeded = useRef(false)
  const touched = useRef(false)
  // Điền theo cấu hình đang lưu một lần, chỉ khi lần tải xong và người dùng chưa chạm vào ô nào.
  useEffect(() => { if (wf.data && !wf.isFetching && !seeded.current && !touched.current) { seeded.current = true; setMode(wf.data.alert.mode); setUsers(wf.data.alert.userIds) } }, [wf.data, wf.isFetching])
  const save = async () => {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      await rpc.workflows.setAlert({ id: workflowId, alert: { mode, userIds: users } })
      void qc.invalidateQueries({ queryKey: ['workflow', workflowId] })
      void qc.invalidateQueries({ queryKey: ['workflow-alert', workflowId] })
      onClose()
    } catch (e) { setErr(errText(e, 'Không lưu được cài đặt báo lỗi.')); setBusy(false) }
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} tabIndex={-1} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-alert-title">
        <h2 id="wf-alert-title">Báo lỗi</h2>
        <p className="sp-body">Chỉ tính các lần chạy thật. Thông báo có tên workflow, tên bước và mã lỗi, không có dữ liệu khách. Khi bật, người chạy workflow luôn được báo; chọn Tắt thì không ai được báo.</p>
        {wf.isPending && <p className="wf-hint" role="status">Đang tải…</p>}
        {wf.error != null && <p className="form-error" role="alert">{errText(wf.error, 'Không tải được cài đặt báo lỗi.')}</p>}
        {wf.data && (
          <>
            <fieldset className="wf-f wf-set">
              <legend>Khi nào báo</legend>
              {MODES.map((m) => (
                <label key={m.mode} className="wf-chk wf-radio">
                  <input type="radio" name="wf-alert-mode" checked={mode === m.mode} onChange={() => { touched.current = true; setMode(m.mode) }} />
                  <span>{m.label}<small className="wf-hint">{m.hint}</small></span>
                </label>
              ))}
            </fieldset>
            {mode !== 'off' && <MemberPicker spaceId={wf.data.spaceId} label="Báo thêm cho" value={users} max={10} onChange={(v) => { touched.current = true; setUsers(v) }} />}
          </>
        )}
        {err && <p className="form-error" role="alert">{err}</p>}
        <div className="ng-foot">
          <button type="button" className="btn-text" disabled={busy} onClick={onClose}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={busy || !wf.data} onClick={() => void save()}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
        </div>
      </div>
    </div>
  )
}
