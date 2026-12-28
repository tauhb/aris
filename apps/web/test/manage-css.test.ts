// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = readFileSync(new URL('../src/styles/manage.css', import.meta.url), 'utf8')
const rule = (sel: string) => css.match(new RegExp(`${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*\\}`))?.[0] ?? ''

// Bản vẽ quan-ly-bot hướng A: menu ⋯ của ngăn bot thành bảng dưới trên điện thoại, có tên bot và nút Đóng; máy tính ẩn hai phần đó.
test('menu ⋯ của ngăn bot: bảng dưới trên điện thoại, máy tính ẩn tên và nút Đóng', () => {
  expect(rule('.bot-more-head, .float-menu .bot-more-close')).toMatch(/display:\s*none/)
  const phone = css.slice(css.indexOf('@media (max-width: 640px) {\n  .float-menu.bot-more'))
  expect(phone).toMatch(/\.float-menu\.bot-more \{[^}]*bottom:\s*8px/)
  expect(phone).toMatch(/\.float-menu \.bot-more-close \{[^}]*display:\s*block/)
  expect(css).toMatch(/\.panel:has\(> \.bot-tabs\) \{[^}]*flex-direction:\s*column/)
})

// Ngăn đóng phải ẩn: luật cột flex chỉ áp khi ngăn mở, kẻo thắng `.work > .panel { display: none }` và ngăn hiện dưới khung chat.
test('cột flex của ngăn bot chỉ áp khi ngăn đang mở', () => {
  const flex = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^}]*display:\s*flex;\s*flex-direction:\s*column[^}]*\}/g)].map((m) => m[1]!.trim()).filter((s) => s.includes('.bot-tabs'))
  expect(flex.length).toBeGreaterThan(0)
  for (const sel of flex) expect(sel).toMatch(/^\.app\[data-panel-open\] \.work > \.panel:has\(> \.bot-tabs\)$/)
})

// Bước 2 của Nhập bot: linh vật giữ cỡ 34, không bị luật giãn của khối tên kéo to ra.
test('linh vật ở đầu bước 2 Nhập bot không giãn', () => {
  const grow = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^}]*flex:\s*1[^}]*\}/g)].map((m) => m[1]!).filter((s) => s.includes('.imp-who'))
  expect(grow.length).toBeGreaterThan(0)
  for (const sel of grow) expect(sel).toMatch(/\.imp-who > span:not\(\.mascot\)/)
})

// Khối Quản lý bot cũ cuối tab Cài đặt đã chuyển vào menu ⋯: không còn lớp .bot-manage hay .bm-* ở đâu.
test('không còn khối Quản lý bot cũ trong ngăn bot', () => {
  const tsx = readFileSync(new URL('../src/shell/BotPanel.tsx', import.meta.url), 'utf8')
  expect(tsx).not.toMatch(/bot-manage|<BotManage/)
  const dir = new URL('../src/styles/', import.meta.url)
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.css'))) expect(readFileSync(new URL(f, dir), 'utf8')).not.toMatch(/\.bot-manage\b|\.bm-(card|row|txt|del|mem|exp|h)\b/)
})

test('nút Xoá hẳn ở Đã lưu trữ dùng bo góc của control, không số cứng', () => {
  expect(rule('.arc-del')).toMatch(/border-radius:\s*var\(--r-control\)/)
})
