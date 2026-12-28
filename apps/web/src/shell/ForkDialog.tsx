import { useEffect, useId, useRef } from 'react'
import { hhmm } from '../lib/time.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'


/** NC23a: hộp xác nhận Rẽ nhánh (bản vẽ A2, chữ theo spec mục 4). Lỗi của API (bot đang làm...) hiện ngay trong hộp. */
export function ForkDialog({ botName, at, busy, error, onConfirm, onCancel }: {
  botName: string; at: Date; busy: boolean; error: string | null; onConfirm: () => void; onCancel: () => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  useDialogTrap(boxRef, { onClose: onCancel, busy })
  useEffect(() => { cancelRef.current?.focus() }, [])
  const t = hhmm(at)
  return (
    <div className="settings-overlay fork-overlay">
      <div ref={boxRef} className="del-bot fork-dlg" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{`Rẽ nhánh từ câu trả lời lúc ${t}?`}</h2>
        <p className="muted">{`Mở phiên mới, ${botName} nhớ tới câu trả lời lúc ${t}. Các tin sau đó vẫn ở trong lịch sử, nhưng ${botName} sẽ không nhớ trong phiên mới.`}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="del-end">
          <button ref={cancelRef} type="button" className="cmp-btn" disabled={busy} onClick={onCancel}>Huỷ</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={onConfirm}>Rẽ nhánh</button>
        </div>
      </div>
    </div>
  )
}
