// Menu ⋯ của một workflow (thẻ ở danh sách và thanh canvas): Lưu trữ (có xác nhận) và Xoá hẳn (gõ lại tên).
// Cả hai xong thì làm tươi danh sách, bỏ cache chi tiết rồi về danh sách.
import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Icon } from '../components/Icon.tsx'
import { navigate, workflowsPath } from '../lib/route.ts'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import { AlertDialog } from './AlertDialog.tsx'
import { ExportDialog } from './ExportDialog.tsx'

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

type Kind = 'archive' | 'delete'

function ConfirmDialog({ kind, name, busy, error, onYes, onClose }: { kind: Kind; name: string; busy: boolean; error: string | null; onYes(typed: string): void; onClose(): void }) {
  const boxRef = useRef<HTMLFormElement>(null)
  const inRef = useRef<HTMLInputElement>(null)
  const noRef = useRef<HTMLButtonElement>(null)
  const [typed, setTyped] = useState('')
  const { requestClose } = useDialogTrap(boxRef, { onClose, busy })
  // Xoá hẳn: focus vào ô gõ tên. Lưu trữ: focus ở Huỷ để Enter lỡ tay không lưu trữ.
  useEffect(() => { (kind === 'delete' ? inRef.current : noRef.current)?.focus() }, [kind])
  const ok = kind === 'archive' || typed === name
  const del = kind === 'delete'
  return (
    <div className="ng-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <form ref={boxRef} className="ng sp-dialog wf-dlg" role="dialog" aria-modal="true" aria-labelledby="wf-menu-title" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onYes(typed) }}>
        <h2 id="wf-menu-title">{del ? 'Xoá hẳn workflow' : 'Lưu trữ workflow'}</h2>
        {del ? (
          <>
            <p className="sp-body">{`Xoá hẳn "${name}" cùng các phiên bản, ghim và lịch sử chạy. Không khôi phục được.`}</p>
            <div className="field"><label htmlFor="wf-del-name">Gõ lại tên workflow để xác nhận</label><input id="wf-del-name" ref={inRef} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} /></div>
          </>
        ) : (
          <p className="sp-body">{`Lưu trữ "${name}": workflow sẽ tắt, các lần chạy đang dở bị huỷ, và nó biến khỏi danh sách. Giao diện chưa có nút khôi phục workflow đã lưu trữ.`}</p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="ng-foot">
          <button ref={noRef} type="button" className="btn-text" onClick={onClose} disabled={busy}>Huỷ</button>
          <button type="submit" className={del ? 'btn-primary wf-danger' : 'btn-primary'} disabled={!ok || busy}>{del ? 'Xoá hẳn' : 'Lưu trữ'}</button>
        </div>
      </form>
    </div>
  )
}

/** Nút ⋯ mở menu; `canDelete` không có hoặc false thì không có "Xoá hẳn". `onDone` chạy sau khi xong (mặc định về danh sách). */
export function WorkflowMenu({ id, name, canDelete = false, onDone, flush }: { id: string; name: string; canDelete?: boolean; onDone?: () => void; /** Lưu nốt nháp đang sửa (chỉ trên canvas) trước khi xuất nháp. */ flush?(): Promise<boolean> }) {
  const rpc = useRpc()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [dlg, setDlg] = useState<Kind | null>(null)
  const [side, setSide] = useState<'alert' | 'export' | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const boxRef = useRef<HTMLSpanElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  // Mở menu: tiêu điểm vào mục đầu; mũi tên lên xuống đi giữa các mục.
  useEffect(() => { if (open) popRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus() }, [open])
  const arrow = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...(popRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus() } }
    document.addEventListener('pointerdown', down); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [open])
  // Hộp đóng thì nút mở menu mới là chỗ trả tiêu điểm (mục menu đã biến mất cùng menu).
  const close = () => { if (!busy) { setDlg(null); setErr(null); requestAnimationFrame(() => btnRef.current?.focus()) } }
  const run = async (typed: string) => {
    if (!dlg || busy) return
    setBusy(true); setErr(null)
    try {
      if (dlg === 'archive') await rpc.workflows.archive({ id }); else await rpc.workflows.delete({ id, confirmName: typed })
      void qc.invalidateQueries({ queryKey: ['workflows'] })
      qc.removeQueries({ queryKey: ['workflow', id] })
      setDlg(null)
      if (onDone) onDone(); else navigate(workflowsPath())
      requestAnimationFrame(() => { if (btnRef.current?.isConnected) btnRef.current.focus() })
    } catch (e) { setErr(errText(e, dlg === 'archive' ? 'Không lưu trữ được workflow.' : 'Không xoá được workflow.')) } finally { setBusy(false) }
  }
  return (
    <span className="wf-menu" ref={boxRef}>
      <button ref={btnRef} type="button" className="icon-btn" aria-label={`Thêm thao tác cho workflow ${name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" /></button>
      {open && (
        <div ref={popRef} className="wf-menu-pop" role="menu" onKeyDown={arrow}>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); setSide('alert') }}>Báo lỗi…</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); setSide('export') }}>Xuất tệp…</button>
          <button type="button" role="menuitem" onClick={() => { setOpen(false); setDlg('archive') }}>Lưu trữ</button>
          {canDelete && <button type="button" role="menuitem" className="wf-menu-danger" onClick={() => { setOpen(false); setDlg('delete') }}>Xoá hẳn…</button>}
        </div>
      )}
      {side === 'alert' && <AlertDialog workflowId={id} onClose={() => { setSide(null); requestAnimationFrame(() => btnRef.current?.focus()) }} />}
      {side === 'export' && <ExportDialog workflowId={id} name={name} flush={flush} onClose={() => { setSide(null); requestAnimationFrame(() => btnRef.current?.focus()) }} />}
      {dlg && <ConfirmDialog kind={dlg} name={name} busy={busy} error={err} onYes={(t) => void run(t)} onClose={close} />}
    </span>
  )
}
