import { expect, test } from 'vitest'
import { draftBlanks, findPersonal, jaccard, parseFactLines, parseKbFilter, redactPersonal, tokenSet } from '../src/kb.ts'

test('redactPersonal ẩn email, điện thoại, số dài, mã có chữ lẫn số; giữ "30 ngày", "500.000đ"', () => {
  const s = redactPersonal('Mail an.nguyen@acme.vn, gọi 0903 123 112, đơn DH12345, mã AB1, nghỉ 30 ngày, phụ cấp 500.000đ, thẻ 4111 1111 1111 1111')
  expect(s).not.toMatch(/acme\.vn|0903|12345|AB1|4111/)
  expect(s).toContain('30 ngày')
  expect(s).toContain('500.000đ')
  expect(s.match(/\[đã ẩn\]/g)!.length).toBeGreaterThanOrEqual(5)
})
test('findPersonal trả các mục đã che giữa', () => {
  expect(findPersonal('gọi 0903123112 hoặc hr@acme.vn')).toEqual(['0903•••112', 'hr@•••'])
  expect(findPersonal('nghỉ 30 ngày')).toEqual([])
  expect(findPersonal('mã NV12345 của anh Nam')).toEqual(['•••'])
  expect(findPersonal('giá 500.000đ, tối đa 30 ngày')).toEqual([])
})
test('draftBlanks lấy mô tả chỗ trống, bỏ trùng', () => {
  expect(draftBlanks('tối đa {{cần điền: số ngày}} ngày, hạn {{cần điền: hạn dùng}} và {{cần điền: số ngày}}')).toEqual(['số ngày', 'hạn dùng'])
  expect(draftBlanks('xong rồi')).toEqual([])
})
test('parseFactLines đọc câu | đáp án | từ khoá, bỏ dòng trống', () => {
  expect(parseFactLines('Giờ làm | 8:30 đến 17:30 | giờ làm, ca\n\nCó mang thú cưng không?\n')).toEqual([
    { question: 'Giờ làm', expected: '8:30 đến 17:30', keywords: ['giờ làm', 'ca'] },
    { question: 'Có mang thú cưng không?', expected: '', keywords: [] },
  ])
})
test('parseKbFilter kiểm sources và updated_after', () => {
  expect(parseKbFilter({})).toEqual({ ok: true, filter: {} })
  expect(parseKbFilter({ sources: ['Sổ tay'], updated_after: '2026-01-01' })).toEqual({ ok: true, filter: { titleLike: ['so tay'], updatedAfter: '2026-01-01' } })
  expect(parseKbFilter({ sources: ['a', 'b', 'c', 'd', 'e', 'f'] }).ok).toBe(false)
  expect(parseKbFilter({ updated_after: '01/01/2026' }).ok).toBe(false)
  expect(parseKbFilter({ updated_after: '2026-02-30' }).ok).toBe(false)
})
test('tokenSet + jaccard', () => {
  const a = tokenSet('Nghỉ phép năm cộng dồn?'), b = tokenSet('nghi phep nam co cong don khong')
  expect(jaccard(a, b)).toBeGreaterThanOrEqual(0.5)
})
