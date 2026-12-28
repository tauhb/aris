// Hộp "Xuất workflow ra tệp" (workflows.export): nhắc nội dung tự gõ vẫn nằm trong tệp, hiện cảnh báo của máy chủ, rồi tải về.
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { useInitialFocus } from './forms/shared.tsx'

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** `flush`: lưu nốt nháp đang sửa trước khi xuất nháp (false là chưa lưu được). Chọn xuất Nháp hoặc Phiên bản hiện hành (đã xuất bản). */
export function ExportDialog({ workflowId, name, flush, onClose }: { workflowId: string; name: string; flush?(): Promise<boolean>; onClose(): void }) {
  const rpc = useRpc()
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose })
  useInitialFocus(boxRef)
  const [source, setSource] = useState<'draft' | 'live'>('draft')
  const meta = useQuery({ queryKey: ['workflow-export-meta', workflowId], queryFn: () => rpc.workflows.get({ id: workflowId }), gcTime: 0, staleTime: 0, retry: false })
  const ver = meta.data?.currentVersion ?? null
  const ex = useQuery({
    queryKey: ['workflow-export', workflowId, source, source === 'live' ? ver?.id ?? '' : ''],
    enabled: source === 'draft' || !!ver,
    gcTime: 0, staleTime: 0, retry: false,
    queryFn: async () => {
      if (source === 'draft' && flush && !(await flush())) throw new Error('Chưa lưu được bản nháp nên chưa xuất. Kiểm tra trạng thái lưu ở thanh trên rồi thử lại.')
      return rpc.workflows.export({ id: workflowId, ...(source === 'live' && ver ? { versionId: ver.id } : {}) })
    },
  })
  const download = () => {
    if (!ex.data) return
    const blob = new Blob([JSON.stringify(ex.data.file, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = ex.data.filename
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} tabIndex={-1} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-export-title">
        <h2 id="wf-export-title">Xuất workflow ra tệp</h2>
        <p className="sp-body">{`Tệp của "${name}" bỏ mã bot, bảng, cột, kênh, kết nối, người, khoá và dữ liệu ghim; những chỗ đó để trống cho người nhập chọn lại.`}</p>
        <p className="wf-note warn">Lời giao bot, lời đề xuất và nội dung thư (cả tham số bạn tự gõ) vẫn nằm trong tệp. Xem lại trước khi gửi cho người khác.</p>
        {ver && (
          <fieldset className="wf-f wf-set">
            <legend>Xuất bản nào</legend>
            <label className="wf-chk wf-radio"><input type="radio" name="wf-export-src" checked={source === 'draft'} onChange={() => setSource('draft')} /><span>Nháp đang sửa</span></label>
            <label className="wf-chk wf-radio"><input type="radio" name="wf-export-src" checked={source === 'live'} onChange={() => setSource('live')} /><span>{`Phiên bản hiện hành (v${ver.version})`}</span></label>
          </fieldset>
        )}
        {ex.isFetching && <p className="wf-hint" role="status">Đang chuẩn bị tệp…</p>}
        {ex.error != null && !ex.isFetching && <p className="form-error" role="alert">{errText(ex.error, 'Không xuất được tệp.')} <button type="button" className="btn-text" onClick={() => void ex.refetch()}>Thử lại</button></p>}
        {ex.data && !ex.isFetching && ex.data.warnings.length > 0 && (
          <div className="wf-note warn" role="status"><ul className="wf-pick-warn">{ex.data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>
        )}
        <div className="ng-foot">
          <button type="button" className="btn-text" onClick={onClose}>Đóng</button>
          <button type="button" className="btn-primary" disabled={!ex.data || ex.isFetching} onClick={download}>Tải về</button>
        </div>
      </div>
    </div>
  )
}
