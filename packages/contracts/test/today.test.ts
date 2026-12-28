import { describe, expect, it } from 'vitest'
import { DismissReason, HighlightsJson, SuggestionsJson, VerdictsJson } from '../src/today.ts'

const ev = { kind: 'memory', sourceId: 'm1', quote: 'Khách hay hỏi giá vào sáng thứ hai' } as const
const sg = { botId: 'b1', title: 'Nhắc báo giá', draft: 'Soạn báo giá cho khách A', evidence: [ev] }

describe('SuggestionsJson', () => {
  it('nhận đúng mẫu', () => { expect(SuggestionsJson.parse({ suggestions: [sg] }).suggestions).toHaveLength(1) })
  it('nhận danh sách rỗng', () => { expect(SuggestionsJson.parse({ suggestions: [] }).suggestions).toEqual([]) })
  it('chặn 6 đề xuất', () => { expect(SuggestionsJson.safeParse({ suggestions: Array(6).fill(sg) }).success).toBe(false) })
  it('nhận 5 đề xuất', () => { expect(SuggestionsJson.safeParse({ suggestions: Array(5).fill(sg) }).success).toBe(true) })
  it('chặn evidence rỗng', () => { expect(SuggestionsJson.safeParse({ suggestions: [{ ...sg, evidence: [] }] }).success).toBe(false) })
  it('chặn hơn 3 evidence', () => { expect(SuggestionsJson.safeParse({ suggestions: [{ ...sg, evidence: Array(4).fill(ev) }] }).success).toBe(false) })
  it('chặn loại evidence lạ và trích dẫn rỗng', () => {
    expect(SuggestionsJson.safeParse({ suggestions: [{ ...sg, evidence: [{ ...ev, kind: 'x' }] }] }).success).toBe(false)
    expect(SuggestionsJson.safeParse({ suggestions: [{ ...sg, evidence: [{ ...ev, quote: '' }] }] }).success).toBe(false)
  })
  it('chặn tiêu đề rỗng sau khi cắt khoảng trắng', () => { expect(SuggestionsJson.safeParse({ suggestions: [{ ...sg, title: '   ' }] }).success).toBe(false) })
})

describe('DismissReason', () => {
  it('nhận mã có sẵn', () => { expect(DismissReason.parse('done')).toBe('done') })
  it('nhận chữ tự do tới 200 ký tự', () => { expect(DismissReason.safeParse('x'.repeat(200)).success).toBe(true) })
  it('chặn chuỗi rỗng, toàn khoảng trắng và quá 200 ký tự', () => {
    expect(DismissReason.safeParse('').success).toBe(false)
    expect(DismissReason.safeParse('   ').success).toBe(false)
    expect(DismissReason.safeParse('x'.repeat(201)).success).toBe(false)
  })
})

describe('VerdictsJson và HighlightsJson', () => {
  it('nhận phán quyết đúng mẫu', () => { expect(VerdictsJson.safeParse({ verdicts: [{ index: 0, pass: true, reason: 'ổn' }] }).success).toBe(true) })
  it('chặn hơn 5 điểm nổi bật', () => {
    const h = { text: 't', botId: 'b', threadId: 't', runId: 'r', minutesSaved: 10, why: 'w' }
    expect(HighlightsJson.safeParse({ highlights: Array(5).fill(h) }).success).toBe(true)
    expect(HighlightsJson.safeParse({ highlights: Array(6).fill(h) }).success).toBe(false)
    expect(HighlightsJson.safeParse({ highlights: [{ ...h, minutesSaved: 481 }] }).success).toBe(false)
  })
})
