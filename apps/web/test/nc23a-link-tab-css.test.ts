// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (f: string) => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')

test('.sd-link có hover gạch chân, focus-visible rõ, disabled không gạch chân', () => {
  const css = read('session.css')
  expect(css).toMatch(/\.sd-link:hover:not\(:disabled\)\s*\{[^}]*text-decoration:\s*underline/)
  expect(css).toMatch(/\.sd-link:focus-visible\s*\{[^}]*outline:\s*2px/)
  expect(css).toMatch(/\.sd-link:disabled\s*\{[^}]*text-decoration:\s*none/)
})

test('.dr-tab: hover chỉ đổi màu chữ, không có nền như tab đang chọn', () => {
  const css = read('thread.css')
  const hover = css.match(/\.dr-tab:hover[^{]*\{([^}]*)\}/)![1]!
  expect(hover).not.toMatch(/background/)
  expect(css).toMatch(/\.dr-tab\[aria-selected="true"\]\s*\{[^}]*background:\s*var\(--raised\)/)
})
