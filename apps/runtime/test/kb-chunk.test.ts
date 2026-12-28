// apps/runtime/test/kb-chunk.test.ts
import { expect, test } from 'vitest'
import { chunkSections } from '../src/kb/chunk.ts'
import { EXTRACT_ERRORS } from '../src/kb/extract.ts'

/** Chuỗi từ khác nhau, dài khoảng `len` ký tự, không có dấu cách thừa ở hai đầu. */
const words = (len: number, tag: string): string => {
  let s = ''
  for (let i = 0; s.length < len; i++) s += (s ? ' ' : '') + `${tag}${i}`
  return s.slice(0, len).trimEnd()
}

test('tách theo tiêu đề, gắn heading, indexText có tiêu đề tài liệu', () => {
  const r = chunkSections([{ text: '# Nghỉ phép\nĐược 12 ngày.\n\n## Lương\nTrả ngày 5.', loc: {}, kind: 'prose' }], 'Sổ tay')
  expect(r.map((c) => [c.loc.heading, c.text])).toEqual([['Nghỉ phép', 'Được 12 ngày.'], ['Lương', 'Trả ngày 5.']])
  expect(r[1]!.indexText).toBe('Sổ tay — Lương — Trả ngày 5.')
})

test('ghép đoạn văn tới đích 1.200, không vượt 2.000, chồng lặp đúng 150 ký tự cắt ở ranh giới từ', () => {
  const text = Array.from({ length: 6 }, (_, k) => words(400, `p${k}w`)).join('\n\n')
  const r = chunkSections([{ text, loc: { page: 3 }, kind: 'prose' }], 'T')
  expect(r.length).toBeGreaterThan(1)
  for (const c of r) { expect(c.text.length).toBeLessThanOrEqual(2000); expect(c.loc.page).toBe(3) }
  expect(r[0]!.text.length).toBeGreaterThanOrEqual(1200)
  const tail = r[0]!.text.slice(-150)
  const sp = tail.indexOf(' ')
  const overlap = tail.slice(sp + 1)
  expect(sp).toBeGreaterThanOrEqual(0)
  expect(overlap.length).toBeGreaterThan(0)
  expect(overlap.length).toBeLessThanOrEqual(150)
  expect(tail.charAt(sp)).toBe(' ') // chồng bắt đầu đúng ở đầu một từ
  expect(r[1]!.text.startsWith(overlap)).toBe(true)
  expect(r[1]!.text.charAt(overlap.length)).toBe('\n')
})

test('đoạn sau quá lớn thì chồng lặp được rút gọn để vẫn không vượt 2.000', () => {
  const text = [words(1100, 'a'), words(1900, 'b')].join('\n\n')
  const r = chunkSections([{ text, loc: {}, kind: 'prose' }], 'T')
  expect(r.length).toBe(2)
  expect(r.every((c) => c.text.length <= 2000)).toBe(true)
  const lap = r[1]!.text.split('\n\n')[0]!
  expect(lap.length).toBeGreaterThan(0)
  expect(lap.length).toBeLessThanOrEqual(2000 - 1900 - 2)
  expect(r[0]!.text.endsWith(lap)).toBe(true)
})

test('đoạn văn quá dài tách theo câu, giữ đủ mọi câu; câu quá dài cắt cứng, không mất chữ', () => {
  const sentences = Array.from({ length: 80 }, (_, i) => `Câu số ${i} nói về chính sách.`)
  const r = chunkSections([{ text: sentences.join(' '), loc: {}, kind: 'prose' }], 'T')
  expect(r.length).toBeGreaterThan(1)
  expect(r.every((c) => c.text.length <= 2000)).toBe(true)
  for (const s of sentences) expect(r.some((c) => c.text.includes(s))).toBe(true)

  const one = 'a'.repeat(5000)
  const h = chunkSections([{ text: one, loc: {}, kind: 'prose' }], 'T')
  expect(h.length).toBeGreaterThanOrEqual(3)
  expect(h.every((c) => c.text.length <= 2000 && /^a+$/.test(c.text))).toBe(true)
  expect(h.reduce((n, c) => n + c.text.length, 0)).toBeGreaterThanOrEqual(5000)
})

test('không gộp qua trang; bảng ngắn giữ nguyên một đoạn', () => {
  const r = chunkSections([
    { text: 'Trang một ngắn.', loc: { page: 1 }, kind: 'prose' },
    { text: 'Trang hai ngắn.', loc: { page: 2 }, kind: 'prose' },
    { text: 'Mã: M1; Giá: 1000', loc: { sheet: 'Giá' }, kind: 'table' },
  ], 'T')
  expect(r.map((c) => c.loc)).toEqual([{ page: 1 }, { page: 2 }, { sheet: 'Giá' }])
})

test('bảng quá dài tách theo dòng, mỗi đoạn sau có dòng tiêu đề, không dòng nào bị cắt hay lặp', () => {
  const header = '| Mã | Mô tả |'
  const rows = Array.from({ length: 50 }, (_, i) => `| M${i} | ${'x'.repeat(70)} |`)
  const r = chunkSections([{ text: [header, ...rows].join('\n'), loc: { sheet: 'Giá' }, kind: 'table' }], 'T')
  expect(r.length).toBeGreaterThan(1)
  expect(r.every((c) => c.text.length <= 2000)).toBe(true)
  expect(r.every((c) => c.loc.sheet === 'Giá')).toBe(true)
  for (const c of r.slice(1)) expect(c.text.startsWith(`${header}\n`)).toBe(true)
  const got = r.flatMap((c) => c.text.split('\n').filter((l) => l !== header))
  expect(got).toEqual(rows)
})

test('một dòng bảng dài 5.000 ký tự: mọi đoạn ≤ 2.000, nội dung dòng đủ và đúng thứ tự', () => {
  const header = '| Mã | Mô tả |'
  const row = words(5000, 'k')
  const r = chunkSections([{ text: [header, row].join('\n'), loc: {}, kind: 'table' }], 'T')
  expect(r.length).toBeGreaterThan(1)
  expect(r.every((c) => c.text.length <= 2000)).toBe(true)
  expect(r.every((c) => c.text.startsWith(`${header}\n`))).toBe(true)
  expect(r.map((c) => c.text.slice(header.length + 1)).join('')).toBe(row)
})

test('tiêu đề bảng 1.900 ký tự với dòng 300 ký tự: mọi đoạn ≤ 2.000, đủ mọi dòng', () => {
  const header = words(1900, 'h')
  const rows = Array.from({ length: 5 }, (_, k) => words(300, `r${k}-`))
  const r = chunkSections([{ text: [header, ...rows].join('\n'), loc: {}, kind: 'table' }], 'T')
  expect(r.every((c) => c.text.length <= 2000)).toBe(true)
  expect(r.flatMap((c) => c.text.split('\n'))).toEqual([header, ...rows])
})

test('bảng rỗng hoặc chỉ khoảng trắng bị bỏ qua', () => {
  expect(chunkSections([{ text: '  \n \n', loc: {}, kind: 'table' }], 'T')).toEqual([])
})

test('quá 4.000 đoạn báo quá dài', () => {
  const sections = Array.from({ length: 4001 }, (_, i) => ({ text: `Trang ${i}`, loc: { page: i + 1 }, kind: 'prose' as const }))
  expect(() => chunkSections(sections, 'T')).toThrow(EXTRACT_ERRORS.tooLong)
})
