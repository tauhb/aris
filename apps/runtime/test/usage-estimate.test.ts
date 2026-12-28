// NC15b mục 4.4: lời gọi bị cắt giữa chừng không có usage vẫn ghi sổ bằng số ước tính.
import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { abandonReason, requestChars, tapUsage } from '../bridge/usage-estimate.js'

type Chunk = Record<string, unknown>
const opts = { messages: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(400) }] }, { role: 'assistant', content: [{ type: 'tool-call', name: 'a', arguments: { q: 'y'.repeat(30) } }] }] }
async function* gen(chunks: Chunk[]) { for (const c of chunks) yield c }
async function drain(options: unknown, chunks: Chunk[], stopAfter?: number) {
  const seen: Array<[unknown, boolean]> = []
  let i = 0
  for await (const _ of tapUsage(options, gen(chunks), (u: unknown, e: boolean) => seen.push([u, e]))) { if (stopAfter !== undefined && ++i >= stopAfter) break }
  return seen
}

test('có usage thật thì báo usage đó, không ước tính', async () => {
  const u = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  expect(await drain(opts, [{ type: 'text-delta', text: 'ab' }, { type: 'usage', usage: u }, { type: 'finish', reason: { kind: 'completed' } }])).toEqual([[u, false]])
})

test('bên đọc dừng giữa chừng (người bấm Dừng) sau khi đã nhận chữ: vào = ký tự yêu cầu ÷ 4, ra = ký tự đã nhận ÷ 4, estimated', async () => {
  const seen = await drain(opts, [{ type: 'text-delta', text: 'a'.repeat(40) }, { type: 'tool-call-delta', argumentsDelta: 'b'.repeat(8) }, { type: 'text-delta', text: 'không tới' }], 2)
  expect(seen).toEqual([[{ inputTokens: Math.ceil(requestChars(opts) / 4), outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 }, true]])
  expect(requestChars(opts)).toBe(400 + JSON.stringify({ q: 'y'.repeat(30) }).length)
})

test('finish aborted với usage toàn 0 vẫn ghi ước tính', async () => {
  const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const seen = await drain(opts, [{ type: 'text-delta', text: 'abcd' }, { type: 'usage', usage: zero }, { type: 'finish', reason: { kind: 'aborted' } }])
  expect(seen).toEqual([[{ inputTokens: Math.ceil(requestChars(opts) / 4), outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, true]])
})

test('mất kết nối giữa chừng (stream ném lỗi) sau khi có chữ: ghi ước tính rồi vẫn ném lỗi', async () => {
  const seen: Array<[unknown, boolean]> = []
  async function* broken() { yield { type: 'text-delta', text: 'abcdefgh' }; throw new Error('ECONNRESET') }
  await expect((async () => { for await (const _ of tapUsage(opts, broken(), (u: unknown, e: boolean) => seen.push([u, e]))) {} })()).rejects.toThrow('ECONNRESET')
  expect(seen).toEqual([[expect.objectContaining({ outputTokens: 2 }), true]])
})

test('lỗi trước khi có chữ (429, 402 trần) không ghi dòng nào', async () => {
  const zero = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  expect(await drain(opts, [{ type: 'usage', usage: zero }, { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMITED', message: '429' } } }])).toEqual([])
})

const aborted = (reason: unknown) => { const c = new AbortController(); c.abort(reason); return c.signal }

test('lần thử lớp chuỗi tự bỏ (quá giờ, Đổi AI) chưa nhận chữ nào: không ghi dòng', async () => {
  const o = { ...opts, signal: aborted(abandonReason('model không phản hồi')) }
  expect(await drain(o, [{ type: 'finish', reason: { kind: 'aborted' } }])).toEqual([])
  // Bên đọc bỏ giữa chừng mà chưa có chữ: cũng không ghi.
  expect(await drain({ ...opts, signal: aborted(abandonReason('đổi AI theo yêu cầu')) }, [{ type: 'text-delta', text: '' }, { type: 'text-delta', text: 'x' }], 1)).toEqual([])
  expect(await drain(opts, [{ type: 'text-delta', text: '' }, { type: 'text-delta', text: 'x' }], 1)).toEqual([])
})

test('người dùng dừng lượt giữa chừng (signal của lượt huỷ) dù chưa có chữ: một dòng ước tính phần vào', async () => {
  const o = { ...opts, signal: aborted(new Error('người dùng dừng')) }
  expect(await drain(o, [{ type: 'finish', reason: { kind: 'aborted' } }])).toEqual([[{ inputTokens: Math.ceil(requestChars(opts) / 4), outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, true]])
})
