// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const dir = new URL('../src/styles/', import.meta.url)

const NAMED = 'white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver|navy|teal'
/** Mã màu và số bo góc viết thẳng trong một tệp CSS. Bỏ qua comment, url(), mask; hsl()/rgb() lấy từ var() thì được. */
function literals(css: string): string[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, 'url()').replace(/(?:-webkit-)?mask(?:-image)?:[^;}]*/g, '')
  const out: string[] = []
  for (const m of clean.matchAll(/([-\w]+)\s*:\s*([^;{}]+)(?=[;}])/g)) {
    const prop = m[1]!, value = m[2]!
    out.push(...(value.match(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\((?!\s*var\()[^)]*\)/g) ?? []))
    out.push(...(value.match(new RegExp(`(?<![-\\w])(?:${NAMED})(?![-\\w])`, 'g')) ?? []))
    if (/^border(-[a-z]+)*-radius$/.test(prop)) out.push(...(value.replace(/var\([^)]*\)|50%|inherit/g, '').match(/[\d.]*[1-9][\d.]*(px|r?em|%)/g) ?? []))
  }
  return out
}

test('bộ quét bắt được mã màu và số bo góc, bỏ qua var(), 0, 50%, url và comment', () => {
  expect(literals('.a { color: #fff; border-radius: 8px 0; background: rgba(0, 0, 0, .5); border-color: white }')).toEqual(['#fff', '8px', 'rgba(0, 0, 0, .5)', 'white'])
  expect(literals('/* #fff */ .a { color: var(--text); border-radius: 50% 0 var(--r-chip); white-space: nowrap; background: hsl(var(--h) 60% 70%) url(#a) }')).toEqual([])
})

test('CSS ngoài tokens.css không viết thẳng mã màu và số bo góc', () => {
  const found = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.css') && f !== 'tokens.css')
    .map((f) => [f, literals(readFileSync(new URL(f, dir), 'utf8')).length] as const).filter(([, n]) => n > 0))
  expect(found).toEqual({})
})
