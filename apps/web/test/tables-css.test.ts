// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = readFileSync(new URL('../src/styles/tables.css', import.meta.url), 'utf8')
const rule = (sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''

test('Vịnh: tables.css không khai lại biến nhãn chọn, không còn biến riêng hay biến chưa định nghĩa', () => {
  expect(css).not.toMatch(/--tb-(blue|purple|orange|green|red|gray|yellow|pink)-(bg|fg):/)
  expect(css).not.toMatch(/--tb-(on|warn|lane|card|panel)-|--danger|--line\b/)
})

test('Vịnh: lưới có hàng đầu nền surface, ô đang chọn viền màu nhấn', () => {
  expect(rule('.tb-gr.head')).toContain('--tb-row-bg: var(--surface)')
  expect(rule('.tb-gr.head')).toContain('border-bottom: 1px solid var(--rule)')
  expect(rule('.tb-gc.sel')).toContain('var(--accent)')
})

test('Vịnh: bot vừa sửa là nền pha màu nhấn ở lưới, thẻ Kanban và thẻ điện thoại, không còn sọc trái', () => {
  for (const sel of ['.tb-gr.body.bot', '.tb-kcard.bot', '.tb-mcard.bot']) expect(rule(sel), sel).toContain('color-mix(in oklab, var(--accent) 14%')
  expect(css).not.toMatch(/border-left-(width|color)|inset 3px 0/)
})

test('Vịnh: làn nền surface, thẻ không bóng, chỉ thẻ đang kéo có bóng', () => {
  expect(rule('.tb-lane')).toContain('background: var(--surface)')
  expect(rule('.tb-lane')).toContain('border-radius: var(--r-card)')
  expect(rule('.tb-kcard')).toContain('background: var(--sheet-bg)')
  expect(rule('.tb-kcard')).not.toContain('box-shadow')
  expect(rule('.tb-kcard.dragging')).toContain('var(--shadow-float)')
})

test('Vịnh: khu Bot làm việc là khối surface, lúc chờ người thành thẻ chờ', () => {
  expect(rule('.tb-work')).toContain('background: var(--surface)')
  expect(rule('.tb-work:has(.tb-work-state[data-state="waiting"])')).toContain('box-shadow: var(--shadow-wait)')
})
