// NC24: so hai đồ workflow cho thẻ duyệt và dải "Xem thay đổi": bước thêm, bỏ, đổi (không tính vị trí) và số cạnh khác.
import { expect, test } from 'vitest'
import { diffGraphs } from '../src/workflow-diff.ts'
import { autoLayout } from '../src/workflow-layout.ts'
import type { Graph } from '../src/workflows.ts'

const step = (id: string, name: string, config: unknown = {}, x = 0, y = 0) => ({ id, kind: 'logic.if' as const, name, config, pos: { x, y } })
const g = (steps: Graph['steps'], edges: Graph['edges'] = []): Graph => ({ steps, edges })

test('diffGraphs: thêm, bỏ, đổi theo mã; vị trí đổi không tính là đổi', () => {
  const a = g([step('s_aaaaaaa1', 'A'), step('s_aaaaaaa2', 'B', { v: 1 }), step('s_aaaaaaa3', 'C')])
  const b = g([step('s_aaaaaaa1', 'A', {}, 300, 400), step('s_aaaaaaa2', 'B', { v: 2 }), step('s_aaaaaaa4', 'D')])
  expect(diffGraphs(a, b)).toEqual({ added: ['s_aaaaaaa4'], removed: ['s_aaaaaaa3'], changed: ['s_aaaaaaa2'], edges: 0 })
})

test('diffGraphs: đổi tên và đổi retry là đổi; cạnh thêm và cạnh bỏ đều đếm', () => {
  const a = g([step('s_aaaaaaa1', 'A'), step('s_aaaaaaa2', 'B')], [{ from: 's_aaaaaaa1', port: 'true', to: 's_aaaaaaa2' }])
  const b = g([step('s_aaaaaaa1', 'A mới'), { ...step('s_aaaaaaa2', 'B'), retry: false }], [{ from: 's_aaaaaaa1', port: 'false', to: 's_aaaaaaa2' }])
  expect(diffGraphs(a, b)).toEqual({ added: [], removed: [], changed: ['s_aaaaaaa1', 's_aaaaaaa2'], edges: 2 })
  expect(diffGraphs(a, a)).toEqual({ added: [], removed: [], changed: [], edges: 0 })
})

test('diffGraphs: retry mặc định là bật nên undefined và true như nhau, false là đổi', () => {
  const a = g([step('s_aaaaaaa1', 'A')])
  expect(diffGraphs(a, g([{ ...step('s_aaaaaaa1', 'A'), retry: true }])).changed).toEqual([])
  expect(diffGraphs(a, g([{ ...step('s_aaaaaaa1', 'A'), retry: false }])).changed).toEqual(['s_aaaaaaa1'])
  expect(diffGraphs(g([{ ...step('s_aaaaaaa1', 'A'), retry: false }]), a).changed).toEqual(['s_aaaaaaa1'])
})

test('diffGraphs: khoá của config không phụ thuộc thứ tự', () => {
  const a = g([step('s_aaaaaaa1', 'A', { x: 1, y: { p: 1, q: 2 } })])
  const b = g([step('s_aaaaaaa1', 'A', { y: { q: 2, p: 1 }, x: 1 })])
  expect(diffGraphs(a, b).changed).toEqual([])
})

test('autoLayout (chuyển sang contracts): con nằm dưới cha, đồ rỗng trả {}', () => {
  const gr = g([step('s_aaaaaaa1', 'A'), step('s_aaaaaaa2', 'B'), step('s_aaaaaaa3', 'C')], [{ from: 's_aaaaaaa1', port: 'true', to: 's_aaaaaaa2' }, { from: 's_aaaaaaa1', port: 'false', to: 's_aaaaaaa3' }])
  const p = autoLayout(gr)
  expect(p.s_aaaaaaa2!.y).toBeGreaterThan(p.s_aaaaaaa1!.y)
  expect(p.s_aaaaaaa2!.x).not.toBe(p.s_aaaaaaa3!.x)
  expect(autoLayout({ steps: [], edges: [] })).toEqual({})
})
