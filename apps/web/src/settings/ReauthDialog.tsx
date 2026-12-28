import { type FormEvent, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useAuth } from '../lib/auth.ts'
import { useRpc } from '../lib/rpc.ts'

/** Lỗi `reveal` đòi xác nhận lại danh tính. */
export const needsReauth = (e: unknown) => {
  const x = e as { code?: string; data?: { reauth?: boolean } } | null
  return x?.code === 'PRECONDITION_FAILED' && !!x.data?.reauth
}

/** Hộp xác nhận danh tính trước khi xem giá trị (bản vẽ 3C màn 3): passkey hoặc mật khẩu. */
export function ReauthDialog({ name, action, onDone, onCancel }: { name: string; /** Động từ của việc đang làm, mặc định "xem" (xem bí mật). */ action?: string; onDone(): void; onCancel(): void }) {
  const rpc = useRpc(); const auth = useAuth()
  const [pw, setPw] = useState('')
  const passkey = useMutation({ mutationFn: () => auth.signInPasskey(), onSuccess: onDone })
  const password = useMutation({ mutationFn: (p: string) => rpc.auth.reauth({ password: p }), onSuccess: onDone })
  const busy = passkey.isPending || password.isPending
  const err = (passkey.error ?? password.error) as Error | null
  const submit = (e: FormEvent) => { e.preventDefault(); if (!pw || busy) return; const p = pw; setPw(''); password.mutate(p) }
  return (
    <div className="cmp-overlay">
      <form className="cmp-dialog reauth" role="dialog" aria-modal="true" aria-labelledby="reauth-h" onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
        <h2 id="reauth-h">Xác nhận để {action ?? 'xem'} <span className="mono">{name}</span></h2>
        {action
          ? <p className="muted">Việc này cần xác nhận lại là anh và được ghi vào nhật ký.</p>
          : <p className="muted">Xem giá trị bí mật cần xác nhận lại là bạn. Lần xem này được ghi vào nhật ký.</p>}
        <button type="button" className="btn-primary reauth-pk" disabled={busy} onClick={() => passkey.mutate()}><Icon name="key" />Dùng passkey</button>
        <p className="reauth-or">hoặc</p>
        <label>Mật khẩu tài khoản
          <input type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        {err && <p className="form-error" role="alert">{err.message}</p>}
        <div className="reauth-end">
          <button type="button" className="cmp-btn" onClick={onCancel}>Huỷ</button>
          <button type="submit" className="cmp-btn" disabled={!pw || busy}>Xác nhận</button>
        </div>
      </form>
    </div>
  )
}
