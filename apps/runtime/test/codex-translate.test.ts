import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { displayCommand, failureOf, TurnTranslator } from '../src/agents/codex/translate.ts'

const ctx = { botId: 'b1', runId: 'r1', model: 'may1/gpt-6-luna' }
const translator = () => new TurnTranslator(ctx)
const started = (item: unknown) => ['item/started', { item }] as const
const completed = (item: unknown) => ['item/completed', { item }] as const

/** Lượt thật đã ghi: chạy một lệnh, có lời giữa lượt và câu trả lời. */
const recorded = readFileSync(join(import.meta.dirname, 'fixtures/codex-turn.txt'), 'utf8').split('\n')
  .filter((l) => l.startsWith('< ')).map((l) => JSON.parse(l.slice(2))).filter((m) => typeof m.method === 'string' && m.id === undefined)
const run = () => { const t = translator(); return recorded.flatMap((m) => t.handle(m.method, m.params)) }

test('dịch lượt thật đã ghi: đúng thứ tự và không ghi trùng tin', () => {
  const out = run()
  const kinds = out.filter((m) => m.type !== 'stream.chunk').map((m) => (m.type === 'event.durable' ? m.eventType : m.type))
  expect(kinds).toEqual(['turn/start', 'agent.step', 'tool/call', 'agent.step', 'tool/result', 'usage', 'assistant/message', 'usage', 'turn/end'])
  expect(out.filter((m) => m.eventType === 'assistant/message')).toHaveLength(1)
})

test('lời giữa lượt không vào câu trả lời, cũng không vào luồng chữ', () => {
  const out = run()
  const stream = out.filter((m) => m.type === 'stream.chunk').map((m) => m.text).join('')
  expect(stream).toContain('Đã tạo')
  expect(stream).not.toContain('Tôi tạo file')
  const answer = out.find((m) => m.eventType === 'assistant/message') as any
  expect(answer.data.message.content[0].text).toContain('Đã tạo')
  expect(answer.data.message.content[0].text).not.toContain('Tôi tạo file')
  expect(out.find((m) => m.type === 'agent.step')).toMatchObject({ botId: 'b1', runId: 'r1', text: 'Tôi tạo file trong thư mục làm việc hiện tại.' })
})

test('usage lấy last, không lấy total; đầu vào đã trừ cache; đánh dấu nằm trong gói', () => {
  const us = run().filter((m) => m.type === 'usage')
  expect(us[1]).toMatchObject({ kind: 'turn', model: 'may1/gpt-6-luna', billing: 'plan', usage: { inputTokens: 25512 - 25216, outputTokens: 20, cacheReadTokens: 25216, cacheWriteTokens: 0 } })
})

test('lệnh xong có dòng hoạt động không kèm vỏ shell', () => {
  const steps = run().filter((m) => m.type === 'agent.step').map((m) => m.text)
  expect(steps).toContain("Đã chạy: printf 'xin chào' > ten-file.txt")
})

test.each([
  ['commandExecution', { command: 'ls', status: 'completed', exitCode: 0 }],
  ['fileChange', { changes: [{ path: 'a.md', kind: { type: 'update' }, diff: '' }], status: 'completed' }],
  ['mcpToolCall', { server: 's', tool: 't', status: 'completed', arguments: {} }],
  ['webSearch', { query: 'q', action: null }],
  ['dynamicToolCall', { tool: 't', status: 'completed', arguments: {} }],
])('%s: bắt đầu là tool/call, xong là tool/result', (type, rest) => {
  const t = translator()
  const item = { type, id: 'i1', ...rest }
  expect(t.handle(...started(item)).map((m) => m.eventType)).toEqual(['tool/call'])
  expect(t.handle(...completed(item)).map((m) => m.eventType)).toContain('tool/result')
})

test('lệnh thất bại đánh lỗi tool; bị từ chối thì không tính là lỗi', () => {
  const t = translator()
  const failed = t.handle(...completed({ type: 'commandExecution', id: 'a', command: 'x', status: 'failed', exitCode: 1 }))
  expect(failed.find((m) => m.eventType === 'tool/result')).toMatchObject({ data: { message: { isError: true } } })
  expect(failed.find((m) => m.type === 'agent.step')).toMatchObject({ text: 'Lệnh lỗi: x' })
  const declined = t.handle(...completed({ type: 'commandExecution', id: 'b', command: 'y', status: 'declined', exitCode: null }))
  expect(declined.find((m) => m.eventType === 'tool/result')).toMatchObject({ data: { message: { isError: false } } })
  expect(declined.some((m) => m.type === 'agent.step')).toBe(false)
})

test('loại item lạ và sự kiện lạ không làm vỡ lượt', () => {
  const t = translator()
  expect(t.handle(...started({ type: 'reasoning', id: 'x', summary: [] }))).toEqual([])
  expect(t.handle(...completed({ type: 'kieu-moi', id: 'y' }))).toEqual([])
  expect(t.handle('su-kien-moi', {})).toEqual([])
  expect(t.handle('item/agentMessage/delta', { itemId: 'chua-bat-dau', delta: 'a' })).toEqual([{ type: 'stream.chunk', botId: 'b1', runId: 'r1', text: 'a' }])
})

test('agentMessage không có phase coi là câu trả lời', () => {
  const t = translator()
  t.handle(...started({ type: 'agentMessage', id: 'm', text: '', phase: null }))
  expect(t.handle('item/agentMessage/delta', { itemId: 'm', delta: 'x' })).toHaveLength(1)
  expect(t.handle(...completed({ type: 'agentMessage', id: 'm', text: 'x', phase: null }))[0]).toMatchObject({ eventType: 'assistant/message' })
})

test('một item chỉ đăng một lần dù completed đến hai lần', () => {
  const t = translator()
  const item = { type: 'agentMessage', id: 'm', text: 'x', phase: 'final_answer' }
  expect(t.handle(...completed(item))).toHaveLength(1)
  expect(t.handle(...completed(item))).toEqual([])
})

test('turn/completed theo trạng thái', () => {
  const end = (turn: unknown) => translator().handle('turn/completed', { threadId: 't', turn })[0]
  expect(end({ id: 'x', status: 'completed', error: null })).toMatchObject({ eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  expect(end({ id: 'x', status: 'interrupted', error: null })).toMatchObject({ eventType: 'turn/end', data: { reason: { kind: 'cancelled' } } })
  expect(end({ id: 'x', status: 'failed', error: { message: 'hỏng', codexErrorInfo: 'internalServerError' } })).toMatchObject({ eventType: 'turn/end', data: { reason: { kind: 'error', message: 'hỏng' } } })
})

test('hết hạn mức và chưa đăng nhập ra lời có hướng dẫn', () => {
  expect(failureOf({ message: 'x', codexErrorInfo: 'usageLimitExceeded' })).toMatch(/đã hết lượt.*không tự chuyển model/)
  expect(failureOf({ message: 'x', codexErrorInfo: 'unauthorized' })).toMatch(/chưa đăng nhập/)
  expect(failureOf({ message: 'lỗi gốc', codexErrorInfo: 'badRequest' })).toBe('lỗi gốc')
  expect(failureOf(null)).toMatch(/Codex/)
})

test('giờ đặt lại hạn mức nằm trong lời báo khi biết', () => {
  const now = Date.UTC(2026, 10, 5, 10)
  expect(failureOf({ message: 'x', codexErrorInfo: 'usageLimitExceeded' }, { resetsAt: now / 1000 + 2 * 3600, now })).toContain('Đặt lại sau 2 giờ')
  expect(failureOf({ message: 'x', codexErrorInfo: 'usageLimitExceeded' }, { resetsAt: now / 1000 + 30 * 60, now })).toContain('Đặt lại sau 30 phút')
})

test('hiện lệnh không kèm vỏ shell, chỉ khi bóc được chắc chắn', () => {
  expect(displayCommand({ command: '/bin/zsh -lc "a b"', proposedExecpolicyAmendment: ['/bin/zsh', '-lc', 'x > y'] })).toBe('x > y')
  expect(displayCommand({ command: '/bin/zsh -lc "ls -la"' })).toBe('ls -la')
  expect(displayCommand({ command: "/bin/bash -c 'ls'" })).toBe('ls')
  // Có dấu thoát thì giữ nguyên văn, để người duyệt thấy đúng thứ sẽ chạy.
  expect(displayCommand({ command: '/bin/zsh -lc "echo \\"a\\""' })).toBe('/bin/zsh -lc "echo \\"a\\""')
  expect(displayCommand({ command: 'python3 x.py' })).toBe('python3 x.py')
  expect(displayCommand({ command: 'x', proposedExecpolicyAmendment: ['git', 'status'] })).toBe('x')
})
