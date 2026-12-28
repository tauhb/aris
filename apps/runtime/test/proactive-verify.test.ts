import { expect, it } from 'vitest'
import { suggestionKey } from '@aris/db'
import { checkDrafts, type Draft, type Source } from '../src/proactive/verify.ts'

const src = (o: Partial<Source>): Source => ({ kind: 'message', sourceId: 'm1', botId: 'b1', spaceId: 's1', label: 'Tin nhắn', text: 'anh Tuấn bên Thành Đạt hẹn cuối tháng này ký bản bảo trì, nhớ nhắc anh ấy', link: null, at: '2026-11-21T08:02:00Z', ...o })
const d = (o: Partial<Draft> = {}): Draft => ({ botId: 'b1', title: 'Nhắc khách Thành Đạt ký hợp đồng', draft: 'Soạn tin nhắc anh Tuấn', evidence: [{ kind: 'message', sourceId: 'm1', quote: 'hẹn cuối tháng này ký bản bảo trì' }], ...o })
const ctx = { sources: [src({})], bots: [{ id: 'b1', spaceId: 's1' }], blockedKeys: new Set<string>() }

it('giữ đề xuất có trích nguyên văn', () => { expect(checkDrafts([d()], ctx).kept).toHaveLength(1) })
it('so sau khi chuẩn hoá khoảng trắng và NFC', () => {
  expect(checkDrafts([d({ evidence: [{ kind: 'message', sourceId: 'm1', quote: 'hẹn  cuối tháng\nnày ký' }] })], ctx).kept).toHaveLength(1)
  expect(checkDrafts([d({ evidence: [{ kind: 'message', sourceId: 'm1', quote: 'hẹn cuối tháng này' }] })], ctx).kept).toHaveLength(1)
  const nfd = 'hẹn cuối tháng này ký'.normalize('NFD')
  expect(checkDrafts([d({ evidence: [{ kind: 'message', sourceId: 'm1', quote: nfd }] })], ctx).kept).toHaveLength(1)
})
it('loại trích bịa, trích quá ngắn, sai id, sai loại', () => {
  const r = checkDrafts([
    d({ evidence: [{ kind: 'message', sourceId: 'm1', quote: 'khách đã đồng ý giảm giá 20%' }] }),
    d({ evidence: [{ kind: 'message', sourceId: 'm1', quote: 'nhắc' }] }),
    d({ evidence: [{ kind: 'message', sourceId: 'm9', quote: 'hẹn cuối tháng này ký' }] }),
    d({ evidence: [{ kind: 'memory', sourceId: 'm1', quote: 'hẹn cuối tháng này ký' }] }),
  ], ctx)
  expect(r.kept).toHaveLength(0); expect(r.rejected.map((x) => x.why)).toEqual(['quote', 'quote', 'source', 'source'])
})
it('loại bot người đó không dùng được', () => { expect(checkDrafts([d({ botId: 'bX' })], ctx).rejected[0]!.why).toBe('bot') })
it('loại trùng khoá đã bỏ qua hay đang mở, và trùng nhau trong cùng lượt', () => {
  const key = suggestionKey('b1', 'Nhắc khách Thành Đạt ký hợp đồng')
  expect(checkDrafts([d()], { ...ctx, blockedKeys: new Set([key]) }).rejected[0]!.why).toBe('duplicate')
  const r = checkDrafts([d(), d()], ctx)
  expect(r.kept).toHaveLength(1); expect(r.rejected.map((x) => x.why)).toEqual(['duplicate'])
})
it('spaceId lấy theo bot, kèm key', () => {
  const k = checkDrafts([d()], ctx).kept[0]!
  expect(k.spaceId).toBe('s1'); expect(k.key).toBe(suggestionKey('b1', d().title))
})
it('loại đề xuất không có dẫn chứng hoặc quá 3 dẫn chứng', () => {
  const e = { kind: 'message' as const, sourceId: 'm1', quote: 'hẹn cuối tháng này ký' }
  const r = checkDrafts([d({ evidence: [] }), d({ evidence: [e, e, e, e] })], ctx)
  expect(r.kept).toHaveLength(0); expect(r.rejected.map((x) => x.why)).toEqual(['source', 'source'])
})
