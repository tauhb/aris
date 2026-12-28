// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('GĐ 7 P1 dọn sót 7A (c): < 768 ẩn nhãn nút thanh máy tính để hàng nút không xuống dòng', () => {
  const css = read('computer.css')
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(phone.length).toBeGreaterThan(0)
  expect(block(phone, '.pc-bar-end .pc-bar-l')).toMatch(/display:\s*none;/)
})

test('GĐ 7 P1 dọn sót 7A (e): ô chọn trong form bỏ giao diện hệ thống, mũi tên vẽ bằng nền — chữ thẳng lề trái với ô nhập', () => {
  const b = block(read('app.css'), ':is(.field, .rt-f, .sc-f, .src-auth) select:not([multiple])')
  expect(b).toMatch(/appearance:\s*none;/)
  expect(b).toMatch(/padding-right:\s*32px;/)
  expect(b).toMatch(/background-image:\s*url\("data:image\/svg\+xml/)
  expect(b).toMatch(/background-position:\s*right 10px center;/)
})

test('GĐ 7 P1 dọn sót 7A (f): activity.css dùng mốc 899px như các khung khác, không còn 900px', () => {
  const css = read('activity.css')
  expect(css).not.toMatch(/max-width:\s*900px/)
  expect(css).toMatch(/@media \(max-width: 899px\)/)
})
