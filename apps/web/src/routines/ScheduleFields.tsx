// Bộ chọn lịch dùng chung: sửa routine (RoutineEditor) và kích hoạt "Theo lịch" của workflow.
import { useId, useMemo } from 'react'
import { DEFAULT_TZ, timezones, tzLabel } from './format.ts'

export type Every = 'hour' | 'day' | 'weekday' | 'week' | 'month' | 'minutes' | 'cron'
/** Các ô của lịch ở dạng chữ người dùng đang gõ (số để nguyên dạng gõ, sai thì máy chủ báo lỗi tiếng Việt). */
export interface SchedForm { every: Every; at: string; minute: string; weekday: string; day: string; minutes: string; cron: string }
/** Lịch ở dạng lưu: khớp biến thể `schedule` của Trigger (packages/db/src/schedule.ts). */
export interface ScheduleValue { kind: 'schedule'; every: Every; at?: string | undefined; weekday?: number | undefined; day?: number | undefined; minutes?: number | undefined; cron?: string | undefined }

export const EVERY: Array<[Every, string]> = [['day', 'Mỗi ngày'], ['weekday', 'Ngày thường'], ['week', 'Mỗi tuần'], ['month', 'Mỗi tháng'], ['hour', 'Mỗi giờ'], ['minutes', 'Mỗi N phút'], ['cron', 'Cron']]
export const WEEKDAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy']
export const SCHED_BLANK: SchedForm = { every: 'day', at: '07:00', minute: '0', weekday: '1', day: '1', minutes: '30', cron: '0 7 * * *' }

export function schedFormOf(t: ScheduleValue): SchedForm {
  const f = SCHED_BLANK
  return {
    every: t.every, at: t.every === 'hour' ? f.at : t.at ?? f.at, minute: t.every === 'hour' && t.at ? String(Number(t.at.slice(3))) : f.minute,
    weekday: String(t.weekday ?? f.weekday), day: String(t.day ?? f.day), minutes: String(t.minutes ?? f.minutes), cron: t.cron ?? f.cron,
  }
}

export function scheduleOf(f: SchedForm): ScheduleValue {
  const every = f.every
  switch (every) {
    case 'hour': return Number(f.minute) ? { kind: 'schedule', every, at: `00:${f.minute.padStart(2, '0')}` } : { kind: 'schedule', every }
    case 'minutes': return { kind: 'schedule', every, minutes: Number(f.minutes) }
    case 'cron': return { kind: 'schedule', every, cron: f.cron }
    case 'week': return { kind: 'schedule', every, weekday: Number(f.weekday), at: f.at }
    case 'month': return { kind: 'schedule', every, day: Number(f.day), at: f.at }
    default: return { kind: 'schedule', every, at: f.at }
  }
}

export function Field({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId()
  return <div className="rt-f"><label htmlFor={id}>{label}</label>{children(id)}</div>
}

export function TzField({ tz, off, onChange }: { tz: string; off: boolean; onChange(tz: string): void }) {
  const zones = useMemo(() => timezones(tz || DEFAULT_TZ), [tz])
  return <Field label="Múi giờ">{(id) => <select id={id} value={tz || DEFAULT_TZ} disabled={off} onChange={(e) => onChange(e.target.value)}>{zones.map((z) => <option key={z} value={z}>{tzLabel(z)}</option>)}</select>}</Field>
}

/** Rời ô số thì kẹp về khoảng hợp lệ (ô trống hoặc chữ giữ nguyên để máy chủ báo). */
const clampText = (t: string, min: number, max: number) => (t.trim() !== '' && Number.isFinite(Number(t)) ? String(Math.min(max, Math.max(min, Math.round(Number(t))))) : t)

/** Lặp, thứ/ngày/phút/cron, giờ và múi giờ của một lịch. */
export function ScheduleFields({ value, onChange, tz, onTz, off = false }: { value: SchedForm; onChange(p: Partial<SchedForm>): void; tz: string; onTz(tz: string): void; off?: boolean }) {
  return (
    <div className="rt-grid">
      <Field label="Lặp">{(id) => <select id={id} value={value.every} disabled={off} onChange={(e) => onChange({ every: e.target.value as Every })}>{EVERY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field>
      {value.every === 'week' && <Field label="Thứ">{(id) => <select id={id} value={value.weekday} disabled={off} onChange={(e) => onChange({ weekday: e.target.value })}>{WEEKDAYS.map((l, i) => <option key={l} value={i}>{l}</option>)}</select>}</Field>}
      {value.every === 'month' && <Field label="Ngày">{(id) => <input id={id} className="num" inputMode="numeric" value={value.day} disabled={off} onChange={(e) => onChange({ day: e.target.value })} onBlur={() => { const c = clampText(value.day, 1, 31); if (c !== value.day) onChange({ day: c }) }} />}</Field>}
      {value.every === 'hour' && <Field label="Vào phút">{(id) => <input id={id} className="num" inputMode="numeric" value={value.minute} disabled={off} onChange={(e) => onChange({ minute: e.target.value })} onBlur={() => { const c = clampText(value.minute, 0, 59); if (c !== value.minute) onChange({ minute: c }) }} />}</Field>}
      {value.every === 'minutes' && <Field label="Mỗi (phút)">{(id) => <input id={id} className="num" inputMode="numeric" value={value.minutes} disabled={off} onChange={(e) => onChange({ minutes: e.target.value })} onBlur={() => { const c = clampText(value.minutes, 5, 1440); if (c !== value.minutes) onChange({ minutes: c }) }} />}</Field>}
      {value.every === 'cron' && <Field label="Cron">{(id) => <input id={id} className="rt-mono" value={value.cron} disabled={off} onChange={(e) => onChange({ cron: e.target.value })} />}</Field>}
      {['day', 'weekday', 'week', 'month'].includes(value.every) && <Field label="Lúc">{(id) => <input id={id} className="num" value={value.at} disabled={off} onChange={(e) => onChange({ at: e.target.value })} />}</Field>}
      <TzField tz={tz} off={off} onChange={onTz} />
    </div>
  )
}
