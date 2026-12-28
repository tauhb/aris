import { expect, test } from 'vitest'
import { chunkText, speakableText } from '../src/lib/speech/text.ts'

const F = '`'.repeat(3)

test('bỏ ký hiệu markdown, mỗi dòng thành một câu', () => {
  expect(speakableText('# Kết quả\n- **Đơn A** trễ\n- _Đơn B_ xong')).toBe('Kết quả. Đơn A trễ. Đơn B xong.')
})
test('khối code đọc thành "đoạn mã", code trong dòng giữ chữ', () => {
  expect(speakableText(`Chạy lệnh \`ls\` rồi:\n${F}bash\nrm -rf x\n${F}\nxong`)).toBe('Chạy lệnh ls rồi: đoạn mã. xong.')
})
test('link đọc chữ hiển thị, địa chỉ trần thành "đường dẫn", ảnh bỏ', () => {
  expect(speakableText('Xem [báo cáo](https://a.vn/x) và https://b.vn/y ![ảnh](z.png)')).toBe('Xem báo cáo và đường dẫn.')
})
test('bảng: bỏ dòng kẻ, ô cách bằng dấu phẩy', () => {
  expect(speakableText('| Tên | Số |\n|---|---|\n| An | 3 |')).toBe('Tên, Số. An, 3.')
})
test('chỉ có code thì còn "đoạn mã"; chuỗi trắng thành rỗng', () => {
  expect(speakableText(`${F}\nx\n${F}`)).toBe('đoạn mã.')
  expect(speakableText('   ')).toBe('')
})
test('chia đoạn theo câu, không quá max, giữ nguyên chữ', () => {
  const s = 'Câu một ngắn. Câu hai cũng ngắn! Câu ba hỏi? Câu bốn.'
  const parts = chunkText(s, 30)
  expect(parts.every((p) => p.length <= 30)).toBe(true)
  expect(parts.join(' ')).toBe(s)
})
test('không cắt giữa số, phiên bản, tên tệp', () => {
  const s = 'Doanh thu 1.000.000 đồng, bản v1.2.3 trong index.ts tăng 3.5 lần. Xong.'
  expect(chunkText(s, 200)).toEqual([s])
  expect(chunkText(s, 70)).toEqual(['Doanh thu 1.000.000 đồng, bản v1.2.3 trong index.ts tăng 3.5 lần.', 'Xong.'])
})
test('câu dài hơn max bị cắt theo từ', () => {
  const s = `${'chữ '.repeat(80).trim()}.`
  const parts = chunkText(s, 50)
  expect(parts.length).toBeGreaterThan(1)
  expect(parts.every((p) => p.length <= 50)).toBe(true)
  expect(parts.join(' ')).toBe(s)
})
