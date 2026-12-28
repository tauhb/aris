import { describe, expect, it } from 'vitest'
import { smtpSendError } from '../src/email/smtp-error.ts'

const e = (o: Record<string, unknown>) => Object.assign(new Error('x'), o)
describe('smtpSendError', () => {
  it.each([
    [{ code: 'ECONNECTION' }, 'temporary', 'network'], [{ code: 'ETIMEDOUT' }, 'temporary', 'network'], [{ code: 'ESOCKET' }, 'temporary', 'network'], [{ code: 'EDNS' }, 'temporary', 'network'],
    [{ responseCode: 421 }, 'temporary', 'rate'], [{ responseCode: 450 }, 'temporary', 'rate'], [{ responseCode: 451 }, 'temporary', 'rate'], [{ responseCode: 452 }, 'temporary', 'rate'], [{ responseCode: 454 }, 'temporary', 'upstream'],
    [{ code: 'EAUTH', responseCode: 535 }, 'permanent', 'auth'], [{ responseCode: 530 }, 'permanent', 'auth'],
    [{ responseCode: 550 }, 'permanent', 'gone'], [{ responseCode: 553 }, 'permanent', 'gone'], [{ responseCode: 554 }, 'permanent', 'gone'],
    [{ responseCode: 552 }, 'permanent', 'bad_request'],
  ])('%o', (raw, kind, code) => { const s = smtpSendError(e(raw)); expect(s.kind).toBe(kind); expect(s.code).toBe(code) })
  it('detail theo mã, không lộ thông điệp gốc', () => {
    const s = smtpSendError(e({ responseCode: 550, response: '550 hanh@x.vn: user unknown' }))
    expect(s.detail).toBe('smtp:550'); expect(s.message).not.toContain('hanh@x.vn')
  })
  it('lỗi lạ: tạm thời, upstream', () => {
    const s = smtpSendError(new Error('boom'))
    expect(s.kind).toBe('temporary'); expect(s.code).toBe('upstream')
  })
  it('SendError có sẵn thì giữ nguyên', () => {
    const s = smtpSendError(e({ responseCode: 550 }))
    expect(smtpSendError(s)).toBe(s)
  })
})
