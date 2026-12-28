import type { Rpc } from '../lib/rpc.ts'

export type RoutineItem = Awaited<ReturnType<Rpc['routines']['list']>>['items'][number]
export type RoutineDetail = Awaited<ReturnType<Rpc['routines']['get']>>
export type RoutineRun = Awaited<ReturnType<Rpc['routines']['runs']>>['items'][number]
export type Trigger = RoutineItem['trigger']
export type Dot = 'ok' | 'skip' | 'fail' | 'miss'

export const DEFAULT_TZ = 'Asia/Ho_Chi_Minh'
const DAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy']

function parts(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map((x) => [x.type, x.value]))
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday!) }
}
const dayNo = (d: Date, tz: string) => { const p = parts(d, tz); return Date.UTC(+p.y, +p.mo - 1, +p.d) / 86_400_000 }

export function hhmm(d: Date, tz: string): string { const p = parts(d, tz); return `${p.h}:${p.mi}` }
const dm = (d: Date, tz: string) => { const p = parts(d, tz); return `${p.d}/${p.mo}` }

/** "07:00 mai", "07:00 hôm nay", "07:00 04/11". */
export function fmtNext(d: Date, tz: string, now = new Date()): string {
  const gap = dayNo(d, tz) - dayNo(now, tz)
  return `${hhmm(d, tz)} ${gap === 0 ? 'hôm nay' : gap === 1 ? 'mai' : dm(d, tz)}`
}
/** "Hôm nay 07:00", "Hôm qua 07:00", "01/11 07:00". */
export function fmtRun(d: Date, tz: string, now = new Date()): string {
  const gap = dayNo(now, tz) - dayNo(d, tz)
  return `${gap === 0 ? 'Hôm nay' : gap === 1 ? 'Hôm qua' : dm(d, tz)} ${hhmm(d, tz)}`
}
/** "Thứ Ba 04/11 · 07:00". */
export function fmtLong(d: Date, tz: string): string { return `${DAYS[parts(d, tz).wd]} ${dm(d, tz)} · ${hhmm(d, tz)}` }

/** Giá trị cho ô datetime-local theo múi giờ của routine. */
export function toLocalInput(d: Date, tz: string): string { const p = parts(d, tz); return `${p.y}-${p.mo}-${p.d}T${p.h}:${p.mi}` }
/** Đổi ngược ô datetime-local (giờ của routine) ra thời điểm thật; trống hoặc sai thì trả chuỗi rỗng để server báo lỗi. */
export function fromLocalInput(s: string, tz: string): string {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(s)
  if (!m) return ''
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!)
  const offset = (t: number) => { const p = parts(new Date(t), tz); return Date.UTC(+p.y, +p.mo - 1, +p.d, +p.h, +p.mi) - Math.floor(t / 60_000) * 60_000 }
  const guess = wall - offset(wall)
  return new Date(wall - offset(guess)).toISOString()
}

export const tzLabel = (tz: string) => (tz === DEFAULT_TZ ? 'Giờ Việt Nam (GMT+7)' : tz)
export function timezones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : []
  return [...new Set([DEFAULT_TZ, current, ...all])]
}

export const SOURCE_LABEL = { schedule: 'Lịch', watch: 'Thay đổi', webhook: 'Webhook', github: 'GitHub', table_row: 'Dòng mới', manual: 'Chạy thử', reminder: 'Nhắc' } as const

/** Dòng trạng thái gần nhất trong danh sách. */
export function lastLine(r: Pick<RoutineItem, 'enabled' | 'failCount' | 'last' | 'timezone'>, now = new Date()): { dot?: Dot; text: string } {
  if (!r.enabled && r.failCount >= 5) return { dot: 'fail', text: 'Tự tắt sau 5 lần lỗi' }
  const l = r.last
  if (!l) return { text: 'Chưa chạy lần nào' }
  const at = new Date(l.at), tz = r.timezone
  // Đứng sau "lúc" nên giờ trước, chữ thường: "Xong lúc 23:42 hôm qua".
  const gap = dayNo(now, tz) - dayNo(at, tz)
  const when = `${hhmm(at, tz)} ${gap === 0 ? 'hôm nay' : gap === 1 ? 'hôm qua' : dm(at, tz)}`
  switch (l.status) {
    case 'done': return { dot: 'ok', text: l.trigger === 'watch' ? `Có thay đổi lúc ${when}` : `Xong lúc ${when}` }
    case 'tool_error': return { dot: 'miss', text: `Xong, có lỗi tool lúc ${when}` }
    case 'skipped': return { dot: 'skip', text: `Bỏ qua: không có gì mới · ${when}` }
    case 'failed': return { dot: 'fail', text: `Lỗi lúc ${when}` }
    case 'missed': return { dot: 'miss', text: `Lỡ, không bù · ${when}` }
    default: return { dot: 'skip', text: 'Đang chạy' }
  }
}

/** Cột kết quả trong lịch sử. */
export function runResult(r: Pick<RoutineRun, 'status' | 'missedCount' | 'note'>): { dot: Dot; text: string } {
  switch (r.status) {
    case 'done': return { dot: 'ok', text: r.missedCount ? `Xong · bù ${r.missedCount} lần lỡ` : 'Xong' }
    case 'tool_error': return { dot: 'miss', text: r.missedCount ? `Xong, có lỗi tool · bù ${r.missedCount} lần lỡ` : 'Xong, có lỗi tool' }
    case 'skipped': return { dot: 'skip', text: 'Bỏ qua: không có gì mới' }
    case 'failed': return { dot: 'fail', text: `Lỗi: ${r.note ?? 'không rõ'}` }
    case 'missed': return { dot: 'miss', text: 'Lỡ hơn 24 giờ, không bù' }
    case 'running': return { dot: 'skip', text: 'Đang chạy' }
    default: return { dot: 'skip', text: 'Đang chờ' }
  }
}

/** Dòng phụ ở cột trang Lịch việc: lịch và lần tới (cột đã chia Đang bật / Đã tắt nên không thêm "đang tắt"). */
export function routineSub(r: Pick<RoutineItem, 'describe' | 'enabled' | 'trigger' | 'nextRunAt' | 'timezone'>, now = new Date()): string {
  if (!r.enabled || r.trigger.kind === 'watch' || !r.nextRunAt) return r.describe
  return `${r.describe} · lần tới ${fmtNext(new Date(r.nextRunAt), r.timezone, now)}`
}
/** Tiêu đề danh sách lần chạy tới (editor và trang Lịch việc dùng chung chữ). */
export const runsHead = (kind: Trigger['kind']) => (kind === 'once' ? 'Lần chạy' : kind === 'watch' ? '5 lần kiểm tới' : '5 lần chạy tới')
/** Cách báo kết quả, chữ của editor. */
export const NOTIFY_LABEL = { always: 'Luôn đăng vào chat', when_new: 'Chỉ khi có gì mới' } as const
