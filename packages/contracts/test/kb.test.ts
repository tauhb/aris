import { expect, test } from 'vitest'
import { CitationsCard, citationNums, citationSegments, foldVi, keepValidCitations, locLabel, sourcesLine, stripCitations, type CitationItem } from '../src/kb.ts'

test('foldVi bỏ dấu, đ→d, chữ thường, giữ khoảng trắng', () => {
  expect(foldVi('Nghỉ Phép NĂM được mấy ngày?')).toBe('nghi phep nam duoc may ngay?')
  expect(foldVi('Đơn ĐỀ nghị')).toBe('don de nghi')
  expect(foldVi('nghi phep')).toBe('nghi phep')
})

test('citationNums: thứ tự xuất hiện, không trùng, nhận [1, 2] và [3,4]', () => {
  expect(citationNums('A [2]. B [1, 2] và C [3,4]. D [2]')).toEqual([2, 1, 3, 4])
  expect(citationNums('mảng a[0] không tính, [x] không tính')).toEqual([])
})

test('keepValidCitations xoá số bịa, gọn ngoặc', () => {
  const valid = new Set([1, 2])
  expect(keepValidCitations('Đổi được [1]. Phí [9]. Cả hai [1, 9].', valid)).toBe('Đổi được [1]. Phí. Cả hai [1].')
  expect(keepValidCitations('Không có số', valid)).toBe('Không có số')
})

test('stripCitations bỏ mọi số trích, không để khoảng trắng trước dấu câu', () => {
  expect(stripCitations('Đổi được trong 7 ngày [1]. Lỗi nhà sản xuất thì miễn phí [1, 2].')).toBe('Đổi được trong 7 ngày. Lỗi nhà sản xuất thì miễn phí.')
})

test('locLabel và sourcesLine', () => {
  expect(locLabel({ page: 3, heading: 'Nghỉ phép' })).toBe('tr.3 · Nghỉ phép')
  expect(locLabel({ sheet: 'Giá', slide: undefined })).toBe('sheet Giá')
  expect(locLabel({ slide: 4 })).toBe('slide 4')
  expect(locLabel({})).toBe('')
  const items: CitationItem[] = [
    { n: 1, sourceId: 's1', chunkId: 'c1', collectionId: 'k1', title: 'Sổ tay nhân sự', loc: { page: 3 } },
    { n: 2, sourceId: 's2', chunkId: 'c2', collectionId: 'k1', title: 'Câu hỏi giao hàng', loc: {} },
  ]
  expect(sourcesLine(items)).toBe('Nguồn: [1] Sổ tay nhân sự, tr.3 · [2] Câu hỏi giao hàng')
  expect(sourcesLine([])).toBe('')
})

test('ngoặc liền nhau [1][2] vẫn được tính', () => {
  expect(citationNums('Ý [1][2] và [1][9]')).toEqual([1, 2, 9])
  expect(keepValidCitations('Có [1][9] thật.', new Set([1]))).toBe('Có [1] thật.')
  expect(stripCitations('Ý [1][2].')).toBe('Ý.')
})

test('ngoặc sát chữ như a[0] và word[1] không bị đụng tới', () => {
  const s = 'a[0] và word[1] giữ nguyên [1]'
  expect(keepValidCitations(s, new Set([1]))).toBe('a[0] và word[1] giữ nguyên [1]')
  expect(stripCitations(s)).toBe('a[0] và word[1] giữ nguyên')
})

test('dedupe số trong cùng một ngoặc', () => {
  expect(keepValidCitations('x [1, 1]', new Set([1]))).toBe('x [1]')
})

test('văn bản không có ngoặc trích giữ nguyên từng byte (thụt lề, dấu cách trước dấu hai chấm)', () => {
  const s = '  Mục:\n    Giá : 5 đ'
  expect(keepValidCitations(s, new Set([1]))).toBe(s)
  expect(stripCitations(s)).toBe(s)
})

test('xoá ngoặc cuối dòng không để khoảng trắng thừa', () => {
  expect(stripCitations('Phí [9]\nTiếp')).toBe('Phí\nTiếp')
})

test('CitationsCard kiểm hình dạng', () => {
  expect(CitationsCard.safeParse({ kind: 'citations', items: [{ n: 1, sourceId: 's', chunkId: 'c', collectionId: 'k', title: 't', loc: { page: 1 } }] }).success).toBe(true)
  expect(CitationsCard.safeParse({ kind: 'citations', items: [{ n: 0, sourceId: 's' }] }).success).toBe(false)
})

test('code rào, code trong dòng, dòng định nghĩa liên kết: số trong đó không bị đụng', () => {
  const fence = 'Bịa [9].\n```js\nconst a = [1, 2, 3]\nx [9]\n```\nHết [9].'
  expect(citationNums(fence)).toEqual([9])
  expect(keepValidCitations(fence, new Set([1]))).toBe('Bịa.\n```js\nconst a = [1, 2, 3]\nx [9]\n```\nHết.')
  expect(stripCitations(fence)).toBe('Bịa.\n```js\nconst a = [1, 2, 3]\nx [9]\n```\nHết.')
  const tilde = '~~~\nb = [4]\n~~~\nc [4]'
  expect(stripCitations(tilde)).toBe('~~~\nb = [4]\n~~~\nc')
  // Khối rào chưa đóng: code tới hết chữ.
  expect(stripCitations('a [1]\n```\nx = [1]')).toBe('a\n```\nx = [1]')
  expect(keepValidCitations('Dùng `arr [0]` và ``x [2]`` nhé [2].', new Set([1]))).toBe('Dùng `arr [0]` và ``x [2]`` nhé.')
  expect(citationNums('Gọi `f [3]` thôi')).toEqual([])
  const ref = 'Xem tài liệu [1].\n\n[1]: https://vd.vn/a'
  expect(keepValidCitations(ref, new Set())).toBe('Xem tài liệu.\n\n[1]: https://vd.vn/a')
  expect(stripCitations(ref)).toBe('Xem tài liệu.\n\n[1]: https://vd.vn/a')
})

test('citationSegments: tách số hợp lệ thành mục riêng, giữ số lạ và a[0] là chữ', () => {
  const valid = new Set([1, 2])
  expect(citationSegments('Đổi được [1]. Phí [1, 2]. Mảng a[0] và [9].', valid)).toEqual(['Đổi được ', { n: 1 }, '. Phí ', { n: 1 }, { n: 2 }, '. Mảng a[0] và [9].'])
  expect(citationSegments('Ý [1][2] và [1, 9]', valid)).toEqual(['Ý ', { n: 1 }, { n: 2 }, ' và [1, 9]'])
  expect(citationSegments('x [1, 1]', valid)).toEqual(['x ', { n: 1 }])
  expect(citationSegments('Không có số', valid)).toEqual(['Không có số'])
  expect(citationSegments('', valid)).toEqual([])
})

test('citationSegments không đụng code rào, code trong dòng và dòng định nghĩa liên kết', () => {
  const valid = new Set([1, 2])
  expect(citationSegments('Có [1].\n```js\nconst a = [1, 2]\n```\nDùng `arr [2]` nhé [2].\n[1]: https://a.b\n', valid))
    .toEqual(['Có ', { n: 1 }, '.\n```js\nconst a = [1, 2]\n```\nDùng `arr [2]` nhé ', { n: 2 }, '.\n[1]: https://a.b\n'])
})
