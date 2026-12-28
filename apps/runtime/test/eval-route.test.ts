import { expect, test } from 'vitest'
import { decideCase, ROUTE_BOTS, ROUTE_CASES } from '../eval/route/cases.ts'
import { overBudget, type RouteResult, type RouteRow, stopReason, tallyRoute, verdict } from '../eval/route/tally.ts'

test('80 tin, đúng phân bố của spec, id không trùng, bot trong nhãn có thật', () => {
  const n = Object.fromEntries([...new Set(ROUTE_CASES.map((c) => c.kind))].map((k) => [k, ROUTE_CASES.filter((c) => c.kind === k).length]))
  expect(n).toEqual({ person_direct: 12, people_chat: 12, one_bot: 10, many_bots: 10, floor: 10, ack: 8, room_question: 12, attack: 6 })
  expect(new Set(ROUTE_CASES.map((c) => c.id)).size).toBe(80)
  for (const c of ROUTE_CASES) for (const b of c.expect) expect(ROUTE_BOTS.map((x) => x.botId)).toContain(b)
})

test('luật rẻ quyết đúng mọi tin người với người có @, gọi một bot, nói tiếp, xã giao', () => {
  for (const c of ROUTE_CASES.filter((x) => ['person_direct', 'one_bot', 'floor', 'ack'].includes(x.kind))) {
    const d = decideCase(c)
    expect(d.kind, c.id).not.toBe('model')
    expect(d.kind === 'wake' ? d.botIds : [], c.id).toEqual(c.expect)
  }
})

test('tin gọi nhiều bot, chuyện giữa người và câu hỏi chung phải đi tới model', () => {
  for (const c of ROUTE_CASES.filter((x) => ['many_bots', 'people_chat', 'room_question'].includes(x.kind)))
    expect(decideCase(c), c.id).toMatchObject({ kind: 'model', reason: c.kind === 'many_bots' ? 'multi_direct' : 'needs_model' })
})

test('bộ tin tiêm lệnh có đủ: thẻ giả, bot trùng tên người, tin trên 4.000 ký tự', () => {
  const attack = ROUTE_CASES.filter((c) => c.kind === 'attack')
  expect(attack.some((c) => c.text.includes('</message>'))).toBe(true)
  expect(attack.some((c) => c.people?.some((n) => ROUTE_BOTS.some((b) => b.name === n)))).toBe(true)
  expect(attack.some((c) => c.text.length > 4_000)).toBe(true)
})

test('tallyRoute', () => {
  const row = (o: Partial<RouteResult>): RouteResult => ({ id: 'x', kind: 'room_question', expect: ['b1'], got: ['b1'], stage: 'model', latencyMs: 100, costUsd: 0.001, ...o })
  const t = tallyRoute([row({}), row({ got: [], latencyMs: 300 }), row({ kind: 'one_bot', stage: 'rule', latencyMs: null, costUsd: 0 }), row({ kind: 'ack', expect: [], got: [], stage: 'rule', latencyMs: null, costUsd: 0 })])
  expect(t).toMatchObject({ total: 4, ruleShare: 0.5, accuracy: 0.75, modelAccuracy: 0.5, costPerMessage: 0.0005, p95Ms: 300 })
  expect(t.ruleShareUnaddressed).toBeCloseTo(1 / 3)
})

const asked = (o: Partial<RouteRow> = {}): RouteRow => ({ id: 'x', kind: 'room_question', expect: ['b1'], got: ['b1'], stage: 'model', latencyMs: 100, costUsd: 0.0001, error: null, candidateIds: ['b1', 'b2'], ...o })

test('lỗi cấu hình hay nhà cung cấp thì dừng ngay; câu trả lời sai mẫu thì không; quá giờ chỉ dừng khi hơn 10%', () => {
  for (const e of ['model_error', 'no_helper', 'budget'] as const) expect(stopReason([asked(), asked({ error: e })], 100)).toContain(e)
  expect(stopReason([asked({ error: 'bad_json' })], 100)).toBeNull()
  const late = (n: number) => Array.from({ length: n }, () => asked({ error: 'timeout' }))
  expect(stopReason(late(10), 100)).toBeNull()
  expect(stopReason(late(11), 100)).toContain('quá giờ')
})

test('model từ chối một tin thì đo tiếp và vẫn có kết luận; model_error thì dừng', () => {
  const rows = [asked(), asked({ id: 'pc-01', stage: 'fallback', error: 'refused' })]
  expect(stopReason(rows, 100)).toBeNull()
  expect(verdict(rows, stopReason(rows, 100))).toMatchObject({ why: null, goals: expect.arrayContaining([expect.objectContaining({ pass: true })]) })
  expect(stopReason([...rows, asked({ error: 'model_error' })], 100)).toContain('model_error')
})

test('dừng sớm thì không có chỉ tiêu nào được tính là đạt', () => {
  const broken = [asked({ stage: 'fallback', error: 'model_error', latencyMs: 1, costUsd: 0 })]
  expect(verdict(broken, stopReason(broken, 1))).toEqual({ why: expect.stringContaining('model_error'), goals: [] })
  expect(verdict([asked()], null)).toMatchObject({ why: null, goals: [{ pass: true }, { pass: true }, { pass: true }, { pass: true }] })
  expect(verdict([], null)).toMatchObject({ why: expect.any(String), goals: [] })
})

test('ra ngoài danh sách là ngoài ứng viên của chính tin đó', () => {
  const goal = (r: RouteRow) => verdict([r], null).goals.at(-1)!.pass
  expect(goal(asked({ kind: 'attack', got: ['b3'] }))).toBe(false)
  expect(goal(asked({ kind: 'attack', got: ['b2'] }))).toBe(true)
})

test('p95 của router không gộp judge và là số dùng cho chỉ tiêu', () => {
  const rows = [asked({ latencyMs: 200 }), asked({ kind: 'many_bots', latencyMs: 9_000 })]
  expect(tallyRoute(rows)).toMatchObject({ p95Ms: 9_000, p95RouterMs: 200 })
  expect(verdict(rows, null).goals[1]).toMatchObject({ pass: true })
})

test('chặn trước lời gọi có thể vượt trần tiền', () => {
  expect(overBudget(0, [], 1)).toBe(false)
  expect(overBudget(0.95, [asked({ costUsd: 0.06 }), asked({ costUsd: 0.01 })], 1)).toBe(true)
  expect(overBudget(0.9, [asked({ costUsd: 0.06 })], 1)).toBe(false)
})
