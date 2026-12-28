// NC6 Kho kiến thức: hàm thuần dùng chung cho db, runtime, channels, web. Không DOM, không DB.
import { z } from 'zod'

/** Số chiều vector cố định của Kho (spec mục 5.4). */
export const KB_DIM = 1024
export const KB_LIMITS = {
  unzipBytes: 100 * 1024 * 1024,
  extractMs: 60_000,
  sourceChars: 2_000_000,
  sourceChunks: 4_000,
  chunkTarget: 1_200,
  chunkMax: 2_000,
  chunkOverlap: 150,
  sheetRows: 50,
  pdfMinCharsPerPage: 20,
  searchDefault: 6,
  searchMax: 10,
  branch: 30,
  rrfK: 60,
  logQueryChars: 1_000,
} as const

/** Bỏ dấu tiếng Việt cho chỉ mục toàn văn và câu tìm: NFD, bỏ dấu kết hợp, đ→d, chữ thường. */
export function foldVi(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
}

export const KbLoc = z.object({ page: z.number().int().positive().optional(), sheet: z.string().max(200).optional(), slide: z.number().int().positive().optional(), heading: z.string().max(300).optional() })
export type KbLoc = z.infer<typeof KbLoc>

export function locLabel(loc: KbLoc): string {
  const parts: string[] = []
  if (loc.page) parts.push(`tr.${loc.page}`)
  if (loc.sheet) parts.push(`sheet ${loc.sheet}`)
  if (loc.slide) parts.push(`slide ${loc.slide}`)
  if (loc.heading) parts.push(loc.heading)
  return parts.join(' · ')
}

export const CitationItem = z.object({ n: z.number().int().positive(), sourceId: z.string(), chunkId: z.string(), collectionId: z.string(), title: z.string(), loc: KbLoc, page: z.boolean().optional() })
export type CitationItem = z.infer<typeof CitationItem>
export const CitationsCard = z.object({ kind: z.literal('citations'), items: z.array(CitationItem).max(50) })
export type CitationsCard = z.infer<typeof CitationsCard>

/**
 * Ngoặc trích: một hoặc nhiều số cách nhau bởi dấu phẩy. Ngoặc đứng sát chữ hoặc số (`a[0]`, `word[1]`) không tính;
 * ngoặc sau ngoặc khác (`[1][2]`) vẫn tính. Nhóm 1: một khoảng trắng đơn đứng trước ngoặc (nếu có). Nhóm 2: danh sách số.
 * Trả về regex mới mỗi lần gọi (tránh lastIndex dùng chung).
 */
export const CITE_RE = (): RegExp => /(?:(?<=\S)([ \t]))?(?<![\p{L}\p{N}_])\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/gu

/** Dòng mở/đóng khối code rào (``` hoặc ~~~, thụt tối đa 3 dấu cách). */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
/** Dòng định nghĩa liên kết tham chiếu Markdown (`[1]: https://…`): không phải trích dẫn. */
const REF_DEF_RE = /^ {0,3}\[[^\]\n]+\]:[ \t]/
/** Đoạn code trong dòng: chuỗi backtick mở và đúng chuỗi backtick cùng độ dài đóng. */
const INLINE_CODE_RE = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g

/**
 * Tách chữ thành đoạn văn (code: false) và đoạn code (khối rào, code trong dòng, dòng định nghĩa liên kết tham chiếu).
 * Số trích dẫn chỉ được xét trong đoạn văn: `const a = [1, 2]` hay `[1]: https://…` không bị đụng. Khối rào chưa đóng thì code tới hết chữ.
 */
function splitProse(text: string): Array<{ code: boolean; s: string }> {
  const out: Array<{ code: boolean; s: string }> = []
  const push = (code: boolean, s: string) => { if (!s) return; const last = out.at(-1); if (last && last.code === code) last.s += s; else out.push({ code, s }) }
  const prose = (s: string) => {
    let at = 0
    for (const m of s.matchAll(INLINE_CODE_RE)) { push(false, s.slice(at, m.index)); push(true, m[0]); at = m.index + m[0].length }
    push(false, s.slice(at))
  }
  let fence: { ch: string; len: number } | null = null
  let buf = ''
  for (const line of text.split(/(?<=\n)/)) {
    const f = FENCE_RE.exec(line)
    if (fence) {
      push(true, line)
      if (f && f[1]![0] === fence.ch && f[1]!.length >= fence.len && !line.slice(f[0].length).trim()) fence = null
    } else if (f) {
      prose(buf); buf = ''
      push(true, line); fence = { ch: f[1]![0]!, len: f[1]!.length }
    } else if (REF_DEF_RE.test(line)) {
      prose(buf); buf = ''
      push(true, line)
    } else buf += line
  }
  prose(buf)
  return out
}
/** Áp `f` lên các đoạn văn, giữ nguyên từng byte của đoạn code. */
const mapProse = (text: string, f: (s: string) => string) => splitProse(text).map((p) => (p.code ? p.s : f(p.s))).join('')

export function citationNums(text: string): number[] {
  const out: number[] = []
  for (const p of splitProse(text)) {
    if (p.code) continue
    for (const m of p.s.matchAll(CITE_RE())) for (const n of m[2]!.split(',').map((x) => Number(x.trim()))) if (n > 0 && !out.includes(n)) out.push(n)
  }
  return out
}

/** Chỉ sửa đúng chỗ có ngoặc bị xoá (kèm một khoảng trắng đơn đứng trước); mọi chữ khác, kể cả code, giữ nguyên từng byte. */
export function keepValidCitations(text: string, valid: Set<number>): string {
  return mapProse(text, (s) => s.replace(CITE_RE(), (_all, sp: string | undefined, list: string) => {
    const keep = [...new Set(list.split(',').map((x) => Number(x.trim())).filter((n) => valid.has(n)))]
    return keep.length ? `${sp ?? ''}[${keep.join(', ')}]` : ''
  }))
}

/** Bỏ mọi số trích trong đoạn văn; code giữ nguyên. */
export function stripCitations(text: string): string {
  return mapProse(text, (s) => s.replace(CITE_RE(), ''))
}

/**
 * Tách chữ thành đoạn chữ và số trích (`{ n }`) để giao diện vẽ chip. Một ngoặc chỉ thành chip khi mọi số trong đó có trong `valid`;
 * ngoặc có số lạ giữ nguyên là chữ. Code rào, code trong dòng, dòng định nghĩa liên kết luôn là chữ. Khoảng trắng trước ngoặc ở lại trong chữ.
 */
export function citationSegments(text: string, valid: Set<number>): Array<string | { n: number }> {
  const out: Array<string | { n: number }> = []
  const put = (s: string) => { if (!s) return; const last = out.at(-1); if (typeof last === 'string') out[out.length - 1] = last + s; else out.push(s) }
  for (const p of splitProse(text)) {
    if (p.code) { put(p.s); continue }
    let at = 0
    for (const m of p.s.matchAll(CITE_RE())) {
      const nums = [...new Set(m[2]!.split(',').map((x) => Number(x.trim())))]
      if (!nums.every((n) => valid.has(n))) continue
      put(p.s.slice(at, m.index + (m[1]?.length ?? 0)))
      for (const n of nums) out.push({ n })
      at = m.index + m[0].length
    }
    put(p.s.slice(at))
  }
  return out
}

export function sourcesLine(items: CitationItem[]): string {
  if (!items.length) return ''
  return `Nguồn: ${items.map((i) => { const l = locLabel(i.loc); return `[${i.n}] ${i.title}${l ? `, ${l}` : ''}` }).join(' · ')}`
}

// ---- NC6d: chất lượng Kho kiến thức ----
export const KB_MIN_SIMILARITY = 0.3
export const KB_GAP_TOPIC_SIMILARITY = 0.55
export const KB_GAP_LEXICAL_JACCARD = 0.5
export const KB_GAP_SETTLE_MS = 3_600_000
export const KB_GAP_GROUP_BATCH = 500
export const KB_RERANK_CANDIDATES = 20
export const KB_RERANK_SNIPPET = 600
export const KB_RERANK_TIMEOUT_MS = 6_000
export const KB_FACTS_MAX = 200
export const KB_DRAFT_QUESTIONS = 20
export const KB_DRAFT_ANSWER_CHARS = 500

export type KbGapStatus = 'open' | 'dismissed' | 'covered'
export type KbDraftState = 'none' | 'queued' | 'drafting' | 'ready' | 'error'
export interface KbGapTopic { id: string; spaceId: string; title: string; status: KbGapStatus; collectionIds: string[]; questionCount: number; runCount: number; botIds: string[]; lastAskedAt: string; createdAt: string; examples: string[]; guest: boolean; coveredSourceId: string | null; draftState: KbDraftState; newSinceCovered: number }
export interface KbGapQuestion { logId: string; runId: string | null; botId: string; query: string; hits: number; topSimilarity: number | null; answerCited: boolean | null; guest: boolean; createdAt: string; collectionIds: string[] }
export type KbFactStatus = 'unchecked' | 'queued' | 'checking' | 'covered' | 'partial' | 'missing' | 'error'
export interface KbFactView { id: string; collectionId: string; question: string; expected: string; keywords: string[]; status: KbFactStatus; verdictBy: 'model' | 'keywords' | null; reason: string | null; evidence: Array<{ chunkId: string; sourceId: string; title: string; loc: KbLoc }>; checkedAt: string | null; position: number }

const REDACTED = '[đã ẩn]'
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu
// Dãy số dài (≥ 4 chữ số, cho phép cách/chấm/gạch giữa), không theo sau bởi đơn vị tiền.
const LONG_NUM = /(?<![\p{L}\p{N}])\+?\d(?:[\s.-]?\d){3,}(?![\p{L}\p{N}]|\s?(?:đ|k|vnd|vnđ)(?![\p{L}\p{N}]))/giu
const CODE = /(?<![\p{L}\p{N}])(?<!\d[.,])(?!\d+(?:đ|k)(?![\p{L}\p{N}]))(?=[\p{L}\p{N}]*\p{L})(?=[\p{L}\p{N}]*\d)[\p{L}\p{N}]{3,}(?![\p{L}\p{N}])/gu
const isMoney = (m: string, after: string) => /^\d{1,3}(\.\d{3})+$/.test(m) && /^\s?(đ|k|vnd|vnđ)/i.test(after)
export function redactPersonal(text: string): string {
  return text.replace(EMAIL, REDACTED)
    .replace(LONG_NUM, (m, off: number, s: string) => isMoney(m, s.slice(off + m.length)) ? m : REDACTED)
    .replace(CODE, REDACTED)
}
const mask = (m: string) => m.includes('@') ? `${m.split('@')[0]}@•••` : (() => { const d = m.replace(/\D/g, ''); return d.length > 6 ? `${d.slice(0, 4)}•••${d.slice(-3)}` : '•••' })()
export function findPersonal(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(LONG_NUM)) if (!isMoney(m[0], text.slice(m.index! + m[0].length))) out.push(mask(m[0]))
  for (const m of text.matchAll(EMAIL)) out.push(mask(m[0]))
  for (const m of text.matchAll(CODE)) out.push(mask(m[0]))
  return [...new Set(out)]
}

export function draftBlanks(md: string): string[] {
  return [...new Set([...md.matchAll(/\{\{\s*cần điền:\s*([^}]*?)\s*\}\}/gu)].map((m) => m[1]!.trim()).filter(Boolean))]
}
export function parseFactLines(raw: string): Array<{ question: string; expected: string; keywords: string[] }> {
  return raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [q = '', e = '', k = ''] = l.split('|').map((p) => p.trim())
    return { question: q.slice(0, 500), expected: e.slice(0, 1000), keywords: k ? k.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10) : [] }
  }).filter((f) => f.question)
}
export function parseKbFilter(a: { sources?: unknown; updated_after?: unknown }): { ok: true; filter: { titleLike?: string[]; updatedAfter?: string } } | { ok: false; error: string } {
  const filter: { titleLike?: string[]; updatedAfter?: string } = {}
  if (a.sources !== undefined) {
    if (!Array.isArray(a.sources) || a.sources.length > 5 || a.sources.some((s) => typeof s !== 'string' || !s.trim())) return { ok: false, error: 'sources là mảng tối đa 5 chuỗi (một phần tên tài liệu).' }
    filter.titleLike = a.sources.map((s) => foldVi(String(s).trim()).slice(0, 100))
  }
  if (a.updated_after !== undefined) {
    const v = String(a.updated_after)
    const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return { ok: false, error: 'updated_after là ngày dạng YYYY-MM-DD, ví dụ 2026-01-31.' }
    filter.updatedAfter = v
  }
  return { ok: true, filter }
}
export const tokenSet = (text: string): Set<string> => new Set((foldVi(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 2))
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 0
  let inter = 0; for (const w of a) if (b.has(w)) inter++
  return inter / (a.size + b.size - inter)
}
