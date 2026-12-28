import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { PluginPreviewT } from '@aris/contracts'
import { Icon } from '../components/Icon.tsx'
import { useRpc } from '../lib/rpc.ts'
import { useDialogTrap } from '../lib/useDialogTrap.ts'
import '../styles/connections.css'
import '../styles/group.css'
import '../styles/plugins.css'

type Plugin = Extract<PluginPreviewT, { kind: 'plugin' }>
type Market = Extract<PluginPreviewT, { kind: 'marketplace' }>
const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Không làm được. Thử lại sau.')
const isConflict = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: string }).code === 'CONFLICT'

/**
 * Hộp "Cài plugin" (bản vẽ cai-plugin, dt-cai-plugin): dán đường dẫn GitHub, đọc, (chọn plugin trong marketplace,) xem Sẽ lấy / Bỏ qua, Cài đúng commit đã xem.
 * `preview`, `install`, `extra` cho Task 11 (cài plugin cho công ty kèm phạm vi).
 */
export function InstallPlugin(p: {
  onClose(): void
  preview?: (i: { url: string; pick?: string | null }) => Promise<PluginPreviewT>
  install?: (i: { url: string; pick?: string | null; commitSha: string }) => Promise<{ id: string }>
  extra?: ReactNode
}) {
  const rpc = useRpc(); const qc = useQueryClient()
  const [url, setUrl] = useState('')
  const [pick, setPick] = useState<string | null>(null)
  const [market, setMarket] = useState<Market | null>(null)
  const [pv, setPv] = useState<Plugin | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [err, setErr] = useState<{ text: string; conflict: boolean } | null>(null)

  const read = useMutation({
    mutationFn: (i: { url: string; pick: string | null }) => (p.preview ?? ((x) => rpc.plugins.preview(x)))(i),
    onSuccess: (r, i) => {
      setErr(null); setPick(i.pick)
      if (r.kind === 'marketplace') { setMarket(r); setPv(null); setChosen(null) } else { setPv(r); setMarket(null) }
    },
    onError: (e) => setErr({ text: errText(e), conflict: false }),
  })
  const install = useMutation({
    mutationFn: (i: { url: string; pick: string | null; commitSha: string }) => (p.install ?? ((x) => rpc.plugins.install(x)))(i),
    onSuccess: () => {
      for (const k of ['plugins', 'connections', 'skills']) void qc.invalidateQueries({ queryKey: [k] })
      p.onClose()
    },
    onError: (e) => setErr({ text: errText(e), conflict: isConflict(e) }),
  })
  const busy = read.isPending || install.isPending
  const boxRef = useRef<HTMLDivElement>(null)
  const { requestClose } = useDialogTrap(boxRef, { onClose: p.onClose, busy })
  useEffect(() => { boxRef.current?.querySelector<HTMLInputElement>('input')?.focus() }, [])

  const start = () => { if (!busy && url.trim()) read.mutate({ url: url.trim(), pick: null }) }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); start() }
  const edited = (v: string) => { setUrl(v); setErr(null); setPv(null); setMarket(null); setPick(null) }
  const canTake = !!pv && pv.taken.length > 0
  const doInstall = () => { if (pv && canTake && !busy) { setErr(null); install.mutate({ url: url.trim(), pick, commitSha: pv.commitSha }) } }

  return (
    <div className="ng-overlay plg-overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
      <div ref={boxRef} className="ng kn-dlg plg-dlg" role="dialog" aria-modal="true" aria-label="Cài plugin">
        <div className="ng-head">
          <h2>Cài plugin</h2>
          <button type="button" className="icon-btn" aria-label="Đóng" disabled={busy} onClick={p.onClose}><Icon name="x" /></button>
        </div>
        <form className="plg-url" onSubmit={onSubmit}>
          <div className="field"><input aria-label="Đường dẫn GitHub" value={url} placeholder="https://github.com/…" spellCheck={false} autoComplete="off"
            aria-invalid={err && !pv && !market ? true : undefined} onChange={(e) => edited(e.target.value)} /></div>
          <button type="submit" className="kn-btn" disabled={busy || !url.trim()}>{read.isPending && !market && !pv ? 'Đang đọc…' : 'Đọc'}</button>
        </form>

        {market && (
          <div className="plg-pick" role="radiogroup" aria-label="Plugin trong kho">
            {market.plugins.map((m) => (
              // pick "" = plugin nằm ở gốc repo của kho (source "./"), vẫn chọn được; chỉ null mới là không hỗ trợ.
              <label key={m.name} className={m.pick !== null ? 'plg-pick-row' : 'plg-pick-row off'}>
                <input type="radio" name="plg-pick" disabled={m.pick === null} checked={m.pick !== null && chosen === m.pick} onChange={() => setChosen(m.pick)} />
                <span className="plg-pick-t"><b>{m.name}</b>{m.description && <span>{m.description}</span>}{m.reason && <span>{m.reason}</span>}</span>
              </label>
            ))}
            <div className="kn-end"><button type="button" className="kn-btn primary" disabled={busy || chosen === null} onClick={() => read.mutate({ url: url.trim(), pick: chosen })}>{read.isPending ? 'Đang đọc…' : 'Xem'}</button></div>
          </div>
        )}

        {pv && (<>
          <div className="plg-head">
            <span className="kn-ic"><Icon name="git" /></span>
            <b>{`${pv.name}${pv.version ? ` v${pv.version}` : ''} · ghim ${pv.commitSha.slice(0, 7)}`}</b>
          </div>
          <div className="plg-cols">
            <section className="plg-col" aria-label="Sẽ lấy">
              <h3>Sẽ lấy</h3>
              <div className="kn-card">
                {pv.taken.length === 0 && <p className="plg-none">Không có skill hay nguồn nào dùng được.</p>}
                {pv.taken.map((t) => (
                  <div key={`${t.type}:${t.name}`} className="kn-row">
                    <span className="kn-ic"><Icon name={t.type === 'mcp' ? 'server' : 'book'} /></span>
                    <span className="kn-text"><span className="plg-name">{t.name}</span><span className="plg-det">{t.detail}</span>{t.description && <span className="plg-desc">{t.description}</span>}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="plg-col" aria-label="Bỏ qua">
              <h3>Bỏ qua</h3>
              <div className="kn-card">
                {pv.skipped.length === 0 && <p className="plg-none">Không bỏ qua mục nào.</p>}
                {pv.skipped.map((s) => (
                  <div key={`${s.path}:${s.reason}`} className="kn-row">
                    <span className="kn-ic"><Icon name="warn" /></span>
                    <span className="kn-text"><span className="plg-name">{s.path}</span><span className="plg-det">{s.reason}</span></span>
                  </div>
                ))}
              </div>
            </section>
          </div>
          {p.extra}
        </>)}

        {err && (
          <p className="form-error" role="alert">{err.text}
            {err.conflict && <> <button type="button" className="text-act" disabled={busy} onClick={() => read.mutate({ url: url.trim(), pick })}>Xem trước lại</button></>}
          </p>
        )}
        {pv && (
          <div className="kn-end">
            <button type="button" className="kn-btn plain" disabled={busy} onClick={p.onClose}>Huỷ</button>
            <button type="button" className="kn-btn primary" disabled={busy || !canTake} onClick={doInstall}>Cài</button>
          </div>
        )}
      </div>
    </div>
  )
}
