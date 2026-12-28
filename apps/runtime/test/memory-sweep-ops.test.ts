import { expect, test } from 'vitest'
import { HELPER_PREFIX } from '@aris/evals'
import { REVIEW_SYSTEM } from '../src/memory-review/prompt.ts'
import { checkSweepOps, parseSweepOps, splitDrops } from '../src/memory-sweep/ops.ts'
import { SWEEP_SYSTEM, sweepMessages } from '../src/memory-sweep/prompt.ts'

const items = [
  { id: 'cu', text: 'Giờ mở cửa: 8h sáng', by: 'review:b1', at: '2026-10-01T00:00:00.000Z' },
  { id: 'moi', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: 'review:b1', at: '2026-11-01T00:00:00.000Z' },
  { id: 'u1', text: 'Nghỉ trưa 12h', by: 'user:lan', at: '2026-10-01T00:00:00.000Z' },
  { id: 'u2', text: 'Nghỉ trưa lúc 12 giờ', by: 'bot:b1', at: '2026-11-01T00:00:00.000Z' },
  { id: 'old', text: 'Mục cũ không người ghi' },
]

test('parseSweepOps đọc {"ops":[…]}, sai khuôn thì null', () => {
  expect(parseSweepOps('```json\n{"ops":[{"giu":"moi"}]}\n```')).toEqual([{ giu: 'moi' }])
  expect(parseSweepOps('không có json')).toBeNull()
  expect(parseSweepOps('{"x":1}')).toBeNull()
})

test('checkSweepOps: id phải có, giu không nằm trong bo, mỗi id một lần, loại hợp lệ, tối đa 10', () => {
  const r = checkSweepOps([
    { giu: 'moi', bo: ['cu'], loai: 'mau_thuan', ly_do: 'Giờ mới thay giờ cũ' },
    { giu: 'u2', bo: ['u2'], loai: 'trung' },
    { giu: 'zz', bo: ['u1'], loai: 'trung' },
    { giu: 'u1', bo: ['moi'], loai: 'trung' },
    { giu: 'u1', bo: ['u2'], loai: 'khac' },
    { giu: 'u1', bo: ['u2'], loai: 'trung', ly_do: '  Cùng\nmột ý  ' },
  ], items)
  expect(r.ops).toEqual([
    { giu: 'moi', bo: ['cu'], issue: 'conflict', ly_do: 'Giờ mới thay giờ cũ' },
    { giu: 'u1', bo: ['u2'], issue: 'duplicate', ly_do: 'Cùng một ý' },
  ])
  expect(r.dropped.map((d) => d.why)).toEqual(['giữ nằm trong bỏ', 'không có mục giữ', 'id lặp', 'loại lạ'])
  const pairs = Array.from({ length: 24 }, (_, i) => ({ id: `m${i}`, text: `Mục ${i}` }))
  const many = Array.from({ length: 12 }, (_, i) => ({ giu: `m${2 * i}`, bo: [`m${2 * i + 1}`], loai: 'trung' }))
  const rr = checkSweepOps(many, pairs)
  expect(rr.ops).toHaveLength(10)
  expect(rr.dropped.map((d) => d.why)).toEqual(['quá 10 thao tác', 'quá 10 thao tác'])
})

test('splitDrops: mục bot hay tự nhớ ghi thì xoá; mục người dặn hay không rõ người ghi thì thành đề xuất', () => {
  expect(splitDrops({ giu: 'moi', bo: ['cu', 'u1', 'old'], issue: 'duplicate', ly_do: '' }, items)).toEqual({ remove: ['cu'], suggest: ['u1', 'old'] })
})

test('lời dặn dọn: mở đầu nhận diện được, liệt kê id, nguồn và ngày ghi', () => {
  expect(SWEEP_SYSTEM.startsWith('Bạn dọn sổ ghi nhớ')).toBe(true)
  const m = sweepMessages(items.slice(0, 3))
  expect(m[1]!.content).toContain('[cu] Giờ mở cửa: 8h sáng · bot ghi · 2026-10-01')
  expect(m[1]!.content).toContain('[u1] Nghỉ trưa 12h · người dặn · 2026-10-01')
})

test('khung eval nhận ra request model phụ: lời dặn mở đầu đúng HELPER_PREFIX', () => {
  expect(SWEEP_SYSTEM.startsWith(HELPER_PREFIX.memory_sweep)).toBe(true)
  expect(REVIEW_SYSTEM.startsWith(HELPER_PREFIX.memory_review)).toBe(true)
})
