// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// Bước 3 đợt 2, nhóm Nội dung (Skill, Kho, Trang App): khoá các quyết định của kế hoạch.
const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)\\s*${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''

test('Vịnh: ô nhập nền --ground, viền --control', () => {
  for (const [f, sel] of [['skills.css', '.skl-search'], ['skills.css', '.ske-field input, .ske-field textarea'], ['skills.css', '.skg-input'], ['apps.css', '.app-q, .app-sel'], ['kb.css', '.kb-try-form input, .kb-try-form select']] as const) {
    const b = block(read(f), sel)
    expect(b, sel).toMatch(/border: 1px solid var\(--control\);/)
    expect(b, sel).toMatch(/background: var\(--ground\);/)
  }
})

test('Vịnh: danh sách dài của Kho tách bằng một đường --rule, dòng không viền không nền thẻ', () => {
  const kb = read('kb.css')
  for (const list of ['.kb-hits', '.kb-chunks', '.kbg-list', '.fact-cards', '.kb-log-list']) {
    expect(block(kb, `${list} > li + li`), list).toContain('border-top: 1px solid var(--rule);')
  }
  for (const row of ['.kb-hit', '.kb-chunk', '.gap-card', '.fact-card', '.kb-log-run']) expect(block(kb, row), row).not.toMatch(/1px solid|var\(--card-in\)/)
})

test('Vịnh: thẻ chờ người dùng quyết dùng --card-raised và --shadow-wait', () => {
  for (const [f, sel] of [['apps.css', '.app-confirm'], ['kb.css', '.lib-card[aria-labelledby$="-pp"]:has(.lib-list)']] as const) {
    const b = block(read(f), sel)
    expect(b, sel).toContain('background: var(--card-raised);')
    expect(b, sel).toContain('box-shadow: var(--shadow-wait);')
  }
})

test('Vịnh: Trang App là lưới thẻ, ảnh thu nhỏ theo bề rộng thẻ; khung iframe giữ nền trang trắng', () => {
  const apps = read('apps.css')
  expect(block(apps, '.app-tbl')).toContain('repeat(auto-fill, minmax(min(260px, 100%), 1fr))')
  expect(apps).toContain('transform: scale(tan(atan2(100cqw, 1280px)));')
  for (const sel of ['.app-frame', '.app-thumb iframe']) expect(block(apps, sel), sel).toContain('background: var(--screen-paper);')
})

test('Vịnh: không sọc màu ở cạnh thẻ; bóng nổi chỉ cho menu, ngăn nổi, hộp thoại', () => {
  const floating = ['.skp', '.cite-panel', '.kb-log', '.lib-cite']
  for (const f of ['skills.css', 'kb.css', 'sources.css', 'apps.css']) {
    const css = read(f)
    expect(css, f).not.toMatch(/border-(left|inline-start)(-width)?:\s*[2-9]px/)
    for (const [, sel] of css.matchAll(/(?:^|\n)\s*([^{}\n]+?) \{[^}]*--shadow-(?:float|dialog)[^}]*\}/g)) expect(floating, `${f} ${sel}`).toContain(sel)
  }
})

test('390: vùng bấm từ 44px ở cả bốn tệp', () => {
  for (const f of ['skills.css', 'kb.css', 'sources.css', 'apps.css']) {
    expect(read(f).split('@media (max-width: 767px)').slice(1).join(''), f).toContain('min-height: 44px')
  }
})
