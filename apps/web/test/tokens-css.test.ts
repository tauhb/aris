// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const dir = new URL('../src/styles/', import.meta.url)
const read = (f: string) => readFileSync(new URL(f, dir), 'utf8')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
/** Khối luật đầu tiên có đúng bộ chọn `sel` ở đầu dòng. */
const block = (css: string, sel: string) => css.match(new RegExp(`(?:^|\\n)${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''
const tokens = () => read('tokens.css')
const dark = () => block(tokens(), ':root')
const light = () => block(tokens(), ':root[data-theme="light"]')
const hex = (b: string, name: string): string => {
  const v = new RegExp(`(?:^|[\\s;{])${esc(name)}:\\s*([^;]+);`).exec(b)?.[1]?.trim()
  if (!v) throw new Error(`thiếu ${name}`)
  const alias = /^var\((--[\w-]+)\)$/.exec(v)?.[1]
  return alias ? hex(b, alias) : v
}
const lum = (h: string) => {
  const c = [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
}
const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
const THEMES = [['tối', dark], ['sáng', light]] as const

test('Vịnh: bảng màu của spec ở cả hai bản', () => {
  const rows: [string, string, string][] = [
    ['--frame', '#d9e8e5', '#080d0c'], ['--panel-bg', '#f3f8f7', '#121918'], ['--sheet-bg', '#ffffff', '#1a2221'],
    ['--active', '#d2e3e0', '#213230'], ['--border', '#dfe8e6', '#25302e'], ['--control', '#788b88', '#6d827e'],
    ['--text', '#10201f', '#eef4f3'], ['--muted', '#4d5f5d', '#a9b8b5'], ['--faint', '#5c6d6b', '#93a29f'],
    ['--accent', '#0b6468', '#5fd0c3'], ['--negative', '#a3261d', '#ff9a8d'],
  ]
  for (const [name, l, d] of rows) { expect(hex(light(), name), name).toBe(l); expect(hex(dark(), name), name).toBe(d) }
  for (const [theme, b] of THEMES) expect(hex(b(), '--primary'), theme).toBe(hex(b(), '--text'))
})

test('Vịnh: chữ đạt 4,5 trên mọi nền; viền ô nhập đạt 3 trên khối phụ và khối làm việc', () => {
  for (const [theme, b] of THEMES) {
    const t = b(), at = (fg: string, bg: string) => contrast(hex(t, fg), hex(t, bg))
    for (const fg of ['--text', '--muted', '--accent', '--negative', '--positive', '--warning']) {
      for (const bg of ['--panel-bg', '--sheet-bg', '--raised']) expect(at(fg, bg), `${theme} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const fg of ['--text', '--muted']) for (const bg of ['--frame', '--active']) expect(at(fg, bg), `${theme} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5)
    // Chữ mờ chỉ xét ba nền; trên khung và nền chọn đã đặt lại thành chữ phụ (test dưới).
    for (const bg of ['--panel-bg', '--sheet-bg', '--raised']) expect(at('--faint', bg), `${theme} faint/${bg}`).toBeGreaterThanOrEqual(4.5)
    for (const k of ['positive', 'negative', 'warning']) {
      expect(at(`--pill-${k}-ink`, `--pill-${k}-bg`), `${theme} pill ${k}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const [fg, bg] of [['--on-accent', '--accent'], ['--on-negative', '--negative'], ['--primary-ink', '--primary'], ['--primary-ink', '--primary-hover'], ['--tip-ink', '--tip-bg']] as const) {
      expect(at(fg, bg), `${theme} ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const bg of ['--panel-bg', '--sheet-bg']) expect(at('--control', bg), `${theme} control/${bg}`).toBeGreaterThanOrEqual(3)
  }
})

test('Vịnh: chữ mờ trên khung và nền đang chọn được đặt lại thành chữ phụ', () => {
  expect(tokens()).toMatch(/\.rail, \.desktop-update, :is\([^)]*\.bot-row[^)]*\)\[aria-current="page"\] \{ --faint: var\(--muted\); \}/)
})

test('Vịnh: thang bo góc và số đo khung; bí danh cũ đã gỡ', () => {
  const r = dark()
  for (const [k, v] of [['--r-block', '22px'], ['--r-rail', '14px'], ['--r-card', '12px'], ['--r-control', '10px'], ['--r-chip', '6px'], ['--r-pill', '999px'], ['--rail-w', '64px'], ['--sidebar-width', '264px'], ['--panel-width', '280px'], ['--gap-block', '8px']] as const) {
    expect(r, k).toContain(`${k}: ${v};`)
  }
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.css'))) {
    expect(read(f), f).not.toMatch(/--(?:r-sheet|r-float|radius-(?:card|inner|control)|shadow-button|pad)\b/)
  }
})

test('Vịnh: vòng focus ô nhập, dòng danh sách lùi vào trong, menu mở bằng pop-in', () => {
  const css = read('aris.css')
  expect(dark()).toMatch(/--focus-ring:\s*0 0 0 3px color-mix\(in oklab, var\(--accent\) 22%, transparent\);/)
  const f = block(css, ':is(input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select):focus-visible')
  expect(f).toMatch(/outline:\s*none;/); expect(f).toMatch(/border-color:\s*var\(--accent\);/); expect(f).toMatch(/box-shadow:\s*var\(--focus-ring\);/)
  expect(block(css, ':is(.bot-row, .group-row, .ib-row, .rail-btn):focus-visible')).toMatch(/outline-offset:\s*-2px;/)
  expect(block(css, '.menu, .float-menu, .acct-menu, .react-menu')).toMatch(/animation:\s*pop-in var\(--t-base\) var\(--ease-out\);/)
  expect(block(css, '.composer')).toMatch(/box-shadow:\s*var\(--shadow-composer\);/)
  expect(block(css, '.composer:focus-within')).toMatch(/box-shadow:\s*var\(--shadow-composer-focus\);/)
})

test('Vịnh: không còn bóng đen 30–60% viết thẳng ngoài tệp token', () => {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.css') && x !== 'tokens.css')) {
    const css = read(f).replace(/:root[^{]*\{[^}]*\}/g, '')
    expect(css.match(/(?:box-shadow|--plot-tip-shadow):[^;}]*rgba\(0,\s*0,\s*0,\s*\.[3-6]\d*\)/g) ?? [], f).toEqual([])
  }
})

test('Vịnh: màu khối mã bản sáng đủ 4,5 trên hai loại khối', () => {
  const colors = [...read('tokens.css').matchAll(/--code-[a-z]+:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]!)
  expect(colors.length).toBeGreaterThanOrEqual(8)
  for (const c of colors) for (const bg of [hex(light(), '--sheet-bg'), hex(light(), '--panel-bg')]) expect(contrast(c, bg), `${c} trên ${bg}`).toBeGreaterThanOrEqual(4.5)
})

test('Vịnh: --control chỉ làm viền, công tắc, chấm và thanh tiến độ, không làm nền dưới chữ', () => {
  for (const f of ['aris.css', 'admin.css', 'tables.css', 'thread.css', 'computer.css', 'kb.css']) {
    const bad = read(f).split('\n').filter((l) => /:hover[^{]*\{[^}]*background(-color)?:\s*var\(--control\)/.test(l))
    expect(bad, f).toEqual([])
  }
})

test('Vịnh: màu chuỗi biểu đồ đạt 3 trên nền thẻ ở cả hai bản', () => {
  for (const [theme, b] of THEMES) {
    for (let i = 1; i <= 6; i++) expect(contrast(hex(b(), `--plot-${i}`), hex(b(), '--surface')), `${theme} --plot-${i}`).toBeGreaterThanOrEqual(3)
  }
})
