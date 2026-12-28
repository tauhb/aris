import { CronExpressionParser } from 'cron-parser'
import { FilterZ, TABLE_LIMITS, type Filter } from '@aris/contracts/tables'

export type ScheduleEvery = 'hour' | 'day' | 'weekday' | 'week' | 'month' | 'minutes' | 'cron'
/** NC25b: dòng mới, dòng sửa hay cả hai (không ghi = dòng mới). `watch`: mã cột theo dõi cho dòng sửa, trống là mọi cột. Chỉ routine ẩn của workflow ghi hai trường này. */
export type RowTriggerOn = 'created' | 'updated' | 'both'
export type Trigger =
  | { kind: 'schedule'; every: ScheduleEvery; at?: string; weekday?: number; day?: number; minutes?: number; cron?: string }
  | { kind: 'watch'; source: 'file' | 'command' | 'url'; target: string; selector?: string; intervalMin: number }
  | { kind: 'webhook' }
  | { kind: 'github'; events: string[]; branches?: string[] }
  /** NC18: có dòng mới trong bảng dữ liệu; `filters` theo mã cột. */
  | { kind: 'table_row'; tableId: string; filters?: Filter[]; on?: RowTriggerOn; watch?: string[] }
  /** remind: nhắc một lần (remind_me), tới giờ đăng nguyên văn instruction, không gọi model. */
  | { kind: 'once'; at: string; remind?: true }

export const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh'
export const SCHEDULE_LIMITS = { minMinutes: 5, maxWatchMin: 24 * 60, onceMaxMs: 366 * 24 * 3600_000, target: 2000 } as const

export class TriggerError extends Error {}

const MIN = 60_000
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const EVERY: ScheduleEvery[] = ['hour', 'day', 'weekday', 'week', 'month', 'minutes', 'cron']
const SOURCES = ['file', 'command', 'url'] as const
const fail = (m: string): never => { throw new TriggerError(m) }
const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi

export function validTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false }
}

function hhmm(at: unknown): [number, number] {
  const m = typeof at === 'string' ? HHMM.exec(at) : null
  if (!m) return fail('giờ phải theo dạng HH:MM, ví dụ 07:00')
  return [Number(m[1]), Number(m[2])]
}

function cronIter(expr: string, tz: string, after: Date) {
  return CronExpressionParser.parse(expr, { currentDate: after, tz })
}

function nextCron(expr: string, tz: string, after: Date): Date {
  return cronIter(expr, tz, after).next().toDate()
}

/** Kiểm và chuẩn hoá trigger (bỏ trường lạ). Lỗi là TriggerError với lời tiếng Việt. */
export function validateTrigger(input: unknown, o: { now?: Date } = {}): Trigger {
  const t = (input ?? {}) as Record<string, unknown>
  const now = o.now ?? new Date()
  switch (t.kind) {
    case 'schedule': {
      const every = t.every as ScheduleEvery
      if (!EVERY.includes(every)) return fail('kiểu lịch không hợp lệ')
      if (every === 'hour') {
        if (t.at === undefined) return { kind: 'schedule', every }
        hhmm(t.at)
        return { kind: 'schedule', every, at: String(t.at) }
      }
      if (every === 'minutes') {
        if (!int(t.minutes, SCHEDULE_LIMITS.minMinutes, SCHEDULE_LIMITS.maxWatchMin)) return fail(`chu kỳ phải từ 5 phút tới 1 ngày`)
        return { kind: 'schedule', every, minutes: t.minutes as number }
      }
      if (every === 'cron') {
        const cron = typeof t.cron === 'string' ? t.cron.trim().replace(/\s+/g, ' ') : ''
        if (cron.split(' ').length !== 5) return fail('cron phải có đúng 5 trường (phút giờ ngày tháng thứ)')
        let runs: Date[]
        try { const it = cronIter(cron, DEFAULT_TIMEZONE, now); runs = Array.from({ length: 6 }, () => it.next().toDate()) } catch { return fail('cron không hợp lệ') }
        for (let i = 1; i < runs.length; i++) if (runs[i]!.getTime() - runs[i - 1]!.getTime() < SCHEDULE_LIMITS.minMinutes * MIN) return fail('lịch cron chạy dày hơn 5 phút một lần')
        return { kind: 'schedule', every, cron }
      }
      hhmm(t.at)
      const at = String(t.at)
      if (every === 'week') {
        if (!int(t.weekday, 0, 6)) return fail('thứ trong tuần phải từ 0 (chủ nhật) tới 6')
        return { kind: 'schedule', every, weekday: t.weekday as number, at }
      }
      if (every === 'month') {
        if (!int(t.day, 1, 31)) return fail('ngày trong tháng phải từ 1 tới 31')
        return { kind: 'schedule', every, day: t.day as number, at }
      }
      return { kind: 'schedule', every, at }
    }
    case 'watch': {
      if (!SOURCES.includes(t.source as never)) return fail('nguồn theo dõi phải là file, command hoặc url')
      const target = typeof t.target === 'string' ? t.target.trim() : ''
      if (!target || target.length > SCHEDULE_LIMITS.target) return fail('thiếu đích theo dõi hoặc quá dài')
      if (t.source === 'url' && !/^https:\/\//i.test(target)) return fail('trang theo dõi phải là địa chỉ https://')
      if (!int(t.intervalMin, SCHEDULE_LIMITS.minMinutes, SCHEDULE_LIMITS.maxWatchMin)) return fail('chu kỳ theo dõi phải từ 5 phút tới 1 ngày')
      const selector = typeof t.selector === 'string' && t.selector.trim() ? t.selector.trim() : undefined
      return { kind: 'watch', source: t.source as 'file' | 'command' | 'url', target, ...(selector ? { selector } : {}), intervalMin: t.intervalMin as number }
    }
    case 'webhook':
      return { kind: 'webhook' }
    case 'github': {
      const list = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string' && /^[\w./*-]{1,100}$/.test(x)) ? (v as string[]) : null
      const events = list(t.events)
      if (!events?.length) return fail('cần chọn ít nhất một sự kiện GitHub')
      const branches = t.branches === undefined ? undefined : list(t.branches)
      if (branches === null) return fail('tên nhánh không hợp lệ')
      return { kind: 'github', events, ...(branches?.length ? { branches } : {}) }
    }
    case 'table_row': {
      const tableId = typeof t.tableId === 'string' ? t.tableId.trim() : ''
      if (!tableId || tableId.length > 64) return fail('thiếu bảng dữ liệu')
      if (t.filters === undefined) return { kind: 'table_row', tableId }
      if (!Array.isArray(t.filters) || t.filters.length > TABLE_LIMITS.filters) return fail('điều kiện lọc không hợp lệ')
      const filters: Filter[] = []
      for (const x of t.filters) { const f = FilterZ.safeParse(x); if (!f.success) return fail('điều kiện lọc không hợp lệ'); filters.push(f.data) }
      return { kind: 'table_row', tableId, ...(filters.length ? { filters } : {}) }
    }
    case 'once': {
      const d = typeof t.at === 'string' ? new Date(t.at) : new Date(Number.NaN)
      if (Number.isNaN(d.getTime())) return fail('thời điểm nhắc không hợp lệ')
      if (d.getTime() <= now.getTime()) return fail('thời điểm nhắc đã qua')
      if (d.getTime() - now.getTime() > SCHEDULE_LIMITS.onceMaxMs) return fail('chỉ nhắc trong vòng 1 năm')
      return { kind: 'once', at: d.toISOString(), ...(t.remind === true ? { remind: true as const } : {}) }
    }
    default:
      return fail('kiểu kích hoạt không hợp lệ')
  }
}

/** Số ngày lớn nhất của từng tháng (tháng 2 tính 29). */
const MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** Mốc chạy kế tiếp sau `after` (không tính chính `after`); null nếu không có lịch. */
export function nextRun(trigger: Trigger, tz: string, after: Date): Date | null {
  switch (trigger.kind) {
    case 'webhook': case 'github': case 'table_row': return null
    case 'once': { const d = new Date(trigger.at); return d.getTime() > after.getTime() ? d : null }
    case 'watch': return grid(trigger.intervalMin, after)
    case 'schedule': break
  }
  const t = trigger
  if (t.every === 'minutes') return grid(t.minutes!, after)
  if (t.every === 'cron') return nextCron(t.cron!, tz, after)
  const [h, m] = t.at ? hhmm(t.at) : [0, 0]
  if (t.every === 'hour') return nextCron(`${m} * * * *`, tz, after)
  if (t.every === 'day') return nextCron(`${m} ${h} * * *`, tz, after)
  if (t.every === 'weekday') return nextCron(`${m} ${h} * * 1-5`, tz, after)
  if (t.every === 'week') return nextCron(`${m} ${h} * * ${t.weekday}`, tz, after)
  // Tháng: ngày lớn hơn số ngày của tháng thì chạy ngày cuối tháng (L).
  const day = t.day!
  if (day <= 28) return nextCron(`${m} ${h} ${day} * *`, tz, after)
  const full = MAX_DAYS.flatMap((n, i) => (n >= day && i !== 1 ? [i + 1] : []))
  const short = MAX_DAYS.flatMap((n, i) => (n < day || i === 1 ? [i + 1] : []))
  const c = [nextCron(`${m} ${h} L ${short.join(',')} *`, tz, after)]
  if (full.length) c.push(nextCron(`${m} ${h} ${day} ${full.join(',')} *`, tz, after))
  return new Date(Math.min(...c.map((d) => d.getTime())))
}

/** Chu kỳ N phút bám lưới phút tính từ epoch; không lệch khi đổi giờ. */
function grid(minutes: number, after: Date): Date {
  const step = minutes * MIN
  return new Date(Math.floor(after.getTime() / step) * step + step)
}

const WEEKDAY = ['chủ nhật', 'thứ 2', 'thứ 3', 'thứ 4', 'thứ 5', 'thứ 6', 'thứ 7']
const SOURCE_NAME = { file: 'tệp', command: 'lệnh', url: 'trang' } as const

/** Mô tả tiếng Việt, ví dụ "Mỗi ngày lúc 07:00". */
export function describe(trigger: Trigger, tz: string, names?: { tables?: Record<string, string> }): string {
  const zone = tz === DEFAULT_TIMEZONE ? '' : ` (giờ ${tz})`
  switch (trigger.kind) {
    case 'webhook': return 'Khi có webhook'
    case 'table_row': { const n = names?.tables?.[trigger.tableId]; return n ? `Khi có dòng mới trong bảng ${n}` : 'Khi có dòng mới trong một bảng' }
    case 'github': return `Khi GitHub có ${trigger.events.join(', ')}${trigger.branches?.length ? ` (nhánh ${trigger.branches.join(', ')})` : ''}`
    case 'watch': return `Theo dõi ${SOURCE_NAME[trigger.source]} ${trigger.target} mỗi ${trigger.intervalMin} phút`
    case 'once': {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(trigger.at)).map((x) => [x.type, x.value]))
      return `Một lần lúc ${p.hour}:${p.minute} ngày ${p.day}/${p.month}/${p.year}${zone}`
    }
    case 'schedule': break
  }
  const t = trigger
  switch (t.every) {
    case 'hour': return (t.at && t.at.slice(3) !== '00' ? `Mỗi giờ vào phút ${t.at.slice(3)}` : 'Mỗi giờ') + zone
    case 'minutes': return `Mỗi ${t.minutes} phút`
    case 'cron': return `Theo lịch cron "${t.cron}"${zone}`
    case 'day': return `Mỗi ngày lúc ${t.at}${zone}`
    case 'weekday': return `Ngày thường (thứ 2 – thứ 6) lúc ${t.at}${zone}`
    case 'week': return `Mỗi ${WEEKDAY[t.weekday!]} lúc ${t.at}${zone}`
    case 'month': return `Ngày ${t.day} hằng tháng lúc ${t.at}${t.day! > 28 ? ' (tháng thiếu ngày thì chạy ngày cuối tháng)' : ''}${zone}`
  }
}

/** Lần gần nhất đồng hồ ở `tz` chỉ `hour`:00, tính tới `now`. */
export function lastDailyAt(now: Date, tz: string, hour: number): Date {
  return cronIter(`0 ${hour} * * *`, tz, new Date(now.getTime() + 1000)).prev().toDate()
}
