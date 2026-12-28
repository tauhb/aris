import type { ProductEventT } from '@aris/contracts'
import { expect, test, vi } from 'vitest'
import { createNotifier, diffBots, shouldNotify, signalOf, tabTitle, type NotifySignal } from '../src/lib/notify.ts'

const msg = (card: Record<string, unknown>, runId: string | null = 'r1') => ({
  type: 'thread.message.created', message: { id: 'm1', seq: 1, role: 'bot', runId, blocks: [{ type: 'card', card }], createdAt: new Date(), replyToId: null, reactions: [], via: null, rating: null, authorId: null },
}) as ProductEventT
const sig = (event: ProductEventT) => signalOf('b1', 'Aris', event)!
const allowed = { botNotify: 'all', focused: false, permission: 'granted' } as const

const titles: Array<[string, ProductEventT, string]> = [
  ['xong', { type: 'run.completed', runId: 'r1' }, 'Aris đã xong'],
  ['lỗi', { type: 'run.failed', runId: 'r1', error: 'chi tiết lỗi bí mật' }, 'Aris gặp lỗi'],
  ['duyệt', msg({ kind: 'tool-approval', state: 'waiting', tool: 'shell', summary: 'rm -rf du-lieu-khach' }), 'Aris cần bạn duyệt'],
  ['duyệt máy ngoài', msg({ kind: 'approval', state: 'waiting', summary: 'rm -rf du-lieu-khach' }), 'Aris cần bạn duyệt'],
  ['hỏi', msg({ kind: 'ask', state: 'waiting', question: 'Chọn khách nào?' }), 'Aris hỏi bạn'],
  ['bí mật', msg({ kind: 'secret-request', state: 'waiting', name: 'github/token', reason: 'cần gọi API' }), 'Aris cần bí mật'],
  ['cầm máy', msg({ kind: 'need', state: 'waiting', reason: 'nhập OTP' }), 'Aris cần bạn cầm máy'],
]
test.each(titles)('nội dung %s chỉ có tên bot và loại việc', (_n, event, title) => {
  expect(shouldNotify(sig(event), allowed)).toEqual({ title, body: '', botId: 'b1', tag: expect.stringContaining('r1') })
  const text = JSON.stringify(shouldNotify(sig(event), allowed))
  for (const leak of ['rm -rf', 'Chọn khách', 'github', 'OTP', 'cần gọi', 'chi tiết']) expect(text).not.toContain(leak)
})

test('thẻ đã xử lý, tin thường và event khác không phải tín hiệu', () => {
  expect(signalOf('b1', 'Aris', msg({ kind: 'ask', state: 'answered' }))).toBeNull()
  expect(signalOf('b1', 'Aris', msg({ kind: 'bot-change', state: 'applied' }))).toBeNull()
  expect(signalOf('b1', 'Aris', msg({ kind: 'ask', state: 'waiting' }, null))).toBeNull()
  expect(signalOf('b1', 'Aris', { type: 'run.started', runId: 'r1' })).toBeNull()
  expect(signalOf('b1', 'Aris', { type: 'run.cancelled', runId: 'r1' })).toBeNull()
  expect(signalOf('b1', 'Aris', { type: 'thread.progress', runId: 'r1', delta: 'x' })).toBeNull()
  expect(signalOf('b1', 'Aris', { ...msg({ kind: 'ask', state: 'waiting' }), type: 'thread.message.updated' } as ProductEventT)).toBeNull()
})

const done = sig({ type: 'run.completed', runId: 'r1' }), failed = sig({ type: 'run.failed', runId: 'r1', error: 'x' }), ask = sig(msg({ kind: 'ask', state: 'waiting' }))
const combos: Array<[NotifySignal, 'all' | 'needs' | 'off', boolean, NotificationPermission | 'unsupported', boolean]> = []
for (const s of [done, failed, ask]) for (const n of ['all', 'needs', 'off'] as const) for (const f of [false, true]) for (const p of ['granted', 'denied', 'default', 'unsupported'] as const) {
  const byPref = n === 'all' || (n === 'needs' && s === ask)
  combos.push([s, n, f, p, byPref && !f && p === 'granted'])
}
test.each(combos)('tổ hợp %j notify=%s focused=%s quyền=%s → %s', (s, botNotify, focused, permission, want) => {
  expect(shouldNotify(s, { botNotify, focused, permission }) !== null).toBe(want)
})

test('chống lặp: mỗi (runId, loại) một lần; loại khác hoặc lượt khác vẫn báo; tag cố định để gộp giữa các tab', () => {
  const show = vi.fn()
  const n = createNotifier(show)
  n.fire(done, allowed); n.fire(done, allowed)
  expect(show).toHaveBeenCalledTimes(1)
  n.fire(ask, allowed)
  n.fire({ ...done, runId: 'r2' }, allowed)
  expect(show).toHaveBeenCalledTimes(3)
  expect(show.mock.calls[0]![0].tag).toBe(shouldNotify(done, allowed)!.tag)
})

test('chưa được báo do đang focus thì không tính là đã báo', () => {
  const show = vi.fn()
  const n = createNotifier(show)
  n.fire(done, { ...allowed, focused: true })
  expect(show).not.toHaveBeenCalled()
  n.fire(done, allowed)
  expect(show).toHaveBeenCalledTimes(1)
})

const row = (o: Partial<Parameters<typeof diffBots>[0][number]> = {}) => ({ id: 'b2', name: 'Lan', waiting: null, lastRun: null, ...o })
test('bot khác: so hai lần tải danh sách ra tín hiệu', () => {
  expect(diffBots([row()], [row({ lastRun: { id: 'r1', status: 'running' } })])).toEqual([])
  expect(diffBots([row({ lastRun: { id: 'r1', status: 'running' } })], [row({ lastRun: { id: 'r1', status: 'completed' } })]))
    .toEqual([{ botId: 'b2', botName: 'Lan', kind: 'done', runId: 'r1' }])
  expect(diffBots([row()], [row({ lastRun: { id: 'r2', status: 'failed' } })])).toEqual([{ botId: 'b2', botName: 'Lan', kind: 'failed', runId: 'r2' }])
  expect(diffBots([row({ lastRun: { id: 'r1', status: 'completed' } })], [row({ lastRun: { id: 'r1', status: 'completed' } })])).toEqual([])
  const w = { messageId: 'm1', runId: 'r3', kind: 'tool-approval' as const }
  expect(diffBots([row()], [row({ waiting: w })])).toEqual([{ botId: 'b2', botName: 'Lan', kind: 'approve', runId: 'r3' }])
  expect(diffBots([row({ waiting: w })], [row({ waiting: w })])).toEqual([])
  // Bot mới thấy lần đầu: không báo chuyện cũ.
  expect(diffBots([], [row({ waiting: w })])).toEqual([])
})

test('tiêu đề tab', () => {
  expect(tabTitle(0)).toBe('aris')
  expect(tabTitle(2)).toBe('(2) aris')
})

test('lượt routine bỏ qua (routine_skip) không báo "đã xong"', () => {
  expect(signalOf('b1', 'Aris', { type: 'run.completed', runId: 'r1', skipped: true })).toBeNull()
  expect(diffBots([row({ lastRun: { id: 'r1', status: 'running' } })], [row({ lastRun: { id: 'r1', status: 'completed', skipped: true } })])).toEqual([])
  expect(diffBots([row()], [row({ lastRun: { id: 'r2', status: 'completed', skipped: true } })])).toEqual([])
})

test('lượt quiet xong không báo; lỗi và thẻ chờ vẫn báo', () => {
  expect(signalOf('b', 'Bin', { type: 'run.completed', runId: 'r', quiet: true })).toBeNull()
  const row = (lastRun: unknown) => ({ id: 'b', name: 'Bin', waiting: null, lastRun }) as never
  expect(diffBots([row(null)], [row({ id: 'r', status: 'completed', quiet: true })])).toEqual([])
  expect(diffBots([row(null)], [row({ id: 'r', status: 'failed', quiet: true })]).map((s) => s.kind)).toEqual(['failed'])
})

test('diffBots: lượt xong bị giữ im vì goal còn chạy, goal kết thúc thì báo xong', () => {
  const quiet = { id: 'r1', status: 'completed', quiet: true }
  expect(diffBots([row({ lastRun: { id: 'r1', status: 'running' } })], [row({ lastRun: quiet })])).toEqual([])
  expect(diffBots([row({ lastRun: quiet })], [row({ lastRun: { id: 'r1', status: 'completed', quiet: false } })])).toEqual([{ botId: 'b2', botName: 'Lan', kind: 'done', runId: 'r1' }])
})

test('cuộc mật: tiêu đề chung, không tên bot, bấm vào mở đúng cuộc mật', () => {
  const event = msg({ kind: 'ask', state: 'waiting', question: 'Chọn khách nào?' })
  const n = shouldNotify({ ...sig(event), sealedThreadId: 't-mat' }, allowed)!
  expect(n).toEqual({ title: 'Bạn có tin mới trong cuộc trò chuyện mật', body: '', botId: 'b1', tag: expect.stringContaining('r1'), href: '/app/b1?sealed=t-mat' })
  expect(JSON.stringify(n)).not.toContain('Aris đ')
  expect(n.title).not.toContain('Aris')
  const done = shouldNotify({ ...sig({ type: 'run.completed', runId: 'r2' }), sealedThreadId: 't-mat' }, allowed)!
  expect(done.title).toBe('Bạn có tin mới trong cuộc trò chuyện mật')
})
