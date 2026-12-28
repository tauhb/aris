import { describe, expect, it } from 'vitest'
import { LibrarianRun, LIB_LIMITS, footnoteNums, notificationType, pageInputsSignature, reviewLine, reviewWorthSending, stripFootnotes, toFootnotes, topicKey } from '../src/index.ts'

describe('topicKey', () => {
  it('bỏ dấu, gạch nối, cắt 80 ký tự', () => {
    expect(topicKey('Chính sách đổi trả & bảo hành')).toBe('chinh-sach-doi-tra-bao-hanh')
    expect(topicKey('  ')).toBe('chu-de')
    expect(topicKey('a'.repeat(200)).length).toBe(80)
  })
})

describe('chú thích', () => {
  it('đổi [n] hợp lệ thành [^k] đánh số lại theo thứ tự xuất hiện, bỏ số lạ', () => {
    const r = toFootnotes('Đổi trả 7 ngày [3]. Còn tem [3, 1]. Lõi lọc [9].\n\n`a[1]`', new Set([1, 3]))
    expect(r.body).toBe('Đổi trả 7 ngày [^1]. Còn tem [^1][^2]. Lõi lọc.\n\n`a[1]`')
    expect(r.order).toEqual([3, 1])
  })
  it('không có số hợp lệ thì order rỗng', () => {
    expect(toFootnotes('Không trích gì [7].', new Set([1])).order).toEqual([])
  })
  it('bỏ và đếm [^k]', () => {
    expect(stripFootnotes('Bảo hành 24 tháng[^1]. Lõi[^2][^1].')).toBe('Bảo hành 24 tháng. Lõi.')
    expect(footnoteNums('a[^2] b[^1] c[^2]')).toEqual([2, 1])
  })
})

describe('chữ ký đầu vào', () => {
  it('không phụ thuộc thứ tự', () => {
    expect(pageInputsSignature([{ sourceId: 'b', contentHash: '2' }, { sourceId: 'a', contentHash: '1' }])).toBe('a:1|b:2')
  })
})

describe('review', () => {
  it('tuần trống không gửi; có vấn đề đang mở thì gửi', () => {
    expect(reviewWorthSending({ pages: { created: [], updated: [], humanEdits: 0 }, proposals: { pending: [] }, lint: { open: {}, opened: [] } })).toBe(false)
    expect(reviewWorthSending({ lint: { open: { broken_link: 1 }, opened: [] } })).toBe(true)
  })
  it('dòng số đếm', () => {
    expect(reviewLine({ pages: { created: ['p1', 'p2'], updated: ['p3'], humanEdits: 0 }, proposals: { pending: ['x'] }, lint: { open: { stale: 2, conflict: 1 }, opened: [] } }))
      .toBe('2 trang mới · 1 cập nhật · 1 đề xuất chờ · 3 vấn đề đang mở')
  })
})

describe('khác', () => {
  it('LibrarianRun nhận stopped hợp lệ', () => {
    expect(LibrarianRun.safeParse({ startedAt: 'x', finishedAt: null, pagesCreated: 0, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 0, tokensOut: 0, stopped: 'budget' }).success).toBe(true)
  })
  it('trần đúng spec', () => {
    expect(LIB_LIMITS).toMatchObject({ maxPages: 30, newPerNight: 5, writesPerNight: 8, tocChars: 40_000, chunkCount: 24, chunkChars: 30_000, bodyChars: 20_000, maxTokens: 4096 })
  })
  it('loại thông báo review tuần', () => {
    expect(notificationType('kb.weekly_review')).toMatchObject({ group: 'Kho kiến thức', severity: 'info', defaultChannels: ['in_app', 'email'], mandatoryInApp: false })
  })
})
