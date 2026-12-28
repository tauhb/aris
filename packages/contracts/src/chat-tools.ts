// NC23a Tiện ích chat: gợi ý trả lời nhanh, bản nháp để chọn, chia sẻ lịch sử, tìm tin nhắn. Kiểu dùng chung API, runtime và web.
import { z } from 'zod'

export const SUGGEST_MAX = 3
export const SUGGEST_CHARS = 60
export type SuggestCard = { kind: 'suggest'; items: string[] }

export const DRAFT_LIMITS = { min: 2, max: 5, label: 30, title: 120, to: 300, subject: 200, body: 8000 } as const
export const DRAFT_PLATFORMS = ['facebook', 'linkedin', 'x', 'zalo', 'other'] as const
export const DraftVariantZ = z.object({ label: z.string().trim().min(1).max(DRAFT_LIMITS.label), subject: z.string().max(DRAFT_LIMITS.subject).optional(), body: z.string().min(1).max(DRAFT_LIMITS.body) })
export const DraftVariantsInputZ = z.object({
  type: z.enum(['email', 'post']),
  title: z.string().max(DRAFT_LIMITS.title).optional(),
  to: z.string().max(DRAFT_LIMITS.to).optional(),
  // 'khac': giá trị cũ, vẫn nhận.
  platform: z.preprocess((v) => (v === 'khac' ? 'other' : v), z.enum(DRAFT_PLATFORMS).optional()),
  variants: z.array(DraftVariantZ).min(DRAFT_LIMITS.min).max(DRAFT_LIMITS.max),
})
export type DraftVariantsInput = z.infer<typeof DraftVariantsInputZ>
export type DraftsCard = DraftVariantsInput & { kind: 'drafts'; id: string; chosen: number | null; edited: Record<string, { subject?: string; body: string }> }

/** Kiểm đầu vào tool; trả lỗi tiếng Anh ngắn cho bot (như PLOT_BAD_INPUT). email cấm platform, post cấm to/subject. */
export function checkDraftVariants(raw: unknown): { ok: true; value: DraftVariantsInput } | { ok: false; error: string } {
  const r = DraftVariantsInputZ.safeParse(raw)
  if (!r.success) {
    const i = r.error.issues[0]!
    return { ok: false, error: `Invalid input${i.path.length ? ` at ${i.path.join('.')}` : ''}: ${i.message}`.slice(0, 160) }
  }
  const v = r.data
  if (v.type === 'email' && v.platform !== undefined) return { ok: false, error: 'An email draft cannot have platform' }
  if (v.type === 'post' && v.to !== undefined) return { ok: false, error: 'A post draft cannot have to' }
  if (v.type === 'post' && v.variants.some((x) => x.subject !== undefined)) return { ok: false, error: 'A post draft cannot have subject' }
  return { ok: true, value: v }
}

/** Nội dung cuối của một bản (bản đã sửa nếu có). */
export function draftText(card: DraftsCard, index: number): { subject?: string; body: string } {
  const e = card.edited[String(index)]
  if (e) return e
  const v = card.variants[index]!
  return v.subject === undefined ? { body: v.body } : { subject: v.subject, body: v.body }
}

/** Câu gửi bot khi bấm "Dùng bản này": `Dùng bản 2 (Thân mật):\n\nTiêu đề: …\n\n…` */
export function chooseDraftMessage(card: DraftsCard, index: number): string {
  const t = draftText(card, index)
  const head = `Dùng bản ${index + 1} (${card.variants[index]!.label}):`
  return t.subject ? `${head}\n\nTiêu đề: ${t.subject}\n\n${t.body}` : `${head}\n\n${t.body}`
}

export const SHARE_EXPIRY = ['7d', '30d', 'never'] as const
export const SHARE_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/
export const SHARE_ACTIVE_MAX = 20
export type ThreadShare = { id: string; scope: 'session' | 'all'; createdAt: string; expiresAt: string | null; viewCount: number; url: string }
export type SharedChat = { botName: string; mascot: string; takenAt: string; messages: Array<{ id: string; role: 'user' | 'bot'; at: string; text: string; cards: Array<Record<string, unknown> | { kind: 'hidden' }>; files: string[] }> }
export type MessageHit = { messageId: string; seq: number; kind: 'bot' | 'api' | 'group'; threadId: string; botId: string | null; groupId: string | null; title: string; mascot: string | null; members?: Array<{ botId: string; mascot: string }>; snippet: string; at: string }
