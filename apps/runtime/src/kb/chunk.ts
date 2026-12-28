// apps/runtime/src/kb/chunk.ts
// NC6: chia phần đã trích thành đoạn ~1.200 ký tự, có chồng lặp 150 ký tự. Không gộp qua trang, sheet, slide.
import { KB_LIMITS, type KbLoc } from '@aris/contracts'
import { EXTRACT_ERRORS, ExtractError, type Section } from './extract.ts'

type Chunk = { text: string; indexText: string; loc: KbLoc }
const { chunkTarget: TARGET, chunkMax: MAX, chunkOverlap: OVERLAP } = KB_LIMITS

/** Cắt cứng chuỗi dài hơn MAX thành các mẩu MAX ký tự. */
function hardSplit(s: string): string[] {
  return hardSplitTo(s, MAX)
}

/** Cắt cứng chuỗi thành các mẩu `size` ký tự. */
function hardSplitTo(s: string, size: number): string[] {
  const out: string[] = []
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size))
  return out
}

/** Mẩu nhỏ không vượt MAX: đoạn văn, hoặc câu của đoạn văn dài, hoặc mẩu cắt cứng. */
function pieces(body: string): string[] {
  const out: string[] = []
  for (const p of body.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)) {
    if (p.length <= MAX) { out.push(p); continue }
    for (const s of p.split(/(?<=[.?!])\s+|\n/).map((x) => x.trim()).filter(Boolean)) out.push(...(s.length <= MAX ? [s] : hardSplit(s)))
  }
  return out
}

/**
 * Phần cuối của đoạn trước, tối đa n ký tự, bắt đầu đúng đầu một từ (sau dấu cách đầu tiên trong phần cuối).
 * Không tìm được ranh giới từ thì không chồng lặp, tránh cắt giữa từ.
 */
function overlapOf(prev: string, n: number): string {
  if (n <= 0) return ''
  if (prev.length <= n) return prev.trim()
  const cut = prev.slice(-n)
  const sp = cut.indexOf(' ')
  return sp >= 0 ? cut.slice(sp + 1).trim() : ''
}

/** Ghép mẩu thành đoạn tới đích TARGET, không vượt MAX. Đoạn sau mang phần chồng lặp, rút gọn nếu đoạn sau quá lớn. */
function pack(body: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const p of pieces(body)) {
    const joined = cur ? `${cur}\n\n${p}` : p
    if (cur && (joined.length > MAX || cur.length >= TARGET)) {
      out.push(cur)
      const lap = overlapOf(cur, Math.min(OVERLAP, MAX - p.length - 2))
      cur = lap ? `${lap}\n\n${p}` : p
    } else cur = joined
  }
  if (cur) out.push(cur)
  return out
}

/**
 * Bảng: tách chỉ theo ranh giới dòng, mỗi đoạn sau có dòng tiêu đề (dòng đầu).
 * Không chồng lặp. Chỉ cắt cứng một dòng dài hơn MAX.
 */
function tableParts(text: string): string[] {
  if (text.length <= MAX) return [text]
  const [first = '', ...rest] = text.split('\n').filter((l) => l.trim())
  // Lặp tiêu đề chỉ khi tiêu đề ngắn (≤ 1.000 ký tự) để còn chỗ cho dòng; tiêu đề dài thì coi như một dòng thường.
  const repeat = first.length <= Math.floor(MAX / 2)
  const header = repeat ? first : ''
  const room = repeat ? MAX - first.length - 1 : MAX
  const items = repeat ? rest : [first, ...rest]
  const pieces = items.flatMap((r) => (r.length <= room ? [r] : hardSplitTo(r, room)))
  const prefix = header ? `${header}\n` : ''
  const out: string[] = []
  let cur = ''
  for (const p of pieces) {
    if (cur && cur.length + 1 + p.length > MAX) { out.push(cur); cur = '' }
    cur = cur ? `${cur}\n${p}` : prefix + p
  }
  if (cur) out.push(cur)
  return out
}

/** Tách văn bản theo tiêu đề Markdown (# đến ######). */
function sectionsByHeading(text: string): Array<{ heading?: string; body: string }> {
  const out: Array<{ heading?: string; body: string }> = []
  let heading: string | undefined
  let buf: string[] = []
  const flush = () => {
    const b = buf.join('\n').trim()
    if (b) out.push({ heading, body: b })
    buf = []
  }
  for (const line of text.split('\n')) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)
    if (m) { flush(); heading = m[1]!.slice(0, 300) } else buf.push(line)
  }
  flush()
  return out
}

export function chunkSections(sections: Section[], docTitle: string): Chunk[] {
  const out: Chunk[] = []
  const push = (text: string, loc: KbLoc) => {
    out.push({ text, loc, indexText: [docTitle, loc.heading, text].filter(Boolean).join(' — ') })
    if (out.length > KB_LIMITS.sourceChunks) throw new ExtractError(EXTRACT_ERRORS.tooLong)
  }
  for (const s of sections) {
    if (s.kind === 'table') {
      const t = s.text.trim()
      if (!t) continue
      for (const part of tableParts(t)) push(part, s.loc)
      continue
    }
    for (const part of sectionsByHeading(s.text)) {
      for (const t of pack(part.body)) push(t, { ...s.loc, ...(part.heading ? { heading: part.heading } : {}) })
    }
  }
  return out
}
