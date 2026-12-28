import { type GroupRouteT, ROUTE_REASONS } from '@aris/contracts'
import { expect, test } from 'vitest'
import { routeLine, routeLines, routesByAnswer, routeWhy } from '../src/chat/groupRoute.ts'

const r = (o: Partial<GroupRouteT>): GroupRouteT => ({ messageId: 'm', status: 'decided', reason: 'fits_role', botIds: ['b1'], runIds: ['r1'], ...o })

test('dòng dưới tin', () => {
  expect(routeLine(r({ status: 'pending' }), [])).toBe('Đang chọn bot…')
  expect(routeLine(r({ status: 'expired' }), [])).toBe('Chưa chọn được bot. Hãy @ bot cần hỏi.')
  expect(routeLine(r({ reason: 'no_fit', botIds: [], runIds: [] }), [])).toBe('Không bot nào trả lời. @ bot nếu cần.')
  expect(routeLine(r({}), ['r1'])).toBe('Không bot nào trả lời. @ bot nếu cần.')
  expect(routeLine(r({ runIds: ['r1', 'r2'] }), ['r1'])).toBeNull()
  for (const reason of ['person_addressed', 'ack'] as const) expect(routeLine(r({ reason, botIds: [], runIds: [] }), [])).toBeNull()
  expect(routeLine(r({ status: 'cancelled', botIds: [], runIds: [] }), [])).toBeNull()
})

test('mọi lý do đều có câu giải thích', () => { for (const x of ROUTE_REASONS) expect(routeWhy(x).length).toBeGreaterThan(5) })

test('nhiều tin chung một lượt: mỗi câu trả lời lấy lý do của tin gần nhất trước nó', () => {
  const m = (id: string, role: 'user' | 'bot', runId: string | null) => ({ id, role, runId })
  const routes = { c: r({ messageId: 'c', reason: 'floor' }), a: r({ messageId: 'a', reason: 'direct' }) }
  const by = routesByAnswer([m('a', 'user', 'r1'), m('b', 'bot', 'r1'), m('c', 'user', 'r1'), m('d', 'bot', 'r1'), m('e', 'bot', 'r9')], routes)
  expect([...by].map(([id, x]) => [id, x.reason])).toEqual([['b', 'direct'], ['d', 'floor']])
})

const m = (id: string, role: 'user' | 'bot' | 'system', runId: string | null, block: object = { type: 'text', text: id }) => ({ id, role, runId, blocks: [block] }) as never
const lines = (messages: never[], route: GroupRouteT, skipped: string[] = []) => [...routeLines(messages, { [route.messageId]: route }, skipped)]

test('bot chuyển việc cho bot khác rồi im lặng: không báo "Không bot nào trả lời"', () => {
  const route = r({ messageId: 'a' })
  const handoff = (runId: string) => m('h', 'system', runId, { type: 'card', card: { kind: 'handoff' } })
  expect(lines([m('a', 'user', 'r1'), handoff('r1')], route, ['r1'])).toEqual([])
  expect(lines([m('a', 'user', 'r1')], route, ['r1'])).toEqual([['a', 'Không bot nào trả lời. @ bot nếu cần.']])
  // Thẻ chuyển việc của lượt khác thì không tính.
  expect(lines([m('a', 'user', 'r1'), handoff('r2')], route, ['r1'])).toHaveLength(1)
})

test('không bot nào nhận được việc: máy chủ đã ghi chú thì thôi, chưa ghi chú thì vẫn khuyên @', () => {
  const route = r({ messageId: 'a', reason: 'no_candidate', botIds: [], runIds: [] })
  expect(lines([m('a', 'user', null), m('n', 'system', null)], route)).toEqual([])
  expect(lines([m('a', 'user', null)], route)).toHaveLength(1)
  expect(lines([m('a', 'user', null), m('b', 'user', null), m('n', 'system', null)], route)).toHaveLength(1)
  // Tin hệ thống của một lượt không phải ghi chú cho tin này.
  expect(lines([m('a', 'user', null), m('n', 'system', 'r9')], route)).toHaveLength(1)
})
