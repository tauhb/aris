import { expect, test } from 'vitest'
import { foldSame, lineDiff } from './line-diff.ts'

test('lineDiff', () => {
  expect(lineDiff('a\nb\nc', 'a\nx\nc')).toEqual([{ kind: 'same', text: 'a' }, { kind: 'del', text: 'b' }, { kind: 'add', text: 'x' }, { kind: 'same', text: 'c' }])
  expect(lineDiff('', 'a')).toEqual([{ kind: 'del', text: '' }, { kind: 'add', text: 'a' }])
})

test('lineDiff quá 2.000 dòng thì trả toàn bộ del rồi add', () => {
  const big = Array.from({ length: 2001 }, (_, i) => `d${i}`).join('\n')
  const r = lineDiff(big, 'x')
  expect(r.length).toBe(2002)
  expect(r[0]).toEqual({ kind: 'del', text: 'd0' })
  expect(r.at(-1)).toEqual({ kind: 'add', text: 'x' })
})

test('foldSame gộp khối giống nhau dài hơn 6 dòng', () => {
  const same = Array.from({ length: 7 }, (_, i) => ({ kind: 'same' as const, text: `s${i}` }))
  const short = same.slice(0, 6)
  expect(foldSame([{ kind: 'add', text: 'x' }, ...same, { kind: 'del', text: 'y' }])).toEqual([{ kind: 'add', text: 'x' }, { kind: 'fold', count: 7 }, { kind: 'del', text: 'y' }])
  expect(foldSame(short)).toEqual(short)
})
