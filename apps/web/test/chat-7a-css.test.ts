// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('Vịnh chat: tin bot không khung, tin người có nền bo --r-card; ô nhắn nền tấm; dải thao tác nổi mờ 120ms', () => {
  const css = read('aris.css')
  expect(block(css, '.msg')).toMatch(/border-radius:\s*var\(--r-card\);/)
  expect(block(css, '.msg.bot')).toMatch(/max-width:\s*100%;\s*padding:\s*0;\s*background:\s*none;/)
  expect(block(css, '.msg.user')).toMatch(/background:\s*var\(--bubble-user\);/)
  expect(block(css, '.msg.user')).toMatch(/--faint:\s*var\(--muted\);/)
  expect(block(css, '.msg-row .msg.bot')).toMatch(/max-width:\s*100%;/)
  expect(read('app.css')).not.toMatch(/\.msg\.user/)
  expect(block(css, '.composer')).toMatch(/background:\s*var\(--sheet-bg\);/)
  const acts = block(css, '.msg-actions')
  expect(acts).toMatch(/box-shadow:\s*var\(--shadow-float\);/)
  expect(acts).toMatch(/transition:\s*opacity var\(--t-fast\) var\(--ease-out\);/)
})

test('Vịnh nút chính phẳng: không bóng', () => {
  for (const sel of ['.send', '.btn-primary']) {
    const rule = block(read('aris.css'), sel)
    expect(rule, sel).not.toBe('')
    expect(rule, sel).not.toMatch(/box-shadow/)
  }
})

test('Vịnh thẻ đang chờ: nền --card-raised, bo --r-card, viền đậm --shadow-wait; vào bằng card-in không giữ transform', () => {
  const css = read('computer.css')
  for (const sel of ['.apv', 'article.need']) {
    const card = block(css, sel)
    expect(card, sel).toMatch(/background:\s*var\(--card-raised\);/)
    expect(card, sel).toMatch(/border-radius:\s*var\(--r-card\);/)
    expect(card, sel).toMatch(/box-shadow:\s*var\(--shadow-wait\);/)
  }
  expect(block(css, '.apv, article.need, .flt-card, .sk-card, .brc')).toMatch(/animation:\s*card-in var\(--t-panel\) var\(--ease-out\) backwards;/)
})

test('7A ngăn bot: khối bo --r-card; nút phụ trong ngăn là viên xám không viền', () => {
  const css = read('aris.css')
  expect(block(css, '.block')).toMatch(/border-radius:\s*var\(--r-card\);/)
  expect(block(css, '.panel .ghost')).toMatch(/border-color:\s*transparent;[^}]*background:\s*var\(--raised\);/)
})

test('7A nhóm: dải chuyển việc bo --r-card, linh vật chồng có viền màu tấm, hộp Nhóm mới bo --r-block; ô linh vật đang chọn có vòng 2px', () => {
  const g = read('group.css')
  expect(block(g, '.handoff')).toMatch(/border-radius:\s*var\(--r-card\);/)
  expect(block(g, '.g-stack .mascot:not(:first-child) svg')).toMatch(/filter:\s*drop-shadow\(2px 0 0 var\(--sheet-bg\)\)/)
  expect(block(g, '.ng')).toMatch(/border-radius:\s*var\(--r-block\);/)
  expect(block(read('app.css'), '.mascot-grid button[aria-pressed="true"]')).toMatch(/box-shadow:\s*inset 0 0 0 2px var\(--text\);/)
})

test('Vịnh: thẻ đang chờ người (flt-card, câu hỏi còn lựa chọn) nền --card-raised, --shadow-wait; thẻ thông tin và dải báo không viền', () => {
  const css = read('aris.css')
  for (const sel of ['.flt-card', '.card:has(> .options)']) {
    const b = block(css, sel)
    expect(b, sel).toMatch(/background:\s*var\(--card-raised\);/)
    expect(b, sel).toMatch(/box-shadow:\s*var\(--shadow-wait\);/)
    expect(b, sel).toMatch(/padding:\s*16px;/)
  }
  for (const [f, sel] of [['thread.css', '.dr-card'], ['thread.css', '.readonly-bar'], ['thread.css', '.sealed-notice'], ['group.css', '.g-running'], ['group.css', '.g-confirm'], ['group.css', '.group-made'], ['session.css', '.sd-note']] as const) {
    const b = block(read(f), sel)
    expect(b, sel).toMatch(/background:\s*var\(--surface\);/)
    expect(b, sel).not.toMatch(/box-shadow|border:\s*1px/)
  }
  expect(block(css, '.reply-bar')).not.toMatch(/box-shadow/)
})

test('Vịnh: Hội thoại khách: tin người có nền, tin bot không khung', () => {
  const css = read('inbox.css')
  expect(block(css, '.inbox .ib-msg .msg')).toMatch(/border-radius:\s*var\(--r-card\);/)
  expect(block(css, '.inbox .ib-msg .msg:is(.user, .bot)')).toMatch(/background:\s*var\(--bubble-user\);/)
  expect(block(css, '.inbox .ib-msg.from-bot .msg')).toMatch(/padding:\s*0;[^}]*background:\s*none;/)
  expect(css).not.toMatch(/--bubble-bot|color-mix/)
  const care = block(read('care.css'), '.care-card')
  expect(care).toMatch(/border-radius:\s*var\(--r-card\);[^}]*background:\s*var\(--card-raised\);[^}]*box-shadow:\s*var\(--shadow-wait\);/)
})

test('Vịnh: điện thoại, nút ô nhắn và nút dưới tin bấm được từ 44px', () => {
  const css = read('aris.css')
  const phone = css.slice(css.lastIndexOf('@media (max-width: 767px)'))
  expect(phone).toMatch(/\.composer :is\(\.icon-btn, \.send, \.cg-btn\) \{ min-width: 44px; min-height: 44px; \}/)
  expect(phone).toMatch(/\.msg-actions \.icon-btn \{ min-width: 44px; min-height: 44px; \}/)
})
