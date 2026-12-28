import { type FormEvent, useRef, useState } from 'react'
import { EMAIL } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

/** Hộp "Chữ ký" của kênh email: chữ ký thêm vào cuối mỗi thư bot và người trực gửi qua aris; để trống là bỏ chữ ký. */
export function MailSignatureDialog({ value, onClose, onSave }: { value: string | null; onClose(): void; onSave(s: string | null): Promise<unknown> }) {
  const [v, setV] = useState(value ?? '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose, busy })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true); setErr(null)
    onSave(v.trim() || null).catch((x) => { setErr(apiErrText(x)); setBusy(false) })
  }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chs-h">
      <div className="ng-head"><h2 id="chs-h">Chữ ký</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        <div className="field"><label htmlFor="chs-t">Nội dung chữ ký</label>
          <textarea id="chs-t" rows={4} maxLength={EMAIL.signatureMax} value={v} autoFocus onChange={(e) => { setV(e.target.value); setErr(null) }} />
          <span className="hint">Thêm vào cuối mỗi thư gửi đi. Tối đa {EMAIL.signatureMax} ký tự ({v.length}/{EMAIL.signatureMax}). Để trống thì không có chữ ký.</span></div>
        {err && <p className="form-error" role="alert">{err}</p>}
        <div className="kn-end"><button type="button" className="kn-btn" disabled={busy} onClick={onClose}>Huỷ</button><button type="submit" className="kn-btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button></div>
      </form>
    </div></div>
  )
}
