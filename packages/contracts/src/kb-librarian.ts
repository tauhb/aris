// NC6b Thủ thư: hằng số, kiểu và hàm thuần dùng chung cho db, runtime, api, web. Không DOM, không DB.
import { z } from 'zod'
import { citationSegments, foldVi, KbLoc, keepValidCitations } from './kb.ts'

/** Mọi trần của Thủ thư (spec mục 5, 6, 13). Không viết số trần ở chỗ khác. */
export const LIB_LIMITS = {
  maxPages: 30, newPerNight: 5, writesPerNight: 8,
  tocChars: 40_000, tocLeadChars: 200, chunkCount: 24, chunkChars: 30_000, bodyChars: 20_000, maxTokens: 4096, writeTimeoutMs: 180_000, summaryChars: 300, titleChars: 200,
  revisionsKept: 50, historyKept: 20,
  linksPerDay: 50, linkCacheDays: 7, linkTimeoutMs: 10_000, linkMaxBytes: 65_536, sourceErrorDays: 3,
  tickMs: 5 * 60_000, perTick: 4, leaseMs: 30 * 60_000, nightHour: 2, reviewHour: 8, runNowGapMs: 10 * 60_000,
} as const

export const LIBRARIAN_AUTHOR = 'librarian'
export const LIBRARIAN_ADDED_BY = 'librarian'

/** Khoá chủ đề: bỏ dấu, chữ thường, gạch nối, tối đa 80 ký tự. Duy nhất trong một bộ. */
export function topicKey(title: string): string {
  return foldVi(title).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '') || 'chu-de'
}

export const LintKind = z.enum(['stale', 'missing_source', 'broken_link', 'source_error', 'duplicate', 'conflict'])
export type LintKind = z.infer<typeof LintKind>
export const LINT_LABELS: Record<LintKind, string> = {
  stale: 'Cũ hơn nguồn', missing_source: 'Nguồn đã xoá', broken_link: 'Link hỏng', source_error: 'Nguồn lỗi', duplicate: 'Trùng nguồn', conflict: 'Mâu thuẫn',
}

export const PageCite = z.object({ n: z.number().int().positive(), sourceId: z.string(), loc: KbLoc })
export type PageCite = z.infer<typeof PageCite>
export const PageInput = z.object({ sourceId: z.string(), contentHash: z.string() })
export type PageInput = z.infer<typeof PageInput>

export const LibrarianRun = z.object({
  startedAt: z.string(), finishedAt: z.string().nullable(),
  pagesCreated: z.number().int(), pagesUpdated: z.number().int(), proposals: z.number().int(),
  skipped: z.array(z.object({ topic: z.string(), why: z.string() })),
  tokensIn: z.number().int(), tokensOut: z.number().int(),
  stopped: z.enum(['budget', 'no_model', 'error']).optional(),
})
export type LibrarianRun = z.infer<typeof LibrarianRun>

/**
 * Đổi số trích `[n]` model viết thành chú thích `[^k]` đánh số lại liên tục theo thứ tự xuất hiện. Số không có trong `valid` bị bỏ
 * (`keepValidCitations`), code giữ nguyên. `order[k-1]` là số `[n]` gốc của chú thích `[^k]`.
 */
export function toFootnotes(body: string, valid: Set<number>): { body: string; order: number[] } {
  const order: number[] = []
  const out = citationSegments(keepValidCitations(body, valid), valid).map((s) => {
    if (typeof s === 'string') return s
    let k = order.indexOf(s.n)
    if (k < 0) { order.push(s.n); k = order.length - 1 }
    return `[^${k + 1}]`
  }).join('')
  return { body: out, order }
}

const FOOTNOTE_RE = () => /\[\^(\d{1,3})\]/g
/** Bỏ dấu chú thích `[^k]` (chữ dùng để chia đoạn, đánh chỉ mục, hiển thị đoạn). */
export function stripFootnotes(s: string): string { return s.replace(FOOTNOTE_RE(), '') }
export function footnoteNums(s: string): number[] {
  const out: number[] = []
  for (const m of s.matchAll(FOOTNOTE_RE())) { const n = Number(m[1]); if (!out.includes(n)) out.push(n) }
  return out
}

/** Chữ ký tập nguồn đầu vào của trang (so khi Thủ thư định đề xuất lại sau khi bị từ chối). */
export function pageInputsSignature(inputs: Array<{ sourceId: string; contentHash: string }>): string {
  return inputs.map((i) => `${i.sourceId}:${i.contentHash}`).sort().join('|')
}

/** Các mục review 6b ghi. NC6d thêm mục `gaps` (không có ở đây); web hiện mục lạ bằng tên khoá. */
export const REVIEW_KEYS = ['pages', 'proposals', 'lint', 'searches', 'librarian'] as const
export interface ReviewPages { created: string[]; updated: string[]; humanEdits: number }
export interface ReviewProposals { pending: string[] }
export interface ReviewLint { open: Partial<Record<LintKind, number>>; opened: string[] }
export interface ReviewSearches { total: number; withHits: number }
export interface ReviewLibrarian { runs: number; tokensIn: number; tokensOut: number; skipped: number }
export interface ReviewSections { pages?: ReviewPages; proposals?: ReviewProposals; lint?: ReviewLint; searches?: ReviewSearches; librarian?: ReviewLibrarian; [key: string]: unknown }

const openCount = (s: ReviewSections) => Object.values(s.lint?.open ?? {}).reduce((a, b) => a + (b ?? 0), 0)
/** Spec 7.3: gửi khi có trang mới/cập nhật, đề xuất chờ, vấn đề mới mở hoặc vấn đề đang mở. */
export function reviewWorthSending(s: ReviewSections): boolean {
  return !!((s.pages?.created.length ?? 0) + (s.pages?.updated.length ?? 0) + (s.proposals?.pending.length ?? 0) + (s.lint?.opened.length ?? 0) + openCount(s))
}
export function reviewLine(s: ReviewSections): string {
  return `${s.pages?.created.length ?? 0} trang mới · ${s.pages?.updated.length ?? 0} cập nhật · ${s.proposals?.pending.length ?? 0} đề xuất chờ · ${openCount(s)} vấn đề đang mở`
}
