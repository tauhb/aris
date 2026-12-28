import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { connectStartUrl, openConnectWindow, POPUP_BLOCKED } from '../lib/connect.ts'
import { type Rpc, useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { KEY_NOTE, KeyFields } from './ApiKeyDialog.tsx'

type Probe = Awaited<ReturnType<Rpc['connections']['probeMcp']>>
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')

/** Hộp thêm máy chủ MCP (bản vẽ K2): tên, đường dẫn, thử máy chủ khi rời ô đường dẫn, "Thêm và nối". */
export function AddMcp({ admin, onClose }: { admin: boolean; onClose(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [byKey, setByKey] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [headerName, setHeaderName] = useState('')
  const [probe, setProbe] = useState<{ url: string; r: Probe } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const probing = useMutation({ mutationFn: (u: string) => rpc.connections.probeMcp({ url: u }), onSuccess: (r, u) => setProbe({ url: u, r }), onError: (e) => setErr(errText(e)) })
  const add = useMutation({ mutationFn: (v: Parameters<Rpc['connections']['addMcp']>[0]) => rpc.connections.addMcp(v) })
  const busy = add.isPending
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  useEffect(() => { boxRef.current?.querySelector<HTMLInputElement>('input')?.focus() }, [])
  const u = url.trim()
  // Khoá API: máy chủ thử bằng khoá lúc bấm Thêm, không dùng kết quả tự nhận diện.
  const shown = !byKey && probe && probe.url === u ? probe.r : null
  const needClient = shown?.status === 'needs_client'
  const blocked = byKey ? !apiKey : shown?.status === 'error' || (needClient && (!admin || !clientId.trim()))
  const ready = !!label.trim() && !!u && !blocked && !busy
  const test = () => { if (!byKey && u && u !== probe?.url && !probing.isPending) { setErr(null); probing.mutate(u) } }
  const host = label.trim() || 'máy chủ'
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setErr(null)
    const added = () => { void qc.invalidateQueries({ queryKey: ['connections'] }); void qc.invalidateQueries({ queryKey: ['org-connect'] }) }
    if (byKey) {
      const name = headerName.trim()
      add.mutate({ label: label.trim(), url: u, apiKey, ...(name ? { headerName: name } : {}) }, {
        onSuccess: () => { added(); onClose() }, onError: (e) => setErr(errText(e)),
      })
      return
    }
    // Cửa sổ đăng nhập mở ngay lúc bấm; máy chủ không cần đăng nhập thì đóng lại.
    const w = openConnectWindow()
    const secret = clientSecret
    setClientSecret('')
    add.mutate({ label: label.trim(), url: u, ...(needClient && admin ? { clientId: clientId.trim(), ...(secret ? { clientSecret: secret } : {}) } : {}) }, {
      onSuccess: (r) => {
        added()
        if (r.probe.status === 'ok_no_auth') { w?.close(); onClose(); return }
        if (!w) { setErr(POPUP_BLOCKED); return }
        w.go(connectStartUrl(r.id)); onClose()
      },
      onError: (e) => { w?.close(); setErr(errText(e)) },
    })
  }
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="kn-mcp-h">
        <div className="ng-head"><h2 id="kn-mcp-h">Thêm máy chủ MCP</h2><button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={onClose}><Icon name="x" /></button></div>
        <form className="kn-form" onSubmit={submit}>
          <div className="field"><label htmlFor="kn-mcp-name">Tên</label>
            <input id="kn-mcp-name" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder="Giao hàng Nhanh" autoComplete="off" /></div>
          <div className="field"><label htmlFor="kn-mcp-url">Đường dẫn</label>
            <input id="kn-mcp-url" className="mono" value={url} onChange={(e) => setUrl(e.target.value)} onBlur={test} placeholder="https://mcp.vi-du.vn/mcp" autoComplete="off" spellCheck={false} /></div>
          <div className="field"><label htmlFor="kn-mcp-auth">Cách đăng nhập</label>
            <select id="kn-mcp-auth" value={byKey ? 'key' : 'auto'} onChange={(e) => { setByKey(e.target.value === 'key'); setApiKey(''); setErr(null) }}>
              <option value="auto">Tự nhận diện</option><option value="key">Khoá API</option>
            </select></div>
          {byKey && (<>
            <KeyFields basic={false} value={apiKey} id="kn-mcp-key" onChange={(v) => { setApiKey(v); setErr(null) }} />
            <div className="field"><label htmlFor="kn-mcp-header">Tên header</label>
              <input id="kn-mcp-header" className="mono" value={headerName} maxLength={64} onChange={(e) => { setHeaderName(e.target.value); setErr(null) }} placeholder="Authorization" autoComplete="off" spellCheck={false} /></div>
            <p className="kn-hint">Để trống thì gửi Authorization: Bearer. {KEY_NOTE}{admin ? ' Khoá này là kết nối của riêng bạn; người khác nối bằng khoá của họ.' : ''}</p>
          </>)}
          {!byKey && probing.isPending && <p className="kn-probe"><span className="kn-sub">Đang thử máy chủ…</span></p>}
          {shown && !probing.isPending && (
            <div className={`kn-probe ${shown.status === 'error' ? 'bad' : shown.status === 'needs_client' ? 'warn' : 'ok'}`} role="status">
              <Icon name={shown.status === 'error' || shown.status === 'needs_client' ? 'warn' : 'check'} />
              <span className="kn-text"><span className="kn-name">{shown.message}</span>
                {shown.status === 'needs_login' && <span className="kn-sub">Bấm Thêm và nối, cửa sổ đăng nhập của {host} sẽ mở ra.</span>}
                {shown.status === 'ok_no_auth' && <span className="kn-sub">Bấm Thêm và nối là bot dùng được ngay.</span>}
                {shown.status === 'error' && <span className="kn-sub">Máy chủ dùng khoá API thì chọn Cách đăng nhập: Khoá API.</span>}
                {needClient && <span className="kn-sub">{admin ? 'Nhập Client ID và Client secret do máy chủ cấp.' : 'Nhờ quản trị thêm máy chủ này.'}</span>}
              </span>
            </div>
          )}
          {needClient && admin && (
            <div className="kn-two">
              <div className="field"><label htmlFor="kn-mcp-cid">Client ID</label><input id="kn-mcp-cid" className="mono" value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} /></div>
              <div className="field"><label htmlFor="kn-mcp-cs">Client secret</label><input id="kn-mcp-cs" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" /></div>
            </div>
          )}
          <p className="kn-hint">{admin ? 'Máy chủ này là của công ty, mọi người nối được. Thao tác máy chủ không khai là chỉ đọc sẽ luôn hỏi trước khi chạy.' : 'Chỉ bạn dùng máy chủ này. Thao tác máy chủ không khai là chỉ đọc sẽ luôn hỏi trước khi chạy.'}</p>
          {err && <p className="form-error" role="alert">{err}</p>}
          <div className="kn-end">
            <button type="button" className="kn-btn plain" disabled={busy} onClick={onClose}>Huỷ</button>
            <button type="submit" className="kn-btn primary" disabled={!ready}>Thêm và nối</button>
          </div>
        </form>
      </div>
    </div>
  )
}
