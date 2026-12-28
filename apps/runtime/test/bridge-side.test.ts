// NC23b Hỏi ngang: phần thuần của bridge/side.js (cắt tới ranh giới tool cân, dựng yêu cầu, chạy một câu với một lần thử lại).
import { afterEach, expect, test, vi } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { answerSide, balancedSnapshot, SIDE_PROMPT, SIDE_RETRY, sideBudgetTap, sideRequest, sideRouted, sideUsageMessage } from '../bridge/side.js'

afterEach(() => { vi.useRealTimers() })

const user = (id: string, text: string) => ({ id, role: 'user', content: [{ type: 'text', text }] })
const asst = (id: string, ...calls: string[]) => ({ id, role: 'assistant', content: [{ type: 'text', text: 'ok' }, ...calls.map((c) => ({ type: 'tool-call', id: c, name: 'shell', arguments: '{}' }))] })
const tool = (id: string, callId: string) => ({ id, role: 'tool', toolCallId: callId, content: [{ type: 'text', text: 'kq' }] })

test('balancedSnapshot: tin assistant có 2 tool_call mà mới 1 kết quả thì bỏ tin đó và mọi tin sau, toolHistory cắt theo', () => {
  const msgs = [user('m1', 'a'), asst('m2'), user('m3', 'b'), asst('m4', 'c1', 'c2'), tool('m5', 'c1'), user('m6', 'c')]
  const th = { tools: [{ name: 'x' }], updates: [{ messageId: 'm3', additions: [] }, { messageId: 'm5', additions: [] }, { messageId: 'm6', additions: [] }] }
  const r = balancedSnapshot(msgs, th)
  expect(r.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2', 'm3'])
  expect(r.toolHistory.updates).toEqual([{ messageId: 'm3', additions: [] }])
  expect(r.toolHistory.tools).toBe(th.tools)
})

test('balancedSnapshot: lịch sử cân thì giữ nguyên, cùng tham chiếu từng tin và toolHistory', () => {
  const msgs = [user('m1', 'a'), asst('m2', 'c1', 'c2'), tool('m3', 'c1'), tool('m4', 'c2'), asst('m5')]
  const th = { tools: [], updates: [] }
  const r = balancedSnapshot(msgs, th)
  expect(r.messages).toHaveLength(5)
  r.messages.forEach((m: unknown, i: number) => expect(m).toBe(msgs[i]))
  expect(r.toolHistory).toBe(th)
  // Bản sao mảng: gọi sau không làm đổi mảng gốc.
  expect(r.messages).not.toBe(msgs)
})

test('balancedSnapshot: lượt chưa có kết quả nào (tool_call cuối cùng) bị bỏ', () => {
  const msgs = [user('m1', 'a'), asst('m2', 'c1')]
  expect(balancedSnapshot(msgs, undefined).messages.map((m: { id: string }) => m.id)).toEqual(['m1'])
})

const header = { config: { provider: 'p', model: 'm', system: 'SYS', reasoningEffort: 'high' }, tools: [{ name: 't1' }, { name: 't2' }] }

test('sideRequest: tools và các tin đầu y hệt header và snapshot, pairs ở giữa, câu hỏi cuối, không có maxTokens', () => {
  const snapshot = { messages: [user('m1', 'a'), asst('m2')], toolHistory: { tools: [], updates: [] } }
  const signal = new AbortController().signal
  const req = sideRequest({ header, snapshot, sessionId: 'S1', pairs: [{ question: 'Q1', answer: 'A1' }], question: 'Hỏi gì đó', signal })
  expect(req.tools).toBe(header.tools)
  expect(req.provider).toBe('p'); expect(req.system).toBe('SYS')
  expect(req.messages.slice(0, 2)).toEqual(snapshot.messages)
  req.messages.slice(0, 2).forEach((m: unknown, i: number) => expect(m).toBe(snapshot.messages[i]))
  expect(req.messages).toHaveLength(5)
  expect(req.messages[2]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'Q1' }], source: { kind: 'aris-side' } })
  expect(req.messages[3]).toMatchObject({ role: 'assistant', content: [{ type: 'text', text: 'A1' }] })
  expect(req.messages[4]).toMatchObject({ role: 'user', content: [{ type: 'text', text: `${SIDE_PROMPT}\n\nHỏi gì đó` }] })
  expect(req.toolHistory).toBe(snapshot.toolHistory)
  expect(req).toMatchObject({ sessionId: 'S1', purpose: 'side', signal })
  expect('maxTokens' in req).toBe(false)
})

test('sideRequest: retry thêm tin nhắc không gọi tool ở cuối; header không có tool thì không có trường tools', () => {
  const snapshot = { messages: [], toolHistory: undefined }
  const req = sideRequest({ header: { config: { provider: 'p', model: 'm' } }, snapshot, sessionId: 'S', pairs: [], question: 'q', retry: true })
  expect(req.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: SIDE_RETRY }] })
  expect('tools' in req).toBe(false)
})

type Chunk = Record<string, unknown>
const textRun = (...parts: string[]): Chunk[] => [...parts.map((text) => ({ type: 'text-delta', index: 0, text })), { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 } }, { type: 'finish', reason: { kind: 'stop' } }]
const toolRun = (): Chunk[] => [{ type: 'block-start', index: 0, blockType: 'tool-call' }, { type: 'tool-call-delta', index: 0, id: 'c', name: 'shell', argumentsDelta: '{}' }, { type: 'finish', reason: { kind: 'tool-calls' } }]
const streamOf = (runs: Chunk[][]) => {
  const calls: Array<{ messages: Array<{ content: Array<{ text: string }> }> }> = []
  const stream = vi.fn(async function* (req: (typeof calls)[number]) { calls.push(req); for (const c of runs[calls.length - 1] ?? []) yield c })
  return { stream, calls }
}
const base = { model: 'm', messages: [user('m1', 'a')] }

test('answerSide: tool_call lần 1, chữ lần 2 thì thành công sau 2 lần gọi, lần 2 có nhắc SIDE_RETRY', async () => {
  const { stream, calls } = streamOf([toolRun(), textRun('Xin ', 'chào')])
  const r = await answerSide({ stream, request: base })
  expect(r).toMatchObject({ text: 'Xin chào', model: 'm', usage: { outputTokens: 2 } })
  expect(stream).toHaveBeenCalledTimes(2)
  expect(calls[0]!.messages).toHaveLength(1)
  expect(calls[1]!.messages.at(-1)!.content[0]!.text).toBe(SIDE_RETRY)
})

test('answerSide: tool_call cả hai lần thì error tool', async () => {
  const { stream } = streamOf([toolRun(), toolRun()])
  expect(await answerSide({ stream, request: base })).toEqual({ error: 'tool', partial: '' })
  expect(stream).toHaveBeenCalledTimes(2)
})

test('answerSide: request là hàm thì nhận cờ retry', async () => {
  const { stream } = streamOf([toolRun(), textRun('ổn')])
  const build = vi.fn((retry: boolean) => ({ ...base, retry }))
  expect(await answerSide({ stream, request: build })).toMatchObject({ text: 'ổn' })
  expect(build.mock.calls.map((c) => c[0])).toEqual([false, true])
})

test('answerSide: huỷ giữa chừng thì cancelled kèm phần dở, không thử lại', async () => {
  const ac = new AbortController()
  const stream = vi.fn(async function* () {
    yield { type: 'text-delta', index: 0, text: 'đang viế' }
    ac.abort()
    yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'x', code: 'ABORTED' } } }
  })
  expect(await answerSide({ stream, request: { ...base, signal: ac.signal }, signal: ac.signal })).toEqual({ error: 'cancelled', partial: 'đang viế' })
  expect(stream).toHaveBeenCalledTimes(1)
})

test('answerSide: luồng ném lỗi thì failed kèm message; khi đã huỷ thì cancelled', async () => {
  const boom = vi.fn(async function* () { yield { type: 'text-delta', index: 0, text: 'a' }; throw new Error('mạng đứt') })
  expect(await answerSide({ stream: boom, request: base })).toEqual({ error: 'failed', partial: 'a', message: 'mạng đứt' })
  const ac = new AbortController(); ac.abort()
  expect(await answerSide({ stream: boom, request: base, signal: ac.signal })).toMatchObject({ error: 'cancelled' })
})

test('answerSide: lỗi từ model thì failed, hết token thì cut kèm phần đã có, trả rỗng thì failed', async () => {
  const err = streamOf([[{ type: 'finish', reason: { kind: 'error', failure: { message: 'quá tải', code: 'X' } } }]])
  expect(await answerSide({ stream: err.stream, request: base })).toEqual({ error: 'failed', partial: '', message: 'quá tải' })
  const cut = streamOf([[{ type: 'text-delta', index: 0, text: 'dài quá' }, { type: 'finish', reason: { kind: 'max-tokens' } }]])
  expect(await answerSide({ stream: cut.stream, request: base })).toEqual({ error: 'cut', partial: 'dài quá' })
  const empty = streamOf([[{ type: 'finish', reason: { kind: 'stop' } }]])
  expect(await answerSide({ stream: empty.stream, request: base })).toMatchObject({ error: 'failed' })
})

test('answerSide: onText không gọi dày hơn 300 ms và luôn mang chữ đã gom', async () => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000)
  const stream = vi.fn(async function* () {
    for (let i = 0; i < 10; i++) { yield { type: 'text-delta', index: 0, text: `${i}` }; vi.advanceTimersByTime(100) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const seen: string[] = []
  const r = await answerSide({ stream, request: base, onText: (t: string) => seen.push(t) })
  expect(r).toMatchObject({ text: '0123456789' })
  // 10 đoạn cách nhau 100 ms (tổng ~1 giây): chỉ vài lần báo, các lần cách nhau ít nhất 300 ms (tức ≥ 3 đoạn).
  expect(seen).toEqual(['0', '0123', '0123456', '0123456789'])
})

test('F1 sideRouted: model có route riêng thì provider đổi sang route, giữ nguyên các trường khác; không có route thì giữ nguyên', () => {
  const o = { provider: 'aris-gateway', model: 'm', messages: [], sideCtx: { owner: 'b', userId: 'u', route: 'aris-gateway-responses' } }
  expect(sideRouted(o)).toEqual({ ...o, provider: 'aris-gateway-responses' })
  const plain = { provider: 'aris-gateway', model: 'm', sideCtx: { owner: 'b', userId: 'u' } }
  expect(sideRouted(plain)).toBe(plain)
})

test('F2 sideBudgetTap: ARIS_BUDGET_EXCEEDED đổi mã thành BUDGET_EXCEEDED, không có tác dụng phụ nào (không nhận callback báo dừng), chunk khác đi nguyên', async () => {
  const chunks = [{ type: 'text-delta', text: 'a' }, { type: 'finish', reason: { kind: 'error', failure: { code: 'X', message: '402 ARIS_BUDGET_EXCEEDED Công ty' } } }]
  const out: Array<Record<string, any>> = []
  expect(sideBudgetTap.length).toBe(1)
  for await (const c of sideBudgetTap((async function* () { yield* chunks })())) out.push(c)
  expect(out[0]).toBe(chunks[0])
  expect(out[1]!.reason.failure.code).toBe('BUDGET_EXCEEDED')
})

test('F2 answerSide: chạm trần thì error budget kèm phần dở, không thử lại', async () => {
  const stream = vi.fn(async function* () {
    yield { type: 'text-delta', index: 0, text: 'dở' }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'BUDGET_EXCEEDED', message: 'ARIS_BUDGET_EXCEEDED Aris' } } }
  })
  expect(await answerSide({ stream, request: base })).toMatchObject({ error: 'budget', partial: 'dở' })
  expect(stream).toHaveBeenCalledTimes(1)
})

test('F3/F4 sideUsageMessage: không runId, mang userId và botId chụp lúc hỏi; gói lấy từ chụp, không tra phiên', () => {
  const sideCtx = { owner: 'b1', userId: 'u2', plans: { c1: 'chatgpt' } }
  const m = sideUsageMessage({ options: { model: 'c1/mock-a', sideCtx }, usage: { inputTokens: 1, outputTokens: 2 }, estimated: true })
  expect(m).toEqual({ type: 'usage', botId: 'b1', kind: 'side', model: 'c1/mock-a', userId: 'u2', billing: 'plan', estimated: true, usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } })
  expect('runId' in m).toBe(false)
  expect(sideUsageMessage({ options: { model: 'c9/x', sideCtx: { owner: 'b1', userId: 'u2' } }, usage: { inputTokens: 1 } })).not.toHaveProperty('billing')
  expect(sideUsageMessage({ options: { model: 'c9/x', sideCtx: { owner: 'b1', userId: 'u2' } }, usage: {} })).toBeUndefined()
})

test('F5 onText: lần phát cuối luôn mang đủ chữ, nhịp 300 ms không đặt lại khi thử lại, tool trả phần dở của các lần thử', async () => {
  vi.useFakeTimers(); vi.setSystemTime(2_000_000)
  const seen: string[] = []
  const runs = [
    [{ type: 'text-delta', index: 0, text: 'mở đầu ' }, { type: 'block-start', index: 1, blockType: 'tool-call' }, { type: 'finish', reason: { kind: 'tool-calls' } }],
    [{ type: 'text-delta', index: 0, text: 'x' }, { type: 'text-delta', index: 0, text: 'y' }, { type: 'finish', reason: { kind: 'stop' } }],
  ]
  let n = 0
  const stream = vi.fn(async function* () { for (const c of runs[n++]!) { yield c; vi.advanceTimersByTime(50) } })
  const r = await answerSide({ stream, request: base, onText: (t: string) => seen.push(t) })
  expect(r).toMatchObject({ text: 'xy' })
  // Lần 1 phát 'mở đầu ' ngay; lần 2 cách chưa tới 300 ms nên không phát 'x', nhưng chữ cuối 'xy' vẫn được phát.
  expect(seen).toEqual(['mở đầu ', 'xy'])
  n = 0
  const two = [runs[0]!, [{ type: 'text-delta', index: 0, text: 'lại ' }, { type: 'block-start', index: 1, blockType: 'tool-call' }, { type: 'finish', reason: { kind: 'tool-calls' } }]]
  const s2 = vi.fn(async function* () { for (const c of two[n++]!) yield c })
  expect(await answerSide({ stream: s2, request: base })).toEqual({ error: 'tool', partial: 'lại' })
})

test('F6 sideRequest: chỉ giữ 20 cặp hỏi–đáp gần nhất', () => {
  const pairs = Array.from({ length: 25 }, (_, i) => ({ question: `Q${i}`, answer: `A${i}` }))
  const req = sideRequest({ header, snapshot: { messages: [], toolHistory: undefined }, sessionId: 'S', pairs, question: 'q' })
  expect(req.messages).toHaveLength(41)
  expect(req.messages[0].content[0].text).toBe('Q5')
})

test('sideRequest: sideCtx đi theo yêu cầu', () => {
  const sideCtx = { owner: 'b', userId: 'u' }
  expect(sideRequest({ header, snapshot: { messages: [], toolHistory: undefined }, sessionId: 'S', pairs: [], question: 'q', sideCtx }).sideCtx).toBe(sideCtx)
})
