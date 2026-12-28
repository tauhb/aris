// Form của `wait.email`, `wait.delay` và `wait.link`.
import { useEffect, useRef, useState } from 'react'
import { WORKFLOW_LIMITS } from '@aris/contracts/workflows'
import { copyText } from '../../chat/text.ts'
import { Icon } from '../../components/Icon.tsx'
import { DEFAULT_TZ, fromLocalInput, toLocalInput } from '../../routines/format.ts'
import { VarInput } from '../VarInput.tsx'
import { Field, NumField, type FormProps } from './shared.tsx'

export function EmailForm({ cfg, set, options }: FormProps) {
  return (
    <>
      <p className="wf-note"><Icon name="mail" />Gửi bằng Gmail của người bật workflow</p>
      <VarInput label="Người nhận" value={cfg.to ?? ''} options={options} maxLength={300} onChange={(v) => set({ to: v })} />
      <VarInput label="Tiêu đề" value={cfg.subject ?? ''} options={options} maxLength={200} onChange={(v) => set({ subject: v })} />
      <VarInput label="Nội dung" multiline rows={5} value={cfg.body ?? ''} options={options} maxLength={10000} onChange={(v) => set({ body: v })} />
      <NumField label="Hạn chờ trả lời (giờ)" value={cfg.hours ?? 72} min={1} max={WORKFLOW_LIMITS.waitMaxHours} onCommit={(n) => set({ hours: n })}
        hint="Từ 1 đến 720 giờ, tối đa 30 ngày. Hết hạn thì đi cổng Hết hạn." />
    </>
  )
}

type Unit = 'minute' | 'hour' | 'day'
const MULT: Record<Unit, number> = { minute: 1, hour: 60, day: 1440 }
const UNITS: Array<[Unit, string]> = [['minute', 'phút'], ['hour', 'giờ'], ['day', 'ngày']]
const unitOf = (minutes: number): Unit => (minutes % 1440 === 0 ? 'day' : minutes % 60 === 0 ? 'hour' : 'minute')
const isoOrEmpty = (at: string) => { const d = new Date(at); return /^\d{4}-\d\d-\d\dT/.test(at) && !Number.isNaN(d.getTime()) ? toLocalInput(d, DEFAULT_TZ) : '' }

export function DelayForm({ cfg, set, replace, options }: FormProps) {
  const until = cfg.mode === 'until'
  const [unit, setUnit] = useState<Unit>(() => unitOf(typeof cfg.minutes === 'number' ? cfg.minutes : 60))
  const minutes: number = typeof cfg.minutes === 'number' ? cfg.minutes : 60
  // Hoàn tác/khôi phục đổi số phút từ ngoài: đơn vị suy lại từ số phút khi số phút không chia hết cho đơn vị đang chọn.
  const mine = useRef(minutes)
  useEffect(() => { if (minutes !== mine.current) { mine.current = minutes; setUnit(unitOf(minutes)) } }, [minutes])
  const commitMinutes = (n: number) => { mine.current = n; set({ minutes: n }) }
  const maxN = Math.floor(WORKFLOW_LIMITS.waitMaxMinutes / MULT[unit])
  const shown = Math.max(1, Math.round(minutes / MULT[unit]))
  return (
    <>
      <fieldset className="wf-f wf-set wf-radios">
        <legend>Kiểu chờ</legend>
        <label className="wf-chk"><input type="radio" name="wf-delay-mode" checked={!until} onChange={() => replace({ mode: 'for', minutes: 60 })} /><span>Chờ một khoảng</span></label>
        <label className="wf-chk"><input type="radio" name="wf-delay-mode" checked={until} onChange={() => replace({ mode: 'until', at: '' })} /><span>Tới lúc</span></label>
      </fieldset>
      {!until ? (
        <div className="wf-pair">
          <NumField label="Chờ trong" value={shown} min={1} max={maxN} onCommit={(n) => commitMinutes(n * MULT[unit])} />
          <Field label="Đơn vị">
            {(id) => (
              <select id={id} value={unit} onChange={(e) => { const u = e.target.value as Unit; setUnit(u); commitMinutes(Math.min(WORKFLOW_LIMITS.waitMaxMinutes, Math.max(1, shown) * MULT[u])) }}>
                {UNITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            )}
          </Field>
        </div>
      ) : (
        <>
          <VarInput label="Thời điểm" value={cfg.at ?? ''} options={options} maxLength={200} hint="Ngày giờ kèm múi giờ, ví dụ 2026-12-25T09:00:00+07:00, hoặc một biến chứa ngày giờ. Chuỗi không kèm múi giờ bị máy chủ đọc theo giờ máy chủ." onChange={(v) => set({ at: v })} />
          <Field label="Chọn ngày giờ" hint="Giờ Việt Nam (Asia/Ho_Chi_Minh, GMT+7). Ô trên lưu thành thời điểm UTC (có hậu tố Z) nên không phụ thuộc giờ máy chủ.">
            {(id) => <input id={id} type="datetime-local" value={isoOrEmpty(cfg.at ?? '')} onChange={(e) => set({ at: fromLocalInput(e.target.value, DEFAULT_TZ) })} />}
          </Field>
        </>
      )}
      <small className="wf-hint">Chờ tối đa 30 ngày.</small>
    </>
  )
}

const LINK_VAR = '{{Lần chạy.resume_link}}'

export function LinkForm({ cfg, set }: FormProps) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const copy = async () => { try { await copyText(LINK_VAR); setCopied('yes') } catch { setCopied('no') } }
  return (
    <>
      <NumField label="Hạn chờ link (giờ)" value={cfg.hours ?? 72} min={1} max={WORKFLOW_LIMITS.waitMaxHours} onCommit={(n) => set({ hours: n })}
        hint="Từ 1 đến 720 giờ, tối đa 30 ngày. Hết hạn thì đi cổng Hết hạn." />
      <Field label="Biến link tiếp tục">
        {(id) => (
          <div className="wf-copy">
            <input id={id} readOnly value={LINK_VAR} className="wf-mono" />
            <button type="button" className="btn-text" aria-label="Chép biến link" onClick={() => void copy()}><Icon name={copied === 'yes' ? 'check' : 'copy'} />{copied === 'yes' ? 'Đã chép' : 'Chép'}</button>
          </div>
        )}
      </Field>
      {copied === 'no' && <small className="form-error" role="alert">Không sao chép được. Hãy bôi đen biến ở trên rồi chép tay.</small>}
      <small className="wf-hint">Gửi link này ở một bước trước</small>
    </>
  )
}
