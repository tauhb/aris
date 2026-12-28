// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('7A Cài đặt: hộp bo --r-block, mục đang chọn nền --active; điện thoại toàn màn có thanh đầu 48px', () => {
  const css = read('app.css')
  expect(block(css, '.settings')).toMatch(/border-radius:\s*var\(--r-block\);/)
  expect(block(css, '.settings-nav button[aria-current="page"]')).toMatch(/background:\s*var\(--active\);/)
  const phone = css.slice(css.lastIndexOf('@media (max-width: 767px)'))
  expect(block(phone, '.settings-top')).toMatch(/height:\s*48px;/)
  expect(block(phone, '.settings-overlay')).toMatch(/padding:\s*0;/)
})

test('7A Cài đặt: khối danh sách thống nhất bo --r-card, không viền', () => {
  for (const [f, sel] of [['approvals.css', '.apm-list'], ['memory.css', '.mem-table'], ['secrets.css', '.sc-box'], ['computer.css', '.cmp-mach']] as const) {
    const b = block(read(f), sel)
    expect(b, sel).toMatch(/border:\s*0;/)
    expect(b, sel).toMatch(/border-radius:\s*var\(--r-card\);/)
  }
})

test('7A đăng nhập: khối trên một tấm bo --r-block cạnh 1px trên khung, không bóng', () => {
  const css = read('app.css')
  expect(block(css, '.auth')).toMatch(/background:\s*var\(--frame\);/)
  const card = block(css, '.auth-card')
  expect(card).toMatch(/background:\s*var\(--sheet-bg\);/)
  expect(card).toMatch(/border:\s*1px solid var\(--border\);/)
  expect(card).toMatch(/border-radius:\s*var\(--r-block\);/)
  expect(card).not.toMatch(/box-shadow/)
})

test('7A máy tính: nút thanh trên là viên xám không viền; dock gạch dưới 2px; lịch việc: hộp --shadow-dialog bo --r-block, kiểu trigger gạch dưới', () => {
  const pc = read('computer.css')
  expect(block(pc, '.pc-bar .ghost')).toMatch(/border-color:\s*transparent;[^}]*background:\s*var\(--raised\);/)
  expect(block(pc, '.pc-dock button[aria-pressed="true"]')).toMatch(/box-shadow:\s*inset 0 -2px 0 var\(--text\);/)
  // Gạch dưới thẳng: nút dock bo 999 làm bóng inset cong thành chữ U (thấy ở ảnh sau/may-tinh).
  expect(block(pc, '.pc-dock button')).toMatch(/border-radius:\s*0;/)
  const rt = read('routines.css')
  expect(block(rt, '.rt-editor')).toMatch(/border-radius:\s*var\(--r-block\);[^}]*box-shadow:\s*var\(--shadow-dialog\);/)
  expect(block(rt, '.rt-kinds button[aria-pressed="true"]')).toMatch(/box-shadow:\s*inset 0 -2px 0 var(\(--text\));/)
})
