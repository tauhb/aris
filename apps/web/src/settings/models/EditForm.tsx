import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Icon } from '../../components/Icon.tsx'
import { useRpc } from '../../lib/rpc.ts'
import { ModelPicker } from './ModelPicker.tsx'

export interface EditInput { credentialId: string; apiKey?: string; from: string[]; models: string[] }

/** Sửa nhà cung cấp dùng khoá API: đổi khoá (để trống là giữ khoá cũ) và thêm bớt model. Danh sách model tự lấy bằng khoá đang lưu. */
export function EditForm({ credentialId, baseUrl, keyHint, current, busy, error, onSubmit, onCancel }: {
  credentialId: string; baseUrl: string | null; keyHint: string | null; current: string[]; busy: boolean; error: string | null
  onSubmit: (v: EditInput) => void; onCancel: () => void
}) {
  const rpc = useRpc()
  const [apiKey, setApiKey] = useState('')
  const [chosen, setChosen] = useState(current)
  const [manual, setManual] = useState('')
  // Ngoài nhánh ['models']: lưu xong làm mới màn Models thì không gọi lại nhà cung cấp.
  const stored = useQuery({ queryKey: ['model-available', credentialId], queryFn: () => rpc.models.available({ credentialId }), retry: false, staleTime: 0, refetchOnWindowFocus: false })
  const check = useMutation({ mutationFn: (key: string) => rpc.models.available({ credentialId, apiKey: key }) })
  const found = check.data?.models ?? stored.data?.models ?? []
  const all = [...current.map((id) => found.find((m) => m.id === id) ?? { id, contextLength: null }), ...found.filter((m) => !current.includes(m.id))]
  const typed = manual.split(',').map((s) => s.trim()).filter(Boolean)
  const models = [...new Set([...chosen, ...typed])]
  const key = apiKey.trim()
  const changed = !!key || models.length !== current.length || models.some((m) => !current.includes(m))
  const failed = check.error ?? (check.data ? null : stored.error)
  return (
    <div className="form-grid">
      <div className="field"><label htmlFor="ef-key">Khoá API mới</label>
        <div className="joined">
          <input id="ef-key" type="password" autoComplete="off" aria-describedby="ef-key-hint" value={apiKey} onChange={(e) => { setApiKey(e.target.value); check.reset() }} />
          <button type="button" className="ghost" disabled={!key || check.isPending} onClick={() => check.mutate(key)}>{check.isPending ? 'Đang kiểm tra' : 'Kiểm tra'}</button>
        </div>
        <span id="ef-key-hint" className="hint">Để trống thì giữ khoá đang dùng{keyHint ? ` (…${keyHint})` : ''}.{baseUrl ? ` Khoá chỉ gửi tới ${baseUrl}.` : ''}</span>
        {check.data && <span className="hint ok"><Icon name="check" />Kết nối được · {check.data.models.length} model</span>}
        {check.error && <p className="form-error" role="alert">{(check.error as Error).message}</p>}
      </div>
      <ModelPicker all={all} chosen={chosen} show={Math.max(8, current.length)} onToggle={(id) => setChosen((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]))} />
      {stored.isPending && <span className="hint" role="status">Đang lấy danh sách model…</span>}
      {(failed || manual) && (
        <div className="field"><label htmlFor="ef-models">Thêm model</label><input id="ef-models" aria-describedby="ef-models-hint" value={manual} onChange={(e) => setManual(e.target.value)} />
          <span id="ef-models-hint" className="hint">Không lấy được danh sách model từ nhà cung cấp. Gõ tên model, nhiều model ngăn bằng dấu phẩy.</span></div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-foot">
        <button type="button" className="ghost" disabled={busy} onClick={onCancel}>Huỷ</button>
        <button type="button" className="btn-primary" disabled={!changed || !models.length || busy} onClick={() => onSubmit({ credentialId, ...(key ? { apiKey: key } : {}), from: current, models })}>{busy ? 'Đang lưu' : 'Lưu'}</button>
      </div>
    </div>
  )
}
