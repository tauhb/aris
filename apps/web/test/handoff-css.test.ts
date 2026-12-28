// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// Thẻ chuyển việc tóm tắt dài (bản vẽ tim-kiem-bieu-do nhom-*): khung co theo cột chat, tóm tắt cắt bằng dấu …, giờ ở mép phải.
// Lỗi cũ: thẻ đứng đầu cụm nằm trong .msg-row (grid cột auto, justify-items: start); bề rộng nhỏ nhất của dải flex
// tính cả tóm tắt không xuống dòng, nên cột của hàng nở theo chữ và cả cột chat cuộn ngang (e2e search-charts.spec.ts đo thật).
const css = readFileSync(new URL('../src/styles/group.css', import.meta.url), 'utf8')

test('thẻ chuyển việc không đóng góp bề rộng nội dung cho hàng tin', () => {
  expect(css.match(/\.handoff \{[^}]*\}/)?.[0] ?? '').toMatch(/contain:\s*inline-size/)
})

test('khung bọc thẻ chuyển việc trong hàng tin kéo giãn hết hàng', () => {
  expect(css).toMatch(/\.msg-row > :has\(> \.handoff\) \{\s*justify-self:\s*stretch;\s*\}/)
})

test('tóm tắt cắt bằng dấu …, giờ đẩy về mép phải', () => {
  const sum = css.match(/\.handoff-sum \{[^}]*\}/)?.[0] ?? ''
  expect(sum).toMatch(/text-overflow:\s*ellipsis/)
  expect(sum).toMatch(/white-space:\s*nowrap/)
  expect(css.match(/\.handoff time \{[^}]*\}/)?.[0] ?? '').toMatch(/margin-left:\s*auto/)
})
