import { expect, test } from 'vitest'
import type { KbHit } from '@aris/db'
import { CitationBook } from '../src/kb/citations.ts'

const hit = (id: string, title = 'Sổ tay'): KbHit => ({ chunkId: id, sourceId: `s-${id}`, collectionId: 'k1', title, loc: { page: 3 }, text: 't', score: 1, via: 'lexical', similarity: null, sourceKind: 'file' as const })

test('đánh số liên tục trong lượt; đoạn đã có số giữ số cũ', () => {
  const b = new CitationBook()
  expect(b.assign('r1', [hit('a'), hit('b')]).map((x) => x.n)).toEqual([1, 2])
  expect(b.assign('r1', [hit('b'), hit('c')]).map((x) => x.n)).toEqual([2, 3])
  expect(b.assign('r2', [hit('a')]).map((x) => x.n)).toEqual([1])
})

test('finalize: giữ số đúng, xoá số bịa, thẻ chỉ gồm số xuất hiện, theo thứ tự số', () => {
  const b = new CitationBook()
  b.assign('r1', [hit('a', 'Đổi trả'), hit('b', 'Giao hàng'), hit('c', 'Bảo hành')])
  const r = b.finalize('r1', 'Đổi được [3]. Phí ship [1, 7]. Bịa [9].')
  expect(r.text).toBe('Đổi được [3]. Phí ship [1]. Bịa.')
  expect(r.card!.items.map((i) => [i.n, i.title])).toEqual([[1, 'Đổi trả'], [3, 'Bảo hành']])
})

test('lượt không gọi kb_search: chữ giữ nguyên từng byte, không thẻ', () => {
  const b = new CitationBook()
  expect(b.finalize('r9', 'Xin chào')).toEqual({ text: 'Xin chào', card: null })
  expect(b.finalize('r9', 'Theo tài liệu [1].')).toEqual({ text: 'Theo tài liệu [1].', card: null })
  expect(b.finalize('r9', 'const a = [1, 2, 3]\n[1]: https://vd.vn')).toEqual({ text: 'const a = [1, 2, 3]\n[1]: https://vd.vn', card: null })
})

test('lượt có tìm: số bịa trong văn bị xoá, [9] trong code giữ nguyên', () => {
  const b = new CitationBook()
  b.assign('r1', [hit('a', 'Đổi trả')])
  const r = b.finalize('r1', 'Đổi được [1]. Bịa [9].\n```ts\nconst x = a [9]\n```\nDùng `m [9]` nhé.')
  expect(r.text).toBe('Đổi được [1]. Bịa.\n```ts\nconst x = a [9]\n```\nDùng `m [9]` nhé.')
  expect(r.card!.items.map((i) => i.n)).toEqual([1])
})

test('sweep xoá lượt cũ hơn 2 giờ', () => {
  const b = new CitationBook()
  b.assign('r1', [hit('a')])
  b.sweep(Date.now() + 2 * 3_600_000 + 1)
  expect(b.finalize('r1', 'x [1]')).toEqual({ text: 'x [1]', card: null })
})

test('thẻ trích dẫn tối đa 50 mục (giới hạn của CitationsCard): quá thì giữ 50 số nhỏ nhất, thẻ vẫn hợp lệ', async () => {
  const { CitationsCard } = await import('@aris/contracts')
  const b = new CitationBook()
  b.assign('r1', Array.from({ length: 60 }, (_, i) => hit(`c${i}`)))
  const r = b.finalize('r1', Array.from({ length: 60 }, (_, i) => `Ý ${i + 1} [${i + 1}].`).join(' '))
  expect(r.card!.items.map((i) => i.n)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1))
  expect(CitationsCard.safeParse(r.card).success).toBe(true)
  // Số ngoài thẻ (51 trở lên) bị bỏ khỏi chữ như số bịa, không treo lơ lửng.
  expect(r.text).toContain('Ý 50 [50].')
  expect(r.text).not.toMatch(/\[5[1-9]\]|\[60\]/)
})
