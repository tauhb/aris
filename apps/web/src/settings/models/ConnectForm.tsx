import { useState, type ReactNode } from 'react'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import type { ProviderDef } from '../../lib/providers.ts'
import { ModelPicker, type FoundModel } from './ModelPicker.tsx'

export interface ConnectInput { label: string; baseUrl: string; apiKey: string; models: string[]; scope?: 'org' | 'personal' }

/** Form kết nối một nhà cung cấp: URL, khoá kèm nút Kiểm tra, rồi chọn model bằng ô tick. `afterModels` chỉ hiện khi đã có model được chọn; `blocked` giữ nút thêm mờ tới khi nơi gọi đủ thông tin. */
export function ConnectForm({ provider, submitLabel, busy, error, afterModels, blocked, fullSubmit, onSubmit, onCancel }: {
  provider: ProviderDef | null; submitLabel: (n: number) => string; busy?: boolean; error?: string | null
  afterModels?: ReactNode; blocked?: boolean
  /** Nút gửi đầy chiều ngang, như ở bước kết nối của onboarding. */
  fullSubmit?: boolean
  onSubmit: (v: ConnectInput) => void; onCancel?: () => void
}) {
  const rpc = useRpc()
  const [label, setLabel] = useState(provider?.label ?? 'Server riêng')
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '')
  const [apiKey, setApiKey] = useState('')
  const [found, setFound] = useState<FoundModel[] | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [chosen, setChosen] = useState<string[]>(provider?.suggested ?? [])
  const [manual, setManual] = useState('')

  async function check() {
    setChecking(true); setProbeError(null)
    try { const r = await rpc.models.probe({ baseUrl: baseUrl.trim(), apiKey }); setFound(r.models) } catch (e) { setFound(null); setProbeError((e as Error).message) } finally { setChecking(false) }
  }
  const suggested = (provider?.suggested ?? []).map((id) => ({ id, contextLength: null }))
  const all = [...suggested, ...(found ?? []).filter((m) => !provider?.suggested.includes(m.id))]
  const typed = manual.split(',').map((s) => s.trim()).filter(Boolean)
  const models = [...new Set([...chosen, ...typed])]
  const toggle = (id: string) => setChosen((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]))
  const ok = !!baseUrl.trim() && !!label.trim() && models.length > 0

  return (
    <div className="form-grid">
      {!provider && <div className="field"><label htmlFor="cf-label">Tên hiển thị</label><input id="cf-label" value={label} onChange={(e) => setLabel(e.target.value)} /></div>}
      <div className="field"><label htmlFor="cf-url">URL</label><input id="cf-url" placeholder="https://…/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></div>
      <div className="field"><label htmlFor="cf-key">Khoá API</label>
        <div className="joined">
          <input id="cf-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setFound(null) }} />
          <button type="button" className="ghost" disabled={!baseUrl.trim() || checking} onClick={() => void check()}>{checking ? 'Đang kiểm tra' : 'Kiểm tra'}</button>
        </div>
        {found && <span className="hint ok"><Icon name="check" />Kết nối được · {found.length} model</span>}
        {probeError && <p className="form-error" role="alert">{probeError}</p>}
      </div>
      {all.length > 0 && (
        <ModelPicker all={all} chosen={chosen} onToggle={toggle} />
      )}
      {(probeError || (!provider && !found)) && (
        <div className="field"><label htmlFor="cf-models">Tên model</label><input id="cf-models" aria-describedby="cf-models-hint" value={manual} onChange={(e) => setManual(e.target.value)} />
          <span id="cf-models-hint" className="hint">Endpoint không trả danh sách thì gõ tên model, nhiều model ngăn bằng dấu phẩy.</span></div>
      )}
      {models.length > 0 && afterModels}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-foot">
        {onCancel && <button type="button" className="ghost" onClick={onCancel}>Huỷ</button>}
        <button type="button" className={fullSubmit ? 'btn-primary full' : 'btn-primary'} disabled={!ok || busy || blocked} onClick={() => onSubmit({ label: label.trim(), baseUrl: baseUrl.trim(), apiKey, models })}>{submitLabel(models.length)}</button>
      </div>
    </div>
  )
}
