import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useAuth } from '../lib/auth.ts'

const deviceName = () => {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'thiết bị này'
  return `aris trên ${os}`
}

export function Passkeys() {
  const auth = useAuth(); const qc = useQueryClient()
  const list = useQuery({ queryKey: ['passkeys'], queryFn: () => auth.listPasskeys() })
  const refresh = () => qc.invalidateQueries({ queryKey: ['passkeys'] })
  const add = useMutation({ mutationFn: () => auth.addPasskey(deviceName()), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id: string) => auth.removePasskey(id), onSuccess: refresh })
  const err = (add.error ?? remove.error) as Error | null
  return (
    <div className="block">
      <div><strong>Khoá đăng nhập</strong><p className="sum">Đăng nhập bằng vân tay, Face ID hoặc khoá bảo mật, không cần mật khẩu.</p></div>
      {(list.data ?? []).map((p) => (
        <div key={p.id} className="passkey-row"><Icon name="key" />
          <span className="who">{p.name || 'Passkey'}<small>Tạo ngày {new Date(p.createdAt).toLocaleDateString('vi-VN')}</small></span>
          <button type="button" className="icon-btn" aria-label={`Xoá khoá đăng nhập ${p.name || ''}`.trim()} onClick={() => remove.mutate(p.id)}><Icon name="x" /></button>
        </div>
      ))}
      {err && <p className="form-error" role="alert">{err.message}</p>}
      <div><button type="button" className="ghost" disabled={add.isPending} onClick={() => add.mutate()}><Icon name="plus" />Thêm khoá đăng nhập</button></div>
    </div>
  )
}
