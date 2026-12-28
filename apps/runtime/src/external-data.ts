// Dữ liệu ngoài đưa vào prompt không được tự đóng hay mở thẻ <external_data> để giả làm chỉ dẫn.
const WS = /\s/
const TAG = 'external_data'

/** `at` đang ở ngay sau chỗ mở thẻ: có khoảng trắng, tuỳ chọn `/` rồi khoảng trắng, rồi `external_data` (không phân biệt hoa thường). */
function tagFollows(s: string, at: number): boolean {
  let j = at
  while (j < s.length && WS.test(s[j]!)) j++
  if (s[j] === '/') { j++; while (j < s.length && WS.test(s[j]!)) j++ }
  return s.slice(j, j + TAG.length).toLowerCase() === TAG
}

/** Thay mọi `open` đứng trước (khoảng trắng, `/`) `external_data` bằng `repl`; quét một lượt, mỗi ký tự đọc bounded theo khoảng trắng liền sau. */
export function swapTagOpen(s: string, open: string, repl: string): string {
  let out = ''
  let from = 0
  for (let i = s.indexOf(open); i >= 0; i = s.indexOf(open, from)) {
    if (tagFollows(s, i + open.length)) { out += s.slice(from, i) + repl; from = i + open.length } else { out += s.slice(from, i + open.length); from = i + open.length }
  }
  return out + s.slice(from)
}

export const defangExternal = (v: string): string => swapTagOpen(v, '<', '&lt;')
