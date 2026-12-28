// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('GĐ 7 P2 bảng ⌘K: rộng 640, bo --r-block; dòng 44px; dòng đang chọn nền --active; lớp phủ cách trên 120px', () => {
  const css = read('palette.css')
  expect(block(css, '.cmdk')).toMatch(/width:\s*640px;/)
  expect(block(css, '.cmdk')).toMatch(/border-radius:\s*var\(--r-block\);/)
  expect(block(css, '.cmdk')).toMatch(/box-shadow:\s*var\(--shadow-dialog\);/)
  expect(block(css, '.cmdk-overlay')).toMatch(/padding:\s*120px 16px 16px;/)
  expect(block(css, '.cmdk-top')).toMatch(/height:\s*56px;/)
  expect(block(css, '.cmdk-op')).toMatch(/height:\s*44px;/)
  expect(block(css, '.cmdk-op[aria-selected="true"]')).toMatch(/background:\s*var\(--active\);/)
  expect(block(css, '.cmdk-none')).toMatch(/height:\s*120px;/)
  expect(block(css, '.cmdk-foot')).toMatch(/height:\s*40px;/)
})

test('GĐ 7 P2 bảng ⌘K điện thoại: nút Quay lại hiện, không chân bảng, bảng không bo; nạp palette.css sau pages.css', () => {
  const css = read('palette.css')
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(block(phone, '.cmdk-back')).toMatch(/display:\s*flex;/)
  expect(block(phone, '.cmdk-foot')).toMatch(/display:\s*none;/)
  expect(block(phone, '.cmdk')).toMatch(/border-radius:\s*0;/)
  expect(block(phone, '.cmdk-op')).toMatch(/min-height:\s*52px;/)
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  expect(main.indexOf("import './styles/palette.css'")).toBeGreaterThan(main.indexOf("import './styles/pages.css'"))
})

test('GĐ 7 P2 nút Tìm nhanh ở tiêu đề: ẩn ngoài điện thoại; ≤ 767 là 44×44, icon 22, sát phải', () => {
  const css = read('palette.css')
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(block(css.slice(0, css.indexOf('@media (max-width: 767px)')), '.cmdk-open')).toMatch(/display:\s*none;/)
  expect(block(phone, '.cmdk-open')).toMatch(/display:\s*flex;\s*width:\s*44px;\s*height:\s*44px;\s*margin-left:\s*auto;/)
  expect(block(phone, '.cmdk-open .i')).toMatch(/width:\s*22px;\s*height:\s*22px;/)
})
