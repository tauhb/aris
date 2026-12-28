import { describe, expect, it } from 'vitest'
import { decideRenew, isPrivateKind } from '../src/session-renew.ts'

const now = new Date('2026-11-28T09:00:00Z')
describe('decideRenew', () => {
  it('chưa có lượt nào: không đổi', () => expect(decideRenew({ lastTurnAt: null, lastInputTokens: null, contextWindow: null }, now)).toBeNull())
  it('nghỉ đủ 6 giờ: idle', () => expect(decideRenew({ lastTurnAt: new Date('2026-11-28T03:00:00Z'), lastInputTokens: 10, contextWindow: 100 }, now)).toBe('idle'))
  it('nghỉ 5 giờ 59: chưa', () => expect(decideRenew({ lastTurnAt: new Date('2026-11-28T03:01:00Z'), lastInputTokens: 10, contextWindow: 100 }, now)).toBeNull())
  it('đầy 60%: full', () => expect(decideRenew({ lastTurnAt: now, lastInputTokens: 60, contextWindow: 100 }, now)).toBe('full'))
  it('59%: chưa', () => expect(decideRenew({ lastTurnAt: now, lastInputTokens: 59, contextWindow: 100 }, now)).toBeNull())
  it('cả hai: ưu tiên full', () => expect(decideRenew({ lastTurnAt: new Date('2026-11-27T00:00:00Z'), lastInputTokens: 90, contextWindow: 100 }, now)).toBe('full'))
  it('loại thread', () => { expect(isPrivateKind('bot')).toBe(true); expect(isPrivateKind('api')).toBe(true); expect(isPrivateKind('room')).toBe(false); expect(isPrivateKind('group')).toBe(false); expect(isPrivateKind(null)).toBe(false) })
})
