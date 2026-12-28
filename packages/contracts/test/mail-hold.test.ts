import { expect, test } from 'vitest'
import { mailHold } from '../src/automation-paused.ts'

test('chưa khôi phục: không giữ gì', () => {
  expect(mailHold({})).toBeNull()
  expect(mailHold({ ARIS_MAIL_HOLD_BEFORE: '' })).toBeNull()
})

test('giữ mọi thư đến trước lúc resume, kể cả thư cũ hơn bản sao lưu; thư đến sau thì không', () => {
  const held = mailHold({ ARIS_MAIL_HOLD_BEFORE: '2027-01-02T00:00:00Z' })!
  const at = (s: string) => held(new Date(s))
  expect([at('2026-06-01T00:00:00Z'), at('2027-01-01T23:59:59Z'), at('2027-01-02T00:00:00Z'), held(null)]).toEqual([true, true, false, true])
  expect(held.until).toBe(Date.parse('2027-01-02T00:00:00Z'))
})
