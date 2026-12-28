import { expect, test } from 'vitest'
import type { Column, Row } from '@aris/contracts/tables'
import { dropTarget, lanesOf } from '../src/tables/kanban.ts'

const col: Column = { id: 'c_stat', name: 'Trạng thái', type: 'select', select: { multi: false, options: [{ id: 'o_new', label: 'Mới', color: 'blue' }, { id: 'o_done', label: 'Đã giao', color: 'green' }] } }
const user = { kind: 'user' as const, id: 'u1', name: 'Minh' }
const row = (id: string, v: unknown): Row => ({ id, values: { c_stat: v }, position: 1, revision: 1, createdBy: user, updatedBy: user, createdAt: new Date(), updatedAt: new Date() })

test('lanesOf theo thứ tự lựa chọn, làn cuối "Chưa có" gom ô trống và lựa chọn đã xoá', () => {
  const lanes = lanesOf(col, [row('a', 'o_done'), row('b', 'o_new'), row('c', null), row('d', 'o_gone'), row('e', 'o_new')])
  expect(lanes.map((l) => [l.optionId, l.label, l.color, l.rows.map((r) => r.id)])).toEqual([
    ['o_new', 'Mới', 'blue', ['b', 'e']], ['o_done', 'Đã giao', 'green', ['a']], [null, 'Chưa có', 'gray', ['c', 'd']],
  ])
})

test('dropTarget đầu, giữa, cuối làn và làn rỗng', () => {
  const lane = [row('a', 1), row('b', 1), row('c', 1)]
  expect(dropTarget(lane, 0)).toEqual({ before: 'a', after: null })
  expect(dropTarget(lane, 2)).toEqual({ before: 'c', after: 'b' })
  expect(dropTarget(lane, 3)).toEqual({ before: null, after: 'c' })
  expect(dropTarget([], 0)).toEqual({ before: null, after: null })
})
