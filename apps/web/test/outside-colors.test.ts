// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

// Trang ngoài app (HTML do API dựng, khung chat nhúng, hai trang desktop) không nạp được tokens.css nên chép giá trị; so lại ở đây.
const read = (f: string) => readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8')
const tokens = read('apps/web/src/styles/tokens.css')
const esc = (s: string) => s.replace(/[[\]().*+?^$|\\]/g, '\\$&')
const HEX = /#[0-9a-f]{3,8}\b/gi
const vars = (css: string) => Object.fromEntries([...css.matchAll(/(?<![\w-])(--[\w-]+)\s*:\s*([^;{}]+?)\s*(?=[;}])/g)].map((m) => [m[1]!, m[2]!]))
const block = (sel: string) => tokens.match(new RegExp(`(?:^|\\n)${esc(sel)} \\{[^}]*\\}`))?.[0] ?? ''
const dark = vars(block(':root'))
const light = { ...dark, ...vars(block(':root[data-theme="light"]')) }
const value = (theme: Record<string, string>, name: string): string => {
  const v = theme[name]!
  const alias = /^var\((--[\w-]+)\)$/.exec(v ?? '')?.[1]
  return alias ? value(theme, alias) : v
}
/** Màu nhấn mặc định của widget: chủ kênh đổi được, không thuộc tokens.css. */
const WIDGET_ACCENT = '#0f5fc2'

const serve = /export const STYLE = `([^`]*)`/.exec(read('apps/api/src/apps/serve.ts'))?.[1] ?? ''
const widget = read('apps/channels/static/frame.css')
const desktop = ['apps/desktop/static/error.html', 'apps/desktop/static/switch-server.html']
const sheets: [string, string][] = [['serve.ts', serve], ['frame.css', widget],
  ...desktop.map((f): [string, string] => [f, /<style>([\s\S]*?)<\/style>/.exec(read(f))?.[1] ?? ''])]

test('mọi mã màu ở trang ngoài app có trong tokens.css', () => {
  const known = new Set((tokens.match(HEX) ?? []).map((h) => h.toLowerCase()))
  for (const [name, css] of sheets) {
    expect(css.length, name).toBeGreaterThan(100)
    const extra = (css.match(HEX) ?? []).filter((h) => !known.has(h.toLowerCase()) && !(name === 'frame.css' && h === WIDGET_ACCENT))
    expect(extra, name).toEqual([])
    expect(css.match(/(?:rgba?|hsla?)\(/g), name).toBeNull()
  }
  // Ngoài <style> của trang desktop, chỉ dấu Aris (<svg>) được mang mã màu.
  for (const f of desktop) expect(read(f).replace(/<style>[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>/g, '').match(HEX), f).toBeNull()
})

test('biến chép sang giữ đúng giá trị của token cùng tên, đúng bản sáng tối', () => {
  for (const [name, css] of sheets) {
    const [base, night] = css.split('@media (prefers-color-scheme:dark)')
    // Widget chỉ có bản sáng.
    if (name === 'frame.css') expect(night).toBeUndefined()
    for (const [part, theme] of name === 'frame.css' ? [[base!, light] as const] : [[base!, light] as const, [night!, dark] as const]) {
      const own = Object.entries(vars(/:root ?\{[^}]*\}/.exec(part)?.[0] ?? ''))
      expect(own.length, name).toBeGreaterThan(3)
      for (const [k, v] of own) {
        // --accent, --tint của widget theo màu chủ kênh.
        if (name === 'frame.css' && ['--accent', '--tint', '--tint-ink'].includes(k)) continue
        expect(v, `${name} ${k}`).toBe(value(theme, k))
      }
    }
  }
})

test('widget: chữ trên nền tint đạt 4,5 với màu nhấn mặc định và vài màu vừa đủ cho chữ trắng', () => {
  const rgb = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
  const mix = (a: string, b: string, part: number) => rgb(a).map((v, i) => v * part + rgb(b)[i]! * (1 - part))
  const lum = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i]!, 0)
  const contrast = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
  expect(widget).toContain('color-mix(in srgb, var(--accent) 12%, var(--sheet-bg))')
  expect(widget).toContain('color-mix(in srgb, var(--accent) 75%, var(--text))')
  for (const accent of [WIDGET_ACCENT, '#767676', '#c4242a', '#17693f']) {
    expect(contrast(mix(accent, value(light, '--text'), 0.75), mix(accent, value(light, '--sheet-bg'), 0.12)), accent).toBeGreaterThanOrEqual(4.5)
  }
})
