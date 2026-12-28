// Kiểm thao tác lượt rà memory trả về (GĐ 5F). Thao tác sai bị bỏ riêng, phần còn lại vẫn ghi.
import { checkExp, DEFAULT_TIMEZONE, isReviewBy, localDay, matchesForgotten, newItemId, type MemoryItem, type ReviewOp } from '@aris/db'
import { looksLikeKey } from '../memory.ts'

export const FORGOTTEN_WHY = 'chủ đề đã quên'

export const REVIEW_LIMITS = { userMsg: 4000, botReply: 1500, ops: 5, item: 300, total: 8000 } as const

/** Mẫu câu tiếng Việt hay đi kèm bí mật, viết dạng không dấu, chạy trên bản đã bỏ dấu (xem fold); trúng thì không nhớ. */
export const VI_SECRET: RegExp[] = [
  /\bmat khau[^\n]{0,40}(\bla\b|:)/i,
  /\bpass(word)?[^\n]{0,40}(\bla\b|:)/i,
  /\bma (so )?(otp|xac (nhan|thuc)|pin)/i,
  /\bso the\b/i,
  /\bso tai khoan/i,
  /\bcvv\b/i,
  /\bseed\b/i,
  /private[\s_-]*key/i,
]

/** Bỏ ký tự vô hình, gộp khoảng trắng (cả NBSP), rồi bỏ dấu và đ→d. */
const fold = (t: string) =>
  t.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').normalize('NFC').replace(/\s+/g, ' ').normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd')

/** Như assertNoSecret: dạng khoá, giá trị một bí mật của space (từ 3 ký tự); cộng mẫu câu tiếng Việt (có dấu hay không). */
export function secretHit(text: string, values: string[]): boolean {
  const f = fold(text)
  return looksLikeKey(text) || values.some((v) => v.length >= 3 && text.includes(v)) || VI_SECRET.some((r) => r.test(f))
}

/** Đọc `{"ops":[…]}` trong câu trả lời; null khi không đúng khuôn (gọi lại một lần). Từng thao tác kiểm ở checkOps. */
export function parseOps(text: string): unknown[] | null {
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return null
  try {
    const ops = (JSON.parse(m[0]) as { ops?: unknown })?.ops
    return Array.isArray(ops) ? ops : null
  } catch { return null }
}

export interface Dropped { op: unknown; why: string }
export interface Checked { ops: ReviewOp[]; items: MemoryItem[]; dropped: Dropped[] }

/** Bỏ xuống dòng, hậu tố "(tự nhớ)" và hậu tố hạn "(hết …)" mà prompt tự nhớ thêm vào danh sách (model hay chép lại). */
const clean = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim().replace(/\s*\(tự nhớ\)$/u, '').replace(/\s*\(hết [^)]*\)$/u, '')

/**
 * Áp lần lượt tối đa 5 thao tác lên bản sao của memory. Chỉ sửa, xoá mục tự nhớ; mỗi mục ≤ 300 ký tự; không giống bí mật.
 * Tổng nội dung mục tự nhớ sau khi áp quá 8.000 ký tự thì áp lại không có các add.
 */
export function checkOps(raw: unknown[], current: MemoryItem[], o: { botId?: string; /* chưa dùng: by do writeMemory gắn */ secretValues: string[]; today?: string; forgotten?: string[] }): Checked {
  const extra: Dropped[] = raw.slice(REVIEW_LIMITS.ops).map((op) => ({ op, why: 'quá 5 thao tác' }))
  const apply = (withAdds: boolean): Checked => {
    let items = current.map((i) => ({ ...i }))
    const ops: ReviewOp[] = []
    const dropped: Dropped[] = []
    const touched = new Set<string>()
    for (const op of raw.slice(0, REVIEW_LIMITS.ops)) {
      const r = (op ?? {}) as { op?: unknown; id?: unknown; text?: unknown; het_han?: unknown }
      const bad = (why: string) => { dropped.push({ op, why }) }
      if (r.op !== 'add' && r.op !== 'update' && r.op !== 'delete') { bad('thao tác lạ'); continue }
      const today = o.today ?? localDay(new Date(), DEFAULT_TIMEZONE)
      const rawExp = r.het_han
      const exp = rawExp === undefined || rawExp === null || rawExp === '' ? undefined : typeof rawExp === 'string' && !checkExp(rawExp.trim(), today) ? rawExp.trim() : null
      if (r.op !== 'delete' && exp === null) { bad('hạn sai'); continue }
      let text = ''
      if (r.op !== 'delete') {
        if (typeof r.text !== 'string' || !clean(r.text)) { bad('thiếu nội dung'); continue }
        text = clean(r.text)
        if (text.length > REVIEW_LIMITS.item) { bad('quá 300 ký tự'); continue }
        if (text.includes('<!--')) { bad('nội dung có <!--'); continue }
        if (secretHit(text, o.secretValues)) { bad('giống bí mật'); continue }
        if (matchesForgotten(text, o.forgotten ?? [])) { bad(FORGOTTEN_WHY); continue }
      }
      if (r.op === 'add') {
        if (!withAdds) { bad('memory tự nhớ quá 8.000 ký tự'); continue }
        const id = newItemId(items.map((i) => i.id))
        items.push({ id, text, ...(exp ? { exp } : {}) })
        touched.add(id)
        ops.push({ op: 'add', id, text, ...(exp ? { exp } : {}) })
        continue
      }
      const id = typeof r.id === 'string' ? r.id.trim().replace(/^\[|\]$/g, '') : ''
      const cur = items.find((i) => i.id === id)
      if (!cur) { bad('không có mục này'); continue }
      if (touched.has(id)) { bad('mục đã đổi trong lượt này'); continue }
      if (!isReviewBy(cur.by)) { bad('mục không phải tự nhớ'); continue }
      if (r.op === 'update') {
        if (cur.text === text && (exp === undefined || exp === cur.exp)) { bad('không đổi gì'); continue }
        ops.push({ op: 'update', id, text, before: cur.text, ...(exp ? { exp } : {}) })
        cur.text = text
        if (exp) cur.exp = exp
      } else {
        ops.push({ op: 'delete', id, text: cur.text })
        items = items.filter((i) => i.id !== id)
      }
      touched.add(id)
    }
    return { ops, items, dropped }
  }
  let res = apply(true)
  const added = new Set(res.ops.filter((p) => p.op === 'add').map((p) => p.id))
  const total = res.items.filter((i) => isReviewBy(i.by) || added.has(i.id)).reduce((n, i) => n + i.text.length, 0)
  if (total > REVIEW_LIMITS.total) res = apply(false)
  return { ...res, dropped: [...extra, ...res.dropped] }
}
