import { expect, test } from 'vitest'
import { withSources } from '../src/text.ts'
import { cardFromBlock } from '../src/member/cards.ts'

const card = { kind: 'citations', items: [{ n: 1, sourceId: 's', chunkId: 'c', collectionId: 'k', title: 'Chính sách đổi trả', loc: { heading: 'Mục 3' } }] }

test('tin có thẻ citations thêm dòng Nguồn cuối tin; không có thì giữ nguyên', () => {
  expect(withSources('Đổi được [1].', [{ type: 'text' }, { type: 'card', card }])).toBe('Đổi được [1].\n\nNguồn: [1] Chính sách đổi trả, Mục 3')
  expect(withSources('Chào.', [{ type: 'text' }])).toBe('Chào.')
  expect(withSources('Chào.', [{ type: 'card', card: { kind: 'citations', items: 'hỏng' } }])).toBe('Chào.')
})

test('thẻ rỗng thì giữ nguyên; thẻ hỏng đứng trước thẻ đúng vẫn lấy thẻ đúng', () => {
  expect(withSources('Chào.', [{ type: 'card', card: { kind: 'citations', items: [] } }])).toBe('Chào.')
  expect(withSources('Đổi được [1].', [{ type: 'card', card: { kind: 'citations', items: 'hỏng' } }, { type: 'card', card }])).toBe('Đổi được [1].\n\nNguồn: [1] Chính sách đổi trả, Mục 3')
})

test('thẻ citations không thành thẻ nút ở kênh thành viên', () => {
  expect(cardFromBlock(card as Record<string, unknown>, 'Bot')).toBeNull()
})
