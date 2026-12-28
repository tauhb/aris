import { type FormEvent, useRef, useState } from 'react'
import { EMAIL } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { apiErrText } from '../ApiKeyDialog.tsx'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

/** Hộp "Địa chỉ khác của hộp này": thư gửi tới các bí danh (alias, nhóm chuyển tiếp) cũng tính là gửi tới hộp, nên không bị coi là chỉ được CC. */
export function MailAliasesDialog({ aliases, address, onClose, onSave }: { aliases: string[]; address: string; onClose(): void; onSave(a: string[]): Promise<unknown> }) {
  const [list, setList] = useState(aliases)
  const [v, setV] = useState('')
  const [bad, setBad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose, busy })
  /** Thêm ô đang nhập vào danh sách; trả danh sách mới, hoặc null khi ô sai (đã báo lỗi). Ô trống thì giữ nguyên danh sách. */
  const take = (): string[] | null => {
    const a = v.trim().toLowerCase()
    if (!a) return list
    if (!EMAIL_RE.test(a)) { setBad('Địa chỉ email chưa đúng'); return null }
    if (a === address.toLowerCase() || list.includes(a)) { setBad('Địa chỉ này đã có'); return null }
    if (list.length >= EMAIL.aliasesMax) { setBad(`Tối đa ${EMAIL.aliasesMax} địa chỉ`); return null }
    const next = [...list, a]
    setList(next); setV(''); setBad(null)
    return next
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const next = take()
    if (!next) return
    setBusy(true)
    onSave(next).catch((x) => { setBad(apiErrText(x)); setBusy(false) })
  }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="cha2-h">
      <div className="ng-head"><h2 id="cha2-h">Địa chỉ khác của hộp này</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" noValidate onSubmit={submit}>
        <p className="kn-note">Thư gửi tới các địa chỉ này cũng tính là gửi tới hộp, không bị coi là chỉ được CC.</p>
        {list.length > 0 && (
          <ul className="em-aliases">
            {list.map((a) => <li key={a}><span>{a}</span><button type="button" className="icon-btn" aria-label={`Bỏ ${a}`} disabled={busy} onClick={() => setList(list.filter((x) => x !== a))}><Icon name="x" /></button></li>)}
          </ul>
        )}
        <div className="field"><label htmlFor="cha2-a">Thêm địa chỉ</label>
          <div className="em-add">
            <input id="cha2-a" type="email" value={v} autoComplete="off" spellCheck={false} placeholder="sale@tenmien.vn" aria-invalid={bad ? true : undefined}
              onChange={(e) => { setV(e.target.value); setBad(null) }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); take() } }} />
            <button type="button" className="kn-btn" disabled={!v.trim() || busy} onClick={() => { take() }}>Thêm</button>
          </div>
          {bad && <span className="form-error em-err" role="alert">{bad}</span>}
        </div>
        <div className="kn-end"><button type="button" className="kn-btn" disabled={busy} onClick={onClose}>Huỷ</button><button type="submit" className="kn-btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button></div>
      </form>
    </div></div>
  )
}
