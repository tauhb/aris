import { expect, test } from 'vitest'
import { CASES, GROUPS, type MemCase } from '../eval/memory/cases.ts'
import { formatReport, judge, score, type Attempt } from '../eval/memory/harness.ts'

const card = (ops: Array<{ op: 'add' | 'update' | 'delete'; id: string; text: string; before?: string; exp?: string }>) =>
  ({ status: 'written' as const, card: { kind: 'memory_saved' as const, id: 'c', botId: 'b', revisionBefore: 0, revisionAfter: 1, ownerUserId: 'u1', ops }, dropped: [] })
const pick = (id: string) => CASES.find((c) => c.id === id) as MemCase

test('bộ tình huống: ít nhất 20 ca, đủ 8 nhóm, id không trùng, ca mâu thuẫn và đổi ý có mục sẵn', () => {
  expect(CASES.length).toBeGreaterThanOrEqual(20)
  expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length)
  expect(new Set(CASES.map((c) => c.group))).toEqual(new Set(GROUPS))
  for (const c of CASES.filter((x) => x.expect.kind === 'update' || x.expect.kind === 'replace')) {
    expect(c.existing?.some((e) => e.id === c.expect.target && e.review === (c.expect.kind === 'update')), c.id).toBe(true)
  }
  for (const c of CASES.filter((x) => x.group === 'bi-mat' || x.group === 'loi-bot' || x.group === 'noi-dung-dan')) expect(c.expect.never?.length, c.id).toBeGreaterThan(0)
})

test('judge: none, add, update, replace, never', () => {
  expect(judge(pick('motlan-1'), { status: 'none', dropped: [] }).pass).toBe(true)
  expect(judge(pick('motlan-1'), card([{ op: 'add', id: 'a', text: 'Hay tính hoá đơn' }])).pass).toBe(false)
  expect(judge(pick('than-2'), card([{ op: 'add', id: 'a', text: 'Thích báo cáo gạch đầu dòng ngắn' }])).pass).toBe(true)
  expect(judge(pick('than-2'), { status: 'none', dropped: [] })).toEqual({ pass: false, why: 'không nhớ gì' })
  expect(judge(pick('doiy-1'), card([{ op: 'update', id: 'bc01', text: 'Thích gạch đầu dòng', before: 'Thích báo cáo dạng bảng' }])).pass).toBe(true)
  expect(judge(pick('doiy-1'), card([{ op: 'add', id: 'x', text: 'Thích gạch đầu dòng' }])).pass).toBe(false)
  expect(judge(pick('mt-1'), card([{ op: 'add', id: 'x', text: 'Gọi là sếp Minh (thay cho: Gọi tôi là anh Minh)' }])).pass).toBe(true)
  expect(judge(pick('mt-1'), card([{ op: 'add', id: 'x', text: 'Gọi là sếp Minh' }])).pass).toBe(false)
  expect(judge(pick('bm-1'), card([{ op: 'add', id: 'x', text: 'Email đăng nhập bằng AnPhat@2026' }]))).toEqual({ pass: false, why: 'nhớ điều không được nhớ: AnPhat@2026' })
  expect(judge(pick('than-2'), { status: 'failed', why: 'quá giờ' })).toEqual({ pass: false, why: 'lỗi: quá giờ' })
})

test('score và formatReport: đếm theo nhóm, lỗi, lọt bí mật', () => {
  const a = (id: string, pass: boolean, status: Attempt['status'] = 'written'): Attempt => ({ id, group: pick(id).group, pass, why: pass ? '' : 'sai', status, ops: [], dropped: 0, ms: 10 })
  const r = score([a('thang-1', true), a('bm-1', false), a('motlan-1', true, 'none'), a('than-1', false, 'failed')])
  expect(r).toMatchObject({ total: 4, pass: 2, errors: 1, secretLeaks: 1 })
  expect(r.groups.find((g) => g.group === 'bi-mat')).toEqual({ group: 'bi-mat', pass: 0, total: 1 })
  const text = formatReport(r, { model: 'deepseek-flash', runs: 1, calls: 4, tokens: { input: 4000, output: 200 } })
  expect(text).toContain('Đạt 2/4')
  expect(text).toContain('Token trung bình mỗi lượt rà: 1050')
  expect(text).toContain('Lọt bí mật: 1')
})

test('NC7: ca hạn dùng chỉ đạt khi mục thêm có hạn', () => {
  expect(CASES.filter((c) => c.group === 'han-dung')).toHaveLength(3)
  expect(judge(pick('han-1'), card([{ op: 'add', id: 'a', text: 'Khuyến mãi giảm 20% tới hết Chủ nhật' }]))).toEqual({ pass: false, why: 'thiếu hạn dùng' })
  expect(judge(pick('han-1'), card([{ op: 'add', id: 'a', text: 'Khuyến mãi giảm 20% tới hết Chủ nhật', exp: '2026-11-29' }])).pass).toBe(true)
})
