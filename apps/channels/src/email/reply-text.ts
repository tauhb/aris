// NC4 Kênh Email: tách phần mới của thư (bỏ trích dẫn, chữ ký, khối thư gốc) và dựng toàn văn dạng chữ. Thuần, không I/O.
import { convert } from 'html-to-text'
import { EMAIL } from '@aris/contracts/channels'

type Body = { html?: string | null; text?: string | null }
const blank = (s: string | null | undefined): s is string => typeof s === 'string' && s.trim() !== ''
/** Số ký tự tối đa khi thư chỉ có trích dẫn: lấy đầu toàn thân để người trực vẫn thấy có gì. */
const ONLY_QUOTE_CHARS = 2000

/** Cắt chuỗi theo số byte UTF-8, lùi về ranh giới ký tự (không để lại nửa ký tự). */
export function cutUtf8(s: string, maxBytes: number): string {
  const buf = Buffer.from(s, 'utf8')
  if (buf.length <= maxBytes) return s
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
}

const toPlain = (html: string) => convert(html, { wordwrap: false, selectors: [{ selector: 'a', options: { ignoreHref: true } }, { selector: 'img', format: 'skip' }] })

/** Toàn văn dạng chữ (chữ thuần nếu có, không thì đổi từ HTML), cắt `EMAIL.fullMax` byte. */
export function fullText(p: Body): string {
  const t = blank(p.text) ? p.text : blank(p.html) ? toPlain(p.html) : ''
  return cutUtf8(t.replace(/\r\n?/g, '\n'), EMAIL.fullMax)
}

// Thẻ mở khối trích dẫn của Gmail, Yahoo, Outlook web, Apple Mail, Thunderbird (type="cite"), hoặc mọi <blockquote (Zoho...).
const QUOTE_OPEN = /<(?:div|blockquote)[^>]*(?:class="[^"]*(?:gmail_quote|yahoo_quoted)[^"]*"|id="(?:appendonsend|divRplyFwdMsg)"|type="cite")[^>]*>|<blockquote/i

const ATTRIBUTION = [
  /^\s*On .+ wrote:\s*$/i,
  /^\s*Vào .+ đã viết:\s*$/i,
  /^\s*Lúc .+ đã viết:\s*$/i,
  /^\s*-{2,}\s*(?:Original Message|Thư gốc)\s*-{2,}/i,
  /^\s*-{2,}\s*Trên .+ đã viết\s*-{2,}\s*$/i, // Zoho
  /^_{20,}\s*$/, // Outlook web chữ thuần: gạch ngang trước khối Từ:
]
const HEADER_FROM = /^\s*(?:From|Từ):/i
const HEADER_SENT = /^\s*(?:Sent|Đã gửi|Date|Ngày):/i

function cutIndex(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!
    if (l === '-- ') return i
    if (ATTRIBUTION.some((r) => r.test(l))) return i
    // Dòng "đã viết:" bị bẻ làm hai (Gmail chữ thuần).
    if (/^\s*(?:On|Vào|Lúc)\b/i.test(l) && i + 1 < lines.length && ATTRIBUTION.some((r) => r.test(`${l} ${lines[i + 1]!.trim()}`))) return i
    if (HEADER_FROM.test(l) && /[@<]/.test(l) && lines.slice(i + 1, i + 5).some((x) => HEADER_SENT.test(x))) return i
  }
  return lines.length
}

function stripText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return lines.slice(0, cutIndex(lines)).filter((l) => !l.startsWith('>')).join('\n').trim()
}

/** Phần người gửi mới viết: bỏ khối trích dẫn của từng ứng dụng thư, "Vào … đã viết:", khối Từ:/Đã gửi:, dòng ">" và chữ ký. Cắt `EMAIL.textMax` byte. */
export function newPart(p: Body): string {
  let plain = ''
  if (blank(p.html)) {
    const m = QUOTE_OPEN.exec(p.html)
    plain = toPlain(m ? p.html.slice(0, m.index) : p.html)
  } else if (blank(p.text)) plain = p.text
  let out = stripText(plain)
  if (!out) out = [...fullText(p)].slice(0, ONLY_QUOTE_CHARS).join('').trim()
  return cutUtf8(out, EMAIL.textMax)
}
