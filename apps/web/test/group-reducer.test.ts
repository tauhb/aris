import { expect, test } from 'vitest'
import { emptyGroup, groupReducer, type GroupThreadState } from '../src/chat/groupReducer.ts'

const msg = (id: string, seq: number, role: 'user' | 'bot', runId: string | null, text: string) =>
  ({ id, seq, role, runId, blocks: [{ type: 'text' as const, text }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: role === 'user' ? 'u1' : null })

test('hai bot gõ cùng lúc: hai nháp, hai lượt chạy, tin xong thì nháp của đúng lượt mất', () => {
  let s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 0, runBots: {}, active: [], people: {} })
  s = groupReducer(s, { type: 'event', seq: 1, event: { type: 'run.started', runId: 'r1', botId: 'lan' } })
  s = groupReducer(s, { type: 'event', seq: 2, event: { type: 'run.started', runId: 'r2', botId: 'binh' } })
  s = groupReducer(s, { type: 'event', seq: 3, event: { type: 'thread.progress', runId: 'r1', delta: 'Lan ' } })
  s = groupReducer(s, { type: 'event', seq: 4, event: { type: 'thread.progress', runId: 'r2', delta: 'Binh ' } })
  expect(s.running).toEqual({ r1: 'lan', r2: 'binh' })
  expect(s.drafts).toEqual({ r1: 'Lan ', r2: 'Binh ' })
  s = groupReducer(s, { type: 'event', seq: 5, event: { type: 'thread.message.created', message: msg('m1', 1, 'bot', 'r1', 'Lan xong') } })
  s = groupReducer(s, { type: 'event', seq: 6, event: { type: 'run.completed', runId: 'r1' } })
  expect(s.drafts).toEqual({ r2: 'Binh ' })
  expect(s.running).toEqual({ r2: 'binh' })
  expect(s.runBots.r1).toBe('lan')
})

test('history dựng lại lượt đang chạy và nháp của từng bot', () => {
  const s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 9, runBots: { r0: 'lan' }, people: {},
    active: [{ runId: 'r1', botId: 'lan', draft: 'đang' }, { runId: 'r2', botId: 'binh', draft: '' }] })
  expect(s.running).toEqual({ r1: 'lan', r2: 'binh' })
  expect(s.drafts).toEqual({ r1: 'đang' })
  expect(s.runBots).toEqual({ r0: 'lan', r1: 'lan', r2: 'binh' })
})

test('lỗi của một bot không xoá lượt đang chạy của bot khác', () => {
  let s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 0, runBots: {}, people: {}, active: [{ runId: 'r1', botId: 'lan', draft: '' }, { runId: 'r2', botId: 'binh', draft: '' }] })
  s = groupReducer(s, { type: 'event', seq: 1, event: { type: 'run.failed', runId: 'r1', error: 'hết lượt' } })
  expect(s.running).toEqual({ r2: 'binh' })
  expect(s.failures).toEqual([{ runId: 'r1', botId: 'lan', error: 'hết lượt' }])
})

test('lượt mới của cùng bot xoá lỗi cũ của bot đó', () => {
  let s: GroupThreadState = { ...emptyGroup, loaded: true, failures: [{ runId: 'r1', botId: 'lan', error: 'x' }] }
  s = groupReducer(s, { type: 'event', seq: 1, event: { type: 'run.started', runId: 'r3', botId: 'lan' } })
  expect(s.failures).toEqual([])
})

test('mỗi bot giữ một lỗi: lỗi mới thay lỗi cũ của cùng bot, cùng lượt không lặp', () => {
  let s: GroupThreadState = { ...emptyGroup, loaded: true, runBots: { r1: 'lan', r2: 'lan', r3: 'binh' } }
  s = groupReducer(s, { type: 'event', seq: 1, event: { type: 'run.failed', runId: 'r1', error: 'một' } })
  s = groupReducer(s, { type: 'event', seq: 2, event: { type: 'run.failed', runId: 'r3', error: 'ba' } })
  s = groupReducer(s, { type: 'event', seq: 3, event: { type: 'run.failed', runId: 'r2', error: 'hai' } })
  s = groupReducer(s, { type: 'event', seq: 4, event: { type: 'run.failed', runId: 'r2', error: 'hai lần nữa' } })
  expect(s.failures).toEqual([{ runId: 'r3', botId: 'binh', error: 'ba' }, { runId: 'r2', botId: 'lan', error: 'hai lần nữa' }])
})

test('lượt mới nào cũng xoá lỗi không rõ bot', () => {
  let s: GroupThreadState = { ...emptyGroup, loaded: true, failures: [{ runId: 'r0', botId: null, error: 'x' }, { runId: 'r1', botId: 'binh', error: 'y' }] }
  s = groupReducer(s, { type: 'event', seq: 1, event: { type: 'run.started', runId: 'r3', botId: 'lan' } })
  expect(s.failures).toEqual([{ runId: 'r1', botId: 'binh', error: 'y' }])
})

test('lỗi tải luồng bỏ lượt gắn lỗi cũ', () => {
  const s = groupReducer({ ...emptyGroup, errorRunId: 'r1' }, { type: 'error', message: 'Mất kết nối' })
  expect(s.error).toBe('Mất kết nối')
  expect(s.errorRunId).toBeNull()
})

test('people: gộp tên người tải thêm, không làm mất tên đã có', () => {
  let s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 0, runBots: {}, active: [], people: { u1: 'Minh Anh' } })
  s = groupReducer(s, { type: 'people', people: { u2: 'Bảo' } })
  expect(s.people).toEqual({ u1: 'Minh Anh', u2: 'Bảo' })
})

test('deletedBots gộp từ history và older, không trùng', () => {
  let s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 0, runBots: {}, active: [], people: {}, deletedBots: ['x'] })
  s = groupReducer(s, { type: 'older', messages: [], runBots: {}, people: {}, deletedBots: ['y', 'x'] })
  expect(s.deletedBots).toEqual(['x', 'y'])
})

test('group.routed và run.completed skipped vào state', () => {
  const route = { messageId: 'm1', status: 'decided' as const, reason: 'fits_role' as const, botIds: ['b1'], runIds: ['r1'] }
  let s = groupReducer(emptyGroup, { type: 'event', seq: 1, event: { type: 'group.routed', route } })
  s = groupReducer(s, { type: 'event', seq: 2, event: { type: 'run.completed', runId: 'r1', skipped: true } })
  expect(s.routes.m1).toEqual(route)
  expect(s.skippedRuns).toEqual(['r1'])
})

test('history thay dòng chọn bot, trang cũ gộp thêm mà không đè dòng mới hơn', () => {
  const route = (messageId: string, status: 'pending' | 'decided') => ({ messageId, status, reason: 'fits_role' as const, botIds: [], runIds: [] })
  let s = groupReducer(emptyGroup, { type: 'history', messages: [], eventSeq: 1, runBots: {}, active: [], people: {}, routes: [route('m2', 'decided')], skippedRuns: ['r2'] })
  s = groupReducer(s, { type: 'older', messages: [], runBots: {}, people: {}, routes: [route('m1', 'decided'), route('m2', 'pending')], skippedRuns: ['r1', 'r2'] })
  expect(s.routes).toEqual({ m1: route('m1', 'decided'), m2: route('m2', 'decided') })
  expect(s.skippedRuns).toEqual(['r2', 'r1'])
})

test('lượt đã pass mở lại do lái muộn rồi trả lời thật thì không còn là im lặng', () => {
  let s: GroupThreadState = { ...emptyGroup, loaded: true }
  let seq = 0
  const send = (event: Parameters<typeof groupReducer>[1] extends infer A ? A extends { type: 'event'; event: infer E } ? E : never : never) => { s = groupReducer(s, { type: 'event', seq: ++seq, event }) }
  send({ type: 'run.completed', runId: 'r1', skipped: true })
  // Không có botId và chưa biết lượt của bot nào: vẫn phải bỏ.
  send({ type: 'run.started', runId: 'r1' })
  expect(s.skippedRuns).toEqual([])
  send({ type: 'run.completed', runId: 'r1' })
  expect(s.skippedRuns).toEqual([])
  send({ type: 'run.completed', runId: 'r2', skipped: true })
  send({ type: 'run.started', runId: 'r2', botId: 'lan' })
  send({ type: 'run.completed', runId: 'r2', skipped: true })
  expect(s.skippedRuns).toEqual(['r2'])
})
