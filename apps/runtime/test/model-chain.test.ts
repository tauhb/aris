// Chuỗi model: luật phân loại lỗi và cách chuyển, không cần runner.
import { expect, test } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { tapUsage } from '../bridge/usage-estimate.js'
// @ts-expect-error bridge là JS thuần
import { chainStream, clearRests, classifyFailure, failureKind, isTransient, latestUserHasImage, modelName, onFirstOutput, onOutage, orElse, resetAt, restAfter, restoreSource, restUntil, shortFailure } from '../bridge/model-chain.js'

const fail = (code: string, message = code) => ({ type: 'finish', reason: { kind: 'error', failure: { code, message } } })
const text = (t: string) => ({ type: 'text-delta', text: t })
const ok = { type: 'finish', reason: { kind: 'stop' } }
const A = { provider: 'r', model: 'ca/a', credential: 'ca' }
const B = { provider: 'r', model: 'cb/b', credential: 'cb' }
const newState = () => ({ rest: new Map(), turn: new Map() })

function runner(script: Record<string, unknown[][]>) {
  const calls: Array<Record<string, unknown>> = []
  const call = (options: Record<string, unknown>) => {
    calls.push(options)
    const chunks = script[options.model as string]?.shift() ?? [fail('SERVER', '500')]
    return (async function* () { for (const c of chunks) yield c })()
  }
  return { calls, call }
}
const base = { provider: 'r', model: 'ca/a', sessionId: 's1', maxTokens: 999, reasoningEffort: 'high', messages: [] }
const go = async (o: { options?: object; candidates?: unknown[]; state?: object; call: unknown; firstEventMs?: number; onCommit?: unknown; onExhausted?: unknown; onRest?: unknown }) => {
  const out: Array<Record<string, any>> = []
  for await (const c of chainStream({ options: base, candidates: [A, B], state: newState(), firstEventMs: 60_000, retryDelayMs: 1, ...o })) out.push(c as Record<string, any>)
  return out
}
const texts = (o: Array<Record<string, any>>) => o.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
const models = (r: { calls: Array<Record<string, unknown>> }) => r.calls.map((c) => c.model)

test.each([
  ['AUTH', '401 sai khoá', 'switch', 'credential'],
  ['QUOTA', 'insufficient_quota', 'switch', 'credential'],
  ['ACCOUNT_QUOTA', 'hết hạn mức', 'switch', 'credential'],
  ['PI_AI_ERROR', '402 Payment Required', 'switch', 'credential'],
  ['RATE_LIMIT', '429', 'switch', 'model'],
  ['SERVER', '503', 'retry', null],
  ['TIMEOUT', 'timed out', 'retry', null],
  ['TRANSPORT', 'socket', 'retry', null],
  ['PI_AI_ERROR', '404 model not found', 'retry', null],
  ['MA_LA', 'không biết', 'retry', null],
  ['EMPTY_RESPONSE', 'rỗng', 'retry-same', null],
  ['INVALID_REQUEST', '400 unsupported parameter', 'stop', null],
  ['UNSUPPORTED_CONTENT', 'ảnh', 'stop', null],
  ['CONTEXT_WINDOW_EXCEEDED', 'quá dài', 'stop', null],
  ['IMAGE_OFFLOAD_REQUIRED', 'ảnh lớn', 'stop', null],
  ['PI_AI_ERROR', 'blocked by content_filter', 'stop', null],
  ['SERVER', '500 content policy violation', 'stop', null],
])('phân loại %s "%s"', (code, message, action, rest) => {
  const c = classifyFailure({ code, message })
  expect(c.action).toBe(action)
  expect(c.rest ?? null).toBe(rest)
})

test.each([
  ['AUTH', 'x', 30 * 60_000],
  ['QUOTA', 'x', 60 * 60_000],
  ['RATE_LIMIT', 'x', 10 * 60_000],
  ['RATE_LIMIT', 'try again in 1h 20m', 80 * 60_000],
  ['RATE_LIMIT', 'retry after 45 seconds', 45_000],
  ['RATE_LIMIT', 'try again in 2s', 30_000],
  ['QUOTA', 'resets in 100 hours', 12 * 3600_000],
])('thời gian nghỉ %s "%s"', (code, message, ms) => {
  expect(restAfter({ code, message })).toBe(ms)
})

test('lỗi trước nội dung thì chuyển, chữ đi ra đúng một lần', async () => {
  const r = runner({ 'ca/a': [[{ type: 'usage', usage: {} }, fail('AUTH', '401')]], 'cb/b': [[text('xin'), text(' chào'), ok]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a', 'cb/b'])
  expect(texts(out)).toBe('xin chào')
  expect(out.at(-1)).toEqual(ok)
})

test('lỗi sau chữ thì không chuyển', async () => {
  const r = runner({ 'ca/a': [[text('dở'), fail('TRANSPORT', 'đứt')]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a'])
  expect(out.at(-1)!.reason.failure.code).toBe('TRANSPORT')
})

test('lỗi sau tool call thì không chuyển', async () => {
  const tool = { type: 'tool-call-delta', index: 0, id: 'x', name: 'recall_memory', argumentsDelta: '{' }
  const r = runner({ 'ca/a': [[tool, fail('TRANSPORT', 'đứt')]] })
  await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a'])
})

test('lỗi sau suy luận vẫn chuyển, suy luận của model lỗi bị bỏ', async () => {
  const think = { type: 'reasoning-delta', text: 'nghĩ dở' }
  const r = runner({ 'ca/a': [[think, fail('AUTH', '401')]], 'cb/b': [[text('xong'), ok]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a', 'cb/b'])
  expect(out.some((c) => c.type === 'reasoning-delta')).toBe(false)
})

test('lỗi mạng thử lại một lần rồi mới chuyển', async () => {
  const r = runner({ 'ca/a': [[fail('SERVER', '503')], [fail('SERVER', '503')]], 'cb/b': [[text('xong'), ok]] })
  await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a', 'ca/a', 'cb/b'])
})

test('phản hồi rỗng thử lại trên cùng model rồi báo lỗi, không chuyển, đổi mã để dsh không thử lại', async () => {
  const r = runner({ 'ca/a': [[fail('EMPTY_RESPONSE')], [fail('EMPTY_RESPONSE', `rỗng ${'x'.repeat(500)}`)]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a', 'ca/a'])
  expect(out.at(-1)!.reason.failure).toEqual({ code: 'MODEL_EMPTY_RESPONSE', message: `rỗng ${'x'.repeat(195)}` })
})

test('dừng vì lỗi an toàn trên mã dsh thử lại: đổi mã, giữ câu lỗi đã cắt', async () => {
  const r = runner({ 'ca/a': [[fail('SERVER', `500 content policy violation ${'x'.repeat(500)}`)]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a'])
  const f = out.at(-1)!.reason.failure
  expect(f.code).toBe('MODEL_CONTENT_BLOCKED')
  expect(f.message).toContain('content policy violation')
  expect(f.message).toHaveLength(200)
})

test('dừng vì quá dài: giữ nguyên mã để dsh còn nén, câu lỗi vẫn cắt', async () => {
  const r = runner({ 'ca/a': [[fail('CONTEXT_WINDOW_EXCEEDED', 'x'.repeat(500))]] })
  const out = await go({ call: r.call })
  expect(out.at(-1)!.reason.failure).toEqual({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'x'.repeat(200) })
})

test('mã dừng giữ các trường khác của lỗi, không đụng chunk khác', async () => {
  const usage = { type: 'usage', usage: { inputTokens: 1 } }
  const r = runner({ 'ca/a': [[usage, { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', message: '400', providerRetryAfterMs: 5 } } }]] })
  const out = await go({ call: r.call })
  expect(out[0]).toBe(usage)
  expect(out.at(-1)!.reason.failure).toEqual({ code: 'INVALID_REQUEST', message: '400', providerRetryAfterMs: 5 })
})

test('đã ra nội dung mà chưa có token: đồng hồ dừng, không chuyển model nữa', async () => {
  const commits: unknown[] = []
  const calls: string[] = []
  const call = (options: { model: string }) => {
    calls.push(options.model)
    return (async function* () {
      yield { type: 'block-start', blockType: 'tool-call', index: 0 }
      await new Promise((r) => setTimeout(r, 80))
      yield ok
    })()
  }
  const out = await go({ call, firstEventMs: 20, onCommit: (c: unknown) => commits.push(c) })
  expect(calls).toEqual(['ca/a'])
  expect(commits).toHaveLength(1)
  expect(out.map((c) => c.type)).toEqual(['block-start', 'finish'])
})

test('hết chuỗi: mã không nằm trong danh sách dsh thử lại, nêu lỗi từng model', async () => {
  const r = runner({ 'ca/a': [[fail('AUTH', '401 a')]], 'cb/b': [[fail('RATE_LIMIT', '429 b')]] })
  const out = await go({ call: r.call })
  const f = out.at(-1)!.reason.failure
  expect(f.code).toBe('MODEL_CHAIN_EXHAUSTED')
  expect(f.message).toContain('a: 401 a')
  expect(f.message).not.toContain('ca/a')
  expect(f.message).toContain('b: 429 b')
  expect(f.message).toContain('429 b')
})

test('lỗi khoá: mọi model cùng credential đều nghỉ, model nghỉ xếp xuống cuối', async () => {
  const state = newState()
  const A2 = { provider: 'r', model: 'ca/a2', credential: 'ca' }
  const first = runner({ 'ca/a': [[fail('AUTH', '401')]], 'cb/b': [[text('x'), ok]] })
  await go({ call: first.call, state, candidates: [A, B] })
  state.turn.clear()
  const second = runner({ 'cb/b': [[text('y'), ok]] })
  await go({ call: second.call, state, candidates: [A2, B] })
  expect(models(second)).toEqual(['cb/b'])
})

test('cả chuỗi đang nghỉ vẫn thử theo thứ tự', async () => {
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'AUTH' })
  state.rest.set('cb', { until: Date.now() + 60_000, code: 'AUTH' })
  const r = runner({ 'ca/a': [[text('vẫn chạy'), ok]] })
  await go({ call: r.call, state })
  expect(models(r)).toEqual(['ca/a'])
})

test('chạy được thì xoá nghỉ', async () => {
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'AUTH' })
  state.rest.set('cb', { until: Date.now() + 60_000, code: 'AUTH' })
  const r = runner({ 'ca/a': [[text('x'), ok]] })
  await go({ call: r.call, state })
  expect(state.rest.has('ca')).toBe(false)
  expect(state.rest.has('cb')).toBe(true)
})

test('trong một lượt: model hỏng khoá không bị thử lại ở vòng tool sau', async () => {
  const state = newState()
  const r = runner({ 'ca/a': [[fail('AUTH', '401')]], 'cb/b': [[text('1'), ok], [text('2'), ok]] })
  await go({ call: r.call, state })
  await go({ call: r.call, state })
  expect(models(r)).toEqual(['ca/a', 'cb/b', 'cb/b'])
})

test('trong một lượt: lỗi mạng chỉ bị bỏ qua sau khi model sau chạy được', async () => {
  const state = newState()
  const r = runner({ 'ca/a': [[fail('SERVER')], [fail('SERVER')]], 'cb/b': [[text('1'), ok], [text('2'), ok]] })
  await go({ call: r.call, state })
  await go({ call: r.call, state })
  expect(models(r)).toEqual(['ca/a', 'ca/a', 'cb/b', 'cb/b'])
})

test('cả chuỗi cùng lỗi mạng: không bỏ qua model nào, lần sau thử lại đủ', async () => {
  const state = newState()
  const r = runner({})
  await go({ call: r.call, state })
  expect(models(r)).toEqual(['ca/a', 'ca/a', 'cb/b', 'cb/b'])
  r.calls.length = 0
  await go({ call: r.call, state })
  expect(models(r)).toEqual(['ca/a', 'ca/a', 'cb/b', 'cb/b'])
})

test('lượt chính khi chuyển: bỏ maxTokens và reasoningEffort', async () => {
  const r = runner({ 'ca/a': [[fail('AUTH')]], 'cb/b': [[text('x'), ok]] })
  await go({ call: r.call })
  expect(r.calls[0]).toMatchObject({ maxTokens: 999, reasoningEffort: 'high' })
  expect(r.calls[1]!.maxTokens).toBeUndefined()
  expect(r.calls[1]!.reasoningEffort).toBeUndefined()
})

test('lời gọi nén khi chuyển: giữ trần maxTokens riêng', async () => {
  const r = runner({ 'ca/a': [[fail('AUTH')]], 'cb/b': [[text('x'), ok]] })
  await go({ call: r.call, options: { ...base, purpose: 'compaction', maxTokens: 4096 } })
  expect(r.calls[1]!.maxTokens).toBe(4096)
})

test('model đầu giữ đúng route của lượt, kể cả route suy luận', async () => {
  const r = runner({ 'ca/a': [[text('x'), ok]] })
  await go({ call: r.call, options: { ...base, provider: 'aris-gateway-think' } })
  expect(r.calls[0]!.provider).toBe('aris-gateway-think')
})

test('model treo: hết đồng hồ thì huỷ signal của lần thử rồi chuyển', async () => {
  let aborted = false
  const call = (options: { model: string; signal: AbortSignal }) => {
    if (options.model === 'ca/a') {
      return (async function* () {
        await new Promise<void>((resolve) => options.signal.addEventListener('abort', () => { aborted = true; resolve() }, { once: true }))
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'huỷ' } } }
      })()
    }
    return (async function* () { yield text('xong'); yield ok })()
  }
  const out = await go({ call, firstEventMs: 30 })
  expect(aborted).toBe(true)
  expect(texts(out)).toBe('xong')
})

test('suy luận lâu không bị coi là treo', async () => {
  const call = () => (async function* () {
    yield { type: 'reasoning-delta', text: 'nghĩ' }
    await new Promise((r) => setTimeout(r, 80))
    yield text('xong')
    yield ok
  })()
  const out = await go({ call, firstEventMs: 30, candidates: [A] })
  expect(texts(out)).toBe('xong')
})

test('người dùng dừng khi đang chờ thử lại: không gọi model sau', async () => {
  const stop = new AbortController()
  const calls: string[] = []
  const call = (options: { model: string }) => {
    calls.push(options.model)
    stop.abort()
    return (async function* () { yield fail('SERVER', '503') })()
  }
  const out = await go({ call, retryDelayMs: 5_000, options: { ...base, signal: stop.signal } } as never)
  expect(calls).toEqual(['ca/a'])
  expect(out.at(-1)!.reason.kind).toBe('aborted')
})

test('restoreSource: trả tin về model thật theo replay state', () => {
  const state = (provider: string, model: string) => ({ response: { kind: 'pi-ai', provider, model }, blocks: [] })
  const lech = { role: 'assistant', source: { kind: 'model', provider: 'r1', model: 'a', replayState: state('r2', 'b') } }
  const dung = { role: 'assistant', source: { kind: 'model', provider: 'r1', model: 'a', replayState: state('r1', 'a') } }
  const user = { role: 'user' }
  const [x, y, z] = restoreSource([lech, dung, user]) as Array<{ source?: { provider: string; model: string } }>
  expect(x!.source).toMatchObject({ provider: 'r2', model: 'b' })
  expect(y).toBe(dung)
  expect(z).toBe(user)
})

test('shortFailure: lấy message trong JSON của hãng', () => {
  expect(shortFailure('401 {"type":"error","error":{"type":"auth","message":"sai khoá"}}')).toBe('sai khoá')
  expect(shortFailure('{"message":"hết hạn mức"}')).toBe('hết hạn mức')
})

test('shortFailure: chuỗi thường và JSON hỏng giữ nguyên, gộp khoảng trắng', () => {
  expect(shortFailure('  máy chủ\n  quá tải ')).toBe('máy chủ quá tải')
  expect(shortFailure('lỗi {không phải json}')).toBe('lỗi {không phải json}')
})

test('shortFailure: chuỗi 500 ký tự cắt còn 200', () => {
  expect(shortFailure('x'.repeat(500))).toBe('x'.repeat(200))
  expect(shortFailure(JSON.stringify({ error: { message: 'y'.repeat(500) } }))).toBe('y'.repeat(200))
})

test.each([
  ['AUTH', 'auth'], ['QUOTA', 'limit'], ['ACCOUNT_QUOTA', 'limit'], ['RATE_LIMIT', 'limit'], ['NO_FIRST_EVENT', 'timeout'],
  ['SERVER', 'error'], ['TRANSPORT', 'error'], ['PI_AI_ERROR', 'error'],
])('mã lỗi %s thành loại %s', (code, kind) => {
  expect(failureKind(code)).toBe(kind)
})

test('tên model bỏ tiền tố credential và tiền tố hãng', () => {
  expect(modelName('ca/chat-a')).toBe('chat-a')
  expect(modelName('ca/openai/gpt-5')).toBe('gpt-5')
})

test('latestUserHasImage: chỉ xét tin người dùng mới nhất, ảnh ở lịch sử không tính', () => {
  const source = { kind: 'user' }
  const image = { role: 'user', source, content: [{ type: 'text', text: 'x' }, { type: 'image', attachment: {} }] }
  const words = { role: 'user', source, content: [{ type: 'text', text: 'x' }] }
  const runtime = { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Current runtime context.' }] }
  expect(latestUserHasImage([image])).toBe(true)
  expect(latestUserHasImage([words, { role: 'assistant' }])).toBe(false)
  expect(latestUserHasImage([image, { role: 'assistant', content: [] }, words])).toBe(false)
  // Tin ngữ cảnh dsh nối sau tin người dùng không phải tin người dùng.
  expect(latestUserHasImage([image, runtime])).toBe(true)
  expect(latestUserHasImage([image, words, runtime])).toBe(false)
  // Tin mới nhất có ảnh thì các vòng tool sau đó trong lượt vẫn tính.
  expect(latestUserHasImage([words, image, { role: 'assistant', content: [] }, { role: 'tool', content: [] }])).toBe(true)
  expect(latestUserHasImage([{ role: 'user', source, content: 'chữ thường' }])).toBe(false)
  expect(latestUserHasImage([])).toBe(false)
})

test('onCommit: model đầu chạy được thì ahead rỗng, gọi một lần dù nhiều chunk', async () => {
  const commits: unknown[] = []
  const r = runner({ 'ca/a': [[text('x'), text('y'), ok]] })
  await go({ call: r.call, onCommit: (c: unknown) => commits.push(c) })
  expect(commits).toEqual([{ to: 'ca/a', ahead: [] }])
})

test('onCommit: nêu các model đứng trước đã lỗi, chạy trước chunk đầu tiên', async () => {
  const seen: string[] = []
  const r = runner({ 'ca/a': [[fail('AUTH', '401')]], 'cb/b': [[text('x'), ok]] })
  for await (const c of chainStream({ options: base, candidates: [A, B], state: newState(), call: r.call, firstEventMs: 60_000, retryDelayMs: 1, onCommit: ({ to, ahead }: { to: string; ahead: Array<{ model: string; code: string }> }) => seen.push(`${to}<${ahead.map((f) => `${f.model}:${f.code}`).join()}`) })) seen.push((c as { type: string }).type)
  expect(seen).toEqual(['cb/b<ca/a:AUTH', 'text-delta', 'finish'])
})

test('onCommit: 402 trong PI_AI_ERROR tính là hết tiền', async () => {
  const commits: Array<{ ahead: Array<{ code: string }> }> = []
  const r = runner({ 'ca/a': [[fail('PI_AI_ERROR', '402 Payment Required')]], 'cb/b': [[text('x'), ok]] })
  await go({ call: r.call, onCommit: (c: { ahead: Array<{ code: string }> }) => commits.push(c) })
  expect(commits[0]!.ahead[0]!.code).toBe('QUOTA')
})

test('onCommit: model đầu đang nghỉ từ lượt trước vẫn được nêu, đúng loại lỗi', async () => {
  const state = newState()
  const r = runner({ 'ca/a': [[fail('AUTH', '401')]], 'cb/b': [[text('1'), ok], [text('2'), ok]] })
  await go({ call: r.call, state })
  state.turn.clear()
  const commits: unknown[] = []
  await go({ call: r.call, state, onCommit: (c: unknown) => commits.push(c) })
  expect(models(r)).toEqual(['ca/a', 'cb/b', 'cb/b'])
  expect(commits).toEqual([{ to: 'cb/b', ahead: [{ model: 'ca/a', code: 'AUTH' }] }])
})

test('onCommit: model bị bỏ qua trong lượt mà không đặt nghỉ vẫn được nêu', async () => {
  const state = newState()
  const r = runner({ 'ca/a': [[fail('SERVER', '503')], [fail('SERVER', '503')]], 'cb/b': [[text('1'), ok], [text('2'), ok]] })
  await go({ call: r.call, state, options: { ...base, purpose: 'compaction' } })
  const commits: unknown[] = []
  await go({ call: r.call, state, onCommit: (c: unknown) => commits.push(c) })
  expect(models(r)).toEqual(['ca/a', 'ca/a', 'cb/b', 'cb/b'])
  expect(commits).toEqual([{ to: 'cb/b', ahead: [{ model: 'ca/a', code: 'SERVER' }] }])
})

test('onCommit: model đứng sau model đang chạy không được nêu, dù vừa lỗi', async () => {
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'AUTH' })
  const r = runner({ 'cb/b': [[fail('RATE_LIMIT', '429')]], 'ca/a': [[text('x'), ok]] })
  const commits: unknown[] = []
  await go({ call: r.call, state, onCommit: (c: unknown) => commits.push(c) })
  expect(models(r)).toEqual(['cb/b', 'ca/a'])
  expect(commits).toEqual([{ to: 'ca/a', ahead: [] }])
})

test('onCommit: finish không có nội dung cũng tính là chạy được, bị dừng thì không', async () => {
  const commits: unknown[] = []
  await go({ call: runner({ 'ca/a': [[ok]] }).call, onCommit: (c: unknown) => commits.push(c) })
  expect(commits).toHaveLength(1)
  commits.length = 0
  const aborted = { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'x' } } }
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'AUTH' })
  const out = await go({ call: runner({ 'ca/a': [[aborted]] }).call, state, candidates: [A], onCommit: (c: unknown) => commits.push(c) })
  expect(commits).toEqual([])
  expect(out.at(-1)).toEqual(aborted)
  expect(state.rest.has('ca')).toBe(true)
})

test('onExhausted: gọi một lần trước chunk cuối, có mã, câu lỗi đã cắt và giờ hết nghỉ', async () => {
  const seen: unknown[] = []
  const r = runner({ 'ca/a': [[fail('AUTH', 'x'.repeat(500))]], 'cb/b': [[fail('SERVER', '503')], [fail('SERVER', '503')]] })
  const state = newState()
  const out = await go({ call: r.call, state, onExhausted: (f: unknown) => seen.push(f) })
  expect(seen).toEqual([[
    { model: 'ca/a', code: 'AUTH', text: 'x'.repeat(200), until: state.rest.get('ca').until, transient: false },
    { model: 'cb/b', code: 'SERVER', text: '503', transient: true },
  ]])
  expect(out.at(-1)!.reason.failure.message).toBe(`Mọi model trong chuỗi đều lỗi. a: ${'x'.repeat(200)}; b: 503`)
})

test('onExhausted: model đã bị bỏ qua từ vòng trước trong lượt vẫn được nêu', async () => {
  const seen: Array<Array<{ model: string }>> = []
  const state = newState()
  const r = runner({ 'ca/a': [[fail('AUTH', '401')]], 'cb/b': [[text('1'), ok], [fail('RATE_LIMIT', '429')]] })
  await go({ call: r.call, state })
  const out = await go({ call: r.call, state, onExhausted: (f: Array<{ model: string }>) => seen.push(f) })
  expect(models(r)).toEqual(['ca/a', 'cb/b', 'cb/b'])
  expect(seen[0]!.map((f) => f.model)).toEqual(['ca/a', 'cb/b'])
  expect(out.at(-1)!.reason.failure.message).toContain('a: 401')
})

test('onExhausted: lỗi dừng ngay không tính là hết chuỗi', async () => {
  const seen: unknown[] = []
  const r = runner({ 'ca/a': [[fail('INVALID_REQUEST', '400')]] })
  const out = await go({ call: r.call, onExhausted: (f: unknown) => seen.push(f) })
  expect(seen).toEqual([])
  expect(out.at(-1)!.reason.failure.code).toBe('INVALID_REQUEST')
})

test('CONTEXT_WINDOW_EXCEEDED từ lớp rút gọn: không chuyển model, giữ mã để dsh nén', async () => {
  const r = runner({ 'ca/a': [[fail('CONTEXT_WINDOW_EXCEEDED', 'quá lớn')]], 'cb/b': [[text('không được tới'), ok]] })
  const out = await go({ call: r.call })
  expect(models(r)).toEqual(['ca/a'])
  expect(out.at(-1)!.reason.failure.code).toBe('CONTEXT_WINDOW_EXCEEDED')
  expect(texts(out)).toBe('')
})

test('onRest: báo khoá nghỉ theo credential và theo model; chạy được thì báo xoá', async () => {
  const seen: Array<[string, number]> = []
  const onRest = (key: string, until: number) => seen.push([key, until])
  const state = newState()
  const r = runner({ 'ca/a': [[fail('AUTH', '401')], [text('x'), ok]], 'cb/b': [[fail('RATE_LIMIT', '429')]] })
  await go({ call: r.call, state, onRest })
  expect(seen).toEqual([['ca', state.rest.get('ca').until], ['cb/b', state.rest.get('cb/b').until]])
  expect(state.rest.get('ca').code).toBe('AUTH')
  expect(state.rest.get('cb/b').code).toBe('RATE_LIMIT')
  seen.length = 0
  state.turn.clear()
  await go({ call: r.call, state, onRest, candidates: [A] })
  expect(seen).toEqual([['ca', 0]])
  expect(state.rest.has('ca')).toBe(false)
})

test('chainStream luôn trả tin về đúng model theo replay state', async () => {
  const lech = { role: 'assistant', source: { kind: 'model', provider: 'r1', model: 'x', replayState: { response: { kind: 'pi-ai', provider: 'r2', model: 'y' }, blocks: [] } } }
  const r = runner({ 'ca/a': [[text('x'), ok]] })
  await go({ call: r.call, options: { ...base, messages: [lech] } })
  expect((r.calls[0]!.messages as Array<{ source: unknown }>)[0]!.source).toMatchObject({ provider: 'r2', model: 'y' })
})

test('clearRests: bỏ khoá của credential và mọi model của nó, không đụng credential khác', () => {
  const state = newState()
  for (const key of ['ca', 'ca/a', 'ca/org/a2', 'cb', 'cb/b', 'cab/x']) state.rest.set(key, { until: 1, code: 'AUTH' })
  clearRests(state, 'ca')
  expect([...state.rest.keys()]).toEqual(['cb', 'cb/b', 'cab/x'])
})

test('onFirstOutput: gọi một lần khi có nội dung, lỗi hay dừng thì không', async () => {
  const run = async (chunks: unknown[]) => {
    let n = 0
    const out: unknown[] = []
    for await (const c of onFirstOutput((async function* () { yield* chunks })(), () => { n += 1 })) out.push(c)
    expect(out).toEqual(chunks)
    return n
  }
  expect(await run([{ type: 'reasoning-delta', text: 'nghĩ' }, text('a'), text('b'), ok])).toBe(1)
  expect(await run([ok])).toBe(1)
  expect(await run([{ type: 'usage', usage: {} }, fail('SERVER', '503')])).toBe(0)
  expect(await run([{ type: 'finish', reason: { kind: 'aborted' } }])).toBe(0)
})

test('ba tầng: model chỉ trò chuyện đứng sau model dùng được, model đang nghỉ đứng cuối', async () => {
  const C = { provider: 'r', model: 'cc/c', credential: 'cc' }
  const state = newState()
  state.rest.set('cb', { until: Date.now() + 60_000, code: 'QUOTA' })
  const r = runner({ 'cc/c': [[text('x'), ok]] })
  await go({ candidates: [{ ...A, chatOnly: true }, B, C], state, call: r.call })
  expect(models(r)).toEqual(['cc/c'])
})

test('ba tầng: model chỉ trò chuyện vẫn chạy trước model đang nghỉ', async () => {
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'QUOTA' })
  const r = runner({ 'cb/b': [[text('x'), ok]] })
  await go({ candidates: [A, { ...B, chatOnly: true }], state, call: r.call })
  expect(models(r)).toEqual(['cb/b'])
})

test('ba tầng: model chỉ trò chuyện lỗi thì vẫn chuyển sang model đang nghỉ', async () => {
  const state = newState()
  state.rest.set('cb', { until: Date.now() + 60_000, code: 'QUOTA' })
  const r = runner({ 'ca/a': [[fail('QUOTA')]], 'cb/b': [[text('x'), ok]] })
  await go({ candidates: [{ ...A, chatOnly: true }, B], state, call: r.call })
  expect(models(r)).toEqual(['ca/a', 'cb/b'])
})

test('tài khoản cùng gói phía sau bị coi như đang nghỉ khi tài khoản trước hết lượt', async () => {
  const C = { provider: 'r', model: 'cc/c', credential: 'cc' }
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'QUOTA' })
  const r = runner({ 'cc/c': [[text('x'), ok]] })
  const commits: unknown[] = []
  await go({ candidates: [{ ...A, plan: 'chatgpt' }, { ...B, plan: 'chatgpt' }, C], state, call: r.call, onCommit: (c: unknown) => commits.push(c) })
  expect(models(r)).toEqual(['cc/c'])
  // Tài khoản cùng gói được nêu với lý do của tài khoản trước.
  expect(commits).toEqual([{ to: 'cc/c', ahead: [{ model: 'ca/a', code: 'QUOTA' }, { model: 'cb/b', code: 'QUOTA' }] }])
})

test('tài khoản khác gói không bị kéo nghỉ theo', async () => {
  const state = newState()
  state.rest.set('ca', { until: Date.now() + 60_000, code: 'QUOTA' })
  const r = runner({ 'cb/b': [[text('x'), ok]] })
  await go({ candidates: [{ ...A, plan: 'chatgpt' }, { ...B, plan: 'supergrok' }], state, call: r.call })
  expect(models(r)).toEqual(['cb/b'])
})

test('restUntil: giờ hết nghỉ muộn nhất của model, không nghỉ thì 0', () => {
  const state = newState()
  expect(restUntil(state, A)).toBe(0)
  state.rest.set('ca', { until: 5000, code: 'QUOTA' })
  state.rest.set('ca/a', { until: 9000, code: 'RATE_LIMIT' })
  expect(restUntil(state, A)).toBe(9000)
})

test('orElse: lỗi loại dừng trước nội dung thì chạy luồng dự phòng; lỗi sau nội dung hay đã dừng thì không', async () => {
  const of = (chunks: unknown[]) => (async function* () { for (const c of chunks) yield c })()
  const all = async (it: AsyncIterable<any>) => { const out: any[] = []; for await (const c of it) out.push(c); return out }
  const backup = () => of([text('dự phòng'), ok])
  expect(texts(await all(orElse(of([{ type: 'reasoning-delta', text: 'r' }, fail('CONTEXT_WINDOW_EXCEEDED')]), backup)))).toBe('dự phòng')
  expect(texts(await all(orElse(of([text('gốc'), fail('INVALID_REQUEST')]), backup)))).toBe('gốc')
  expect(texts(await all(orElse(of([text('gốc'), ok]), backup)))).toBe('gốc')
  const stopped = new AbortController(); stopped.abort()
  const out = await all(orElse(of([fail('ABORTED')]), backup, stopped.signal))
  expect(texts(out)).toBe('')
  expect(out.at(-1).reason.failure.code).toBe('ABORTED')
})

test('NC5 onStuck chạy một lần khi model chưa ra token sau stuckMs, canSwitch đúng, skipNow đổi sang model sau', async () => {
  const stuck: unknown[] = []
  const state = newState() as { skipNow?: Map<string, () => boolean> }
  const calls: string[] = []
  const call = (options: { model: string }) => {
    calls.push(options.model)
    if (options.model === 'ca/a') return (async function* () { await new Promise(() => {}) })()
    return (async function* () { yield text('xong'); yield ok })()
  }
  const it = chainStream({ options: base, candidates: [A, B], state, call, firstEventMs: 5_000, retryDelayMs: 1, stuckMs: 30, skipKey: 'run-1', onStuck: (x: unknown) => stuck.push(x) })[Symbol.asyncIterator]()
  const first = it.next()
  await new Promise((r) => setTimeout(r, 80))
  expect(stuck).toEqual([{ model: 'ca/a', canSwitch: true }])
  expect(state.skipNow?.get('run-1')?.()).toBe(true)
  const chunks: Array<Record<string, any>> = []
  for (let r = await first; !r.done; r = await it.next()) chunks.push(r.value)
  expect(calls).toEqual(['ca/a', 'cb/b'])
  expect(texts(chunks)).toBe('xong')
  expect(state.skipNow?.get('run-1')).toBeUndefined()
})

test('NC5 model cuối chuỗi kẹt: canSwitch false', async () => {
  const stuck: unknown[] = []
  const call = () => (async function* () { await new Promise((r) => setTimeout(r, 80)); yield text('xong'); yield ok })()
  await go({ call, candidates: [A], stuckMs: 20, onStuck: (x: unknown) => stuck.push(x) } as never)
  expect(stuck).toEqual([{ model: 'ca/a', canSwitch: false }])
})

test('NC5 skipNow trả false khi không còn lời gọi nào đang chờ token đầu', async () => {
  const state = newState() as { skipNow?: Map<string, () => boolean> }
  expect(state.skipNow?.get('run-x')?.() ?? false).toBe(false)
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const call = () => (async function* () { yield text('a'); await gate; yield ok })()
  const it = chainStream({ options: base, candidates: [A], state, call, firstEventMs: 5_000, stuckMs: 1_000, skipKey: 'run-y', onStuck: () => {} })[Symbol.asyncIterator]()
  await it.next()
  expect(state.skipNow?.get('run-y')?.()).toBe(false)
  release()
  for (let r = await it.next(); !r.done; r = await it.next());
})

test('NC5 skipNow ở model cuối chuỗi trả false và không huỷ lời gọi', async () => {
  const state = newState() as { skipNow?: Map<string, () => boolean> }
  const call = () => (async function* () { await new Promise((r) => setTimeout(r, 80)); yield text('xong'); yield ok })()
  const it = chainStream({ options: base, candidates: [A], state, call, firstEventMs: 5_000, stuckMs: 1_000, skipKey: 'run-z', onStuck: () => {} })[Symbol.asyncIterator]()
  const first = it.next()
  await new Promise((r) => setTimeout(r, 20))
  expect(state.skipNow?.get('run-z')?.()).toBe(false)
  const chunks: Array<Record<string, any>> = []
  for (let r = await first; !r.done; r = await it.next()) chunks.push(r.value)
  expect(texts(chunks)).toBe('xong')
})

test('NC15b: phân loại 402 ngân sách', () => {
  expect(classifyFailure({ code: 'QUOTA', message: '402 ARIS_BUDGET_EXCEEDED Phòng Kinh doanh' })).toEqual({ action: 'budget' })
  expect(classifyFailure({ code: 'QUOTA', message: '402 Payment Required' })).toEqual({ action: 'switch', rest: 'credential' })
})

test('NC21b: hết lượt model thì dừng, xét trước PAYMENT', () => {
  expect(classifyFailure({ code: 'INVALID_REQUEST', message: 'ARIS_TURN_LIMIT lượt này đã dùng hết 3 lượt model' })).toEqual({ action: 'stop' })
  expect(classifyFailure({ message: '402 ARIS_TURN_LIMIT' })).toEqual({ action: 'stop' })
})

test('NC15b: chạm trần thì gọi onBudget, dừng bằng BUDGET_EXCEEDED, không thử model sau, không nghỉ khoá', async () => {
  const r = runner({ 'ca/a': [[fail('PI_AI_ERROR', '402 {"error":{"code":"BUDGET_EXCEEDED","message":"ARIS_BUDGET_EXCEEDED Công ty: đã dùng 2 USD"}}')]], 'cb/b': [[text('không được tới'), ok]] })
  const state = newState()
  const budget: unknown[] = []
  const rests: unknown[] = []
  const out = await go({ call: r.call, state, onRest: (k: string) => rests.push(k), onBudget: (f: unknown) => budget.push(f) } as never)
  expect(models(r)).toEqual(['ca/a'])
  expect(budget).toHaveLength(1)
  expect(budget[0]).toMatchObject({ message: expect.stringContaining('ARIS_BUDGET_EXCEEDED') })
  expect(out.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'BUDGET_EXCEEDED' } } })
  expect(state.rest.size).toBe(0)
  expect(rests).toEqual([])
})

test('NC15b: lần thử bị bỏ vì quá giờ chưa có token đầu không có dòng sổ ước tính; model kế ra chữ thì có', async () => {
  const rows: Array<[string, boolean]> = []
  const call = (o: Record<string, any>) => tapUsage(o, (async function* () {
    if (o.model === 'ca/a') {
      // Treo tới khi lớp chuỗi huỷ, rồi báo aborted như pi-ai.
      await new Promise((r) => o.signal.addEventListener('abort', r, { once: true }))
      yield { type: 'finish', reason: { kind: 'aborted' } }
      return
    }
    yield { type: 'text-delta', text: 'xin chào' }
    yield { type: 'finish', reason: { kind: 'completed' } }
  })(), (_u: unknown, e: boolean) => rows.push([o.model, e]))
  const out = await go({ call, firstEventMs: 30 })
  expect(texts(out)).toBe('xin chào')
  expect(rows).toEqual([['cb/b', true]])
})

test.each([
  ['SERVER', '503', true],
  ['TIMEOUT', 'timed out', true],
  ['TRANSPORT', 'socket hang up', true],
  ['RATE_LIMIT', '429', true],
  ['NO_FIRST_EVENT', 'không phản hồi sau 180 giây', true],
  ['PI_AI_ERROR', 'Overloaded', true],
  ['AUTH', '401', false],
  ['QUOTA', 'insufficient_quota', false],
  ['ACCOUNT_QUOTA', 'hết hạn mức', false],
  ['PI_AI_ERROR', '402 Payment Required', false],
  ['PI_AI_ERROR', '404 model not found', false],
  ['INVALID_REQUEST', '400', false],
  ['CONTEXT_WINDOW_EXCEEDED', 'quá dài', false],
  ['SERVER', '500 content policy violation', false],
  ['BUDGET_EXCEEDED', 'ARIS_BUDGET_EXCEEDED', false],
  ['ABORTED', 'đã dừng', false],
  ['EMPTY_RESPONSE', 'rỗng', false],
])('lỗi tạm thời %s "%s": %s', (code, message, want) => {
  expect(isTransient({ code, message })).toBe(want)
})

test.each([
  ['cùng tạm thời', [fail('SERVER', '503')], [fail('RATE_LIMIT', '429')], [true, true]],
  ['lẫn lộn khoá sai và 503', [fail('AUTH', '401')], [fail('SERVER', '503')], [false, true]],
  ['chỉ lỗi cần người sửa', [fail('AUTH', '401')], [fail('QUOTA', 'insufficient_quota')], [false, false]],
])('hết chuỗi nêu model nào lỗi tạm thời: %s', async (_name, a, b, want) => {
  const r = runner({ 'ca/a': [a, a], 'cb/b': [b, b] })
  let got: Array<{ transient: boolean }> = []
  await go({ call: r.call, onExhausted: (f: Array<{ transient: boolean }>) => { got = f } })
  expect(got.map((f) => f.transient)).toEqual(want)
})

test('bot một model: chỉ báo gián đoạn khi chết vì lỗi tạm thời trước nội dung', async () => {
  const seen = async (chunks: unknown[]) => {
    const got: boolean[] = [], out: unknown[] = []
    for await (const c of onOutage((async function* () { yield* chunks })(), (v: boolean) => got.push(v))) out.push(c)
    expect(out).toEqual(chunks)
    return got
  }
  expect(await seen([fail('SERVER', '503')])).toEqual([true])
  expect(await seen([{ type: 'reasoning-delta', text: 'nghĩ' }, fail('TRANSPORT', 'đứt')])).toEqual([true])
  expect(await seen([text('dở'), fail('TRANSPORT', 'đứt')])).toEqual([false])
  expect(await seen([fail('AUTH', '401')])).toEqual([false])
  expect(await seen([text('xong'), ok])).toEqual([])
})

test.each([
  ['400 của model sau', fail('INVALID_REQUEST', '400 unsupported parameter')],
  ['chặn nội dung', fail('SERVER', '500 content policy violation')],
  ['trả lời rỗng', fail('EMPTY_RESPONSE', 'rỗng')],
])('model đầu 503, model sau lỗi dừng (%s): không tính là gián đoạn', async (_name, b) => {
  const seen: unknown[] = []
  const r = runner({ 'ca/a': [[fail('SERVER', '503')], [fail('SERVER', '503')]], 'cb/b': [[b], [b]] })
  await go({ call: r.call, onExhausted: (f: unknown) => seen.push(f) })
  expect(seen).toEqual([])
})

test('giờ reset nhà cung cấp báo được nêu kèm lỗi, cả bot một model', async () => {
  const now = Date.now()
  expect(resetAt('429 try again in 40 minutes', now)).toBe(now + 40 * 60_000)
  expect(resetAt('503', now)).toBeUndefined()
  let got: Array<{ resetAt?: number }> = []
  const hinted = fail('RATE_LIMIT', 'try again in 2 hours')
  const r = runner({ 'ca/a': [[hinted]], 'cb/b': [[fail('SERVER', '503')], [fail('SERVER', '503')]] })
  await go({ call: r.call, onExhausted: (f: Array<{ resetAt?: number }>) => { got = f } })
  expect(got[0]!.resetAt).toBeGreaterThan(Date.now() + 119 * 60_000)
  expect(got[1]).not.toHaveProperty('resetAt')
  const one: Array<number | undefined> = []
  for await (const _ of onOutage((async function* () { yield hinted })(), (_t: boolean, at?: number) => one.push(at))) void _
  expect(one[0]).toBeGreaterThan(Date.now() + 119 * 60_000)
})
