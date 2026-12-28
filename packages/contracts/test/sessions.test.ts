import { describe, expect, it } from 'vitest'
import { fmtK, gaugeLevel, gaugeOf, SESSION_REASON_TEXT } from '../src/sessions.ts'

describe('đồng hồ ngữ cảnh', () => {
  it('ba mức theo 60% và 85%', () => {
    expect(gaugeLevel(0, 100)).toBe('ok')
    expect(gaugeLevel(59, 100)).toBe('ok')
    expect(gaugeLevel(60, 100)).toBe('warn')
    expect(gaugeLevel(84, 100)).toBe('warn')
    expect(gaugeLevel(85, 100)).toBe('full')
  })
  it('chưa có số thì null', () => {
    expect(gaugeOf({ lastInputTokens: null, contextWindow: 131072, startedAt: new Date(0) })).toBeNull()
    expect(gaugeOf({ lastInputTokens: 10, contextWindow: null, startedAt: new Date(0) })).toBeNull()
  })
  it('có số thì đủ trường', () => {
    expect(gaugeOf({ lastInputTokens: 83_900, contextWindow: 131_072, startedAt: '2026-11-28T02:12:00.000Z' }))
      .toEqual({ usedTokens: 83_900, window: 131_072, sessionStartedAt: '2026-11-28T02:12:00.000Z', level: 'warn' })
  })
  it('câu lý do và số rút gọn', () => {
    expect(SESSION_REASON_TEXT).toEqual({ user: 'anh bấm Phiên mới', idle: 'nghỉ hơn 6 giờ', full: 'ngữ cảnh gần đầy', route: 'đổi model', fork: 'rẽ nhánh từ một câu trả lời' })
    expect(fmtK(82_000)).toBe('82k')
    expect(fmtK(131_072)).toBe('131k')
    expect(fmtK(900)).toBe('0,9k')
  })
})
