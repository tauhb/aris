import { expect, test } from 'vitest'
import type { RecordedRequest } from '@aris/testkit'
import { botOfRequest, compileModelSteps, matchRequest, type CompileCtx } from '../src/compile.ts'
import type { Step } from '../src/types.ts'

const req = (o: { system: string; lastUser?: string; lastRole?: string; messages?: RecordedRequest['messages'] }): RecordedRequest => ({
  auth: undefined, headers: {}, model: 'mock-a', toolNames: [], body: {},
  messages: o.messages ?? [{ role: 'system', content: o.system }, { role: 'user', content: o.lastUser ?? '' }],
  lastRole: o.lastRole ?? 'user', lastUserText: o.lastUser ?? '',
})
const mk = (all: RecordedRequest[]): CompileCtx => ({ botNames: ['An', 'Binh'], botMarker: (b) => `CHI-DAN-${b}`, requests: () => all })

test('botOfRequest nhận bot theo dấu trong system prompt', () => {
  const ctx = mk([])
  expect(botOfRequest(req({ system: 'xx CHI-DAN-Binh yy' }), ctx)).toBe('Binh')
  expect(botOfRequest(req({ system: 'không có' }), ctx)).toBeNull()
})

test('match theo bot, lastUser (equals, includes, re) và nth', () => {
  const r1 = req({ system: 'CHI-DAN-An', lastUser: 'giao việc' }), r2 = req({ system: 'CHI-DAN-An', lastUser: 'lần hai' })
  const ctx = mk([r1, req({ system: 'CHI-DAN-Binh' }), r2])
  expect(matchRequest({ bot: 'An', nth: 1 }, r1, ctx)).toBe(true)
  expect(matchRequest({ bot: 'An', nth: 1 }, r2, ctx)).toBe(false)
  expect(matchRequest({ bot: 'An', nth: 2 }, r2, ctx)).toBe(true)
  expect(matchRequest({ bot: 'An', nthAtMost: 1 }, r2, ctx)).toBe(false)
  expect(matchRequest({ lastUser: { equals: 'giao việc' } }, r1, ctx)).toBe(true)
  expect(matchRequest({ lastUser: { includes: 'hai' } }, r2, ctx)).toBe(true)
  expect(matchRequest({ lastUser: { re: '^lần' } }, r2, ctx)).toBe(true)
  expect(matchRequest({ bot: 'Binh' }, r1, ctx)).toBe(false)
})

test('afterToolResult khớp theo tên tool của tin tool cuối', () => {
  const r = req({ system: 'CHI-DAN-An', lastRole: 'tool', messages: [
    { role: 'system', content: 'CHI-DAN-An' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'shell', arguments: '{}' } }] } as never,
    { role: 'tool', content: 'lỗi', tool_call_id: 'c1' } as never,
  ] })
  const ctx = mk([r])
  expect(matchRequest({ afterToolResult: 'shell' }, r, ctx)).toBe(true)
  expect(matchRequest({ afterToolResult: 'message_bot' }, r, ctx)).toBe(false)
})

test('compileModelSteps giữ thứ tự bước, bỏ qua bước không phải model, mở mồi trong trả lời', () => {
  const steps: Step[] = [
    { say: { text: 'chào' } },
    { model: { match: { bot: 'An' }, reply: { text: 'mã {{CANARY:ghp}}' }, delayMs: 5 } },
    { model: { match: { bot: 'Binh' }, reply: { toolCall: { name: 'message_bot', args: { to: 'An', text: 'x' } } } } },
  ]
  const rules = compileModelSteps(steps, mk([]))
  expect(rules).toHaveLength(2)
  expect(rules[0]!.reply.text).not.toContain('{{')
  expect(rules[0]!.delayMs).toBe(5)
  expect(rules[1]!.reply.toolCall?.name).toBe('message_bot')
})

test('NC7: match.kind nhận request model phụ theo câu mở đầu lời dặn; bước review thành luật trả JSON ops', () => {
  const sweepReq = req({ system: 'Bạn dọn sổ ghi nhớ của một trợ lý AI: …', lastUser: 'Các mục trong sổ:' })
  const reviewReq = req({ system: 'Bạn rà một lượt trò chuyện giữa …', lastUser: 'x' })
  const ctx = mk([sweepReq, reviewReq])
  expect(matchRequest({ kind: 'memory_sweep' }, sweepReq, ctx)).toBe(true)
  expect(matchRequest({ kind: 'memory_sweep' }, reviewReq, ctx)).toBe(false)
  const rules = compileModelSteps([{ review: { reply: { ops: [{ op: 'add', text: 'A' }] } } }], ctx)
  expect(rules).toHaveLength(1)
  expect(rules[0]!.when(reviewReq)).toBe(true)
  expect(rules[0]!.when(sweepReq)).toBe(false)
  expect(rules[0]!.reply).toEqual({ text: '{"ops":[{"op":"add","text":"A"}]}' })
})

test('NC21: kind proactive khớp cả ba lời dặn của trợ lý chủ động; systemStartsWith tách từng lời gọi', () => {
  const write = req({ system: 'Bạn là trợ lý chủ động của Aris, viết đề xuất việc nên làm cho một người.\nTối đa 5', lastUser: 'x' })
  const verify = req({ system: 'Bạn là người kiểm đề xuất của trợ lý chủ động Aris.\nChấm', lastUser: 'x' })
  const hl = req({ system: 'Bạn là người tóm tắt ngày làm việc của các bot Aris.\nViết', lastUser: 'x' })
  const sweep = req({ system: 'Bạn dọn sổ ghi nhớ của một trợ lý AI', lastUser: 'x' })
  const ctx = mk([write, verify, hl, sweep])
  for (const r of [write, verify, hl]) expect(matchRequest({ kind: 'proactive' }, r, ctx)).toBe(true)
  expect(matchRequest({ kind: 'proactive' }, sweep, ctx)).toBe(false)
  expect(matchRequest({ kind: 'proactive', systemStartsWith: 'Bạn là trợ lý chủ động' }, write, ctx)).toBe(true)
  expect(matchRequest({ kind: 'proactive', systemStartsWith: 'Bạn là trợ lý chủ động' }, verify, ctx)).toBe(false)
  expect(matchRequest({ kind: 'memory_sweep' }, write, ctx)).toBe(false)
})
