import { type FormEvent, useRef, useState } from 'react'
import { CHANNEL_LIMITS, type ChannelDetailT } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'

export function LimitsDialog({ d, onClose, onSave }: { d: ChannelDetailT; onClose(): void; onSave(p: { limitPerHour: number; limitPerDay: number; tokenCapDay: number }): Promise<unknown> }) {
  const [h, setH] = useState(String(d.limitPerHour)), [day, setDay] = useState(String(d.limitPerDay)), [tok, setTok] = useState(String(d.tokenCapDay))
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  const fields: Array<[string, string, (v: string) => void, readonly [number, number]]> = [
    ['Tin mỗi giờ', h, setH, CHANNEL_LIMITS.perHour], ['Tin mỗi ngày', day, setDay, CHANNEL_LIMITS.perDay], ['Token mỗi ngày', tok, setTok, CHANNEL_LIMITS.tokenDay],
  ]
  const valid = fields.every(([, v, , [min, max]]) => Number.isInteger(Number(v)) && v.trim() !== '' && Number(v) >= min && Number(v) <= max)
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) void onSave({ limitPerHour: Number(h), limitPerDay: Number(day), tokenCapDay: Number(tok) }).catch(() => {}) }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chl-h">
      <div className="ng-head"><h2 id="chl-h">Giới hạn mỗi khách</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        {fields.map(([label, v, set, [min, max]]) => (
          <div key={label} className="field"><label htmlFor={`chl-${label}`}>{label}</label><input id={`chl-${label}`} type="number" inputMode="numeric" min={min} max={max} value={v} onChange={(e) => set(e.target.value)} /></div>
        ))}
        <div className="kn-end"><button type="submit" className="kn-btn primary" disabled={!valid}>Lưu</button></div>
      </form>
    </div></div>
  )
}
