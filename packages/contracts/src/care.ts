/** NC4 Chăm sóc khách: phần thuần dùng chung cho web, api, channels, runtime. */
import { MODULE_GATES, MODULE_KEYS, MODULES, resolveModules, type ModuleKey } from './modules.ts'

export const BOT_REASONS = ['buying', 'angry', 'cant_do', 'sensitive', 'unknown', 'asked'] as const
export const SYSTEM_REASONS = ['keyword', 'error', 'stale', 'window', 'left', 'room_cap', 'after_hours', 'budget', 'cc_only', 'no_reply', 'mail_cap'] as const
export const HANDOFF_REASONS = [...BOT_REASONS, ...SYSTEM_REASONS] as const
export type BotReason = (typeof BOT_REASONS)[number]
export type HandoffReason = (typeof HANDOFF_REASONS)[number]

export const REASON_LABEL: Record<HandoffReason, string> = {
  buying: 'Muốn mua', angry: 'Khách không vui', cant_do: 'Bot không làm được', sensitive: 'Chuyện nhạy cảm', unknown: 'Không có trong tài liệu', asked: 'Khách xin gặp người',
  keyword: 'Khách gõ từ chuyển người', error: 'Bot gặp lỗi', stale: 'Tin đến muộn', window: 'Hết khung trả lời', left: 'Bot bị gỡ khỏi nhóm', room_cap: 'Bot chuyển lượt quá nhiều', after_hours: 'Nhắn ngoài giờ', budget: 'Chạm trần chi tiêu',
  cc_only: 'Chỉ được CC', no_reply: 'Địa chỉ không nhận trả lời', mail_cap: 'Trả lời thư quá nhiều',
}

export const CARE = {
  summaryMax: 400, suggestedMax: 600,
  remind: { defaultMin: 15, maxMin: 240 },
  yieldMin: { default: 10, min: 1, max: 120 },
  batchSec: { default: 5, min: 0, max: 30 },
  /** Gom tin: tin chờ không quá chừng này kể từ tin chưa đọc đầu tiên. */
  batchCapMs: 30_000,
  /** Người trực gõ trong hộp thư: bot chờ thêm chừng này sau nhịp cuối; tổng hoãn không quá typingMaxDeferMs. */
  typingHoldMs: 15_000, typingMaxDeferMs: 60_000,
  /** Chờ tin thoại nghe xong tối đa chừng này rồi chạy với chữ giữ chỗ. */
  mediaWaitMs: 120_000,
  voiceMaxSeconds: 600,
  defaultFrom: '08:00', defaultTo: '21:00',
  afterHoursText: 'Shop đang ngoài giờ làm việc, nhân viên sẽ trả lời bạn từ HH:MM nhé.',
  /** Tin cố định khi chuyển người ngoài giờ (thay HANDOFF_REPLY). */
  handoffAfterHoursText: 'Mình đã chuyển cho nhân viên, nhân viên trả lời bạn từ HH:MM nhé.',
} as const

export interface HandoffResult { reason: BotReason; summary: string | null; suggestedReply: string | null }

const clip = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)

/** Chuẩn hoá kết quả `handoff`: đối tượng mới, hoặc chuỗi cũ (coi là unknown). Mã không phải mã bot chọn được thì unknown. */
export function normalizeHandoff(raw: unknown): HandoffResult | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string') return { reason: 'unknown', summary: clip(raw, CARE.summaryMax), suggestedReply: null }
  if (typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const reason = (BOT_REASONS as readonly string[]).includes(o.reason as string) ? (o.reason as BotReason) : 'unknown'
  return { reason, summary: clip(o.summary, CARE.summaryMax), suggestedReply: clip(o.suggested_reply ?? o.suggestedReply, CARE.suggestedMax) }
}

// ---- Giờ làm việc
export interface Hours { from: string | null; to: string | null }
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
export const isHHMM = (s: unknown): s is string => typeof s === 'string' && HHMM.test(s)
const minutesOf = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5))

function localMinutes(at: Date, tz: string): number {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value)
  return g('hour') * 60 + g('minute')
}
const localDate = (at: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
const allDay = (h: Hours) => !h.from || !h.to || h.from === h.to

export function inWorkHours(h: Hours, tz: string, at: Date): boolean {
  if (allDay(h)) return true
  const m = localMinutes(at, tz), f = minutesOf(h.from!), t = minutesOf(h.to!)
  return f < t ? m >= f && m < t : m >= f || m < t
}

/** Lúc mở cửa kế tiếp (>= at). Đang trong giờ thì trả lại `at`. Bỏ qua giờ chuyển mùa (Việt Nam không có). */
export function nextOpen(h: Hours, tz: string, at: Date): Date {
  if (inWorkHours(h, tz, at)) return at
  const delta = (minutesOf(h.from!) - localMinutes(at, tz) + 1440) % 1440
  return new Date(at.getTime() - (at.getUTCSeconds() * 1000 + at.getUTCMilliseconds()) + delta * 60_000)
}

/** "08:00" nếu cùng ngày với `now`, "08:00 ngày mai" nếu khác ngày (theo múi giờ). */
export function formatOpen(_h: Hours, tz: string, open: Date, now: Date): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(open)
  return localDate(open, tz) === localDate(now, tz) ? p : `${p} ngày mai`
}
export const fillOpenText = (tpl: string, label: string) => tpl.replace('HH:MM', label)

// ---- Tính năng cấp công ty: nay là lớp Module (modules.ts). Giữ tên cũ cho mã đang dùng.
export const FEATURE_GATES = MODULE_GATES
export const FEATURES = MODULES
export type FeatureKey = ModuleKey
/**
 * Khoá tắt được kênh khách: Chăm sóc khách và module available cần nó (ví dụ Kênh Email khi mở).
 * Các test.each(FEATURE_KEYS) ở api/channels/runtime kiểm cổng kênh khách; không được chạy với Bảng, Workflow… kể cả sau khi chúng available.
 */
export const FEATURE_KEYS = MODULE_KEYS.filter((k) => MODULES[k].available && (k === 'customer_care' || (MODULES[k].requires as readonly string[]).includes('customer_care')))
export const resolveFeatures = (rows: Array<{ key: string; enabled: boolean }>) => resolveModules(rows)

/** Giờ hẹn chạy lượt khách: batchSec sau tin cuối, nhưng không quá batchCapMs kể từ tin chưa đọc đầu tiên của loạt. */
export function batchDue(now: Date, firstAt: Date | null, batchSec: number): Date {
  const cap = (firstAt ?? now).getTime() + CARE.batchCapMs
  return new Date(Math.min(now.getTime() + batchSec * 1000, cap))
}

/** NC4 Email: giới hạn và nhịp của kênh email (IMAP/SMTP). */
export const EMAIL = {
  textMax: 32 * 1024, fullMax: 256 * 1024, refsMax: 20, fileInMax: 25 * 1024 * 1024, filesPerMail: 10, cidMinBytes: 10 * 1024, fileOutMax: 20 * 1024 * 1024,
  signatureMax: 500, aliasesMax: 10, batchPerFolder: 50, batchBytes: 60 * 1024 * 1024, bigMailBytes: 30 * 1024 * 1024, capPerHour: 5,
  idleRenewMs: 25 * 60_000, pollMs: 60_000, sentPollMs: 60_000, verifyMs: 20_000, sendMs: 60_000, defaultBatchSec: 30,
} as const
