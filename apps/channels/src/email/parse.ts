// NC4 Kênh Email: đọc thư thô (RFC 5322) bằng mailparser thành dạng aris dùng. Thuần, không I/O ngoài việc phân tích.
import { createHash } from 'node:crypto'
import { simpleParser, type AddressObject, type ParsedMail as MP } from 'mailparser'
import { EMAIL } from '@aris/contracts/channels'
import type { MailHeaders } from '@aris/contracts/mail-auto'
import { fullText, newPart } from './reply-text.ts'

export interface ParsedMail {
  rfcId: string; inReplyTo: string | null; refs: string[]; subject: string | null
  from: { address: string; name: string }; replyTo: string | null; to: string[]; cc: string[]
  date: Date | null; headers: MailHeaders
  newPart: string; fullText: string
  files: Array<{ name: string; mime: string; data: Buffer; kind: 'image' | 'file' | 'audio' }>
  skippedFiles: string[] // tên tệp vượt trần cỡ hay quá số tệp mỗi thư; nơi hiển thị ghi kèm SKIPPED_FILE_NOTE
}
/** Ghi chú đặt cạnh tên tệp vượt `EMAIL.fileInMax` khi hiển thị cho người trực. */
export const SKIPPED_FILE_NOTE = '(tệp quá lớn, chưa tải)'

const addrs = (a: AddressObject | AddressObject[] | undefined): string[] =>
  [a].flat().flatMap((x) => x?.value ?? []).map((v) => (v.address ?? '').trim().toLowerCase()).filter(Boolean)

/** Header chữ thường; giá trị đã nối dòng gập. Header lặp thành mảng. */
function headersOf(m: MP): MailHeaders {
  const out: MailHeaders = {}
  for (const { key, line } of m.headerLines) {
    const k = key.toLowerCase()
    const v = line.slice(line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim()
    const prev = out[k]
    out[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
  }
  return out
}

const kindOf = (mime: string): 'image' | 'file' | 'audio' => (mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : 'file')

/** Postgres từ chối ký tự NUL trong chữ: bỏ khỏi mọi chuỗi lưu lại. */
const nul = (s: string): string => s.replace(/\u0000/g, '')

export async function parseMail(raw: Buffer): Promise<ParsedMail> {
  const m = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true })
  const fromV = [m.from].flat().flatMap((x) => x?.value ?? [])[0]
  const from = { address: nul((fromV?.address ?? '').trim().toLowerCase()), name: nul((fromV?.name ?? '').trim()) }
  const subject = m.subject?.trim() ? nul(m.subject) : null
  const date = m.date && !Number.isNaN(m.date.getTime()) ? m.date : null
  const rfcId = nul(m.messageId?.trim() ?? '')
    || `<h-${createHash('sha256').update(`${from.address}|${date?.toISOString() ?? ''}|${subject ?? ''}`).digest('hex').slice(0, 32)}@aris.local>`
  const refs = ([] as string[]).concat(m.references ?? []).filter(Boolean).slice(-EMAIL.refsMax)

  const files: ParsedMail['files'] = []
  const skippedFiles: string[] = []
  for (const [i, a] of m.attachments.entries()) {
    const size = a.size ?? a.content.length
    // Ảnh nhúng nhỏ (logo, chữ ký, điểm ảnh theo dõi) không phải tệp khách gửi.
    if ((a.related || a.contentDisposition === 'inline') && a.cid && size < EMAIL.cidMinBytes) continue
    const name = nul(a.filename?.trim() ?? '') || `tep-${i + 1}`
    if (size > EMAIL.fileInMax) { skippedFiles.push(name); continue }
    if (files.length >= EMAIL.filesPerMail) { skippedFiles.push(name); continue } // quá 10 tệp: báo cho người trực, không bỏ lặng lẽ
    const mime = (a.contentType || 'application/octet-stream').toLowerCase()
    files.push({ name, mime, data: a.content, kind: kindOf(mime) })
  }

  const body = { html: typeof m.html === 'string' ? m.html : null, text: m.text ?? null }
  return {
    rfcId, inReplyTo: m.inReplyTo?.trim() || null, refs, subject, from,
    replyTo: addrs(m.replyTo)[0] ?? null, to: addrs(m.to), cc: addrs(m.cc), date,
    headers: headersOf(m), newPart: nul(newPart(body)), fullText: nul(fullText(body)), files, skippedFiles,
  }
}
