import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import '../styles/sources.css'

export const apiErrText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
export const KEY_NOTE = 'Khoá được mã hoá, bot và runner không thấy khoá.'

/** Ô khoá: một ô password, hay hai ô Tên đăng nhập, Mật khẩu với kiểu Basic (giá trị là `user:pass`). */
export function KeyFields({ basic, value, onChange, id }: { basic: boolean; value: string; onChange(value: string): void; id: string }) {
  if (!basic) {
    return <div className="field"><label htmlFor={id}>Khoá</label><input id={id} type="password" value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)} /></div>
  }
  const at = value.indexOf(':')
  const user = at < 0 ? value : value.slice(0, at)
  const pass = at < 0 ? '' : value.slice(at + 1)
  const emit = (u: string, p: string) => onChange(u || p ? `${u}:${p}` : '')
  return (
    <div className="kn-two">
      <div className="field"><label htmlFor={`${id}-u`}>Tên đăng nhập</label><input id={`${id}-u`} value={user} autoComplete="off" onChange={(e) => emit(e.target.value, pass)} /></div>
      <div className="field"><label htmlFor={`${id}-p`}>Mật khẩu</label><input id={`${id}-p`} type="password" value={pass} autoComplete="off" onChange={(e) => emit(user, e.target.value)} /></div>
    </div>
  )
}

/** Hộp nhập khoá của nguồn API (chỉ ghi, không đọc lại). Xong hiện gợi ý mới trên dòng qua `onSaved`. */
export function ApiKeyDialog(p: { connectorId: string; label: string; basic?: boolean; onClose(): void; onSaved?(keyHint: string): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [key, setKey] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => rpc.sources.setKey({ connectorId: p.connectorId, key }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['connections'] }); p.onSaved?.(r.keyHint); p.onClose() },
    onError: (e) => setErr(apiErrText(e)),
  })
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose: p.onClose, busy: save.isPending })
  useEffect(() => { boxRef.current?.querySelector<HTMLInputElement>('input')?.focus() }, [])
  const submit = (e: FormEvent) => { e.preventDefault(); if (key && !save.isPending) { setErr(null); save.mutate() } }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg" role="dialog" aria-modal="true" aria-label={`Khoá cho ${p.label}`}>
        <div className="ng-head"><h2>Khoá cho {p.label}</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={save.isPending} onClick={p.onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={submit}>
          <KeyFields basic={!!p.basic} value={key} id="src-key" onChange={(v) => { setKey(v); setErr(null) }} />
          <p className="kn-hint">{KEY_NOTE}</p>
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end">
            <button type="button" className="kn-btn plain" disabled={save.isPending} onClick={p.onClose}>Huỷ</button>
            <button type="submit" className="kn-btn primary" disabled={!key || save.isPending}>Lưu</button>
          </div>
        </form>
      </div>
    </div>
  )
}
