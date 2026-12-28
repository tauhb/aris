import { useEffect, useRef } from 'react'
import { useDialogTrap } from '../lib/useDialogTrap.ts'

/** Hộp xác nhận xoá của Kho (role="alertdialog"): tiêu đề, câu giải thích, nút Huỷ / nút xoá. Focus ban đầu ở Huỷ cho an toàn. */
export function Confirm({ title, body, ok = 'Xoá', busy = false, error, onOk, onClose }: { title: string; body: string; ok?: string; busy?: boolean; error?: string | null; onOk(): void; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const { requestClose } = useDialogTrap(box, { onClose, busy })
  useEffect(() => { cancel.current?.focus() }, [])
  return (
    <div className="cmp-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={box} className="cmp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="kb-cf-h" aria-describedby="kb-cf-b">
        <h2 id="kb-cf-h">{title}</h2>
        <p id="kb-cf-b" className="muted">{body}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="cmp-dacts">
          <button ref={cancel} type="button" className="cmp-btn" onClick={onClose}>Huỷ</button>
          <button type="button" className="cmp-btn danger" disabled={busy} onClick={onOk}>{ok}</button>
        </div>
      </div>
    </div>
  )
}
