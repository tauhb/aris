import { type FormEvent, useRef, useState } from 'react'
import { CARE, isHHMM } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'

/** Hộp "Giờ làm việc" (bản vẽ N5): "Cả ngày" lưu hai giờ là null; Từ/Đến là giờ trong ngày, Đến sớm hơn Từ nghĩa là qua đêm. */
export function HoursDialog({ from, to, onClose, onSave }: { from: string | null; to: string | null; onClose(): void; onSave(p: { hoursFrom: string | null; hoursTo: string | null }): Promise<unknown> }) {
  const [all, setAll] = useState(!from || !to)
  const [f, setF] = useState(from ?? CARE.defaultFrom), [t, setT] = useState(to ?? CARE.defaultTo)
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  const valid = all || (isHHMM(f) && isHHMM(t) && f !== t)
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) void onSave(all ? { hoursFrom: null, hoursTo: null } : { hoursFrom: f, hoursTo: t }).catch(() => {}) }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chh-h">
      <div className="ng-head"><h2 id="chh-h">Giờ làm việc</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        <div className="switch-row care-hours-all">
          <span className="t" id="chh-all">Cả ngày</span>
          <input type="checkbox" className="switch" role="switch" aria-labelledby="chh-all" checked={all} aria-checked={all} onChange={(e) => setAll(e.target.checked)} />
        </div>
        <div className="care-hours-pair">
          <div className="field"><label htmlFor="chh-from">Từ</label><input id="chh-from" type="time" value={f} disabled={all} onChange={(e) => setF(e.target.value)} /></div>
          <div className="field"><label htmlFor="chh-to">Đến</label><input id="chh-to" type="time" value={t} disabled={all} onChange={(e) => setT(e.target.value)} /></div>
        </div>
        <p className="care-note">Theo múi giờ của người nối kênh: Asia/Ho_Chi_Minh. Đến sớm hơn từ nghĩa là qua đêm.</p>
        <div className="kn-end"><button type="button" className="kn-btn" onClick={onClose}>Huỷ</button><button type="submit" className="kn-btn primary" disabled={!valid}>Lưu</button></div>
      </form>
    </div></div>
  )
}
