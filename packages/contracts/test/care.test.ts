import { describe, expect, test } from 'vitest'
import { batchDue, fillOpenText, formatOpen, FEATURE_KEYS, HANDOFF_REASONS, inWorkHours, nextOpen, normalizeHandoff, REASON_LABEL, resolveFeatures } from '../src/care.ts'

const TZ = 'Asia/Ho_Chi_Minh' // UTC+7
const H = { from: '08:00', to: '21:00' }

describe('giờ làm việc', () => {
  test('trong và ngoài giờ theo múi giờ', () => {
    expect(inWorkHours(H, TZ, new Date('2026-11-21T01:00:00Z'))).toBe(true)   // 08:00
    expect(inWorkHours(H, TZ, new Date('2026-11-21T13:59:00Z'))).toBe(true)   // 20:59
    expect(inWorkHours(H, TZ, new Date('2026-11-21T14:00:00Z'))).toBe(false)  // 21:00
    expect(inWorkHours(H, TZ, new Date('2026-11-21T00:59:00Z'))).toBe(false)  // 07:59
  })
  test('không đặt giờ hoặc từ = đến là cả ngày', () => {
    expect(inWorkHours({ from: null, to: null }, TZ, new Date('2026-11-21T20:00:00Z'))).toBe(true)
    expect(inWorkHours({ from: '08:00', to: '08:00' }, TZ, new Date('2026-11-21T20:00:00Z'))).toBe(true)
  })
  test('qua đêm: 22:00–06:00', () => {
    const n = { from: '22:00', to: '06:00' }
    expect(inWorkHours(n, TZ, new Date('2026-11-21T16:00:00Z'))).toBe(true)   // 23:00
    expect(inWorkHours(n, TZ, new Date('2026-11-21T20:00:00Z'))).toBe(true)   // 03:00
    expect(inWorkHours(n, TZ, new Date('2026-11-21T03:00:00Z'))).toBe(false)  // 10:00
  })
  test('nextOpen: đang trong giờ thì giữ nguyên, ngoài giờ thì tới 08:00 kế', () => {
    const inside = new Date('2026-11-21T03:00:00Z')
    expect(nextOpen(H, TZ, inside).getTime()).toBe(inside.getTime())
    const out = new Date('2026-11-21T14:30:20Z') // 21:30:20
    expect(nextOpen(H, TZ, out).toISOString()).toBe('2026-11-22T01:00:00.000Z') // 08:00 ngày 22
  })
  test('formatOpen: cùng ngày chỉ giờ, khác ngày thêm "ngày mai"', () => {
    const now = new Date('2026-11-21T00:00:00Z') // 07:00 ngày 21
    expect(formatOpen(H, TZ, new Date('2026-11-21T01:00:00Z'), now)).toBe('08:00')
    expect(formatOpen(H, TZ, new Date('2026-11-22T01:00:00Z'), now)).toBe('08:00 ngày mai')
  })
  test('fillOpenText thay HH:MM', () => {
    expect(fillOpenText('Nhân viên trả lời từ HH:MM nhé.', '08:00 ngày mai')).toBe('Nhân viên trả lời từ 08:00 ngày mai nhé.')
  })
})

describe('lý do chuyển người', () => {
  test('lý do email có nhãn', () => {
    for (const r of ['cc_only', 'no_reply', 'mail_cap'] as const) expect(REASON_LABEL[r]).toBeTruthy()
    expect(REASON_LABEL.cc_only).toBe('Chỉ được CC')
  })
  test('mọi mã đều có nhãn tiếng Việt', () => {
    for (const r of HANDOFF_REASONS) expect(REASON_LABEL[r].length).toBeGreaterThan(2)
  })
  test('thiếu hoặc sai mã thì unknown; cắt trần; chuỗi cũ thành unknown', () => {
    expect(normalizeHandoff({ reason: 'buying', summary: ' Khách hỏi mua sỉ ', suggested_reply: 'Dạ chào anh' }))
      .toEqual({ reason: 'buying', summary: 'Khách hỏi mua sỉ', suggestedReply: 'Dạ chào anh' })
    expect(normalizeHandoff({ reason: 'bay-bong' })).toEqual({ reason: 'unknown', summary: null, suggestedReply: null })
    expect(normalizeHandoff({ reason: 'asked', summary: 'x'.repeat(500) })!.summary).toHaveLength(400)
    expect(normalizeHandoff('khách cần người')).toEqual({ reason: 'unknown', summary: 'khách cần người', suggestedReply: null })
    expect(normalizeHandoff(null)).toBeNull()
  })
  test('bot không chọn được mã hệ thống', () => {
    expect(normalizeHandoff({ reason: 'error' })!.reason).toBe('unknown')
  })
})

describe('tính năng', () => {
  test('không có dòng thì theo mặc định; có dòng thì theo dòng', () => {
    expect(resolveFeatures([]).customer_care).toBe(true)
    expect(resolveFeatures([{ key: 'customer_care', enabled: false }]).customer_care).toBe(false)
    expect(FEATURE_KEYS).toContain('customer_care')
  })
})

test('batchDue: tin mới dời hẹn nhưng không vượt trần 30 giây', () => {
  const t0 = new Date('2026-11-21T00:00:00Z')
  expect(batchDue(t0, null, 5).getTime() - t0.getTime()).toBe(5000)
  const t25 = new Date(t0.getTime() + 25_000)
  expect(batchDue(t25, t0, 5).getTime() - t0.getTime()).toBe(30_000)
  expect(batchDue(t0, null, 0).getTime()).toBe(t0.getTime())
})
