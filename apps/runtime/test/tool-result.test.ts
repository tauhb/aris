import { describe, expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { queryResult, RESULT_BUDGET, resultFooter, shapeResult } from '../bridge/tool-result.js'

const rows = Array.from({ length: 500 }, (_, i) => ({ id: i, name: `Khách ${i}`, note: 'x'.repeat(300) }))
const big = JSON.stringify({ data: { users: rows, total: 500 } })
const lines = Array.from({ length: 3000 }, (_, i) => `dòng ${i + 1} nội dung`).join('\n')

describe('shapeResult', () => {
  test('JSON: hình dạng, phần tử đầu, chuỗi dài cắt 200, không quá ngân sách', () => {
    const out = shapeResult(big)
    expect(out.length).toBeLessThanOrEqual(RESULT_BUDGET)
    expect(out).toContain('data.users: mảng 500 phần tử')
    expect(out).toContain('"name": "Khách 0"')
    expect(out).not.toContain('x'.repeat(201))
  })
  test('văn bản: đầu và cuối, cắt ở ranh giới dòng, có tổng số dòng', () => {
    const out = shapeResult(lines)
    expect(out.length).toBeLessThanOrEqual(RESULT_BUDGET)
    expect(out.startsWith('dòng 1 nội dung')).toBe(true)
    expect(out).toContain('dòng 3000 nội dung')
    expect(out).toMatch(/3\.000 dòng/)
    for (const l of out.split('\n')) expect(l === '' || /^dòng \d+ nội dung$/.test(l) || l.startsWith('[')).toBe(true)
  })
  test('ngắn hơn ngân sách thì trả nguyên', () => { expect(shapeResult('ngắn')).toBe('ngắn') })
})

describe('queryResult', () => {
  test('path: khoá, chỉ số, lát cắt và *', () => {
    expect(JSON.parse(queryResult(big, { path: 'data.total' }))).toBe(500)
    expect(JSON.parse(queryResult(big, { path: 'data.users[3].name' }))).toBe('Khách 3')
    expect(JSON.parse(queryResult(big, { path: 'data.users[0:3].id' }))).toEqual([0, 1, 2])
    expect(JSON.parse(queryResult(big, { path: 'data.users[*].id' })).length).toBe(500)
  })
  test('search: dòng khớp kèm số dòng, tối đa 200 dòng', () => {
    const out = queryResult(lines, { search: 'dòng 12' })
    expect(out.split('\n')[0]).toBe('12: dòng 12 nội dung')
    expect(out.split('\n').filter((l: string) => /^\d+:/.test(l)).length).toBeLessThanOrEqual(200)
  })
  test('khoảng dòng', () => {
    expect(queryResult(lines, { from_line: 10, to_line: 11 })).toBe('10: dòng 10 nội dung\n11: dòng 11 nội dung')
  })
  test('câu trả lời cũng chịu ngân sách', () => {
    expect(queryResult(big, { path: 'data.users' }).length).toBeLessThanOrEqual(RESULT_BUDGET)
  })
  test('phải đúng một cách xem', () => {
    expect(() => queryResult(big, {})).toThrow('[BAD_PARAMS]')
    expect(() => queryResult(big, { search: 'a', path: 'x' })).toThrow('[BAD_PARAMS]')
  })
  test('đường dẫn trên văn bản không phải JSON báo lỗi', () => {
    expect(() => queryResult(lines, { path: 'a' })).toThrow('[BAD_PARAMS]')
  })
})

test('resultFooter', () => {
  expect(resultFooter('k7f2', 40213)).toBe('[Kết quả đầy đủ: id=k7f2, 40.213 ký tự. Gọi read_result để xem phần còn lại.]')
})

test('path chỉ đi theo khoá riêng của đối tượng, không theo prototype', () => {
  expect(queryResult(JSON.stringify({ a: 1 }), { path: 'constructor' })).toBe('null')
  expect(queryResult(JSON.stringify({ a: 1 }), { path: 'a' })).toBe('1')
})
