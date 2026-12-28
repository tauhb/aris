/** Chữ để so khi tìm: bỏ dấu tiếng Việt (cả đ/Đ), chữ thường, gộp khoảng trắng. */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim()
/** Tên có chứa chữ tìm (không dấu, không phân biệt hoa thường); chữ tìm rỗng thì luôn khớp. */
export const matches = (name: string, q: string) => { const k = fold(q); return !k || fold(name).includes(k) }
/** Bỏ dấu và chữ thường, không gộp khoảng trắng (khớp `foldSearch` của server) để chỉ số theo từng ký tự còn đúng với chuỗi gốc. */
export const foldChar = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
/** Tách `text` thành đoạn, đánh dấu `hit` ở mọi chỗ khớp `q` (bỏ dấu, theo từng code point). Chỉ số khớp ánh xạ về chuỗi gốc. */
export function highlight(text: string, q: string): Array<{ text: string; hit: boolean }> {
  const chars = Array.from(text)
  const folded: string[] = [], map: number[] = []
  chars.forEach((c, i) => { for (const f of Array.from(foldChar(c))) { folded.push(f); map.push(i) } })
  const needle = Array.from(foldChar(q.trim()))
  if (!needle.length) return [{ text, hit: false }]
  const ranges: Array<[number, number]> = []
  for (let i = 0; i + needle.length <= folded.length;) {
    if (needle.every((f, j) => folded[i + j] === f)) {
      const a = map[i]!
      let b = map[i + needle.length - 1]! + 1
      // Kéo qua dấu tổ hợp, bộ chọn biến thể (VS16), keycap và ZWJ đứng ngay sau để không chẻ một ký tự hiển thị.
      while (b < chars.length && /^[\p{M}\u200D]$/u.test(chars[b]!)) b++
      const last = ranges.at(-1)
      if (last && a < last[1]) last[1] = Math.max(last[1], b); else ranges.push([a, b])
      i += needle.length
    } else i++
  }
  const out: Array<{ text: string; hit: boolean }> = []
  let at = 0
  for (const [a, b] of ranges) {
    if (a > at) out.push({ text: chars.slice(at, a).join(''), hit: false })
    out.push({ text: chars.slice(a, b).join(''), hit: true })
    at = b
  }
  if (at < chars.length) out.push({ text: chars.slice(at).join(''), hit: false })
  return out
}
