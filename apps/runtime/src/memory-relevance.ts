// GĐ 4 đợt 4: cách chấm mức liên quan của `recall_memory`. Hàm thuần: bỏ dấu, tách từ và cặp từ, BM25. Không gọi model, không gọi mạng.
import { CORE_RECENT_DAYS } from '@aris/contracts'
import { foldVi, isExpired, type MemoryItem, type MemoryScope } from '@aris/db'

export interface BookItem { book: MemoryScope; item: MemoryItem }
/**
 * `bigram`: trọng số cặp từ. `unseen`: phần IDF mà từ không mục nào có được tính vào mẫu số độ phủ. `userBoost`, `recentBoost`: chỉ đổi thứ tự. `minCoverage`: ngưỡng độ phủ.
 * Câu dài được chấm theo từng câu văn; câu ngắn hơn `segmentTerms` từ được gộp để một từ lẻ không tự phủ kín.
 */
export const SCORING = { k1: 1.2, b: 0.5, bigram: 0.5, userBoost: 1.05, recentBoost: 1.05, minCoverage: 0.5, segmentTerms: 4, unseen: 0.25 }
/** Mỗi sổ: thêm mục theo điểm cho tới khi đủ số này (mục khớp đủ từ không bị giới hạn). */
const RECALL_PER_BOOK = 20

/** Từ dừng còn dấu. So trên chữ còn dấu vì bỏ dấu thì "bảo" trùng "bao", "máy" trùng "mấy", "vệ" trùng "về". */
const STOP = new Set((
  'anh chị em bạn mình tôi ơi ạ nhé nha với nè được không có của cho và thì mà ở về đến từ ra vào lên xuống này kia đó đấy ấy nào gì bao nhiêu mấy sao thế đâu khi lúc rồi chưa đã đang sẽ phải cần hay các những một để bị bởi như cùng còn lại nữa giùm giúp hỏi xem biết ai vậy là '
  // Từ đệm của câu nhờ vả, chào hỏi: không nói lên đang hỏi chuyện gì.
  + 'à ừ ok trước sau ngay luôn thôi đi thế làm kiểm tra trả lời từng chỗ bên vụ đợt chào cảm ơn chúc '
  + 'a e ko k dc đc vs j z bn ntn'
).split(' '))
/** Từ dừng khi gõ không dấu: chỉ những từ ít trùng nghĩa khác. */
const PLAIN_STOP = new Set('chi oi nhe voi duoc khong co cua va thi gi nhieu dau roi chua se phai cac nhung mot nua gium giup vay la cam on chao chuc truoc'.split(' '))

const terms = (text: string) => {
  // Giữ đuôi "c++", "c#" trong từ: bỏ đi thì câu hỏi "C++" khớp mọi mục có chữ c.
  const all = (text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+(?:(?:\+\+|#)(?![\p{L}\p{N}]))?/gu) ?? []).map((w) => {
    const suffix = /(?:\+\+|#)$/.exec(w)?.[0] ?? ''
    const folded = foldVi(w) + suffix
    return { folded, stop: STOP.has(w) || (w === folded && PLAIN_STOP.has(w)) }
  })
  const uni = all.filter((w) => !w.stop).map((w) => w.folded)
  const bi = all.flatMap((w, i) => (i && !w.stop && !all[i - 1]!.stop ? [`${all[i - 1]!.folded} ${w.folded}`] : []))
  return { uni, bi }
}

/** Các đoạn của câu hỏi để tính độ phủ: cả câu, cộng từng câu văn khi có từ hai câu trở lên. */
function segmentsOf(query: string): string[][] {
  const parts: string[][] = []
  let pending: string[] = []
  for (const sentence of query.split(/[.?!;\n]+(?=\s|$)/)) {
    pending.push(...terms(sentence).uni)
    if (new Set(pending).size >= SCORING.segmentTerms) { parts.push([...new Set(pending)]); pending = [] }
  }
  if (pending.length && parts.length) parts.push([...new Set([...parts.pop()!, ...pending])])
  const whole = [...new Set(terms(query).uni)]
  return parts.length > 1 ? [whole, ...parts] : [whole]
}

/** Mọi mục còn hạn có ít nhất một từ khớp, điểm cao trước; bằng điểm thì theo sổ và id. */
export function scoreItems(query: string, items: BookItem[], today: Record<MemoryScope, string>): Array<BookItem & { score: number; coverage: number }> {
  const q = terms(query)
  if (!q.uni.length) return []
  const docs = items.filter((e) => !isExpired(e.item, today[e.book])).map((entry) => {
    const t = terms(entry.item.text)
    const count = new Map<string, number>()
    for (const w of [...t.uni, ...t.bi]) count.set(w, (count.get(w) ?? 0) + 1)
    return { entry, count, length: t.uni.length }
  })
  const average = docs.reduce((s, d) => s + d.length, 0) / (docs.length || 1) || 1
  // Dạng luôn dương: sổ nhỏ không ra điểm âm.
  const idf = new Map([...new Set([...q.uni, ...q.bi])].map((w) => {
    const df = docs.reduce((s, d) => s + (d.count.has(w) ? 1 : 0), 0)
    return [w, Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))] as const
  }))
  const segments = segmentsOf(query)
  // Tính sẵn một lần: hỏi lại cả sổ cho từng từ của từng mục thì query dài chặn runtime nhiều giây.
  const present = new Set(docs.flatMap((d) => [...d.count.keys()]))
  // Từ không mục nào có chỉ tính một phần vào mẫu số: câu hỏi tự nhiên nhiều chữ thừa hơn chữ của sổ.
  const sum = (words: string[]) => words.reduce((s, w) => s + idf.get(w)! * (present.has(w) ? 1 : SCORING.unseen), 0)
  const totals = segments.map((words) => sum(words) || 1)
  const uni = [...new Set(q.uni)]
  const bi = [...new Set(q.bi)]
  return docs.flatMap(({ entry, count, length }) => {
    const matched = uni.filter((w) => count.has(w))
    if (!matched.length) return []
    const bm25 = (w: string) => { const f = count.get(w) ?? 0; return f ? idf.get(w)! * (f * (SCORING.k1 + 1)) / (f + SCORING.k1 * (1 - SCORING.b + SCORING.b * length / average)) : 0 }
    const coverage = Math.max(...segments.map((words, i) => sum(words.filter((w) => count.has(w))) / totals[i]!))
    const cutoff = new Date(Date.parse(`${today[entry.book]}T00:00:00Z`) - CORE_RECENT_DAYS * 86_400_000).toISOString()
    const score = (matched.reduce((s, w) => s + bm25(w), 0) + SCORING.bigram * bi.reduce((s, w) => s + bm25(w), 0))
      * (entry.item.by?.startsWith('user:') ? SCORING.userBoost : 1) * ((entry.item.at ?? '') >= cutoff ? SCORING.recentBoost : 1)
    return [{ ...entry, score, coverage }]
  }).sort((a, b) => b.score - a.score || (`${a.book}:${a.item.id}` < `${b.book}:${b.item.id}` ? -1 : 1))
}

/**
 * Mục có đủ mọi từ của query. So trên chữ bỏ dấu; riêng từ kiểu "C++", "C#" so nguyên văn. Ký hiệu đứng riêng bỏ qua,
 * trừ khi query chỉ toàn ký hiệu: lúc đó so nguyên văn, không trả cả sổ. Query trống thì mục nào cũng khớp.
 */
function fullMatcher(query: string): (text: string) => boolean {
  const lower = (t: string) => t.normalize('NFC').toLowerCase()
  const parts = lower(query).split(/\s+/).filter(Boolean)
  const worded = parts.filter((p) => foldVi(p))
  const literal: string[] = worded.length ? [] : parts
  const folded: string[] = []
  for (const p of worded) {
    if (/[\p{L}\p{N}](?:\+\+|#)(?![\p{L}\p{N}])/u.test(p)) literal.push(p.replace(/^[.,;:!?"'()]+|[.,;:!?"'()]+$/g, ''))
    else folded.push(...foldVi(p).split(' '))
  }
  return (text) => {
    const raw = lower(text), plain = foldVi(text)
    return literal.every((w) => raw.includes(w)) && folded.every((w) => plain.includes(w))
  }
}

/**
 * `recall_memory`: mục chứa mọi từ (đã bỏ dấu) trả đủ và đứng đầu; sau đó thêm mục đạt độ phủ `minCoverage`, điểm cao trước, cho tới khi mỗi sổ đủ 20.
 * Không lọc chủ đề đã quên: `forget_topic` cần thấy mục còn sót để xoá.
 */
export function recallItems(query: string, items: BookItem[], today: Record<MemoryScope, string>): BookItem[] {
  const live = items.filter((e) => !isExpired(e.item, today[e.book]))
  const matches = fullMatcher(query)
  const full = live.filter((e) => matches(e.item.text))
  const out = [...full]
  const taken = new Set(full.map((e) => e.item))
  const count: Record<MemoryScope, number> = { bot: 0, shared: 0 }
  for (const e of full) count[e.book]++
  const byItem = new Map(live.map((e) => [e.item, e]))
  for (const { item, coverage } of scoreItems(query, live, today)) {
    const e = byItem.get(item)!
    if (coverage < SCORING.minCoverage || taken.has(item) || count[e.book] >= RECALL_PER_BOOK) continue
    count[e.book]++
    out.push(e)
  }
  return out
}
