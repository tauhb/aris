// apps/runtime/test/kb-librarian-parse.test.ts
import { describe, expect, it } from 'vitest'
import type { PageState } from '@aris/db'
import { checkTopics, checkWrite, parseJsonWith, TopicsJson, WriteJson, type NumberedChunk } from '../src/kb/librarian/parse.ts'

const page = (over: Partial<PageState> = {}): PageState => ({ sourceId: 'P1', title: 'Đổi trả', topicKey: 'doi-tra', revision: 2, humanEdited: false, summary: '', distilledAt: null, inputs: [{ sourceId: 'A', contentHash: 'ha', current: 'ha' }], lastProposal: null, ...over })
const ctx = (over = {}) => ({ sources: new Map([['s1', 'A'], ['s2', 'B'], ['s3', 'C']]), pages: new Map([['p1', page()]]), dismissed: new Set(['khuyen-mai']), pageCount: 1, ...over })

describe('checkTopics', () => {
  it('bỏ id lạ, chủ đề không nguồn, chủ đề đã xoá; gộp trùng khoá; gán vào trang có sẵn', () => {
    const jobs = checkTopics({ topics: [
      { title: 'Bảng giá', summary: 'Giá lẻ', sources: ['s2', 's9'] },
      { title: 'Bảng  giá', summary: '', sources: ['s3'] },
      { title: 'Khuyến mãi', summary: '', sources: ['s1'] },
      { title: 'Rỗng', summary: '', sources: ['s9'] },
      { title: 'Đổi trả mới', summary: '', sources: ['s3'], page: 'p1' },
      { title: 'Đổi trả', summary: '', sources: ['s2'] },
    ] }, ctx())
    expect(jobs.map((j) => [j.title, j.sourceIds, j.page?.sourceId ?? null])).toEqual([
      ['Bảng giá', ['B', 'C'], null],
      ['Đổi trả', ['A', 'C', 'B'], 'P1'],
    ])
  })
  it('trần 5 trang mới mỗi đêm và 30 trang mỗi bộ', () => {
    const topics = Array.from({ length: 9 }, (_, i) => ({ title: `Chủ đề ${i}`, summary: '', sources: ['s1'] }))
    expect(checkTopics({ topics }, ctx()).length).toBe(5)
    expect(checkTopics({ topics }, ctx({ pageCount: 28 })).length).toBe(2)
  })
})

describe('checkWrite', () => {
  const chunks: NumberedChunk[] = [
    { n: 1, sourceId: 'A', sourceTitle: 'Chính sách', loc: { heading: 'Đổi trả' }, text: '7 ngày' },
    { n: 2, sourceId: 'B', sourceTitle: 'Thông báo', loc: { page: 2 }, text: '10 ngày' },
    { n: 3, sourceId: 'A', sourceTitle: 'Chính sách', loc: { heading: 'Bảo hành' }, text: '24 tháng' },
  ]
  it('đổi sang chú thích theo nguồn và vị trí, bỏ số lạ, nhận mâu thuẫn khác nguồn', () => {
    const r = checkWrite({ title: 'Đổi trả', summary: 'Tóm', body: 'Đổi trong 7 ngày [1] hoặc 10 ngày [2]. Bảo hành [3][7].', conflicts: [{ a: 1, b: 2, note: '7 hay 10 ngày' }, { a: 1, b: 3, note: 'cùng nguồn' }, { a: 1, b: 9, note: 'số lạ' }] }, chunks)
    if ('why' in r) throw new Error(r.why)
    expect(r.body).toBe('Đổi trong 7 ngày [^1] hoặc 10 ngày [^2]. Bảo hành [^3].')
    expect(r.cites).toEqual([{ n: 1, sourceId: 'A', loc: { heading: 'Đổi trả' } }, { n: 2, sourceId: 'B', loc: { page: 2 } }, { n: 3, sourceId: 'A', loc: { heading: 'Bảo hành' } }])
    expect(r.conflicts.map((c) => [c.a.n, c.b.n, c.note])).toEqual([[1, 2, '7 hay 10 ngày']])
  })
  it('bỏ chú thích cũ [^k] model chép lại từ bản trang hiện tại, không để trỏ sai nguồn', () => {
    const r = checkWrite({ title: 'X', summary: '', body: 'Ý cũ giữ lại[^2]. Ý mới [1]. Ý khác [3].', conflicts: [] }, chunks)
    if ('why' in r) throw new Error(r.why)
    expect(r.body).toBe('Ý cũ giữ lại. Ý mới [^1]. Ý khác [^2].')
    expect(r.cites.map((c) => [c.n, c.sourceId])).toEqual([[1, 'A'], [2, 'A']])
  })
  it('không còn trích dẫn hợp lệ thì bỏ', () => {
    expect(checkWrite({ title: 'X', summary: '', body: 'Không trích [8].', conflicts: [] }, chunks)).toEqual({ why: 'không có trích dẫn' })
  })
  it('body tối đa 20.000 ký tự', () => {
    const r = checkWrite({ title: 'X', summary: '', body: `A [1]. ${'x'.repeat(30_000)}`, conflicts: [] }, chunks)
    if ('why' in r) throw new Error(r.why)
    expect(r.body.length).toBeLessThanOrEqual(20_000)
  })
})

describe('parseJsonWith', () => {
  it('nhận JSON trong rào ```json, từ chối sai khuôn', () => {
    expect(parseJsonWith(TopicsJson)('```json\n{"topics":[{"title":"A","sources":["s1"]}]}\n```')).toEqual({ topics: [{ title: 'A', summary: '', sources: ['s1'] }] })
    expect(parseJsonWith(WriteJson)('{"title":"A"}')).toBeNull()
    expect(parseJsonWith(WriteJson)('không phải json')).toBeNull()
  })
})
