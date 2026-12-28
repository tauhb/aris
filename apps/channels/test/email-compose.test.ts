import { describe, expect, it } from 'vitest'
import { buildReply, replyRefs, replySubject, textToHtml } from '../src/email/compose.ts'

describe('compose', () => {
  it('Re: không lặp', () => {
    expect(replySubject('Báo giá')).toBe('Re: Báo giá')
    expect(replySubject('RE: Re: TL: Báo giá')).toBe('Re: Báo giá')
    expect(replySubject('Trả lời: Fwd: Báo giá')).toBe('Re: Báo giá')
    expect(replySubject(null)).toBe('Re: (không tiêu đề)')
  })
  it('References giữ 20 mã cuối', () => {
    const refs = Array.from({ length: 25 }, (_, i) => `<r${i}@x>`)
    const r = replyRefs({ rfcId: '<last@x>', refs })
    expect(r.inReplyTo).toBe('<last@x>')
    expect(r.references).toHaveLength(20)
    expect(r.references.at(-1)).toBe('<last@x>')
  })
  it('HTML thoát ký tự, link, danh sách, đậm', () => {
    const h = textToHtml('Giá <b>rẻ</b>\n\n- **AP-500**\n- https://anphat.vn/x?a=1&b=2')
    expect(h).toContain('&lt;b&gt;')
    expect(h).toContain('<strong>AP-500</strong>')
    expect(h).toContain('<a href="https://anphat.vn/x?a=1&amp;b=2">')
    expect(h).toContain('<ul>')
    expect(h).not.toMatch(/<img|<style|<script/)
  })
  it('link in đậm và link kèm dấu câu', () => {
    expect(textToHtml('Xem **https://anphat.vn** nhé')).toBe('<p>Xem <strong><a href="https://anphat.vn">https://anphat.vn</a></strong> nhé</p>')
    expect(textToHtml('(xem https://anphat.vn/x).')).toBe('<p>(xem <a href="https://anphat.vn/x">https://anphat.vn/x</a>).</p>')
    expect(textToHtml('Vào https://anphat.vn.')).toContain('<a href="https://anphat.vn">https://anphat.vn</a>.')
  })
  it('danh sách số và xuống dòng', () => {
    const h = textToHtml('Dòng 1\nDòng 2\n\n1. Một\n2. Hai')
    expect(h).toContain('Dòng 1<br>Dòng 2')
    expect(h).toContain('<ol>')
  })
  const base = {
    from: { name: 'Hỗ trợ An Phát', address: 'hotro@anphat.vn' }, to: 'hanh@x.vn', subject: 'Báo giá', body: 'Dạ em gửi chị', signature: 'Hỗ trợ An Phát', tz: 'Asia/Ho_Chi_Minh', messageId: '<ch-1@aris.channel>',
    prev: { rfcId: '<k1@x>', refs: [], at: new Date('2026-12-06T02:53:00Z'), fromName: 'Chị Hạnh', fromAddr: 'hanh@x.vn', newPart: 'Cho chị báo giá' },
  }
  it('thư bot có Auto-Submitted, thư người trực thì không', () => {
    const bot = buildReply({ ...base, byBot: true })
    expect(bot.headers).toMatchObject({ 'Auto-Submitted': 'auto-replied', 'X-Aris-Channel': '1' })
    expect(bot.subject).toBe('Re: Báo giá')
    expect(bot.inReplyTo).toBe('<k1@x>')
    expect(bot.messageId).toBe('<ch-1@aris.channel>')
    expect(bot.to).toBe('hanh@x.vn')
    expect(String(bot.text)).toContain('Vào 06/12/2026 09:53, Chị Hạnh <hanh@x.vn> đã viết:\n> Cho chị báo giá')
    expect(String(bot.text)).toContain('-- \nHỗ trợ An Phát')
    expect(String(bot.html)).toContain('<blockquote')
    const staff = buildReply({ ...base, byBot: false })
    expect(staff.headers).not.toHaveProperty('Auto-Submitted')
  })
  it('trích dẫn nhiều dòng và tệp đính kèm', () => {
    const r = buildReply({ ...base, byBot: false, prev: { ...base.prev, newPart: 'a\nb' }, attachments: [{ filename: 'f.pdf', content: Buffer.from('x'), contentType: 'application/pdf' }] })
    expect(String(r.text)).toContain('> a\n> b')
    expect(r.attachments).toHaveLength(1)
  })
})
