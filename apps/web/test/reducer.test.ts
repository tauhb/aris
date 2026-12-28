import { expect, test } from 'vitest'
import type { Message } from '@aris/contracts'
import { emptyThread, threadReducer, type ThreadState } from '../src/chat/reducer.ts'

const msg = (id: string, seq: number, role: 'user' | 'bot', text: string, runId = 'r1'): Message =>
  ({ id, seq, role, runId, blocks: [{ type: 'text', text }], createdAt: new Date(0), replyToId: null, reactions: [], via: null, rating: null, authorId: null })

const run = (s: ThreadState, ...items: Array<[number, any]>) => items.reduce((acc, [seq, event]) => threadReducer(acc, { type: 'event', seq, event }), s)

test('history rồi một lượt: nháp stream, tin bot thay nháp, run kết thúc', () => {
  let s = threadReducer(emptyThread, { type: 'history', messages: [msg('m1', 1, 'user', 'xin chào')], eventSeq: 1 })
  s = run(s,
    [2, { type: 'run.started', runId: 'r1' }],
    [3, { type: 'thread.progress', runId: 'r1', delta: 'Dạ, ' }],
    [4, { type: 'thread.progress', runId: 'r1', delta: 'chào chị' }])
  expect(s.drafts.r1).toBe('Dạ, chào chị')
  expect(s.activeRunId).toBe('r1')
  s = run(s, [5, { type: 'thread.message.created', message: msg('m2', 2, 'bot', 'Dạ, chào chị') }], [6, { type: 'run.completed', runId: 'r1' }])
  expect(s.drafts.r1).toBeUndefined()
  expect(s.activeRunId).toBeNull()
  expect(s.messages.map((m) => m.id)).toEqual(['m1', 'm2'])
})

test('sự kiện cũ (seq ≤ lastSeq) và tin trùng id bị bỏ qua', () => {
  let s = threadReducer(emptyThread, { type: 'history', messages: [msg('m1', 1, 'user', 'a')], eventSeq: 3 })
  s = run(s, [2, { type: 'thread.progress', runId: 'r1', delta: 'x' }])
  expect(s.drafts.r1).toBeUndefined()
  s = run(s, [4, { type: 'thread.message.created', message: msg('m1', 1, 'user', 'a') }])
  expect(s.messages).toHaveLength(1)
})

test('run.failed hiện lỗi và xoá nháp; run mới xoá lỗi cũ', () => {
  let s = run(emptyThread, [1, { type: 'thread.progress', runId: 'r1', delta: 'đang' }], [2, { type: 'run.failed', runId: 'r1', error: 'hết hạn mức' }])
  expect(s.error).toBe('Bot gặp lỗi: hết hạn mức')
  expect(s.drafts).toEqual({})
  s = run(s, [3, { type: 'run.started', runId: 'r2' }])
  expect(s.error).toBeNull()
})

test('errorRunId: run.failed đặt lượt lỗi, run.started xoá lỗi hiện, run.failed sau đặt lại, action error xoá', () => {
  let s = run(emptyThread, [1, { type: 'run.failed', runId: 'r1', error: 'hết chuỗi' }])
  expect(s.errorRunId).toBe('r1')
  expect(s.error).toBe('Bot gặp lỗi: hết chuỗi')
  s = run(s, [2, { type: 'run.started', runId: 'r2' }])
  expect(s.error).toBeNull()
  expect(s.errorRunId).toBe('r1')
  s = run(s, [3, { type: 'run.failed', runId: 'r2', error: 'lại lỗi' }])
  expect(s.errorRunId).toBe('r2')
  expect(s.error).toBe('Bot gặp lỗi: lại lỗi')
  s = threadReducer(s, { type: 'error', message: 'Không gửi được' })
  expect(s.errorRunId).toBeNull()
})

test('history có run đang chạy: dựng lại bản nháp đầy đủ, progress sau đó nối tiếp', () => {
  let s = threadReducer(emptyThread, { type: 'history', messages: [], eventSeq: 7, active: { runId: 'r9', draft: 'Một hai ' } })
  expect(s.activeRunId).toBe('r9')
  s = threadReducer(s, { type: 'event', seq: 8, event: { type: 'thread.progress', runId: 'r9', delta: 'ba' } })
  expect(s.drafts.r9).toBe('Một hai ba')
})

test('memory.revised và xong lượt tăng memoryTick để ngăn bot tải lại memory', () => {
  let s = threadReducer(emptyThread, { type: 'event', seq: 1, event: { type: 'memory.revised', spaceId: 's1', scope: 'bot', botId: 'b1', revision: 3 } })
  expect(s.memoryTick).toBe(1)
  s = threadReducer(s, { type: 'event', seq: 2, event: { type: 'run.completed', runId: 'r1' } })
  expect(s.memoryTick).toBe(2)
  // Bot ghi việc đang làm giữa lượt: ngăn Việc đang làm tải lại ngay, không chờ hết lượt.
  s = threadReducer(s, { type: 'event', seq: 3, event: { type: 'open_work.changed', botId: 'b1' } })
  expect(s.memoryTick).toBe(3)
})

test('NC5 run.model_stuck đặt stuck; thread.progress, run kết thúc hay tin bot xoá', () => {
  const stuck = { type: 'run.model_stuck', runId: 'r1', model: 'a/m', canSwitch: true }
  let s = run(emptyThread, [1, { type: 'run.started', runId: 'r1' }], [2, stuck])
  expect(s.stuck).toEqual({ runId: 'r1', model: 'a/m', canSwitch: true })
  s = run(s, [3, { type: 'thread.progress', runId: 'r1', delta: 'Dạ' }])
  expect(s.stuck).toBeNull()
  s = run(s, [4, { ...stuck, canSwitch: false }])
  expect(s.stuck).toEqual({ runId: 'r1', model: 'a/m', canSwitch: false })
  s = run(s, [5, { type: 'run.completed', runId: 'r1' }])
  expect(s.stuck).toBeNull()
  s = run(s, [6, { type: 'run.started', runId: 'r2' }, ], [7, { ...stuck, runId: 'r2' }], [8, { type: 'run.failed', runId: 'r2', error: 'x' }])
  expect(s.stuck).toBeNull()
  s = run(s, [9, { type: 'run.started', runId: 'r3' }], [10, { ...stuck, runId: 'r3' }], [11, { type: 'thread.message.created', message: msg('m9', 9, 'bot', 'xong', 'r3') }])
  expect(s.stuck).toBeNull()
})

test('NC5 stuck bị xoá khi nhận thẻ model_switch hoặc tin system cùng runId, không xoá khi khác runId', () => {
  const stuck = { type: 'run.model_stuck', runId: 'r1', model: 'a/m', canSwitch: true }
  const card = (id: string, seq: number, runId: string) => ({ ...msg(id, seq, 'bot', '', runId), role: 'system', blocks: [{ type: 'card', card: { kind: 'model_switch', to: 'b/m', causes: [], noImage: false } }] }) as unknown as Message
  const sys = (id: string, seq: number, runId: string) => ({ ...msg(id, seq, 'bot', 'ghi chú', runId), role: 'system' }) as unknown as Message
  const base = run(emptyThread, [1, { type: 'run.started', runId: 'r1' }], [2, stuck])
  expect(run(base, [3, { type: 'thread.message.created', message: card('c1', 1, 'r0') }]).stuck).not.toBeNull()
  expect(run(base, [3, { type: 'thread.message.created', message: card('c1', 1, 'r1') }]).stuck).toBeNull()
  expect(run(base, [3, { type: 'thread.message.created', message: sys('s1', 1, 'r1') }]).stuck).toBeNull()
})

test('group.routed chỉ đẩy lastSeq, phần còn lại của luồng giữ nguyên', () => {
  const s = threadReducer(emptyThread, { type: 'history', messages: [msg('m1', 1, 'user', 'a')], eventSeq: 3 })
  expect(run(s, [4, { type: 'group.routed', route: { messageId: 'm1', status: 'decided', reason: 'ack', botIds: [], runIds: [] } }])).toEqual({ ...s, lastSeq: 4 })
})
