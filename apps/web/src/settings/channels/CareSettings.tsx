import '../../styles/care.css'
import { type FormEvent, useRef, useState } from 'react'
import { CARE, EMAIL, type ChannelDetailT } from '@aris/contracts'
import { Icon } from '../../components/Icon.tsx'
import { useDialogTrap } from '../../lib/useDialogTrap.ts'
import { HoursDialog } from './HoursDialog.tsx'

type CarePatch = Partial<Pick<ChannelDetailT, 'hoursFrom' | 'hoursTo' | 'afterHours' | 'afterHoursText' | 'remindMin' | 'yieldMin' | 'batchSec' | 'voiceListen'>>

/** Hộp một ô số (cùng khuôn hộp "Giới hạn mỗi khách") cho Nhắc, Nhường, Gom tin. */
function NumberDialog({ title, label, unit, value, min, max, hint, onClose, onSave }: { title: string; label: string; unit: string; value: number; min: number; max: number; hint?: string; onClose(): void; onSave(n: number): Promise<unknown> }) {
  const [v, setV] = useState(String(value))
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  const valid = v.trim() !== '' && Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max
  const submit = (e: FormEvent) => { e.preventDefault(); if (valid) void onSave(Number(v)).catch(() => {}) }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="chc-h">
      <div className="ng-head"><h2 id="chc-h">{title}</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        <div className="field"><label htmlFor="chc-n">{label}</label><input id="chc-n" type="number" inputMode="numeric" min={min} max={max} value={v} onChange={(e) => setV(e.target.value)} /><span className="hint">{hint ?? `Từ ${min} đến ${max} ${unit}.`}</span></div>
        <div className="kn-end"><button type="button" className="kn-btn" onClick={onClose}>Huỷ</button><button type="submit" className="kn-btn primary" disabled={!valid}>Lưu</button></div>
      </form>
    </div></div>
  )
}

/** Hộp câu gửi khách ngoài giờ; "HH:MM" trong câu được thay bằng giờ mở cửa khi gửi. */
function TextDialog({ value, onClose, onSave }: { value: string; onClose(): void; onSave(s: string | null): Promise<unknown> }) {
  const [v, setV] = useState(value)
  const box = useRef<HTMLDivElement>(null)
  useDialogTrap(box, { onClose })
  const submit = (e: FormEvent) => { e.preventDefault(); void onSave(v.trim() || null).catch(() => {}) }
  return (
    <div className="ng-overlay"><div ref={box} className="ng kn-dlg" role="dialog" aria-modal="true" aria-labelledby="cht-h">
      <div className="ng-head"><h2 id="cht-h">Câu gửi khách ngoài giờ</h2><button type="button" className="icon-btn" aria-label="Đóng" onClick={onClose}><Icon name="x" /></button></div>
      <form className="kn-form" onSubmit={submit}>
        <div className="field"><label htmlFor="cht-t">Nội dung</label><textarea id="cht-t" rows={3} maxLength={200} value={v} onChange={(e) => setV(e.target.value)} /><span className="hint">HH:MM được thay bằng giờ mở cửa. Để trống thì dùng câu mặc định.</span></div>
        <div className="kn-end"><button type="button" className="kn-btn" onClick={onClose}>Huỷ</button><button type="submit" className="kn-btn primary">Lưu</button></div>
      </form>
    </div></div>
  )
}

type Dlg = null | 'hours' | 'text' | 'remind' | 'yield' | 'batch'

/** Nhóm "Chăm sóc khách" trong chi tiết kênh (bản vẽ N4, N11): mỗi cài đặt là một dòng có giá trị và mũi tên, bấm mở hộp. */
export function CareSettings({ d, edit, onSave }: { d: ChannelDetailT; edit: boolean; onSave(p: CarePatch): Promise<unknown> }) {
  const [dlg, setDlg] = useState<Dlg>(null)
  const save = (p: CarePatch) => onSave(p).then(() => setDlg(null))
  const rest = (d.afterHours ?? 'reply') === 'rest'
  const hours = d.hoursFrom && d.hoursTo ? `${d.hoursFrom} – ${d.hoursTo}` : 'Cả ngày'
  const text = d.afterHoursText ?? CARE.afterHoursText
  const remind = d.remindMin ?? CARE.remind.defaultMin, yieldMin = d.yieldMin ?? CARE.yieldMin.default, batch = d.batchSec ?? (d.kind === 'email' ? EMAIL.defaultBatchSec : CARE.batchSec.default)
  const line = (k: Dlg, label: string, value: string) => (
    <button type="button" className="ch-line ch-link" disabled={!edit} onClick={() => setDlg(k)}>
      <span className="l">{label}</span><span className="v care-val">{value}</span>{edit && <Icon name="chevron" />}
    </button>
  )
  const voiceOff = !d.voiceAvailable
  return (
    <>
      <h3 className="care-group">Chăm sóc khách</h3>
      <div className="block ch-block">
        {line('hours', 'Giờ làm việc', hours)}
        <div className="ch-line"><span className="l" id="care-after">Ngoài giờ</span>
          <span className="care-pick">
            <select aria-labelledby="care-after" value={rest ? 'rest' : 'reply'} disabled={!edit} onChange={(e) => void onSave({ afterHours: e.target.value as 'reply' | 'rest' }).catch(() => {})}>
              <option value="reply">Bot vẫn trả lời</option><option value="rest">Bot nghỉ</option>
            </select>
            <Icon name="down" />
          </span>
        </div>
        {rest && line('text', 'Câu gửi khách ngoài giờ', text)}
      </div>
      <div className="block ch-block">
        {line('remind', 'Nhắc người trực sau', remind === 0 ? 'Tắt' : `${remind} phút`)}
        {line('yield', 'Bot nhường khi bạn trả lời', `${yieldMin} phút`)}
        {line('batch', 'Gom tin trong', `${batch} giây`)}
      </div>
      <div className="block ch-block">
        <div className="switch-row ch-line care-voice-line">
          <span className="care-voice-t"><span className="t" id="care-voice">Nghe tin thoại</span><small>{voiceOff ? 'Máy chủ chưa bật nghe tin thoại' : 'Âm thanh và chữ nghe được không rời máy chủ'}</small></span>
          <input type="checkbox" className="switch" role="switch" aria-labelledby="care-voice" checked={voiceOff ? false : !!d.voiceListen} aria-checked={voiceOff ? false : !!d.voiceListen} disabled={!edit || voiceOff}
            onChange={(e) => void onSave({ voiceListen: e.target.checked }).catch(() => {})} />
        </div>
      </div>
      {dlg === 'hours' && <HoursDialog from={d.hoursFrom ?? null} to={d.hoursTo ?? null} onClose={() => setDlg(null)} onSave={save} />}
      {dlg === 'text' && <TextDialog value={text} onClose={() => setDlg(null)} onSave={(s) => save({ afterHoursText: s })} />}
      {dlg === 'remind' && <NumberDialog title="Nhắc người trực sau" label="Số phút" unit="phút" value={remind} min={0} max={CARE.remind.maxMin} hint="Nhắc người trực khi khách chờ quá số phút này. 0 là tắt." onClose={() => setDlg(null)} onSave={(n) => save({ remindMin: n })} />}
      {dlg === 'yield' && <NumberDialog title="Bot nhường khi bạn trả lời" label="Số phút" unit="phút" value={yieldMin} min={CARE.yieldMin.min} max={CARE.yieldMin.max} hint="Bot không nói chen trong chừng này phút sau tin của người trực." onClose={() => setDlg(null)} onSave={(n) => save({ yieldMin: n })} />}
      {dlg === 'batch' && <NumberDialog title="Gom tin trong" label="Số giây" unit="giây" value={batch} min={CARE.batchSec.min} max={CARE.batchSec.max} hint="Bot đợi chừng này giây để gom các tin khách nhắn liền nhau." onClose={() => setDlg(null)} onSave={(n) => save({ batchSec: n })} />}
    </>
  )
}
