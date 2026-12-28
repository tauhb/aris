const key = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi')
const WORD = /[\p{L}\p{N}_]/u
/** Phần không được tính: khối code, code trong dòng, link, email, dòng trích dẫn. Thay bằng khoảng trắng để giữ vị trí. */
const MASK = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}+|^>.*$/gmu

function scan(text: string, names: string[]) {
  const source = text.normalize('NFC')
  const clean = source.replace(MASK, (m) => ' '.repeat(m.length))
  const lower = clean.toLocaleLowerCase('vi')
  const sorted = [...names].sort((a, b) => key(b).length - key(a).length)
  const found: string[] = [], spans: Array<[number, number]> = []
  let everyone = false
  for (let at = lower.indexOf('@'); at !== -1; at = lower.indexOf('@', at + 1)) {
    if (at > 0 && WORD.test(lower[at - 1]!)) continue
    const rest = lower.slice(at + 1)
    const ends = (n: number) => n === rest.length || !WORD.test(rest[n]!)
    if (rest.startsWith('everyone') && ends(8)) { everyone = true; spans.push([at, at + 9]); continue }
    const hit = sorted.find((n) => rest.startsWith(key(n)) && ends(key(n).length))
    if (!hit) continue
    spans.push([at, at + 1 + key(hit).length])
    if (!found.includes(hit)) found.push(hit)
  }
  return { source, spans, everyone, names: found }
}

/** Luật `@` của người, server và web dùng chung. Câu của bot không đi qua đây: `@` của bot chỉ là chữ. */
export function parseMentions(text: string, names: string[]): { everyone: boolean; names: string[] } {
  const { everyone, names: found } = scan(text, names)
  return { everyone, names: found }
}

/** Tin sau khi bỏ các phần @tên và @everyone mà parseMentions tính. */
export function stripMentions(text: string, names: string[]): string {
  const { source, spans } = scan(text, names)
  return spans.reduceRight((t, [from, to]) => `${t.slice(0, from)} ${t.slice(to)}`, source)
}
