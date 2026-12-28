import { describe, expect, it } from 'vitest'
import { ChannelKindZ } from '../src/channels.ts'
import { ContactInfoZ, WidgetConfigZ, defaultWidgetConfig, frameAncestors, originAllowed, originPatternOk, normalizeOrigin, WidgetEventZ } from '../src/widget.ts'

describe('widget', () => {
  it('kind mới', () => { expect(ChannelKindZ.options).toContain('web_widget') })
  it('cấu hình mặc định hợp lệ', () => {
    const c = defaultWidgetConfig('Lan · Tư vấn')
    expect(WidgetConfigZ.parse(c)).toEqual(c)
    expect(c).toMatchObject({ position: 'right', contactForm: 'off', allowFiles: false, quickReplies: [] })
  })
  it('chặn câu gợi ý quá 4 hoặc quá 80 ký tự, màu sai', () => {
    const base = defaultWidgetConfig('x')
    expect(WidgetConfigZ.safeParse({ ...base, quickReplies: ['a', 'b', 'c', 'd', 'e'] }).success).toBe(false)
    expect(WidgetConfigZ.safeParse({ ...base, quickReplies: ['a'.repeat(81)] }).success).toBe(false)
    expect(WidgetConfigZ.safeParse({ ...base, accent: 'red' }).success).toBe(false)
  })
  it('mẫu origin', () => {
    expect(originPatternOk('https://an-phat.vn')).toBe(true)
    expect(originPatternOk('https://*.an-phat.vn')).toBe(true)
    expect(originPatternOk('http://localhost:3000')).toBe(true)
    expect(originPatternOk('http://an-phat.vn')).toBe(false)
    expect(originPatternOk('https://*.*.vn')).toBe(false)
    expect(originPatternOk('https://an-phat.vn/path')).toBe(false)
    expect(originPatternOk('*')).toBe(false)
  })
  it('so origin', () => {
    const p = ['https://an-phat.vn', 'https://*.an-phat.vn']
    expect(originAllowed('https://an-phat.vn', p)).toBe(true)
    expect(originAllowed('https://shop.an-phat.vn', p)).toBe(true)
    expect(originAllowed('https://a.b.an-phat.vn', p)).toBe(false)
    expect(originAllowed('https://an-phat.vn.evil.com', p)).toBe(false)
    expect(originAllowed('https://evil-an-phat.vn', p)).toBe(false)
    expect(originAllowed('https://an-phat.vn', [])).toBe(false)
  })
  it('normalizeOrigin lấy origin từ URL đầy đủ', () => {
    expect(normalizeOrigin('https://an-phat.vn/a?b=1')).toBe('https://an-phat.vn')
    expect(normalizeOrigin('rác')).toBeNull()
  })
  it('frame-ancestors', () => {
    expect(frameAncestors([])).toBe("'none'")
    expect(frameAncestors(['https://an-phat.vn', 'https://*.an-phat.vn'])).toBe('https://an-phat.vn https://*.an-phat.vn')
  })
  it('liên hệ: sđt 8–15 chữ số, email cơ bản', () => {
    expect(ContactInfoZ.safeParse({ phone: '0903 123 456' }).success).toBe(true)
    expect(ContactInfoZ.safeParse({ phone: '0903 12' }).success).toBe(false)
    expect(ContactInfoZ.safeParse({ email: 'a@b' }).success).toBe(false)
    expect(ContactInfoZ.safeParse({ email: 'thu@an-phat.vn', name: 'Thu' }).success).toBe(true)
  })
  it('sự kiện', () => {
    expect(WidgetEventZ.parse({ type: 'message.delta', turnId: 'r1', text: 'Dạ' })).toBeTruthy()
    expect(WidgetEventZ.safeParse({ type: 'khác' }).success).toBe(false)
    for (const reason of ['displaced', 'key_rotated', 'channel_off']) expect(WidgetEventZ.parse({ type: 'stream.closed', reason })).toBeTruthy()
    expect(WidgetEventZ.safeParse({ type: 'stream.closed', reason: 'khác' }).success).toBe(false)
  })
})
