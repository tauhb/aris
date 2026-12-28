// Đánh giá câu trả lời của bot (👍/👎 + lời nhận xét) dùng chung cho web, widget, Telegram, Slack, Lark.
import { z } from 'zod'

export const RatingValue = z.union([z.literal(1), z.literal(-1)])
export type RatingValue = z.infer<typeof RatingValue>
export const RatingSurface = z.enum(['web', 'widget', 'telegram', 'slack', 'lark'])
export const MessageRating = z.object({ value: RatingValue, comment: z.string().nullable() })
export type MessageRating = z.infer<typeof MessageRating>
export const RATING_COMMENT_MAX = 2000

/** Emoji tính là đánh giá tốt (up) hoặc chưa tốt (down). */
export const RATING_EMOJI = { up: ['👍', '❤️', '👏', '🔥', '🥰'], down: ['👎', '😡', '🤬', '💩'] } as const

/** Bỏ ký tự điều khiển (giữ xuống dòng), trim hai đầu, cắt tối đa 2000 ký tự; rỗng thì null. */
export function cleanComment(s: string | null | undefined): string | null {
  if (!s) return null
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '').trim().slice(0, RATING_COMMENT_MAX).trim()
  return t === '' ? null : t
}

const strip = (e: string) => e.replace(/️|[\u{1F3FB}-\u{1F3FF}]/gu, '')
const EMOJI_MAP = new Map<string, RatingValue>([
  ...RATING_EMOJI.up.map((e) => [strip(e), 1 as const] as const),
  ...RATING_EMOJI.down.map((e) => [strip(e), -1 as const] as const),
])
/** Emoji phản ứng → điểm; bỏ chọn biến thể (U+FE0F) và tông da trước khi tra. */
export function ratingOfEmoji(e: string): RatingValue | null {
  return EMOJI_MAP.get(strip(e)) ?? null
}

export const SLACK_RATING: Record<string, RatingValue> = {
  '+1': 1, thumbsup: 1, heart: 1, clap: 1, fire: 1, smiling_face_with_3_hearts: 1,
  '-1': -1, thumbsdown: -1, rage: -1, angry: -1, face_with_symbols_on_mouth: -1, hankey: -1, poop: -1,
}
/** Tên emoji Slack → điểm; cắt phần sau '::' (skin-tone). */
export function slackRating(name: string): RatingValue | null {
  const k = name.split('::')[0]!
  return Object.hasOwn(SLACK_RATING, k) ? SLACK_RATING[k]! : null
}

export const LARK_RATING: Record<string, RatingValue> = { THUMBSUP: 1, HEART: 1, APPLAUSE: 1, Fire: 1, ThumbsDown: -1, ANGRY: -1 }
export function larkRating(code: string): RatingValue | null {
  return Object.hasOwn(LARK_RATING, code) ? LARK_RATING[code]! : null
}

export const RatingRater = z.object({ kind: z.enum(['user', 'visitor', 'contact']), name: z.string() })
export const RatingLink = z.union([
  z.object({ kind: z.literal('thread'), botId: z.string(), userId: z.string().nullable() }),
  z.object({ kind: z.literal('group'), groupId: z.string() }),
  z.object({ kind: z.literal('channel'), channelThreadId: z.string() }),
]).nullable()
export const RatingRow = z.object({
  id: z.string(), botId: z.string(), botName: z.string(), value: RatingValue, comment: z.string().nullable(),
  surface: RatingSurface, createdAt: z.date(), rater: RatingRater, answer: z.string(), link: RatingLink, testCaseId: z.string().nullable(),
})
export const RatingDays = z.union([z.literal(7), z.literal(30), z.literal(90)])
export const RatingFilter = z.object({
  days: RatingDays.default(30), botId: z.string().optional(), value: RatingValue.optional(),
  withComment: z.boolean().optional(), surface: RatingSurface.optional(),
})
export const RatingSummary = z.object({
  total: z.number().int(), up: z.number().int(), down: z.number().int(), withComment: z.number().int(),
  /** up / (up + down); null khi chưa có đánh giá nào. */
  satisfaction: z.number().nullable(),
  failed: z.number().int(),
  byDay: z.array(z.object({ day: z.string(), up: z.number().int(), down: z.number().int() })),
  byBot: z.array(z.object({ botId: z.string(), name: z.string(), up: z.number().int(), down: z.number().int(), failed: z.number().int(), needsReview: z.boolean() })),
  bySurface: z.array(z.object({ surface: RatingSurface, up: z.number().int(), down: z.number().int() })),
  needsReviewBots: z.number().int(),
})
/** `since`: mốc tính; `version`: bản thật đã đặt mốc, null khi mốc là lần bấm Đã xem hay sàn 30 ngày. */
export const NeedsReview = z.object({ down: z.number().int(), failed: z.number().int(), since: z.coerce.date(), version: z.number().int().nullable() })
