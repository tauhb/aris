import { readFileSync } from 'node:fs'
import { simpleParser } from 'mailparser'
import { describe, expect, it } from 'vitest'
import { cutUtf8, fullText, newPart } from '../src/email/reply-text.ts'

const eml = (n: string) => simpleParser(readFileSync(new URL(`./fixtures/mail/${n}.eml`, import.meta.url)))

describe('newPart', () => {
  for (const [name, expected] of [
    ['gmail-vi', 'Giao trước ngày 15 được không em?'],
    ['outlook-win', 'Please send the invoice too.'],
    ['outlook-web-vi', 'Em gửi lại hợp đồng nhé.'],
    ['apple-mail', 'Cảm ơn shop.'],
    ['yahoo', 'Ok, see you Monday.'],
    ['zoho', 'Bên mình đồng ý giá này.'],
    ['thunderbird', 'Đã nhận hàng.'],
  ] as const) {
    it(`${name} (HTML)`, async () => {
      const m = await eml(name)
      expect(newPart({ html: m.html || null, text: m.text ?? null }).trim()).toBe(expected)
    })
    it(`${name} (chỉ chữ thuần)`, async () => {
      const m = await eml(name)
      expect(newPart({ html: null, text: m.text ?? null }).trim()).toBe(expected)
    })
  }
  it('chữ thuần: dòng >, Vào … đã viết:, chữ ký -- ', () => {
    const t = 'Cho chị hỏi giá.\n\n-- \nNguyễn Hạnh\n\nVào 06/12/2026 09:53, Shop đã viết:\n> giá cũ'
    expect(newPart({ text: t })).toBe('Cho chị hỏi giá.')
  })
  it('khối Từ:/Đã gửi:/Đến:/Chủ đề:', () => {
    const t = 'Ok em.\n\nTừ: Shop <hotro@anphat.vn>\nĐã gửi: Thứ Sáu\nĐến: chị\nChủ đề: Re: giá\n\nnội dung cũ'
    expect(newPart({ text: t })).toBe('Ok em.')
  })
  it('Từ:/Ngày: không có địa chỉ thì không phải khối thư gốc', () => {
    const t = 'Báo giá vận chuyển giúp em:\nTừ: Hà Nội\nĐến: Đà Nẵng\nNgày: 20/12\nHàng 2 tấn'
    expect(newPart({ text: t })).toBe(t)
  })
  it('dòng -- trần không phải dấu chữ ký', () => {
    expect(newPart({ text: 'Ý một\n--\nÝ hai' })).toBe('Ý một\n--\nÝ hai')
  })
  it('On … wrote: và Original Message', () => {
    expect(newPart({ text: 'Yes.\n\nOn Fri, Dec 5, 2026 at 4:20 PM Shop <a@b.c> wrote:\n> x' })).toBe('Yes.')
    expect(newPart({ text: 'Yes.\n\n----- Original Message -----\nFrom: a\nSent: b' })).toBe('Yes.')
  })
  it('chỉ có trích dẫn → 2.000 ký tự đầu của toàn thân', () => {
    expect(newPart({ text: '> chỉ trích dẫn' })).toBe('> chỉ trích dẫn')
    const long = '> ' + 'x'.repeat(5000)
    expect(newPart({ text: long })).toHaveLength(2000)
  })
  it('rỗng cả hai', () => { expect(newPart({})).toBe('') })
  it('cắt đúng UTF-8', () => {
    const s = cutUtf8('ạ'.repeat(20000), 32 * 1024)
    expect(Buffer.byteLength(s)).toBeLessThanOrEqual(32 * 1024)
    expect(s).not.toContain('\uFFFD')
  })
  it('fullText lấy toàn văn từ HTML, cắt trần', async () => {
    const m = await eml('gmail-vi')
    const t = fullText({ html: m.html || null, text: null })
    expect(t).toContain('Giao trước ngày 15')
    expect(t).toContain('báo giá AP-500')
    expect(Buffer.byteLength(fullText({ text: 'ạ'.repeat(200000) }))).toBeLessThanOrEqual(256 * 1024)
  })
})
