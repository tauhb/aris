import { describe, expect, it } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { remindDue, reminderText, REMIND_SOURCE } from '../bridge/reminder.js'

/** Session giả: chỉ cần seq và eventAt như dsh. */
const session = (events: Array<{ type: string; data?: any }>) => ({ seq: events.length, eventAt: (i: number) => events[i] })
const calls = (n: number) => Array.from({ length: n }, () => ({ type: 'assistant/message', data: { content: [] } }))

describe('nhắc chỉ dẫn', () => {
  it('chưa đủ 30 lần gọi model: chưa nhắc', () => expect(remindDue(session(calls(29)))).toBe(false))
  it('đủ 30: nhắc', () => expect(remindDue(session(calls(30)))).toBe(true))
  it('đếm lại từ lần nhắc trước', () => {
    const ev = [...calls(30), { type: 'user/message', data: { source: { kind: REMIND_SOURCE } } }, ...calls(10)]
    expect(remindDue(session(ev))).toBe(false)
  })
  it('đếm lại từ tóm tắt nén', () => expect(remindDue(session([...calls(40), { type: 'compaction/summary', data: {} }, ...calls(5)]))).toBe(false))
  it('câu nhắc có hướng dẫn cắt 2000 ký tự', () => {
    const t = reminderText('a'.repeat(2500))
    expect(t.startsWith('<system-reminder>Nhắc lại hướng dẫn của bạn:\n')).toBe(true)
    expect(t).toContain('a'.repeat(2000))
    expect(t).not.toContain('a'.repeat(2001))
    expect(t.endsWith('Bám đúng việc người dùng đang giao.</system-reminder>')).toBe(true)
  })
  it('không có hướng dẫn: chỉ câu bám việc', () => expect(reminderText('  ')).toBe('<system-reminder>Bám đúng việc người dùng đang giao.</system-reminder>'))
})
