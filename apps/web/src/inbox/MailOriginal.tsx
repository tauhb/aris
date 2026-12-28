import '../styles/channels.css'
import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { fmtDayTime } from '../lib/time.ts'

/** Hộp "Thư gốc" (bản vẽ E6): người gửi, nhận, CC, ngày, tiêu đề và toàn bộ thư dạng chữ (cả phần trích dẫn). Không bao giờ vẽ HTML. */
export function MailOriginal({ messageId, onClose }: { messageId: string; onClose(): void }) {
  const rpc = useRpc()
  const q = useQuery({ queryKey: ['mail-original', messageId], queryFn: () => rpc.channels.mailOriginal({ messageId }), staleTime: 60_000 })
  const box = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose })
  const m = q.data
  return (
    <div className="ng-overlay ch-sheet" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="ng kn-dlg em-orig" role="dialog" aria-modal="true" aria-labelledby="mo-h">
        <div className="ng-head"><h2 id="mo-h">Thư gốc</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
        {q.isError && <p className="form-error" role="alert">Không mở được thư gốc. Thử lại sau.</p>}
        {!m && !q.isError && <p className="em-wait" aria-busy="true">Đang mở thư…</p>}
        {m && (
          <>
            <dl className="em-kv">
              <dt>Từ</dt><dd>{m.from}</dd>
              <dt>Tới</dt><dd>{m.to.join(', ')}</dd>
              {m.cc.length > 0 && (<><dt>CC</dt><dd>{m.cc.join(', ')}</dd></>)}
              {m.at && (<><dt>Ngày</dt><dd>{fmtDayTime(new Date(m.at))}</dd></>)}
              {m.subject && (<><dt>Tiêu đề</dt><dd>{m.subject}</dd></>)}
            </dl>
            <pre className="em-body">{m.text}</pre>
            {m.files.length > 0 && (
              <div className="em-files">{m.files.map((f) => <a key={f.id} className="ib-file" href={`/api/files/${f.id}`} download={f.name}><Icon name="file" /><span>{f.name}</span></a>)}</div>
            )}
            <p className="em-note">Hiện bản chữ của thư. Bot chỉ đọc phần mới (đoạn trên cùng).</p>
          </>
        )}
      </div>
    </div>
  )
}
