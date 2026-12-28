const FENCE = '`'.repeat(3)
const CODE_BLOCK = new RegExp(`${FENCE}[\\s\\S]*?${FENCE}`, 'g')

/** Markdown của tin bot → văn bản để đọc to: bỏ ký hiệu, khối code thành "đoạn mã", link đọc chữ hiển thị. */
export function speakableText(md: string): string {
  let s = md.slice(0, 20_000).replace(/\r/g, '')
  s = s.replace(CODE_BLOCK, '\nđoạn mã.\n')
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  s = s.replace(/\bhttps?:\/\/[^\s)]+/g, 'đường dẫn')
  s = s.replace(/`([^`]*)`/g, '$1')
  s = s.replace(/^[ \t]*\|?([ \t]*:?-{2,}:?[ \t]*\|)+[ \t]*(:?-{2,}:?)?[ \t]*$/gm, '')
  s = s.replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) => `${row.split('|').map((c) => c.trim()).filter(Boolean).join(', ')}.`)
  s = s.replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
  s = s.replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
  s = s.replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
  return s.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => (/[.!?…:;,]$/.test(l) ? l : `${l}.`)).join(' ')
    .replace(/\s+/g, ' ').trim()
}

/** Chia văn bản thành đoạn ≤ max ký tự, cắt ở dấu câu; câu dài hơn max cắt theo từ. */
export function chunkText(s: string, max = 200): string[] {
  const out: string[] = []
  let cur = ''
  for (const raw of s.split(/(?<=[.!?…])\s+/)) {
    const sen = raw.trim()
    if (!sen) continue
    if (sen.length > max) {
      if (cur) { out.push(cur); cur = '' }
      out.push(...byWords(sen, max))
      continue
    }
    if (cur && cur.length + 1 + sen.length > max) { out.push(cur); cur = sen } else cur = cur ? `${cur} ${sen}` : sen
  }
  if (cur) out.push(cur)
  return out
}

function byWords(s: string, max: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const w of s.split(/\s+/)) {
    if (cur && cur.length + 1 + w.length > max) { out.push(cur); cur = w } else cur = cur ? `${cur} ${w}` : w
  }
  if (cur) out.push(cur)
  return out
}
