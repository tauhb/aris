// apps/runtime/test/kb-extract.test.ts
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { assertInflatedWithin } from '../src/kb/extract-office.ts'
import { EXTRACT_ERRORS, extractSource, htmlToMarkdown } from '../src/kb/extract.ts'
import { docx, pdf, pptx, xlsx } from './kb-fixtures.ts'

const noFetch = { fetchPage: async () => { throw new Error('không gọi mạng') } }
const file = (mime: string, data: Buffer, title = 't') => extractSource({ kind: 'file', mime, title, data }, noFetch)

test('PDF: mỗi trang một phần, loc.page', async () => {
  const r = await file('application/pdf', pdf(['Nghi phep nam 12 ngay cho nhan vien chinh thuc', 'Luong tra ngay 5 hang thang cho moi nguoi']))
  expect(r.sections.map((s) => s.loc.page)).toEqual([1, 2])
  expect(r.sections[0]!.text).toContain('Nghi phep nam 12 ngay')
})

test('PDF chỉ có ảnh báo lỗi OCR, không thử lại', async () => {
  await expect(file('application/pdf', pdf(['', '']))).rejects.toMatchObject({ message: EXTRACT_ERRORS.pdfImage, retry: false })
})

test('tệp hỏng báo lỗi hỏng', async () => {
  await expect(file('application/pdf', Buffer.from('không phải pdf'))).rejects.toMatchObject({ message: EXTRACT_ERRORS.broken })
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('rác'))).rejects.toMatchObject({ message: EXTRACT_ERRORS.broken })
})

test('DOCX ra Markdown giữ tiêu đề', async () => {
  const r = await file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx([{ text: 'Đổi trả', heading: 1 }, { text: 'Trong 7 ngày được đổi.' }]))
  expect(r.sections).toHaveLength(1)
  expect(r.sections[0]!.text).toMatch(/^# Đổi trả\s+Trong 7 ngày được đổi\./)
})

test('XLSX: mỗi sheet, mỗi 50 dòng một phần dạng "Cột: giá trị", kèm tiêu đề cột', async () => {
  const rows = [['Mã', 'Tên', 'Giá'], ...Array.from({ length: 60 }, (_, i) => [`M${i}`, `Máy ${i}`, String(1000 + i)])]
  const r = await file('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsx([{ name: 'Bảng giá', rows }]))
  expect(r.sections).toHaveLength(2)
  expect(r.sections.every((s) => s.kind === 'table' && s.loc.sheet === 'Bảng giá')).toBe(true)
  expect(r.sections[0]!.text.split('\n')[0]).toBe('Mã: M0; Tên: Máy 0; Giá: 1000')
  expect(r.sections[1]!.text.split('\n')).toHaveLength(10)
})

test('CSV có ngoặc kép và dấu phẩy trong ô', async () => {
  const r = await file('text/csv', Buffer.from('Tên,Ghi chú\n"Máy A","Có, bảo hành 24 tháng"\n'))
  expect(r.sections[0]!.text).toBe('Tên: Máy A; Ghi chú: Có, bảo hành 24 tháng')
})

test('PPTX: mỗi slide một phần, loc.slide theo thứ tự số', async () => {
  const r = await file('application/vnd.openxmlformats-officedocument.presentationml.presentation', pptx([['Giới thiệu', 'An Phát'], ['Sản phẩm']]))
  expect(r.sections.map((s) => [s.loc.slide, s.text])).toEqual([[1, 'Giới thiệu\nAn Phát'], [2, 'Sản phẩm']])
})

test('zip bomb bị chặn theo dung lượng sau giải nén', async () => {
  const big = zipSync({ 'xl/workbook.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 })
  await expect(file('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from(big))).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
})

test('TXT có BOM, MD và mục soạn tay', async () => {
  expect((await file('text/plain', Buffer.from('﻿xin chào'))).sections[0]!.text).toBe('xin chào')
  expect((await extractSource({ kind: 'note', mime: 'text/markdown', title: 'FAQ', body: '## Hỏi\nĐáp' }, noFetch)).sections[0]!.text).toBe('## Hỏi\nĐáp')
})

test('quá 2 triệu ký tự báo quá dài', async () => {
  await expect(file('text/plain', Buffer.from('a'.repeat(2_000_001)))).rejects.toMatchObject({ message: EXTRACT_ERRORS.tooLong })
})

test('URL: lấy trang, đổi sang Markdown, lấy tiêu đề; lỗi mạng thì thử lại', async () => {
  const r = await extractSource({ kind: 'url', mime: null, title: 'anphat.vn', url: 'https://anphat.vn/a' }, {
    fetchPage: async (url) => ({ url, html: '<html><head><title>Hướng dẫn lắp đặt</title></head><body><nav>menu</nav><main><h2>Bước 1</h2><p>Mở hộp.</p></main></body></html>' }),
  })
  expect(r.title).toBe('Hướng dẫn lắp đặt')
  expect(r.sections[0]!.text).toContain('## Bước 1')
  expect(r.sections[0]!.text).not.toContain('menu')
  await expect(extractSource({ kind: 'url', mime: null, title: 'x', url: 'https://x.vn' }, { fetchPage: async () => { throw Object.assign(new Error('ECONNRESET'), { code: 'WEB_PROVIDER_ERROR' }) } }))
    .rejects.toMatchObject({ retry: true })
})

const failWith = (err: object) => extractSource({ kind: 'url', mime: null, title: 'x', url: 'https://x.vn' }, { fetchPage: async () => { throw Object.assign(new Error('lỗi'), err) } })

test('URL: phân loại lỗi theo mã và status, không theo chữ', async () => {
  await expect(failWith({ code: 'WEB_BLOCKED_URL' })).rejects.toMatchObject({ message: 'Địa chỉ nội bộ, không được phép lấy.', retry: false })
  await expect(failWith({ code: 'WEB_PROVIDER_ERROR', status: 404 })).rejects.toMatchObject({ message: 'Không mở được trang web (404).', retry: false })
  await expect(failWith({ code: 'WEB_PROVIDER_ERROR', status: 429 })).rejects.toMatchObject({ message: 'Không mở được trang web (429).', retry: true })
  await expect(failWith({ code: 'WEB_PROVIDER_ERROR', status: 503 })).rejects.toMatchObject({ retry: true })
  await expect(failWith({ code: 'WEB_FETCH_TIMEOUT' })).rejects.toMatchObject({ message: 'Không mở được trang web.', retry: true })
  await expect(failWith({ code: 'WEB_UNSUPPORTED_CONTENT_TYPE' })).rejects.toMatchObject({ retry: false })
})

test('DOCX zip bomb bị chặn trước khi giải nén', async () => {
  const big = zipSync({ 'word/document.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 })
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from(big))).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
})

/** Ghi đè dung lượng sau giải nén khai báo ở header cục bộ và thư mục trung tâm của mọi mục (giả mạo header). */
function forgeSizes(zip: Uint8Array, size: number): Buffer {
  const b = Buffer.from(zip)
  for (let i = 0; i + 4 <= b.length; i++) {
    const sig = b.readUInt32LE(i)
    if (sig === 0x04034b50) b.writeUInt32LE(size, i + 22)
    else if (sig === 0x02014b50) b.writeUInt32LE(size, i + 24)
  }
  return b
}

test('DOCX khai báo dung lượng giả (nhỏ) vẫn bị chặn theo số byte giải nén thật, trước khi tới mammoth', async () => {
  const forged = forgeSizes(zipSync({ 'word/document.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 }), 1000)
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', forged)).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
  // Nhiều mục nhỏ cộng dồn quá trần cũng bị chặn.
  const many = forgeSizes(zipSync(Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`word/m${i}.xml`, new Uint8Array(40 * 1024 * 1024)])), { level: 9 }), 10)
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', many)).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
})

/** Ghi đè số mục ở EOCD (trên đĩa này và tổng) thành `n`; jszip của mammoth bỏ qua số này và đọc hết thư mục trung tâm. */
function forgeCount(zip: Uint8Array, n: number): Buffer {
  const b = Buffer.from(zip)
  const e = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  b.writeUInt16LE(n, e + 8); b.writeUInt16LE(n, e + 10)
  return b
}

test('DOCX giả số mục ở EOCD (giấu mục bom sau mục đếm được) bị từ chối trước khi tới mammoth', async () => {
  const zip = zipSync({ '[Content_Types].xml': strToU8('<x/>'), 'word/document.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 })
  // Kiểm trước (chạy trước mammoth trong docxSections) phải tự ném, không để jszip giải nén mục không được đếm.
  expect(() => assertInflatedWithin(forgeCount(zip, 1))).toThrow(/thư mục zip/)
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', forgeCount(zip, 1))).rejects.toMatchObject({ message: EXTRACT_ERRORS.broken })
  // Số mục khai nhiều hơn số bản ghi thật, hay offset thư mục trung tâm lệch: cũng hỏng.
  const small = zipSync({ 'a.xml': strToU8('<a/>'), 'b.xml': strToU8('<b/>') })
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', forgeCount(small, 3))).rejects.toMatchObject({ message: EXTRACT_ERRORS.broken })
  const shifted = Buffer.from(small); const e = shifted.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  shifted.writeUInt32LE(shifted.readUInt32LE(e + 16) + 1, e + 16)
  await expect(file('application/vnd.openxmlformats-officedocument.wordprocessingml.document', shifted)).rejects.toMatchObject({ message: EXTRACT_ERRORS.broken })
})

test('XLSX và PPTX khai báo dung lượng giả cũng bị chặn theo byte thật', async () => {
  const x = forgeSizes(zipSync({ 'xl/workbook.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 }), 1000)
  await expect(file('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', x)).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
  const p = forgeSizes(zipSync({ 'ppt/slides/slide1.xml': new Uint8Array(101 * 1024 * 1024) }, { level: 9 }), 1000)
  await expect(file('application/vnd.openxmlformats-officedocument.presentationml.presentation', p)).rejects.toMatchObject({ message: EXTRACT_ERRORS.zipBomb })
})

test('quá giờ trích: CSV lớn dừng được và không thử lại', async () => {
  const csv = Buffer.from('a,b\n' + '1,2\n'.repeat(400_000))
  await expect(extractSource({ kind: 'file', mime: 'text/csv', title: 't', data: csv }, { ...noFetch, limits: { extractMs: 1 } }))
    .rejects.toMatchObject({ message: EXTRACT_ERRORS.timeout, retry: false })
})

test('htmlToMarkdown: tiêu đề chỉ lấy ở head và giải mã ký tự HTML', () => {
  expect(htmlToMarkdown('<html><head><title>A &amp; B &#7871;</title></head><body><svg><title>icon</title></svg><p>x</p></body></html>').title).toBe('A & B ế')
})

test('htmlToMarkdown bỏ script, style, nav, footer', () => {
  const r = htmlToMarkdown('<title>T</title><script>x()</script><style>a{}</style><footer>chân</footer><p>Nội dung</p>')
  expect(r).toEqual({ markdown: 'Nội dung', title: 'T' })
})
