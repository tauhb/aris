import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseMail } from '../src/email/parse.ts'

const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64').replace(/.{76}/g, '$&\r\n')
const part = (type: string, name: string, n: number, extra = '') =>
  `--B\r\nContent-Type: ${type}; name="${name}"\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: ${extra ? 'inline' : 'attachment'}; filename="${name}"\r\n${extra}\r\n${b64(n)}\r\n`
const mail = (head: string[], parts: string[], text = 'Xin chào, tôi cần hỗ trợ.') =>
  Buffer.from([
    ...head, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="B"', '',
    `--B\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n`, ...parts, '--B--', '',
  ].join('\r\n'))
const HEAD = ['From: Khách Hàng <Khach@Example.COM>', 'To: Hotro@anphat.vn', 'Subject: Hỏi giá', 'Date: Mon, 06 Dec 2026 10:00:00 +0000', 'Message-ID: <abc@x>']

describe('parseMail', () => {
  it('đọc người gửi, Reply-To, CC, header chữ thường, tham chiếu', async () => {
    const p = await parseMail(mail([...HEAD, 'Reply-To: Khac@Example.com', 'Cc: A@x.vn, B@x.vn', 'In-Reply-To: <p@x>', 'References: <r1@x> <p@x>', 'List-Id: <l.x>', 'X-Tuy: a', 'X-Tuy: b'], []))
    expect(p.rfcId).toBe('<abc@x>')
    expect(p.from).toEqual({ address: 'khach@example.com', name: 'Khách Hàng' })
    expect(p.replyTo).toBe('khac@example.com')
    expect(p.to).toEqual(['hotro@anphat.vn']); expect(p.cc).toEqual(['a@x.vn', 'b@x.vn'])
    expect(p.inReplyTo).toBe('<p@x>'); expect(p.refs).toEqual(['<r1@x>', '<p@x>'])
    expect(p.headers['list-id']).toBe('<l.x>'); expect(p.headers['x-tuy']).toEqual(['a', 'b'])
    expect(p.subject).toBe('Hỏi giá'); expect(p.date?.toISOString()).toBe('2026-12-06T10:00:00.000Z')
    expect(p.newPart).toBe('Xin chào, tôi cần hỗ trợ.')
  })
  it('bỏ ảnh cid 2 KB, giữ PDF, tệp 26 MB vào skippedFiles, audio có kind audio', async () => {
    const p = await parseMail(mail(HEAD, [
      part('image/png', 'logo.png', 2048, 'Content-ID: <logo@x>\r\n'),
      part('application/pdf', 'bao-gia.pdf', 5000),
      part('application/zip', 'lon.zip', 26 * 1024 * 1024),
      part('audio/ogg', 'tin.ogg', 3000),
    ]))
    expect(p.files.map((f) => [f.name, f.kind, f.mime])).toEqual([['bao-gia.pdf', 'file', 'application/pdf'], ['tin.ogg', 'audio', 'audio/ogg']])
    expect(p.files[0]!.data.length).toBe(5000)
    expect(p.skippedFiles).toEqual(['lon.zip'])
  })
  it('thư 11 tệp chỉ giữ 10', async () => {
    const p = await parseMail(mail(HEAD, Array.from({ length: 11 }, (_, i) => part('application/pdf', `f${i}.pdf`, 100))))
    expect(p.files).toHaveLength(10)
    expect(p.skippedFiles).toEqual(['f10.pdf'])
  })
  it('không Message-ID: rfcId băm từ từ|ngày|chủ đề', async () => {
    const p = await parseMail(mail(HEAD.filter((h) => !h.startsWith('Message-ID')), []))
    const h = createHash('sha256').update('khach@example.com|2026-12-06T10:00:00.000Z|Hỏi giá').digest('hex').slice(0, 32)
    expect(p.rfcId).toBe(`<h-${h}@aris.local>`)
  })
  it('thư HTML: phần mới bỏ trích dẫn', async () => {
    const raw = Buffer.from([...HEAD, 'Content-Type: text/html; charset=utf-8', '', '<p>Cảm ơn</p><blockquote>cũ</blockquote>'].join('\r\n'))
    const p = await parseMail(raw)
    expect(p.newPart).toBe('Cảm ơn'); expect(p.fullText).toContain('cũ')
  })
})
