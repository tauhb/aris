// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('Vịnh khung: thanh icon 64, khe và lề 8px trên --frame; cột danh sách 264; khối bo --r-block không viền không bóng', () => {
  const css = read('frame.css')
  const app = block(css, '.app'), sheet = block(css, '.shell-sheet')
  expect(app).toMatch(/grid-template-columns:\s*var\(--rail-w\) minmax\(0, 1fr\);/)
  expect(app).toMatch(/gap:\s*var\(--gap-block\);/)
  expect(app).toMatch(/padding:\s*var\(--gap-block\);/)
  expect(app).toMatch(/background:\s*var\(--frame\);/)
  expect(sheet).toMatch(/--list-w:\s*var\(--sidebar-width\);/)
  expect(sheet).not.toMatch(/border|box-shadow|background/)
  expect(block(css, '.shell-sheet > .work')).toMatch(/display:\s*contents;/)
  expect(css).toMatch(/border: 0; border-radius: var\(--r-block\); background: var\(--panel-bg\); \}/)
  // Khối phụ: thẻ sáng hơn nền.
  expect(css).toMatch(/--ground: var\(--panel-bg\); --surface: var\(--sheet-bg\); --card-in: var\(--sheet-bg\);/)
})

test('Vịnh thanh icon: nút 40×40 bo --r-rail, icon 20 nét 1.75, số nền --text, tên mục ở tooltip', () => {
  const css = read('frame.css')
  const btn = block(css, '.rail-btn')
  expect(btn).toMatch(/width:\s*40px;/); expect(btn).toMatch(/height:\s*40px;/); expect(btn).toMatch(/border-radius:\s*var\(--r-rail\);/)
  expect(block(css, '.rail svg.i, .tabbar svg.i')).toMatch(/width:\s*20px;[^}]*height:\s*20px;/)
  expect(read('aris.css')).toMatch(/\nsvg\.i \{[^}]*stroke-width:\s*1\.75;/)
  expect(block(css, '.rail-badge')).toMatch(/background:\s*var\(--text\);[^}]*color:\s*var\(--sheet-bg\);/)
  expect(block(css, '.tip')).toMatch(/position:\s*fixed;/)
})

test('Vịnh co giãn: chi tiết trượt đè có --shadow-dialog và lớp tối; 768–1023 cột danh sách trượt ra; điện thoại không bo, thanh dưới + vùng an toàn', () => {
  const css = read('frame.css')
  expect(block(css, '.app[data-panel-float] .shell-sheet > .work > .panel')).toMatch(/width:\s*min\(var\(--panel-float-width\)[^}]*box-shadow:\s*var\(--shadow-dialog\);/)
  expect(block(css, '.panel-scrim, .list-scrim')).toMatch(/background:\s*var\(--scrim\);/)
  expect(css).not.toMatch(/data-list="mini"/)
  const mid = css.slice(css.indexOf('@media (min-width: 768px) and (max-width: 1023px)'), css.indexOf('/* ---------- mức "Đầy đủ"'))
  expect(mid).toMatch(/visibility: hidden;/)
  expect(mid).toMatch(/\[data-list-drawer\][^{]*\{[^}]*visibility: visible;/)
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(block(phone, '.tabbar')).toMatch(/height:\s*calc\(var\(--tabbar\) \+ env\(safe-area-inset-bottom\)\);/)
  expect(phone).toMatch(/border-radius: 0; \}/)
  expect(read('tokens.css')).toMatch(/max-width: 767px\) \{ :root \{ --topbar: 60px; \} \}/)
})

test('7A: khung cũ đã bỏ (hàng logo, chân sidebar, nút menu, mốc 1180)', () => {
  const aris = read('aris.css')
  expect(aris).not.toMatch(/\n\.brand \{/)
  expect(aris).not.toMatch(/\.connectors \{/)
  expect(aris).not.toMatch(/\.menu-toggle/)
  expect(aris).not.toMatch(/max-width: 1180px/)
  expect(read('app.css')).not.toMatch(/\[data-nav-open\]/)
})

test('review 7A: đầu cột khung dùng .col-head, không đè .list-head (nhãn nhóm Catalog Models)', () => {
  const css = read('frame.css')
  expect(css).not.toMatch(/\.list-head\b/)
  expect(block(css, '.col-head')).toMatch(/height:\s*56px;/)
  expect(read('inbox.css')).not.toMatch(/\.list-head\b/)
  expect(read('aris.css')).toMatch(/\n\.list-head \{ padding: 10px 12px 4px;/)
})

test('review 7A: mốc 900 cũ đã theo mốc mới; CSS chết đã gỡ', () => {
  expect(read('aris.css')).not.toMatch(/max-width: 900px/)
  expect(read('group.css')).not.toMatch(/max-width: 900px/)
  expect(read('frame.css')).not.toMatch(/\.shell-sheet > \.adm\b(?!-)/)
  expect(read('aris.css')).not.toMatch(/\n\.admin \{/)
})

test('review 7A: reduced motion — ngăn thông tin khách không trượt, chỉ mờ', () => {
  const css = read('inbox.css')
  const rm = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'))
  expect(rm).toMatch(/\.inbox \.ib-side, \.inbox \.ib-side\.open \{[^}]*transform:\s*none;/)
  expect(css).toMatch(/\.inbox \.ib-side \{[^}]*opacity:\s*0;[^}]*transition:[^}]*opacity/)
})
