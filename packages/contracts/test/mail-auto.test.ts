import { describe, expect, it } from 'vitest'
import { isAutoMail, isListMail, isNoReply, maskAddress } from '../src/mail-auto.ts'

describe('mail-auto', () => {
  it('thư tự động', () => {
    expect(isAutoMail({}, 'MAILER-DAEMON@gmail.com')).toBe(true)
    expect(isAutoMail({}, 'postmaster@anphat.vn')).toBe(true)
    expect(isAutoMail({ 'auto-submitted': 'auto-replied' }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'auto-submitted': 'no' }, 'a@b.vn')).toBe(false)
    expect(isAutoMail({ 'x-autoreply': 'yes' }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'x-autorespond': '1' }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'x-auto-response-suppress': 'All' }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'x-auto-response-suppress': 'OOF' }, 'a@b.vn')).toBe(false)
    for (const p of ['bulk', 'junk', 'list', 'auto_reply', 'Bulk']) expect(isAutoMail({ precedence: p }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'content-type': 'multipart/report; report-type=delivery-status' }, 'a@b.vn')).toBe(true)
    expect(isAutoMail({ 'content-type': 'multipart/mixed' }, 'a@b.vn')).toBe(false)
  })
  it('danh sách gửi', () => {
    expect(isListMail({ 'list-id': '<x.list>' })).toBe(true)
    expect(isListMail({ 'list-unsubscribe': '<mailto:u@x>' })).toBe(true)
    expect(isListMail({})).toBe(false)
  })
  it('noreply', () => {
    for (const a of ['noreply@x.vn', 'No-Reply@x.vn', 'donotreply@x', 'do-not-reply@x', 'notifications@github.com', 'notification@x']) expect(isNoReply(a)).toBe(true)
    expect(isNoReply('hanh.noreply.fan@x.vn')).toBe(false)
  })
  it('che địa chỉ', () => {
    expect(maskAddress('hanh.nguyen@anphat.vn')).toBe('ha***@anphat.vn')
    expect(maskAddress('a@x.vn')).toBe('a***@x.vn')
    expect(maskAddress('khong-phai-email')).toBe('***')
  })
})
