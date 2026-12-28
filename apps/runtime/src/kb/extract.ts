// apps/runtime/src/kb/extract.ts
// NC6: trích chữ của nguồn thành các phần có vị trí (trang, sheet, slide). Lỗi là ExtractError với câu tiếng Việt cho người dùng.
import { KB_LIMITS, stripFootnotes, type KbLoc } from '@aris/contracts'
import type { KbSourceKind } from '@aris/db'
import TurndownService from 'turndown'
import { assertInflatedWithin, parseCsv, pptxSections, tableSections, type Tick, xlsxSections, ZipBombError } from './extract-office.ts'

export type Section = { text: string; loc: KbLoc; kind: 'prose' | 'table' }
export class ExtractError extends Error { constructor(message: string, public retry = false) { super(message); this.name = 'ExtractError' } }
export const EXTRACT_ERRORS = {
  pdfImage: 'PDF chỉ có ảnh, chưa đọc được (cần OCR).',
  password: 'Tệp có mật khẩu.',
  broken: 'Tệp hỏng hoặc không đúng định dạng.',
  tooLong: 'Tài liệu quá dài (trên 2 triệu ký tự). Chia nhỏ rồi tải lại.',
  unsupported: 'Chưa đọc được loại tệp này.',
  timeout: 'Xử lý quá lâu.',
  zipBomb: 'Tệp nén quá lớn sau khi giải nén.',
} as const

const DOCX = /wordprocessingml|msword/
const XLSX = /spreadsheetml|ms-excel/
const PPTX = /presentationml|ms-powerpoint/

function turndown(): TurndownService {
  const t = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  t.remove(['script', 'style', 'nav', 'footer', 'header', 'aside', 'noscript', 'iframe', 'form'] as never)
  return t
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decodeEntities = (s: string) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, h, n) => {
  try { return d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : (ENT[n.toLowerCase()] ?? m) } catch { return m }
})

export function htmlToMarkdown(html: string): { markdown: string; title: string | null } {
  const head = /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1]
  const rawTitle = (head !== undefined ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head) : /^\s*<title[^>]*>([\s\S]*?)<\/title>/i.exec(html))?.[1]
  const title = rawTitle !== undefined ? decodeEntities(rawTitle.trim()) || null : null
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1] ?? html.replace(/<head\b[\s\S]*?<\/head>/i, '').replace(/^\s*<title[\s\S]*?<\/title>/i, '')
  return { markdown: turndown().turndown(main).replace(/\n{3,}/g, '\n\n').trim(), title }
}

async function pdfSections(data: Buffer, tick: Tick): Promise<Section[]> {
  const { extractText, getDocumentProxy } = await import('unpdf')
  let pages: string[]
  try {
    const doc = await getDocumentProxy(new Uint8Array(data))
    pages = (await extractText(doc, { mergePages: false })).text as string[]
  } catch (e) {
    if ((e as Error).name === 'PasswordException') throw new ExtractError(EXTRACT_ERRORS.password)
    throw new ExtractError(EXTRACT_ERRORS.broken)
  }
  await tick()
  let total = 0
  for (let i = 0; i < pages.length; i++) {
    if (i % 100 === 0) await tick()
    total += pages[i]!.trim().length
  }
  if (!pages.length || total / pages.length < KB_LIMITS.pdfMinCharsPerPage) throw new ExtractError(EXTRACT_ERRORS.pdfImage)
  return pages.map((p, i) => ({ text: p.trim(), loc: { page: i + 1 }, kind: 'prose' as const })).filter((s) => s.text)
}

async function docxSections(data: Buffer): Promise<Section[]> {
  assertInflatedWithin(data) // mammoth/jszip giải nén không trần và không tin được header: đếm byte giải nén thật trước
  const mammoth = await import('mammoth')
  let html: string
  try { html = (await mammoth.convertToHtml({ buffer: data })).value } catch { throw new ExtractError(EXTRACT_ERRORS.broken) }
  const md = turndown().turndown(html).trim()
  return md ? [{ text: md, loc: {}, kind: 'prose' }] : []
}

const utf8 = (b: Buffer) => b.toString('utf8').replace(/^﻿/, '')

async function fileSections(mime: string, title: string, data: Buffer, tick: Tick): Promise<Section[]> {
  const name = title.toLowerCase()
  try {
    if (mime === 'application/pdf' || name.endsWith('.pdf')) return await pdfSections(data, tick)
    if (DOCX.test(mime) || name.endsWith('.docx')) return await docxSections(data)
    if (XLSX.test(mime) || name.endsWith('.xlsx')) return await xlsxSections(data, tick)
    if (PPTX.test(mime) || name.endsWith('.pptx')) return await pptxSections(data, tick)
    if (mime === 'text/csv' || name.endsWith('.csv')) return await tableSections(await parseCsv(utf8(data), tick), undefined, tick)
    if (mime.startsWith('text/') || /\.(md|txt)$/.test(name)) return [{ text: utf8(data), loc: {}, kind: 'prose' }]
  } catch (e) {
    if (e instanceof ExtractError) throw e
    if (e instanceof ZipBombError) throw new ExtractError(EXTRACT_ERRORS.zipBomb)
    throw new ExtractError(EXTRACT_ERRORS.broken)
  }
  throw new ExtractError(EXTRACT_ERRORS.unsupported)
}

const NO_RETRY_CODES = new Set(['WEB_BLOCKED_URL', 'WEB_INVALID_URL', 'WEB_REDIRECT_BLOCKED', 'WEB_UNSUPPORTED_CONTENT_TYPE', 'WEB_FETCH_TOO_LARGE'])
/** Phân loại theo mã của WebFetchError và `status` HTTP (không đoán theo chữ trong message). Chỉ thử lại khi lỗi tạm thời. */
function classifyFetchError(e: unknown): ExtractError {
  const code = (e as { code?: unknown })?.code
  const status = (e as { status?: unknown })?.status
  if (code === 'WEB_BLOCKED_URL') return new ExtractError('Địa chỉ nội bộ, không được phép lấy.')
  if (typeof status === 'number' && status >= 400) return new ExtractError(`Không mở được trang web (${status}).`, status >= 500 || status === 408 || status === 429)
  return new ExtractError('Không mở được trang web.', !(typeof code === 'string' && NO_RETRY_CODES.has(code)))
}

export async function extractSource(
  input: { kind: KbSourceKind; mime: string | null; title: string; data?: Buffer; body?: string; url?: string | null },
  deps: { fetchPage(url: string, signal: AbortSignal): Promise<{ html: string; url: string } | { text: string; url: string }>; signal?: AbortSignal; limits?: { extractMs?: number } },
): Promise<{ sections: Section[]; title?: string; hashInput: Buffer }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), deps.limits?.extractMs ?? KB_LIMITS.extractMs)
  deps.signal?.addEventListener('abort', () => ac.abort(), { once: true })
  const tick: Tick = async () => {
    await new Promise<void>((r) => setImmediate(r))
    if (ac.signal.aborted) throw new ExtractError(EXTRACT_ERRORS.timeout)
  }
  try {
    const work = (async () => {
      // NC6b: trang wiki là Markdown như mục soạn tay, nhưng bỏ dấu chú thích [^k] khỏi chữ chia đoạn, chỉ mục và hiển thị đoạn.
      if (input.kind === 'page') return { sections: [{ text: stripFootnotes(input.body ?? ''), loc: {}, kind: 'prose' as const }], hashInput: Buffer.from(input.body ?? '') }
      if (input.kind === 'note') return { sections: [{ text: input.body ?? '', loc: {}, kind: 'prose' as const }], hashInput: Buffer.from(input.body ?? '') }
      if (input.kind === 'file') return { sections: await fileSections(input.mime ?? '', input.title, input.data ?? Buffer.alloc(0), tick), hashInput: input.data ?? Buffer.alloc(0) }
      let page: Awaited<ReturnType<typeof deps.fetchPage>>
      try { page = await deps.fetchPage(input.url!, ac.signal) } catch (e) { throw classifyFetchError(e) }
      if ('html' in page) { const r = htmlToMarkdown(page.html); return { sections: [{ text: r.markdown, loc: {}, kind: 'prose' as const }], title: r.title ?? undefined, hashInput: Buffer.from(r.markdown) } }
      return { sections: [{ text: page.text, loc: {}, kind: 'prose' as const }], hashInput: Buffer.from(page.text) }
    })()
    const r = await Promise.race([work, new Promise<never>((_, rej) => ac.signal.addEventListener('abort', () => rej(new ExtractError(EXTRACT_ERRORS.timeout)), { once: true }))])
    const chars = r.sections.reduce((n, s) => n + s.text.length, 0)
    if (chars > KB_LIMITS.sourceChars) throw new ExtractError(EXTRACT_ERRORS.tooLong)
    return { ...r, sections: r.sections.filter((s) => s.text.trim()) }
  } finally { clearTimeout(timer) }
}
