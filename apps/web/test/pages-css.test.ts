// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('GĐ 7 P1 khuôn trang: gốc display contents; cột ô 1 suốt hai hàng; nội dung ô 2 có hàng thanh trên --topbar', () => {
  const css = read('pages.css')
  expect(block(css, '.pg')).toMatch(/display:\s*contents;/)
  expect(block(css, '.pg > .pg-col')).toMatch(/grid-column:\s*1;\s*grid-row:\s*1 \/ -1;/)
  expect(block(css, '.pg > .pg-main')).toMatch(/grid-column:\s*2;\s*grid-row:\s*1 \/ -1;[^}]*grid-template-rows:\s*var\(--topbar\) minmax\(0, 1fr\);/)
  expect(block(css, '.pg-row')).toMatch(/min-height:\s*40px;[^}]*border-radius:\s*var\(--r-control\);/)
  expect(block(css, '.pg-row[aria-current="page"]')).toMatch(/background:\s*var\(--active\);/)
  expect(block(css, '.pg-top')).toMatch(/padding:\s*0 20px 0 28px;/)
  expect(block(css, '.pg-body')).toMatch(/padding:\s*24px 28px 48px;/)
})

test('GĐ 7 P1 khuôn trang điện thoại: đã chọn mục thì ẩn cột; thanh trên xuống hàng cho nút; nạp pages.css sau frame.css', () => {
  const css = read('pages.css')
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(block(phone, '.app:not([data-phone-list]) .pg > .pg-col')).toMatch(/display:\s*none;/)
  expect(block(phone, '.pg-acts')).toMatch(/width:\s*100%;/)
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  expect(main.indexOf("import './styles/pages.css'")).toBeGreaterThan(main.indexOf("import './styles/frame.css'"))
})

test('GĐ 7 P1 khuôn trang: dòng phạm vi co trước tên; điện thoại có mũi tên cuối dòng, ô chữ space 32px như linh vật', () => {
  const css = read('pages.css')
  expect(block(css, '.pg-head .scope')).toMatch(/flex:\s*0 4 auto;[^}]*text-overflow:\s*ellipsis;/)
  expect(block(css, '.pg-row > .pg-row-go')).toMatch(/display:\s*none;/)
  // .sub chung (activity.css) là display: grid, rộng 640: dòng phụ của cột phải về block mới có dấu …
  expect(block(css, '.pg-row .sub')).toMatch(/display:\s*block;\s*width:\s*auto;[^}]*text-overflow:\s*ellipsis;/)
  const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
  expect(block(phone, '.pg-row > .pg-row-go')).toMatch(/display:\s*block;/)
  expect(block(phone, '.pg-row > .space-ic')).toMatch(/width:\s*32px;\s*height:\s*32px;/)
})

test('GĐ 7 P1 Lịch việc điện thoại: khối Lịch lên đầu, lịch sử mỗi lượt một dòng', () => {
  const css = read('routines.css')
  const phone = css.slice(css.indexOf('/* Điện thoại (bản vẽ DtLichViecChiTiet)'))
  expect(block(phone, '.rtp-main, .rtp-side')).toMatch(/display:\s*contents;/)
  expect(block(phone, '.rtp-side > .block:first-child')).toMatch(/order:\s*-1;/)
  expect(block(phone, '.rtp-hist .rt-hrow > :nth-child(2), .rtp-hist .rt-hrow > :nth-child(3)')).toMatch(/display:\s*none;/)
})

test('GĐ 7 P1 Lịch việc: bảng lịch sử co theo khối, cột Kết quả không xuống dòng', () => {
  const css = read('routines.css')
  expect(block(css, '.rtp-hist .rt-hrow')).toMatch(/grid-template-columns:\s*minmax\(0, 1\.6fr\) minmax\(0, 1fr\) minmax\(0, 1fr\) 140px 36px;/)
  expect(block(css, '.rtp-hist .rt-hrow > :nth-child(4)')).toMatch(/white-space:\s*nowrap;\s*overflow:\s*hidden;/)
})

test('Vịnh đợt 2: việc đang chờ dùng khung thẻ chờ, thông tin trên --surface không viền; thẻ sống không bọc khung hai lớp', () => {
  const css = read('today.css')
  expect(block(css, '.today-late')).toMatch(/background:\s*var\(--card-raised\);\s*box-shadow:\s*var\(--shadow-wait\);/)
  expect(css).toMatch(/\.today-hl, \.today-work \{[^}]*background:\s*var\(--surface\);/)
  expect(css).toMatch(/\.today-hl li \+ li, \.today-work li \+ li \{\s*border-top:\s*1px solid var\(--rule\);/)
  expect(css).not.toMatch(/\.today-card\.live \{[^}]*background/)
  expect(block(css, '.wait-handled')).not.toMatch(/background/)
})

test('Vịnh đợt 2: thông báo không sọc màu cạnh, không làm mờ cả dòng; khối nằm yên không bóng', () => {
  const css = read('notifications.css')
  expect(css).not.toMatch(/border-left|inset \d+px 0/)
  expect(css).not.toMatch(/\.nt-row\.resolved \{[^}]*opacity/)
  expect(block(css, '.nt-title')).toMatch(/font-weight:\s*500;/)
  for (const [f, sel] of [['today.css', '.today-sug'], ['memory-log.css', '.mem-card'], ['memory.css', '.mem-table']] as const) expect(read(f), sel).not.toMatch(new RegExp(`${esc(sel)} \\{[^}]*box-shadow`))
})

test('Vịnh đợt 2: dưới 768px các trang việc trong ngày và trí nhớ có vùng bấm 44px', () => {
  for (const f of ['pages.css', 'today.css', 'notifications.css', 'routines.css', 'memory.css', 'memory-log.css', 'memory-review.css']) {
    const phone = [...read(f).matchAll(/@media \(max-width: 767px\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n')
    expect(phone, f).toMatch(/min-height:\s*44px|inset:\s*-1[23]px/)
  }
})
