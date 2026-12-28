import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần
import { isTooLarge, shrinkMessages, withShrink } from '../bridge/shrink.js'

const img = { type: 'image', attachment: { id: 'a' } }
// Hình dạng thật của dsh-llm createToolResultMessage: role tool, source.kind tool, toolCallId, content là mảng khối text.
const msgs = [
  { role: 'user', content: [{ type: 'text', text: 'cũ' }, img], source: { kind: 'user' } },
  { role: 'tool', source: { kind: 'tool', callId: 'c1' }, toolCallId: 'c1', content: [{ type: 'text', text: 'T'.repeat(5000) }] },
  { role: 'user', content: [{ type: 'text', text: 'mới' }, img], source: { kind: 'user' } },
]

test('nhận 413', () => {
  expect(isTooLarge({ code: 'INVALID_REQUEST', message: 'HTTP 413 Payload Too Large' })).toBe(true)
  expect(isTooLarge({ code: 'INVALID_REQUEST', message: 'request body too large' })).toBe(true)
  expect(isTooLarge({ code: 'INVALID_REQUEST', message: 'bad schema' })).toBe(false)
  expect(isTooLarge({ code: 'CONTEXT_WINDOW_EXCEEDED', message: '413: Request Entity Too Large' })).toBe(true)
  expect(isTooLarge({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'maximum context length is 16384 tokens' })).toBe(false)
  expect(isTooLarge({ code: 'RATE_LIMIT', message: '413' })).toBe(false)
  // 413 là đuôi của số khác: không phải mã HTTP.
  expect(isTooLarge({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'requested 140,413 tokens, limit 128000' })).toBe(false)
  expect(isTooLarge({ code: 'INVALID_REQUEST', message: 'input 1.413 MB, 2413 items' })).toBe(false)
  expect(isTooLarge({ code: 'INVALID_REQUEST', message: 'status 413' })).toBe(true)
})

test('bước 2 giữ dòng chân có id kho sau phần đã rút', () => {
  const footer = '[Kết quả đầy đủ: id=ab12cd34, 9.000 ký tự. Gọi read_result để xem phần còn lại.]'
  const withId = [{ role: 'tool', source: { kind: 'tool', callId: 'c2' }, toolCallId: 'c2', content: [{ type: 'text', text: `${'K'.repeat(8000)}\n${footer}` }] }]
  const out = shrinkMessages(withId, 2)[0].content[0].text
  expect(out.length).toBeLessThan(1300)
  expect(out).toContain('[đã rút gọn')
  expect(out.endsWith(footer)).toBe(true)
  // Không có dòng chân thì không thêm gì.
  expect(shrinkMessages(msgs, 2)[1].content[0].text).not.toContain('Kết quả đầy đủ')
})

test('bước 1 bỏ ảnh trừ tin người dùng mới nhất; bước 2 rút kết quả tool dài', () => {
  const s1 = shrinkMessages(msgs, 1)
  expect(s1[0].content).toEqual([{ type: 'text', text: 'cũ' }, { type: 'text', text: '[ảnh đã bỏ để vừa giới hạn]' }])
  expect(s1[2].content).toContainEqual(img)
  const s2 = shrinkMessages(s1, 2)
  expect(s2[1].content[0].text.length).toBeLessThan(1200)
  expect(s2[1].content[0].text).toContain('[đã rút gọn')
  expect(s2[1].toolCallId).toBe('c1')
  expect((msgs[1].content[0] as { text: string }).text.length).toBe(5000)
})

const tooLarge = { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', message: '413 Payload Too Large' } } }
const ok = [{ type: 'text-delta', text: 'xong' }, { type: 'finish', reason: { kind: 'stop' } }]
async function collect(it: AsyncIterable<any>) {
  const out: any[] = []
  for await (const c of it) out.push(c)
  return out
}

test('withShrink: 413 hai lần rồi chạy được ở bước 2', async () => {
  const seen: any[] = []
  const call = async function* (o: any) {
    seen.push(o.messages)
    if (seen.length < 3) yield tooLarge
    else yield* ok
  }
  const out = await collect(withShrink({ messages: msgs }, call))
  expect(seen).toHaveLength(3)
  expect(seen[0]).toBe(msgs)
  expect(seen[1][0].content[1].text).toBe('[ảnh đã bỏ để vừa giới hạn]')
  expect(seen[2][1].content[0].text).toContain('[đã rút gọn')
  expect(out.at(-1).reason.kind).toBe('stop')
})

test('withShrink: hết bước vẫn 413 thì báo CONTEXT_WINDOW_EXCEEDED để dsh nén', async () => {
  const call = async function* () { yield tooLarge }
  const out = await collect(withShrink({ messages: msgs }, call))
  expect(out.at(-1).reason.failure.code).toBe('CONTEXT_WINDOW_EXCEEDED')
})

test('withShrink: lỗi khác đi qua nguyên vẹn, không gọi lại', async () => {
  let n = 0
  const other = { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: '500' } } }
  const call = async function* () {
    n++
    yield other
  }
  expect(await collect(withShrink({ messages: msgs }, call))).toEqual([other])
  expect(n).toBe(1)
})
