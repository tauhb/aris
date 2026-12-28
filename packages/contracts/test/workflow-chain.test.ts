// NC25a Task 5: chuỗi gọi (chống vòng vô tận).
import { expect, test } from 'vitest'
import { CHAIN_LIMITS, chainBlock, nextChain, type Chain } from '../src/workflow-chain.ts'

let n = 0
const newId = () => `c${++n}`

test('trần chuỗi', () => {
  expect(CHAIN_LIMITS).toEqual({ depth: 5, runs: 100, children: 500 })
})

test('nextChain: sự kiện mới (không có chuỗi) mở chuỗi mới, depth 0, path chỉ có workflow này', () => {
  const a = nextChain(null, 'wA', newId), b = nextChain(null, 'wA', newId)
  expect(a).toEqual({ id: expect.any(String), depth: 0, path: ['wA'] })
  expect(a.id).not.toBe(b.id)
})

test('nextChain: có chuỗi thì giữ id, depth +1, thêm workflow vào path; không sửa chuỗi cũ', () => {
  const root: Chain = { id: 'x', depth: 0, path: ['wA'] }
  const c = nextChain(root, 'wB', () => { throw new Error('không được sinh id mới') })
  expect(c).toEqual({ id: 'x', depth: 1, path: ['wA', 'wB'] })
  expect(root).toEqual({ id: 'x', depth: 0, path: ['wA'] })
})

test('chainBlock: không chuỗi thì không chặn', () => {
  expect(chainBlock(null, 'wA')).toBeNull()
})

test('chainBlock: workflow đã có trong chuỗi là vòng', () => {
  const c: Chain = { id: 'x', depth: 1, path: ['wA', 'wB'] }
  expect(chainBlock(c, 'wA')).toMatch(/vòng/i)
  expect(chainBlock(c, 'wB')).toMatch(/vòng/i)
  expect(chainBlock(c, 'wC')).toBeNull()
})

test('chainBlock: lần chạy mới sẽ có depth = depth + 1; tới 5 vẫn cho, 6 thì chặn', () => {
  expect(chainBlock({ id: 'x', depth: 4, path: ['a', 'b', 'c', 'd', 'e'] }, 'f')).toBeNull()
  expect(chainBlock({ id: 'x', depth: 5, path: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'g')).toMatch(/sâu/i)
})

test('chainBlock: vòng được báo trước độ sâu', () => {
  expect(chainBlock({ id: 'x', depth: 5, path: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'a')).toMatch(/vòng/i)
})
