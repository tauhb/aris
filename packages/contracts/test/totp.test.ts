import { describe, expect, test } from 'vitest'
import { parseTotp, totpCode, TotpError } from '../src/totp.ts'

// Vector RFC 6238, phụ lục B: khoá ASCII "12345678901234567890" (SHA1), mở rộng cho SHA256/SHA512.
const b32 = (ascii: string) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '', out = ''
  for (const c of Buffer.from(ascii)) bits += c.toString(2).padStart(8, '0')
  for (let i = 0; i < bits.length; i += 5) out += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out }
const K1 = b32('12345678901234567890'), K256 = b32('12345678901234567890123456789012'), K512 = b32('1234567890123456789012345678901234567890123456789012345678901234')

describe('totpCode', () => {
  test.each([
    [59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'],
    [1234567890, '89005924', '91819424', '93441116'], [20000000000, '65353130', '77737706', '47863826'],
  ])('t=%i', async (t, s1, s256, s512) => {
    expect((await totpCode({ secret: K1, algorithm: 'SHA1', digits: 8, period: 30 }, t * 1000)).code).toBe(s1)
    expect((await totpCode({ secret: K256, algorithm: 'SHA256', digits: 8, period: 30 }, t * 1000)).code).toBe(s256)
    expect((await totpCode({ secret: K512, algorithm: 'SHA512', digits: 8, period: 30 }, t * 1000)).code).toBe(s512)
  })
  test('remainingMs', async () => { expect((await totpCode({ secret: K1, algorithm: 'SHA1', digits: 6, period: 30 }, 59_000)).remainingMs).toBe(1000) })
})

describe('parseTotp', () => {
  test('base32 có khoảng trắng, chữ thường', () => { expect(parseTotp('jbsw y3dp ehpk 3pxp')).toEqual({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 }) })
  test('otpauth đủ tham số', () => {
    expect(parseTotp('otpauth://totp/GitHub:an?secret=JBSWY3DPEHPK3PXP&algorithm=SHA256&digits=8&period=60&issuer=GitHub'))
      .toEqual({ secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA256', digits: 8, period: 60 })
  })
  test.each([
    ['otpauth://hotp/X?secret=JBSWY3DPEHPK3PXP&counter=1', 'Mã kiểu bộ đếm không dùng chung được với app của bạn'],
    ['JBSW', 'Khoá mã 2 lớp không hợp lệ'], ['not base32 !!', 'Khoá mã 2 lớp không hợp lệ'],
    ['otpauth://totp/X?secret=JBSWY3DPEHPK3PXP&digits=9', 'Khoá mã 2 lớp không hợp lệ'],
    ['otpauth://totp/X?secret=JBSWY3DPEHPK3PXP&period=5', 'Khoá mã 2 lớp không hợp lệ'],
    ['otpauth://totp/X?secret=JBSWY3DPEHPK3PXP&algorithm=MD5', 'Khoá mã 2 lớp không hợp lệ'],
  ])('%s', (s, msg) => { expect(() => parseTotp(s)).toThrow(TotpError); expect(() => parseTotp(s)).toThrow(msg) })
})
