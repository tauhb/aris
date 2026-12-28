import { z } from 'zod'
import { RATING_COMMENT_MAX, RatingValue } from './ratings.ts'

export const WIDGET_BATCH_SEC = 2
export const WIDGET_LIMITS = {
  sessionPerHour: 20, messagesPerMin: 30, filesPerHour: 20, ticketsPerHour: 60,
  /** Luồng SSE mở cùng lúc: mỗi khách (mở thêm thì đóng luồng cũ nhất), mỗi IP (quá thì 429). */
  streamsPerContact: 3, streamsPerIp: 20,
  fileMaxBytes: 10 * 1024 * 1024, filesPerContactHour: 20, ticketTtlMs: 60_000, fileLinkTtlMs: 86_400_000,
  quickRepliesMax: 4, quickReplyMax: 80,
  /** NC20: số lần đánh giá tối đa mỗi phút của một IP (dùng chung bộ giới hạn của widget). */
  feedbackPerMin: 30,
} as const

/** NC20: body của `POST /w/:key/messages/:id/feedback`; `value: null` là gỡ đánh giá. Góp ý chỉ có nghĩa với 👎. */
export const WidgetFeedbackBodyZ = z.object({
  value: RatingValue.nullable(),
  comment: z.string().max(RATING_COMMENT_MAX, `Góp ý tối đa ${RATING_COMMENT_MAX} ký tự.`).nullish(),
})

export const WidgetConfigZ = z.object({
  title: z.string().trim().min(1).max(60),
  subtitle: z.string().trim().max(80).optional(),
  greeting: z.string().trim().max(300).optional(),
  placeholder: z.string().trim().max(60).optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  position: z.enum(['left', 'right']),
  quickReplies: z.array(z.string().trim().min(1).max(WIDGET_LIMITS.quickReplyMax)).max(WIDGET_LIMITS.quickRepliesMax),
  contactForm: z.enum(['off', 'optional', 'required']),
  contactFields: z.array(z.enum(['name', 'phone', 'email'])).max(3),
  allowFiles: z.boolean(),
  /** Ẩn tên nhân viên trong widget: chỉ hiện "Nhân viên". */
  hideStaffName: z.boolean().default(false),
  /** NC20: cho khách bấm 👍/👎 dưới câu trả lời của bot. */
  ratings: z.boolean().default(true),
})
export type WidgetConfig = z.infer<typeof WidgetConfigZ>

export function defaultWidgetConfig(title: string): WidgetConfig {
  return { title, accent: '#0f5fc2', position: 'right', quickReplies: [], contactForm: 'off', contactFields: ['name', 'phone'], allowFiles: false, hideStaffName: false, ratings: true }
}

const digits = (s: string) => s.replace(/\D/g, '')
export const ContactInfoZ = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  phone: z.string().trim().max(32).refine((s) => { const n = digits(s).length; return n >= 8 && n <= 15 }, 'Cần 8–15 chữ số.').optional(),
  email: z.string().trim().max(120).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email chưa đúng.').optional(),
})
export type ContactInfo = z.infer<typeof ContactInfoZ>

const HOST = '[a-z0-9]([a-z0-9-]*[a-z0-9])?'
const PATTERN = new RegExp(`^(https://(\\*\\.)?${HOST}(\\.${HOST})+(:\\d{1,5})?|http://(localhost|127\\.0\\.0\\.1)(:\\d{1,5})?)$`)
export function originPatternOk(p: string): boolean { return PATTERN.test(p.trim().toLowerCase()) }

export function normalizeOrigin(u: string): string | null {
  try { const o = new URL(u).origin; return o === 'null' ? null : o.toLowerCase() } catch { return null }
}

export function originAllowed(origin: string, patterns: string[]): boolean {
  const o = origin.toLowerCase()
  return patterns.some((raw) => {
    const p = raw.trim().toLowerCase()
    if (!originPatternOk(p)) return false
    if (!p.includes('*.')) return p === o
    const [scheme, rest] = p.split('://*.') as [string, string]
    if (!o.startsWith(`${scheme}://`)) return false
    const host = o.slice(scheme.length + 3)
    if (!host.endsWith(`.${rest}`)) return false
    const label = host.slice(0, -(rest.length + 1))
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) // đúng một mức
  })
}

export function frameAncestors(patterns: string[]): string {
  const ok = patterns.map((p) => p.trim().toLowerCase()).filter(originPatternOk)
  return ok.length ? ok.join(' ') : "'none'"
}

const FileZ = z.object({ name: z.string(), mime: z.string(), size: z.number().int().nonnegative(), url: z.string() })
export const WidgetEventZ = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message.created'), id: z.string(), sender: z.enum(['contact', 'bot', 'staff', 'system']), staffName: z.string().optional(), text: z.string(), files: z.array(FileZ).optional(), createdAt: z.string(), rating: RatingValue.nullable().optional() }),
  z.object({ type: z.literal('message.delta'), turnId: z.string(), text: z.string() }),
  z.object({ type: z.literal('message.replaced'), turnId: z.string(), id: z.string().nullable() }),
  z.object({ type: z.literal('typing'), who: z.enum(['bot', 'staff']), on: z.boolean() }),
  z.object({ type: z.literal('thread.state'), state: z.enum(['bot', 'human', 'needs_human', 'limited', 'off_hours', 'off']) }),
  /**
   * Sự kiện cuối trước khi máy chủ chủ động đóng luồng; khung KHÔNG tự nối lại.
   * `displaced`: khách mở quá trần luồng, luồng cũ nhất nhường chỗ (khung chờ tab được xem lại mới nối);
   * `key_rotated`: kênh đã đổi khoá công khai; `channel_off`: kênh đã ngắt (hai trường hợp này khung hiện trạng thái tắt).
   */
  z.object({ type: z.literal('stream.closed'), reason: z.enum(['displaced', 'key_rotated', 'channel_off']) }),
])
export type WidgetEvent = z.infer<typeof WidgetEventZ>

/** Thân yêu cầu API công khai của widget. */
export const WidgetSessionBodyZ = z.object({ contact: ContactInfoZ.optional(), page: z.string().max(2000).optional() })
export const WidgetSendBodyZ = z.object({
  text: z.string().min(1, 'Tin trống.').max(4000, 'Tin quá dài.'), fileIds: z.array(z.string().min(1).max(100)).max(5).optional(),
  clientNonce: z.string().min(1).max(64), page: z.string().max(2000).optional(),
})
