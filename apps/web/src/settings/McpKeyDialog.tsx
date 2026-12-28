import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { apiErrText, KEY_NOTE, KeyFields } from './ApiKeyDialog.tsx'

export interface KeyTarget { connectorId: string; label: string; headerName: string }

/** Hộp nhập khoá của máy chủ MCP dùng khoá API (nối hay nối lại). Máy chủ thử khoá trước khi lưu; khoá chỉ ghi, không đọc lại. */
export function McpKeyDialog(p: KeyTarget & { onClose(): void; onSaved?(): void }) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [key, setKey] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: () => rpc.connections.setMcpKey({ connectorId: p.connectorId, apiKey: key }),
    onSuccess: () => { for (const k of ['connections', 'bot-conns']) void qc.invalidateQueries({ queryKey: [k] }); p.onSaved?.(); p.onClose() },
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
          <KeyFields basic={false} value={key} id="mcp-key" onChange={(v) => { setKey(v); setErr(null) }} />
          <p className="kn-hint">Gửi trong header {p.headerName === 'Authorization' ? 'Authorization: Bearer' : p.headerName}. {KEY_NOTE}</p>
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
