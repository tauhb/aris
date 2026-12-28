// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// Dòng "Đã cho phép <đường dẫn dài>" không được nới rộng cả cột chat (lane là grid cột auto).
test('dòng đã duyệt không đóng góp bề rộng nội dung cho transcript', () => {
  const css = readFileSync(new URL('../src/styles/computer.css', import.meta.url), 'utf8')
  const rule = css.match(/\.apv-done \{[^}]*\}/)?.[0] ?? ''
  expect(rule).toMatch(/contain:\s*inline-size/)
})

// Thẻ duyệt có đường dẫn dài không được kéo cột chat rộng hơn khung.
test('lane chat giới hạn cột theo khung, không theo nội dung', () => {
  const css = readFileSync(new URL('../src/styles/aris.css', import.meta.url), 'utf8')
  expect(css.match(/\.lane \{[^}]*\}/)?.[0] ?? '').toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/)
})

// Nhóm chat: thẻ nằm trong hàng tin co theo nội dung (justify-items: start). Dòng có contain: inline-size thì không có bề rộng nội dung,
// nên phải kéo giãn hết hàng, kẻo "Đã cho phép …" bị bóp còn một cột chữ (bản vẽ ket-noi nhom-*).
test('dòng đã duyệt và khung bọc nó kéo giãn hết hàng tin', () => {
  const css = readFileSync(new URL('../src/styles/computer.css', import.meta.url), 'utf8')
  expect(css.match(/\.apv-done \{[^}]*\}/)?.[0] ?? '').toMatch(/justify-self:\s*stretch/)
  expect(css).toMatch(/\.msg-row > :has\(> \.apv-done\) \{\s*justify-self:\s*stretch;\s*\}/)
})

// Ngăn bot → Kết nối dùng chung: dòng "<người> gắn · <tài khoản>" được xuống hàng, không cắt tên người gắn.
test('dòng kết nối dùng chung trong ngăn bot xuống hàng được', () => {
  const css = readFileSync(new URL('../src/styles/connections.css', import.meta.url), 'utf8')
  expect(css.match(/\.bkn \.kn-sub\.wrap \{[^}]*\}/)?.[0] ?? '').toMatch(/white-space:\s*normal/)
})

// Cài đặt ở màn 390px:
test('màn hẹp: gạch dưới gắn với mục đang chọn (aria-current), không phải nút đầu tiên', () => {
  const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8')
  const mobile = css.slice(css.lastIndexOf('@media (max-width: 767px)'))
  expect(mobile).toMatch(/\.settings-nav button\[aria-current="page"\] \{[^}]*box-shadow:\s*inset 0 -2px 0 var\(--text\)/)
})
