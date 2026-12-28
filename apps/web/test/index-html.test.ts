// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!

/** Chạy đúng đoạn chống nháy trong index.html với trình duyệt giả. */
function run(path: string, o: { saved?: Record<string, string>; light?: boolean; reduced?: boolean; blocked?: boolean } = {}) {
  const dataset: Record<string, string> = {}
  const storage = { getItem: (k: string) => { if (o.blocked) throw new Error('blocked'); return o.saved?.[k] ?? null } }
  const matchMedia = (q: string) => ({ matches: q.includes('reduced') ? !!o.reduced : !!o.light })
  const document = { documentElement: { dataset }, querySelector: () => null }
  new Function('document', 'localStorage', 'matchMedia', 'location', script)(document, storage, matchMedia, { pathname: path })
  return dataset
}

test('người đã chọn giữ nguyên, người mới và giá trị lạ theo máy', () => {
  expect(run('/app', { saved: { 'aris.theme': 'dark' }, light: true }).theme).toBe('dark')
  expect(run('/app', { light: true }).theme).toBe('light')
  expect(run('/app', { saved: { 'aris.theme': 'x' } }).theme).toBe('dark')
  expect(run('/app', { blocked: true, light: true }).theme).toBe('light')
})

test('trang chia sẻ (đường mới và đường cũ) theo máy, không đọc lựa chọn đã lưu', () => {
  for (const p of ['/share/abc', '/chia-se/abc']) expect(run(p, { saved: { 'aris.theme': 'dark' }, light: true }).theme, p).toBe('light')
})

test('hiệu ứng: mặc định vừa phải, giữ lựa chọn, giảm chuyển động thì tắt', () => {
  expect(run('/app').motion).toBe('normal')
  expect(run('/app', { saved: { 'aris.motion': 'full' } }).motion).toBe('full')
  expect(run('/app', { saved: { 'aris.motion': 'full' }, reduced: true }).motion).toBe('off')
})

test('không gọi Google Fonts: chữ Inter tự lưu', () => {
  const dir = new URL('../src/styles/', import.meta.url)
  const all = [html, ...readdirSync(dir).map((f) => readFileSync(new URL(f, dir), 'utf8'))].join('\n')
  expect(all).not.toMatch(/fonts\.(googleapis|gstatic)\.com/)
  for (const m of all.matchAll(/url\("\/(fonts\/[^"]+)"\)/g)) expect(readFileSync(new URL(`../public/${m[1]}`, import.meta.url)).length, m[1]).toBeGreaterThan(1000)
})
