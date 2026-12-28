// Chuỗi model: runner dsh thật, pi-ai thật, model giả nói đúng 3 giao thức (chat, Responses, Anthropic).
// Chỉ chứng minh aris gửi gì và đọc gì, không chứng minh hãng thật chấp nhận.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putFile, readRests, runMigrations, schema, seal, writeRest, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

type Step = {
  status?: number; message?: string; drop?: boolean; hang?: boolean
  reasoning?: string; signature?: string; delayMs?: number
  text?: string; tool?: { name: string; args: object }; dieAfter?: boolean
}
type Rec = { path: string; model: string; body: Record<string, unknown>; raw: string; closedEarly: boolean; at: number }
type Rule = { model: string; when?: (r: Rec) => boolean; times?: number; step: Step }

const master = randomBytes(32)
const FIRST_EVENT_MS = 4000
const CHAT_A = 'ca/chat-a', CHAT_B = 'cb/chat-b', RESP = 'cr/resp-a', ANTH = 'cn/anth-a', SMALL = 'cs/small', TINY = 'ct/tiny', VISION = 'cv/vis-a', PRIVATE = 'cp/chat-p'
const ROUTES = {
  [RESP]: { route: 'aris-gateway-responses' },
  [ANTH]: { route: 'aris-gateway-anthropic' },
  [SMALL]: { route: 'aris-gateway', contextWindow: 16384 },
  // Nhỏ tới mức riêng tool schema của bot đã vượt ngữ cảnh.
  [TINY]: { route: 'aris-gateway', contextWindow: 12288 },
}
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime
let seq = 0, runSeq = 0
const requests: Rec[] = []
let rules: Rule[] = []
/** Tin runner gửi lên: tin `model.switch`, `model.failed` chưa có ai ghi, nên đọc ở cửa vào supervisor. */
const seen: Array<Record<string, unknown>> = []
const notices = (type: string, botId: string) => seen.filter((m) => m.type === type && m.botId === botId)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const COMPACT = 'You are now acting as a compaction engine'
const isCompaction = (r: Rec) => r.raw.includes(COMPACT)
function isToolRound(r: Rec) {
  const b = r.body as { messages?: Array<{ role: string; content: unknown }>; input?: Array<{ type?: string; role?: string }> }
  if (r.path.endsWith('/responses')) return b.input?.some((i) => i.type === 'function_call_output') ?? false
  const last = [...(b.messages ?? [])].reverse().find((m) => m.role !== 'system')
  if (r.path.endsWith('/messages')) return Array.isArray(last?.content) && (last!.content as Array<{ type: string }>).some((c) => c.type === 'tool_result')
  return (b.messages ?? []).some((m) => m.role === 'tool')
}
const says = (text: string) => (r: Rec) => r.raw.includes(text)

function protocolWriter(res: ServerResponse, path: string, model: string, rawLength: number) {
  const sse = (event: string | null, data: object) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`)
  // Ước lượng ≈4 ký tự/token như model giả của testkit, để dsh đo đúng áp lực ngữ cảnh và tự nén.
  const usage = { input: Math.ceil(rawLength / 4), output: 20 }
  if (path.endsWith('/responses')) {
    let n = 0
    return {
      start() { sse(null, { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } }) },
      reasoning(text: string, sig = 'enc-resp') {
        const id = `rs_${++n}`, output_index = n
        sse(null, { type: 'response.output_item.added', output_index, item: { type: 'reasoning', id, summary: [] } })
        sse(null, { type: 'response.reasoning_summary_part.added', output_index, summary_index: 0, part: { type: 'summary_text', text: '' } })
        sse(null, { type: 'response.reasoning_summary_text.delta', output_index, summary_index: 0, delta: text })
        return () => sse(null, { type: 'response.output_item.done', output_index, item: { type: 'reasoning', id, summary: [{ type: 'summary_text', text }], encrypted_content: sig } })
      },
      text(text: string) {
        const id = `msg_${++n}`, output_index = n
        sse(null, { type: 'response.output_item.added', output_index, item: { type: 'message', id, role: 'assistant', status: 'in_progress', content: [] } })
        sse(null, { type: 'response.content_part.added', output_index, content_index: 0, part: { type: 'output_text', text: '' } })
        sse(null, { type: 'response.output_text.delta', output_index, content_index: 0, delta: text })
        return () => sse(null, { type: 'response.output_item.done', output_index, item: { type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] } })
      },
      tool(name: string, args: object) {
        const id = `fc_${++n}`, call_id = `call_${n}`, output_index = n, a = JSON.stringify(args)
        sse(null, { type: 'response.output_item.added', output_index, item: { type: 'function_call', id, call_id, name, arguments: '' } })
        sse(null, { type: 'response.function_call_arguments.delta', output_index, delta: a })
        sse(null, { type: 'response.function_call_arguments.done', output_index, arguments: a })
        return () => sse(null, { type: 'response.output_item.done', output_index, item: { type: 'function_call', id, call_id, name, arguments: a, status: 'completed' } })
      },
      finish() {
        sse(null, { type: 'response.completed', response: { id: 'resp_1', status: 'completed', usage: { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.input + usage.output, input_tokens_details: { cached_tokens: 0 } } } })
        res.end()
      },
    }
  }
  if (path.endsWith('/messages')) {
    let n = -1, stop = 'end_turn'
    return {
      start() { sse('message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: usage.input, output_tokens: 0 } } }) },
      reasoning(text: string, sig = 'sig-anth') {
        const index = ++n
        sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } })
        sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: text } })
        return () => {
          sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: sig } })
          sse('content_block_stop', { type: 'content_block_stop', index })
        }
      },
      text(text: string) {
        const index = ++n
        sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } })
        sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text } })
        return () => sse('content_block_stop', { type: 'content_block_stop', index })
      },
      tool(name: string, args: object) {
        const index = ++n
        stop = 'tool_use'
        sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_${index}`, name, input: {} } })
        sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } })
        return () => sse('content_block_stop', { type: 'content_block_stop', index })
      },
      finish() {
        sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: usage.output } })
        sse('message_stop', { type: 'message_stop' })
        res.end()
      },
    }
  }
  const base = { id: 'cmpl-1', object: 'chat.completion.chunk', created: 0, model }
  let finish = 'stop'
  const delta = (d: object, f: string | null = null) => sse(null, { ...base, choices: [{ index: 0, delta: d, finish_reason: f }] })
  return {
    start() { delta({ role: 'assistant', content: '' }) },
    reasoning(text: string) { delta({ reasoning_content: text }); return () => {} },
    text(text: string) { delta({ content: text }); return () => {} },
    tool(name: string, args: object) {
      finish = 'tool_calls'
      delta({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
      return () => {}
    },
    finish() {
      delta({}, finish)
      sse(null, { ...base, choices: [], usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output } })
      res.end('data: [DONE]\n\n')
    },
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? '').split('?')[0]!
  if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [] })); return }
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw) as { model: string }
  const rec: Rec = { path, model: body.model, body, raw, closedEarly: false, at: Date.now() }
  requests.push(rec)
  res.on('close', () => { if (!res.writableEnded) rec.closedEarly = true })
  const rule = rules.find((r) => r.model === rec.model && (r.times === undefined || r.times > 0) && (!r.when || r.when(rec)))
  if (rule?.times) rule.times -= 1
  const step: Step = rule?.step ?? { text: `OK từ ${rec.model}` }
  if (step.drop) { req.socket.destroy(); return }
  if (step.status) {
    res.writeHead(step.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'mock', message: step.message ?? `mock lỗi ${step.status}` } }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  if (step.hang) return
  const w = protocolWriter(res, path, rec.model, raw.length)
  w.start()
  const closers: Array<() => void> = []
  if (step.reasoning) {
    closers.push(w.reasoning(step.reasoning, step.signature))
    if (step.dieAfter && !step.text && !step.tool) { await sleep(20); res.destroy(); return }
    if (step.delayMs) await sleep(step.delayMs)
    closers.pop()!()
  }
  if (step.text) closers.push(w.text(step.text))
  if (step.tool) closers.push(w.tool(step.tool.name, step.tool.args))
  if (step.dieAfter) { await sleep(20); res.destroy(); return }
  for (const c of closers) c()
  w.finish()
}
const server = createServer((req, res) => { handle(req, res).catch((e) => res.destroy(e)) })

const script = (model: string, step: Step, o: { when?: (r: Rec) => boolean; times?: number } = {}) => { rules.unshift({ model, step, ...o }) }
const modelsOf = (from = 0) => requests.slice(from).map((r) => r.model)
const rows = async (botId: string) => db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, botId))

const setChain = (botId: string, models: string[], orgId = 'o1') => db.transaction(async (tx) => {
  const [head, ...rest] = models.map((m) => {
    const [credentialId, ...tail] = m.split('/')
    return { credentialId: credentialId!, modelId: tail.join('/') }
  })
  await tx.update(schema.bot).set({ modelProvider: head?.credentialId ?? null, modelId: head?.modelId ?? null }).where(eq(schema.bot.id, botId))
  await writeRest(tx, botId, orgId, rest)
})
async function bot(models: string[], o: { thinking?: string; spaceId?: string; orgId?: string } = {}) {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, spaceId = o.spaceId ?? 's1', orgId = o.orgId ?? 'o1'
  await db.insert(schema.bot).values({ id: botId, orgId, spaceId, ownerId: 'u1', name: `Bot${n}`, thinking: o.thinking ?? null })
  await db.insert(schema.thread).values({ id: threadId, orgId, spaceId, botId })
  await setChain(botId, models, orgId)
  return { botId, threadId, n, spaceId, orgId }
}
type TBot = Awaited<ReturnType<typeof bot>>
async function start(b: TBot, text: string, files?: Array<{ id: string; name: string }>) {
  const id = `r${b.n}-${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: b.orgId, spaceId: b.spaceId, threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup', files })
  return id
}
const runRow = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
async function say(b: TBot, text: string, files?: Array<{ id: string; name: string }>) {
  const id = await start(b, text, files)
  await vi.waitFor(async () => expect(['completed', 'failed', 'cancelled']).toContain((await runRow(id)).status), { timeout: 90_000, interval: 100 })
  return runRow(id)
}

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  for (const [id, model] of [['ca', 'chat-a'], ['cb', 'chat-b'], ['cr', 'resp-a'], ['cn', 'anth-a'], ['cs', 'small'], ['ct', 'tiny']] as const) {
    await db.insert(schema.modelCredential).values({ id, orgId: 'o1', ownerId: 'u1', label: id, baseUrl: url, apiKey: seal(master, 'sk', `model_credential:${id}`), models: [model] })
  }
  await db.insert(schema.modelCredential).values({ id: 'cv', orgId: 'o1', ownerId: 'u1', label: 'cv', baseUrl: url, apiKey: seal(master, 'sk', 'model_credential:cv'), models: ['vis-a'], visionModels: ['vis-a'] })
  await db.insert(schema.modelCredential).values({ id: 'cp', orgId: 'o1', ownerId: 'u1', spaceId: 's1', label: 'Khoá riêng', baseUrl: url, apiKey: seal(master, 'sk', 'model_credential:cp'), models: ['chat-p'] })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-chain-rt-')), gatewayUrl: url, internalSecret: 's', routineTickMs: 3_600_000, deepseekHosts: [new URL(url).host], compaction: { thresholdRatio: 0.15, retainTokens: 2048 }, routeOverrides: ROUTES, firstEventMs: FIRST_EVENT_MS })
  const observe = rt.supervisor.observe.bind(rt.supervisor)
  rt.supervisor.observe = (m, scopeId) => { seen.push(m); observe(m, scopeId) }
})
afterAll(async () => {
  await rt?.close(); await end?.(); await t?.drop()
  server.closeAllConnections(); await new Promise((r) => server.close(r))
})
// Mỗi bài một runner mới và bảng nghỉ trống, để thời gian nghỉ của bài trước không ảnh hưởng.
beforeEach(async () => { await rt.supervisor.restartRunners('o1'); await db.delete(schema.modelRest); rules = []; requests.length = 0 })
/** Các khoá đang nghỉ của o1 trong bảng, xếp theo khoá. */
const restKeys = async () => (await readRests(db, 'o1')).map((r) => r.key).sort()

// Bài 1: lỗi trước nội dung.
test.each([
  ['401', { status: 401 }, [CHAT_A, CHAT_B], 'completed'],
  ['403', { status: 403 }, [CHAT_A, CHAT_B], 'completed'],
  ['402', { status: 402, message: 'Payment Required' }, [CHAT_A, CHAT_B], 'completed'],
  ['429', { status: 429 }, [CHAT_A, CHAT_B], 'completed'],
  ['500', { status: 500 }, [CHAT_A, CHAT_A, CHAT_B], 'completed'],
  ['503', { status: 503 }, [CHAT_A, CHAT_A, CHAT_B], 'completed'],
  ['404', { status: 404, message: 'model not found' }, [CHAT_A, CHAT_A, CHAT_B], 'completed'],
  ['đứt mạng', { drop: true }, [CHAT_A, CHAT_A, CHAT_B], 'completed'],
  ['400 tham số', { status: 400, message: 'unsupported parameter x' }, [CHAT_A], 'failed'],
  ['400 an toàn', { status: 400, message: 'blocked by content_filter' }, [CHAT_A], 'failed'],
] as Array<[string, Step, string[], string]>)('bài 1: %s', async (_name, step, expected, status) => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, step)
  const run = await say(b, 'chào bài một')
  expect(modelsOf()).toEqual(expected)
  expect(run.status).toBe(status)
})

// Bài 2: lỗi sau nội dung.
test('bài 2: lỗi sau chữ không chuyển', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { text: 'nói dở', dieAfter: true }, { times: 1 })
  await say(b, 'chào bài hai')
  expect(modelsOf()).not.toContain(CHAT_B)
})

test('bài 2: lỗi sau tool call không chuyển', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { tool: { name: 'recall_memory', args: {} }, dieAfter: true }, { times: 1 })
  await say(b, 'gọi tool dở')
  expect(modelsOf()).not.toContain(CHAT_B)
})

test('bài 2: lỗi sau suy luận vẫn chuyển', async () => {
  const b = await bot([RESP, CHAT_B])
  script(RESP, { reasoning: 'nghĩ dở', dieAfter: true })
  const run = await say(b, 'suy luận dở')
  expect(modelsOf().at(-1)).toBe(CHAT_B)
  expect(run.status).toBe('completed')
})

// Bài 3: vòng tool trên model dự phòng.
test('bài 3: cùng giao thức', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 })
  script(CHAT_B, { tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(CHAT_B, { text: 'xong vòng tool' }, { when: isToolRound })
  const run = await say(b, 'chuyển rồi gọi tool')
  expect(run.status).toBe('completed')
  expect(modelsOf()).toEqual([CHAT_A, CHAT_B, CHAT_B])
  const round = requests.at(-1)!.raw
  expect(round).toContain('call_1')
})

test('bài 3: khác giao thức, Responses sang Anthropic: giữ chữ ký suy luận của model dự phòng', async () => {
  const b = await bot([RESP, ANTH])
  script(RESP, { status: 503 }, { times: 2 })
  script(ANTH, { reasoning: 'cần tool', signature: 'sig-anth', tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(ANTH, { text: 'xong vòng tool' }, { when: isToolRound })
  const run = await say(b, 'sang anthropic')
  const round2 = requests.at(-1)!
  expect(run.status).toBe('completed')
  expect(round2.path).toMatch(/\/messages$/)
  expect(round2.raw).toContain('tool_result')
  expect(round2.raw).toContain('sig-anth')
  // Lượt sau: model đầu khoẻ lại. Chữ ký của Anthropic không được sang Responses.
  const from = requests.length
  script(RESP, { text: 'model đầu đã về' }, { when: says('lượt sau') })
  const next = await say(b, 'lượt sau')
  expect(next.status).toBe('completed')
  expect(modelsOf(from)[0]).toBe(RESP)
  expect(requests[from]!.raw).not.toContain('sig-anth')
})

test('bài 3: khác giao thức, Anthropic sang Responses: giữ chữ ký suy luận của model dự phòng', async () => {
  const b = await bot([ANTH, RESP])
  script(ANTH, { status: 503 }, { times: 2 })
  script(RESP, { reasoning: 'cần tool', signature: 'enc-resp', tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(RESP, { text: 'xong vòng tool' }, { when: isToolRound })
  const run = await say(b, 'sang responses')
  const round2 = requests.at(-1)!
  expect(run.status).toBe('completed')
  expect(round2.path).toMatch(/\/responses$/)
  expect(round2.raw).toContain('function_call_output')
  expect(round2.raw).toContain('enc-resp')
  const from = requests.length
  script(ANTH, { text: 'model đầu đã về' }, { when: says('lượt sau nữa') })
  const next = await say(b, 'lượt sau nữa')
  expect(next.status).toBe('completed')
  expect(requests[from]!.raw).not.toContain('enc-resp')
})

test('bài 3: model đầu ở route suy luận DeepSeek: vòng tool vẫn gửi lại reasoning_content và đúng mức', async () => {
  const b = await bot([CHAT_A, CHAT_B], { thinking: 'high' })
  script(CHAT_A, { reasoning: 'tôi cần tool', tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(CHAT_A, { text: 'xong' }, { when: isToolRound })
  const run = await say(b, 'suy luận rồi tool')
  const round2 = requests.at(-1)!
  expect(run.status).toBe('completed')
  expect(round2.body.reasoning_effort).toBe('high')
  expect(round2.raw).toContain('tôi cần tool')
})

test('bài 3: rời route suy luận thì bỏ tham số suy luận, trần token theo model mới', async () => {
  const b = await bot([CHAT_A, SMALL], { thinking: 'high' })
  script(CHAT_A, { status: 401 })
  const run = await say(b, 'sang model nhỏ')
  const second = requests.at(-1)!
  const cap = (r: Rec) => r.body.max_completion_tokens ?? r.body.max_tokens
  expect(run.status).toBe('completed')
  expect(second.model).toBe(SMALL)
  expect(second.body.reasoning_effort).toBeUndefined()
  expect(second.body.thinking).toBeUndefined()
  expect(Number(cap(second))).toBeLessThan(16384)
})

// Bài 4: hết chuỗi.
test('bot một model có route riêng: đi đúng route, không rơi về route chat', async () => {
  const b = await bot([RESP])
  const run = await say(b, 'một model thôi')
  expect(run.status).toBe('completed')
  expect(requests.length).toBeGreaterThan(0)
  for (const r of requests) expect(r.path).toMatch(/\/responses$/)
})

test('bài 4: hết chuỗi, dsh không chạy lại, tin lỗi nêu từng model', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  // Cả hai lỗi cần người sửa: có model lỗi tạm thời thì lượt đỗ chờ chứ không hỏng (xem model-outage).
  script(CHAT_A, { status: 401, message: 'a sai khoá' })
  script(CHAT_B, { status: 401, message: 'b sai khoá' })
  const run = await say(b, 'hỏng hết')
  await sleep(3000)
  expect(modelsOf()).toEqual([CHAT_A, CHAT_B])
  expect(run.status).toBe('failed')
  expect(JSON.stringify(run.error)).toContain('chat-a')
  expect(JSON.stringify(run.error)).toContain('chat-b')
})

// Bài 5: sổ usage.
test('bài 5: sổ usage ghi đúng model đã chạy, mỗi lần chạy một dòng', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 })
  script(CHAT_B, { tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  await say(b, 'ghi sổ')
  await vi.waitFor(async () => expect((await rows(b.botId)).length).toBeGreaterThanOrEqual(2), { timeout: 15_000 })
  await sleep(500)
  const r = await rows(b.botId)
  expect(r.map((u) => u.model)).toEqual([CHAT_B, CHAT_B])
  expect(r.map((u) => u.kind)).toEqual(['turn', 'turn'])
})

// Bài 6: subagent, nén, nút dừng.
test('bài 6: subagent cũng chuyển', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { tool: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con làm đi' } } }, { when: says('giao việc con') })
  script(CHAT_A, { status: 401 }, { when: says('việc con làm đi') })
  script(CHAT_B, { text: 'con xong' }, { when: says('việc con làm đi') })
  await start(b, 'giao việc con')
  await vi.waitFor(async () => expect((await rows(b.botId)).some((u) => u.kind === 'subagent')).toBe(true), { timeout: 60_000 })
  const r = await rows(b.botId)
  expect(r.filter((u) => u.kind === 'subagent').every((u) => u.model === CHAT_B)).toBe(true)
})

test('bài 6: nén cũng chuyển, giữ trần token riêng', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 503 }, { when: isCompaction })
  script(CHAT_B, { text: 'Tóm tắt.' }, { when: isCompaction })
  // Bot một model cũng chỉ nén ở tin lớn thứ ba (đã đối chiếu), không phải do chuỗi.
  for (const c of ['x', 'y', 'z']) await say(b, c.repeat(90_000))
  await vi.waitFor(async () => expect((await rows(b.botId)).some((u) => u.kind === 'compaction')).toBe(true), { timeout: 60_000 })
  const nen = requests.filter(isCompaction)
  const r = await rows(b.botId)
  expect(nen.slice(0, 3).map((x) => x.model)).toEqual([CHAT_A, CHAT_A, CHAT_B])
  expect(r.filter((u) => u.kind === 'compaction').every((u) => u.model === CHAT_B)).toBe(true)
  const cap = Number(nen.at(-1)!.body.max_completion_tokens ?? nen.at(-1)!.body.max_tokens)
  expect(cap).toBeLessThanOrEqual(4096)
})

test('bài 6: model nhỏ báo quá dài thì dsh nén rồi chạy lại', async () => {
  const b = await bot([CHAT_A, SMALL])
  await say(b, 'z'.repeat(9_000))
  rules = []
  const from = requests.length
  script(CHAT_A, { status: 503 })
  script(SMALL, { status: 400, message: "This model's maximum context length is 16384 tokens" }, { when: (r) => !isCompaction(r), times: 1 })
  script(SMALL, { text: 'Tóm tắt.' }, { when: isCompaction })
  const run = await say(b, 'sau khi quá dài')
  const seen = requests.slice(from).map((r) => (isCompaction(r) ? `nén:${r.model}` : r.model))
  expect(run.status).toBe('completed')
  expect(seen.some((s) => s.startsWith('nén:'))).toBe(true)
})

test.each([['bot một model', [TINY]], ['chuỗi', [CHAT_A, TINY]]] as Array<[string, string[]]>)('bài 6: tool schema một mình đã vượt ngữ cảnh: request nén vẫn vừa và có chỗ cho tóm tắt (%s)', async (_name, chain) => {
  const b = await bot([CHAT_A])
  await say(b, 'z'.repeat(9_000))
  await setChain(b.botId, chain)
  await rt.supervisor.restartRunners('o1')
  const from = requests.length
  script(CHAT_A, { status: 503 })
  script(TINY, { status: 400, message: "This model's maximum context length is 12288 tokens" }, { when: (r) => !isCompaction(r), times: 1 })
  script(TINY, { text: 'Tóm tắt.' }, { when: isCompaction })
  await say(b, 'sau khi quá dài')
  const nen = requests.slice(from).filter((r) => isCompaction(r) && r.model === TINY)
  expect(nen.length).toBeGreaterThan(0)
  const max = Number(nen.at(-1)!.body.max_completion_tokens ?? nen.at(-1)!.body.max_tokens)
  expect(max).toBeGreaterThanOrEqual(1024)
  expect(nen.at(-1)!.raw.length / 4 + max).toBeLessThanOrEqual(12288)
  expect(nen.at(-1)!.body.tools).toBeUndefined()
  // Nén xong thật: lịch sử cũ không còn trong lời gọi sau.
  const after = requests.slice(requests.indexOf(nen.at(-1)!) + 1).filter((r) => !isCompaction(r))
  expect(after.length).toBeGreaterThan(0)
  expect(after[0]!.raw).toContain('compacted-summary')
  expect(after[0]!.raw).not.toContain('z'.repeat(9_000))
})

test('bài 6: bấm dừng khi đang chờ thử lại: không gọi model sau', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 503 })
  const id = await start(b, 'dừng khi chờ')
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0), { timeout: 30_000 })
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
  await sleep(3000)
  const run = await runRow(id)
  expect(modelsOf()).not.toContain(CHAT_B)
  expect(run.status).not.toBe('failed')
})

// Bài 7: model treo.
test('bài 7: model treo bị ngắt thật rồi chuyển', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { hang: true })
  const run = await say(b, 'treo')
  const hung = requests[0]!
  const waited = requests[1]!.at - hung.at
  await sleep(200)
  expect(modelsOf()).toEqual([CHAT_A, CHAT_B])
  expect(run.status).toBe('completed')
  expect(hung.closedEarly).toBe(true)
  // Đồng hồ chạy từ lúc bridge gọi model, mock chỉ ghi giờ khi yêu cầu tới nơi: máy tải nặng có thể hụt gần một giây.
  expect(waited).toBeGreaterThanOrEqual(FIRST_EVENT_MS / 2)
})

test('bài 7: suy luận lâu không bị ngắt', async () => {
  const b = await bot([RESP, CHAT_B])
  script(RESP, { reasoning: 'nghĩ rất lâu', delayMs: FIRST_EVENT_MS + 2000, text: 'nghĩ xong' })
  const run = await say(b, 'nghĩ lâu')
  expect(modelsOf()).toEqual([RESP])
  expect(run.status).toBe('completed')
  expect(requests[0]!.closedEarly).toBe(false)
})

// Chuỗi đọc từ cơ sở dữ liệu.
test('đổi chuỗi lúc bot đang rảnh: lượt sau theo chuỗi mới, không xoay session', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 })
  await say(b, 'chuỗi cũ')
  expect(modelsOf()).toEqual([CHAT_A, CHAT_B])
  const segment = async () => (await db.select().from(schema.bot).where(eq(schema.bot.id, b.botId)))[0]!.segment
  const before = await segment()
  // Khoá của model đầu đang nghỉ nên model dự phòng đứng trước: lượt sau chạy ngay trên model mới.
  await setChain(b.botId, [CHAT_A, SMALL])
  await rt.supervisor.botUpdated(b.botId)
  const from = requests.length
  const run = await say(b, 'chuỗi mới')
  expect(run.status).toBe('completed')
  expect(modelsOf(from)).toEqual([SMALL])
  expect(await segment()).toBe(before)
  expect(seen.some((m) => m.type === 'rotated' && m.botId === b.botId)).toBe(false)
})

test('bot chỉ có model dự phòng, cột model đầu trống: vẫn chạy', async () => {
  const b = await bot([CHAT_A])
  await db.update(schema.bot).set({ modelProvider: null, modelId: null }).where(eq(schema.bot.id, b.botId))
  await db.insert(schema.botModel).values({ botId: b.botId, orgId: 'o1', position: 1, credentialId: 'cb', modelId: 'chat-b' })
  const run = await say(b, 'chỉ có dự phòng')
  expect(run.status).toBe('completed')
  expect(modelsOf()).toEqual([CHAT_B])
})

test('chuỗi rỗng: lượt báo bot chưa chọn model', async () => {
  const b = await bot([CHAT_A])
  await setChain(b.botId, [])
  const run = await say(b, 'không có model')
  expect(run.status).toBe('failed')
  expect(JSON.stringify(run.error)).toContain('bot chưa chọn model')
  expect(requests).toEqual([])
})

/** Công ty tắt nhà cung cấp riêng trong lúc chạy `fn`. Runner mới tạo sau khi tắt, không có model của cp. */
async function withPersonalOff(fn: () => Promise<void>) {
  await db.update(schema.organization).set({ allowPersonalProviders: false }).where(eq(schema.organization.id, 'o1'))
  try { await fn() } finally { await db.update(schema.organization).set({ allowPersonalProviders: true }).where(eq(schema.organization.id, 'o1')) }
}

test('công ty tắt provider riêng ở model đầu: bot chạy bằng model tiếp theo', async () => {
  await withPersonalOff(async () => {
    const b = await bot([PRIVATE, CHAT_A, CHAT_B])
    const run = await say(b, 'provider riêng đã tắt')
    expect(run.status).toBe('completed')
    expect(modelsOf()).toEqual([CHAT_A])
    expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_A, causes: [{ kind: 'off', name: 'Khoá riêng' }], noImage: false }])
  })
})

test('công ty tắt model dự phòng, model đầu vẫn chạy: không báo, model đầu lỗi mới nêu', async () => {
  await withPersonalOff(async () => {
    const b = await bot([CHAT_A, PRIVATE, CHAT_B])
    expect((await say(b, 'model đầu khoẻ')).status).toBe('completed')
    expect(modelsOf()).toEqual([CHAT_A])
    expect(notices('model.switch', b.botId)).toEqual([])
    script(CHAT_A, { status: 401 })
    expect((await say(b, 'model đầu hỏng')).status).toBe('completed')
    expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_B, causes: [{ kind: 'off', name: 'Khoá riêng' }, { kind: 'auth', name: 'chat-a' }] }])
    const one = await bot([CHAT_B, PRIVATE])
    rules = []
    expect((await say(one, 'còn một model, tắt model sau')).status).toBe('completed')
    expect(notices('model.switch', one.botId)).toEqual([])
  })
})

test('hết chuỗi khi có model bị tắt: model.failed nêu cả model bị tắt', async () => {
  await withPersonalOff(async () => {
    const b = await bot([PRIVATE, CHAT_A, CHAT_B])
    script(CHAT_A, { status: 401 })
    script(CHAT_B, { status: 401 })
    expect((await say(b, 'hỏng cả chuỗi')).status).toBe('failed')
    expect((notices('model.failed', b.botId)[0]!.failures as Array<{ model: string; kind: string }>).map((f) => [f.model, f.kind])).toEqual([[PRIVATE, 'off'], [CHAT_A, 'auth'], [CHAT_B, 'auth']])
  })
})

test('credential đã xoá không tính là bị công ty tắt', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  await db.insert(schema.botModel).values({ botId: b.botId, orgId: 'o1', position: 2, credentialId: null, modelId: 'da-xoa' })
  script(CHAT_A, { status: 401 })
  expect((await say(b, 'có dòng đã xoá')).status).toBe('completed')
  expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_B, causes: [{ kind: 'auth', name: 'chat-a' }] }])
})

test('công ty tắt model đầu, chuỗi còn một model: vẫn báo, một lần trong lượt có vòng tool', async () => {
  await withPersonalOff(async () => {
    const b = await bot([PRIVATE, CHAT_A])
    script(CHAT_A, { tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
    script(CHAT_A, { text: 'xong vòng tool' }, { when: isToolRound })
    const run = await say(b, 'còn một model')
    expect(run.status).toBe('completed')
    expect(modelsOf()).toEqual([CHAT_A, CHAT_A])
    expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_A, causes: [{ kind: 'off', name: 'Khoá riêng' }], noImage: false }])
    // Lượt sau báo lại, vì mỗi lượt một lần.
    await say(b, 'lượt nữa')
    expect(notices('model.switch', b.botId)).toHaveLength(2)
  })
})

test('công ty tắt model đầu, chuỗi còn một model: giữ cách thử lại của dsh, chưa ra chữ thì chưa báo', async () => {
  await withPersonalOff(async () => {
    const b = await bot([PRIVATE, CHAT_A])
    script(CHAT_A, { status: 503 }, { times: 1 })
    const run = await say(b, 'thử lại một lần')
    expect(run.status).toBe('completed')
    expect(modelsOf()).toEqual([CHAT_A, CHAT_A])
    expect(notices('model.switch', b.botId)).toHaveLength(1)
  })
})

test('bot một model, không có model nào bị tắt: không báo gì', async () => {
  const b = await bot([CHAT_A])
  script(CHAT_A, { status: 503 }, { times: 1 })
  const run = await say(b, 'một model')
  expect(run.status).toBe('completed')
  expect(modelsOf()).toEqual([CHAT_A, CHAT_A])
  expect(notices('model.switch', b.botId)).toEqual([])
})

test('chuyển model: có đúng một tin model.switch trong mỗi lượt, nêu đủ model đã lỗi', async () => {
  const b = await bot([CHAT_A, CHAT_B, SMALL])
  script(CHAT_A, { status: 503 })
  script(CHAT_B, { status: 429 })
  script(SMALL, { tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(SMALL, { text: 'xong vòng tool' }, { when: isToolRound })
  const run = await say(b, 'hai model lỗi')
  expect(run.status).toBe('completed')
  expect(modelsOf()).toEqual([CHAT_A, CHAT_A, CHAT_B, SMALL, SMALL])
  expect(notices('model.switch', b.botId)).toMatchObject([{ to: SMALL, causes: [{ kind: 'error', name: 'chat-a' }, { kind: 'limit', name: 'chat-b' }], noImage: false }])
  expect(notices('model.switch', b.botId)[0]!.runId).toBe(run.id)
  // Lượt sau: lỗi mạng không đặt nghỉ, model đầu lại lỗi, báo lại một lần cho lượt đó.
  const again = await say(b, 'lượt sau')
  const all = notices('model.switch', b.botId)
  expect(all).toHaveLength(2)
  expect(all[1]!.runId).toBe(again.id)
})

test('chuyển model vì 402 và vì treo: báo đúng loại nguyên nhân', async () => {
  const b = await bot([CHAT_A, CHAT_B, SMALL])
  script(CHAT_A, { status: 402, message: 'Payment Required' })
  script(CHAT_B, { hang: true })
  const run = await say(b, 'hết tiền rồi treo')
  expect(run.status).toBe('completed')
  expect(notices('model.switch', b.botId)).toMatchObject([{ to: SMALL, causes: [{ kind: 'limit', name: 'chat-a' }, { kind: 'timeout', name: 'chat-b' }] }])
})

test('model đầu chạy được: không có tin model.switch', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  const from = requests.length
  const run = await say(b, 'bình thường')
  expect(run.status).toBe('completed')
  expect(notices('model.switch', b.botId)).toEqual([])
  // Đúng một lời gọi: dsh phải chuyển nguyên đối tượng options cho hook, nếu chép ra thì chainCalls không nhận ra và hook gọi lại chính nó.
  expect(modelsOf(from)).toEqual([CHAT_A])
})

test('model đầu đang nghỉ từ lượt trước: lượt sau vẫn báo, nêu đúng lý do', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 })
  await say(b, 'lượt một')
  const from = requests.length
  const next = await say(b, 'lượt hai')
  expect(modelsOf(from)).toEqual([CHAT_B])
  const all = notices('model.switch', b.botId)
  expect(all).toMatchObject([{ to: CHAT_B, causes: [{ kind: 'auth', name: 'chat-a' }] }, { to: CHAT_B, causes: [{ kind: 'auth', name: 'chat-a' }], runId: next.id }])
})

test('một lượt qua nhiều vòng dsh: chỉ báo một lần', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 })
  const run = await say(b, 'vòng một')
  const from = requests.length
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: run.id, text: 'vòng hai cùng lượt', mode: 'followup' })
  await vi.waitFor(() => expect(modelsOf(from)).toEqual([CHAT_B]), { timeout: 15_000 })
  await vi.waitFor(() => expect(seen.filter((m) => m.type === 'event.durable' && m.eventType === 'turn/end' && m.botId === b.botId)).toHaveLength(2), { timeout: 15_000 })
  expect(notices('model.switch', b.botId)).toHaveLength(1)
})

test('[A, B tắt, C], A đang nghỉ: nêu cả A và B', async () => {
  await withPersonalOff(async () => {
    const b = await bot([CHAT_A, PRIVATE, CHAT_B])
    script(CHAT_A, { status: 401 })
    await say(b, 'lượt một')
    const from = requests.length
    await say(b, 'lượt hai')
    expect(modelsOf(from)).toEqual([CHAT_B])
    expect(notices('model.switch', b.botId).at(-1)).toMatchObject({ to: CHAT_B, causes: [{ kind: 'off', name: 'Khoá riêng' }, { kind: 'auth', name: 'chat-a' }] })
    expect(notices('model.switch', b.botId)).toHaveLength(2)
  })
})

test('subagent làm model đầu nghỉ: lượt chính chạy bằng model sau thì báo', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  const ofChild = (r: Rec) => says('việc con làm đi')(r) && !says('giao việc con')(r)
  script(CHAT_A, { tool: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con làm đi' } } }, { when: (r) => says('giao việc con')(r) && !isToolRound(r) })
  script(CHAT_A, { status: 401 }, { when: ofChild })
  script(CHAT_B, { text: 'con xong' }, { when: ofChild })
  await start(b, 'giao việc con')
  await vi.waitFor(() => expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_B, causes: [{ kind: 'auth', name: 'chat-a' }] }]), { timeout: 30_000 })
})

test('nén trong lượt làm model đầu bị bỏ qua, không đặt nghỉ: lượt chính báo, nêu đúng lý do', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 503 }, { when: isCompaction })
  script(CHAT_B, { text: 'Tóm tắt.' }, { when: isCompaction })
  for (const c of ['x', 'y', 'z']) await say(b, c.repeat(90_000))
  await vi.waitFor(async () => expect((await rows(b.botId)).some((u) => u.kind === 'compaction' && u.model === CHAT_B)).toBe(true), { timeout: 60_000 })
  const first = requests.findIndex(isCompaction)
  const main = requests.slice(first).filter((r) => !isCompaction(r)).map((r) => r.model)
  expect(main).toContain(CHAT_B)
  expect(notices('model.switch', b.botId)).toMatchObject([{ to: CHAT_B, causes: [{ kind: 'error', name: 'chat-a' }] }])
})

test('phản hồi rỗng: thử lại một lần rồi báo lỗi, dsh không chạy lại', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, {})
  const run = await say(b, 'trả lời rỗng')
  await sleep(3000)
  expect(modelsOf()).toEqual([CHAT_A, CHAT_A])
  expect(run.status).toBe('failed')
})

test('500 kèm câu vi phạm nội dung: báo lỗi ngay, dsh không chạy lại, tin lỗi cắt 200 ký tự', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 500, message: `content policy violation ${'x'.repeat(500)}` })
  const run = await say(b, 'nội dung bị chặn')
  await sleep(3000)
  expect(modelsOf()).toEqual([CHAT_A])
  expect(run.status).toBe('failed')
  const error = JSON.stringify(run.error)
  expect(error).toContain('content policy violation')
  expect(error.match(/x+/)![0].length).toBeLessThanOrEqual(200)
})

test('hết chuỗi: có tin model.failed, nêu từng model và giờ hết nghỉ', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401, message: 'sai khoá' })
  script(CHAT_B, { status: 503, message: 'quá tải' })
  const started = Date.now()
  // Còn model hồi phục được thì lượt đỗ; tin model.failed vẫn nêu đủ từng model.
  const id = await start(b, 'hỏng cả chuỗi')
  await vi.waitFor(async () => expect((await runRow(id)).status).toBe('parked'), { timeout: 90_000, interval: 100 })
  const run = await runRow(id)
  const [failed, ...more] = notices('model.failed', b.botId)
  expect(more).toEqual([])
  expect(failed!.runId).toBe(run.id)
  const failures = failed!.failures as Array<{ model: string; kind: string; until?: number }>
  expect(failures.map((f) => [f.model, f.kind])).toEqual([[CHAT_A, 'auth'], [CHAT_B, 'error']])
  expect(failures[0]!.until).toBeGreaterThan(started + 29 * 60_000)
  expect(failures[1]!.until).toBeUndefined()
  expect(notices('model.switch', b.botId)).toEqual([])
})

test('nén và subagent chuyển model: không báo model.switch', async () => {
  const sub = await bot([CHAT_A, CHAT_B])
  // Vòng hai của lượt chính cũng có câu giao việc trong lịch sử: chỉ lời gọi của con mới lỗi.
  const ofChild = (r: Rec) => says('việc con làm đi')(r) && !says('giao việc con')(r)
  script(CHAT_A, { tool: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con làm đi' } } }, { when: (r) => says('giao việc con')(r) && !isToolRound(r) })
  script(CHAT_A, { status: 503 }, { when: ofChild })
  script(CHAT_B, { text: 'con xong' }, { when: ofChild })
  await start(sub, 'giao việc con')
  await vi.waitFor(async () => expect((await rows(sub.botId)).some((u) => u.kind === 'subagent' && u.model === CHAT_B)).toBe(true), { timeout: 60_000 })
  await sleep(500)
  expect(notices('model.switch', sub.botId)).toEqual([])

  rules = []
  const nen = await bot([CHAT_A, CHAT_B])
  // Lượt chính trên model sau lỗi ngay nên không ra nội dung: nếu có tin thì chỉ có thể do chính lời gọi nén.
  script(CHAT_B, { status: 400, message: 'unsupported parameter x' }, { when: (r) => !isCompaction(r) })
  script(CHAT_A, { status: 503 }, { when: isCompaction })
  script(CHAT_B, { text: 'Tóm tắt.' }, { when: isCompaction })
  for (const c of ['x', 'y', 'z']) await say(nen, c.repeat(90_000))
  await vi.waitFor(async () => expect((await rows(nen.botId)).some((u) => u.kind === 'compaction' && u.model === CHAT_B)).toBe(true), { timeout: 60_000 })
  expect(notices('model.switch', nen.botId)).toEqual([])
})

test('fallback sang model không nhận ảnh khi tin có ảnh: noImage true', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const sendImage = async (b: TBot, text: string) => {
    const meta = await db.transaction((tx) => putFile(tx, master, { botId: b.botId, name: 'anh.png', mime: 'image/png', data: png, createdBy: 'u1' }))
    return say(b, text, [{ id: meta.id, name: meta.name }])
  }
  const mat = await bot([VISION, CHAT_B])
  script(VISION, { status: 401 })
  expect((await sendImage(mat, 'xem ảnh này')).status).toBe('completed')
  expect(notices('model.switch', mat.botId)).toMatchObject([{ to: CHAT_B, noImage: true }])

  // Model dự phòng nhận ảnh thì không báo.
  rules = []
  const thay = await bot([CHAT_A, VISION])
  script(CHAT_A, { status: 401 })
  expect((await sendImage(thay, 'xem ảnh khác')).status).toBe('completed')
  expect(notices('model.switch', thay.botId)).toMatchObject([{ to: VISION, noImage: false }])

  // Tin không có ảnh thì không báo, dù model không nhận ảnh.
  rules = []
  const chu = await bot([CHAT_B, SMALL])
  script(CHAT_B, { status: 401 })
  expect((await say(chu, 'chỉ có chữ')).status).toBe('completed')
  expect(notices('model.switch', chu.botId)).toMatchObject([{ to: SMALL, noImage: false }])

  // Ảnh ở lượt trước, lượt này chỉ có chữ: model dự phòng không nhận ảnh cũng không báo.
  rules = []
  const cu = await bot([VISION, CHAT_B])
  expect((await sendImage(cu, 'xem ảnh cũ')).status).toBe('completed')
  script(VISION, { status: 401 })
  expect((await say(cu, 'giờ chỉ có chữ')).status).toBe('completed')
  expect(notices('model.switch', cu.botId)).toMatchObject([{ to: CHAT_B, noImage: false }])
})

test('413: bản gửi đi bỏ ảnh cũ rồi chạy lại, lượt vẫn xong, chat không có tin chuyển model', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const meta = async (b: TBot) => db.transaction((tx) => putFile(tx, master, { botId: b.botId, name: 'anh.png', mime: 'image/png', data: png, createdBy: 'u1' }))
  for (const models of [[VISION], [VISION, CHAT_B]]) {
    rules = []
    const b = await bot(models)
    const m = await meta(b)
    expect((await say(b, 'xem ảnh trước', [{ id: m.id, name: m.name }])).status).toBe('completed')
    const from = requests.length
    script(VISION, { status: 413, message: 'Request Entity Too Large' }, { when: (r) => says('câu sau ảnh')(r) && r.raw.includes('iVBORw0KGgo'), times: 1 })
    const run = await say(b, 'câu sau ảnh')
    expect(run.status).toBe('completed')
    const mine = requests.slice(from)
    expect(mine.length).toBeGreaterThanOrEqual(2)
    expect(mine[0]!.raw).toContain('iVBORw0KGgo')
    expect(mine[1]!.raw).not.toContain('iVBORw0KGgo')
    expect(mine[1]!.raw).toContain('ảnh đã bỏ để vừa giới hạn')
    expect(mine.every((r) => r.model === VISION)).toBe(true)
    expect(notices('model.switch', b.botId)).toEqual([])
    // Mỗi lần chạy có token là một dòng usage; 413 không sinh thêm dòng.
    await sleep(500)
    expect((await rows(b.botId)).length).toBe(2)
  }
})

test('nghỉ ghi vào bảng model_rest đúng khoá, loại và giờ; runner tắt vẫn còn', async () => {
  expect(await restKeys()).toEqual([])
  const b = await bot([CHAT_A, CHAT_B, SMALL])
  script(CHAT_A, { status: 401 })
  script(CHAT_B, { status: 429 })
  const started = Date.now()
  await say(b, 'đặt nghỉ')
  await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca', CHAT_B]), { timeout: 5000 })
  const rests = Object.fromEntries((await readRests(db, 'o1')).map((r) => [r.key, r]))
  expect(rests.ca).toMatchObject({ kind: 'auth', credentialId: 'ca' })
  expect(rests.ca!.until).toBeGreaterThan(started + 29 * 60_000)
  expect(rests[CHAT_B]).toMatchObject({ kind: 'limit', credentialId: 'cb' })
  expect(rests[CHAT_B]!.until).toBeGreaterThan(started + 9 * 60_000)
  await rt.supervisor.restartRunners('o1')
  expect(await restKeys()).toEqual(['ca', CHAT_B])
})

test('model đang nghỉ chạy lại được: dòng nghỉ bị xoá khỏi bảng', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 }, { times: 1 })
  await say(b, 'đặt nghỉ')
  await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca']), { timeout: 5000 })
  // Model dự phòng lỗi nên model đang nghỉ được thử, và chạy được.
  script(CHAT_B, { status: 401 }, { times: 1 })
  const from = requests.length
  await say(b, 'model đầu khoẻ lại')
  expect(modelsOf(from)).toEqual([CHAT_B, CHAT_A])
  await vi.waitFor(async () => expect(await restKeys()).toEqual(['cb']), { timeout: 5000 })
})

test('kiểm tra lại khoá thành công: xoá dòng nghỉ của credential, lượt sau quay về model đầu và báo một lần', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 }, { times: 1 })
  await say(b, 'đặt nghỉ')
  await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca']), { timeout: 5000 })
  await say(b, 'vẫn dự phòng')
  expect(notices('model.return', b.botId)).toEqual([])
  await rt.supervisor.modelChecked('o1', 'ca')
  expect(await restKeys()).toEqual([])
  const from = requests.length
  const back = await say(b, 'khoá đã sửa')
  expect(modelsOf(from)).toEqual([CHAT_A])
  expect(notices('model.return', b.botId)).toMatchObject([{ to: CHAT_A, runId: back.id }])
  await say(b, 'lượt sau nữa')
  expect(notices('model.return', b.botId)).toHaveLength(1)
})

test('hết lượt: dòng nghỉ theo credential, lý do chuyển có giờ, runner khác cùng tổ chức nhận nghỉ ngay', async () => {
  await db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }).onConflictDoNothing()
  await db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }).onConflictDoNothing()
  const other = await bot([CHAT_A, CHAT_B], { spaceId: 's2' })
  // Runner của s2 đã chạy trước khi credential hết lượt: phải nhận qua tin đẩy, không phải lúc khởi động.
  expect((await say(other, 'chạy trước')).status).toBe('completed')
  const sent: Array<{ scopeId: string; m: Record<string, unknown> }> = []
  const hub = (rt.supervisor as unknown as { o: { hub: { send(s: string, m: Record<string, unknown>): boolean } } }).o.hub
  const send = hub.send.bind(hub)
  hub.send = (s, m) => { if (m.type === 'model.rest.set') sent.push({ scopeId: s, m }); return send(s, m) }
  try {
    const b = await bot([CHAT_A, CHAT_B])
    script(CHAT_A, { status: 402, message: 'Payment Required' })
    const started = Date.now()
    await say(b, 'hết lượt')
    await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca']), { timeout: 5000 })
    expect((await readRests(db, 'o1'))[0]).toMatchObject({ kind: 'limit' })
    const [sw] = notices('model.switch', b.botId) as Array<{ causes: Array<{ kind: string; until?: number }> }>
    expect(sw!.causes).toMatchObject([{ kind: 'limit', name: 'chat-a' }])
    expect(sw!.causes[0]!.until).toBeGreaterThan(started + 59 * 60_000)
    await vi.waitFor(() => expect(sent.map((x) => x.scopeId).sort()).toEqual(['space:s1', 'space:s2']), { timeout: 5000 })
    expect(sent[0]!.m).toMatchObject({ key: 'ca', code: 'QUOTA', until: expect.any(Number) })
    const from = requests.length
    await say(other, 'runner khác')
    expect(modelsOf(from)).toEqual([CHAT_B])
  } finally { hub.send = send }
})

test('runner khởi động lại nạp nghỉ từ bảng', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 402, message: 'Payment Required' }, { times: 1 })
  await say(b, 'hết lượt')
  await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca']), { timeout: 5000 })
  await rt.supervisor.restartRunners('o1')
  const from = requests.length
  await say(b, 'sau khi khởi động lại')
  expect(modelsOf(from)).toEqual([CHAT_B])
})

test('giờ reset lấy từ mức dùng gói khi cửa sổ đã chạm 100%', async () => {
  const resetAt = Math.floor(Date.now() / 1000) + 2 * 3600
  await db.update(schema.modelCredential).set({ planUsage: { shortPercent: 100, shortResetAt: resetAt, weekPercent: 40, weekResetAt: resetAt + 86_400 } }).where(eq(schema.modelCredential.id, 'ca'))
  try {
    const b = await bot([CHAT_A, CHAT_B])
    script(CHAT_A, { status: 402, message: 'Payment Required' })
    await say(b, 'hết lượt gói')
    await vi.waitFor(async () => expect(await restKeys()).toEqual(['ca']), { timeout: 5000 })
    expect((await readRests(db, 'o1'))[0]!.until).toBe(resetAt * 1000)
  } finally { await db.update(schema.modelCredential).set({ planUsage: null }).where(eq(schema.modelCredential.id, 'ca')) }
})

test('model chỉ trò chuyện xếp sau model dùng được công cụ', async () => {
  await db.update(schema.modelCredential).set({ toolsOk: { 'chat-a': { ok: false, at: Date.now() } } }).where(eq(schema.modelCredential.id, 'ca'))
  try {
    const b = await bot([CHAT_A, CHAT_B])
    const from = requests.length
    expect((await say(b, 'cần công cụ')).status).toBe('completed')
    expect(modelsOf(from)).toEqual([CHAT_B])
    // Chỉ bị xếp sau vì chỉ trò chuyện, không lỗi: không có dòng "Đang dùng … vì … không phản hồi" ở lượt nào.
    expect((await say(b, 'lượt hai')).status).toBe('completed')
    expect(notices('model.switch', b.botId)).toEqual([])
  } finally { await db.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.id, 'ca')) }
})

test('kết quả thử công cụ đã quá 7 ngày không tính', async () => {
  await db.update(schema.modelCredential).set({ toolsOk: { 'chat-a': { ok: false, at: Date.now() - 8 * 24 * 3600_000 } } }).where(eq(schema.modelCredential.id, 'ca'))
  try {
    const b = await bot([CHAT_A, CHAT_B])
    const from = requests.length
    await say(b, 'kết quả cũ')
    expect(modelsOf(from)).toEqual([CHAT_A])
  } finally { await db.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.id, 'ca')) }
})

test('tin lỗi hết chuỗi cắt 200 ký tự mỗi model và chỉ giữ message của hãng', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401, message: `a${'x'.repeat(500)}` })
  script(CHAT_B, { status: 401, message: `b${'y'.repeat(500)}` })
  const run = await say(b, 'lỗi dài')
  expect(run.status).toBe('failed')
  const error = JSON.stringify(run.error)
  expect(error).toContain('chat-a')
  expect(error).toContain('chat-b')
  // Câu lỗi người dùng đọc: tên model ngắn, không có id nhà cung cấp.
  expect(error).not.toContain('ca/chat-a')
  expect(error).not.toContain('cb/chat-b')
  expect(error.match(/x+/)![0].length).toBeLessThanOrEqual(199)
  expect(error.match(/y+/)![0].length).toBeLessThanOrEqual(199)
  // Khung JSON của hãng không lọt vào.
  expect(error).not.toContain('mock')
})

/** Ghi lại tin `type` supervisor gửi xuống runner trong lúc chạy `fn`. */
async function spyHub<T>(type: string, fn: (sent: Array<{ scopeId: string; m: Record<string, unknown> }>) => Promise<T>): Promise<T> {
  const sent: Array<{ scopeId: string; m: Record<string, unknown> }> = []
  const hub = (rt.supervisor as unknown as { o: { hub: { send(s: string, m: Record<string, unknown>): boolean } } }).o.hub
  const send = hub.send.bind(hub)
  hub.send = (s, m) => { if (m.type === type) sent.push({ scopeId: s, m }); return send(s, m) }
  try { return await fn(sent) } finally { hub.send = send }
}
/** Cho insert và delete của DB supervisor ném lỗi trong lúc chạy `fn` (đọc vẫn được). */
async function dbWritesFail<T>(fn: () => Promise<T>): Promise<T> {
  const o = (rt.supervisor as unknown as { o: { db: Db } }).o
  const real = o.db
  o.db = new Proxy(real, { get: (t, p) => (p === 'insert' || p === 'delete' ? () => { throw new Error('DB hỏng giả') } : Reflect.get(t, p)) })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try { return await fn() } finally { o.db = real; log.mockRestore() }
}
const internal = (path: string, body: unknown) => fetch(`${rt.internalUrl}/internal/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 's' }, body: JSON.stringify(body) })

test('runner tổ chức khác không nhận tin nghỉ; noteRest với credential khác tổ chức hay khác space thì bỏ', async () => {
  const [ca] = await db.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, 'ca'))
  await db.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' }).onConflictDoNothing()
  await db.insert(schema.space).values({ id: 's3', orgId: 'o2', name: 'Khác', ownerId: 'u1' }).onConflictDoNothing()
  await db.insert(schema.spaceKey).values({ spaceId: 's3', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's3') }).onConflictDoNothing()
  await db.insert(schema.modelCredential).values({ id: 'cx', orgId: 'o2', ownerId: 'u1', label: 'cx', baseUrl: ca!.baseUrl, apiKey: seal(master, 'sk', 'model_credential:cx'), models: ['chat-a'] }).onConflictDoNothing()
  await db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }).onConflictDoNothing()
  await db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }).onConflictDoNothing()
  const foreign = await bot(['cx/chat-a'], { orgId: 'o2', spaceId: 's3' })
  const other = await bot([CHAT_A, CHAT_B], { spaceId: 's2' })
  const b = await bot([CHAT_A, CHAT_B])
  try {
    expect((await say(foreign, 'tổ chức khác')).status).toBe('completed')
    expect((await say(other, 'space khác')).status).toBe('completed')
    await spyHub('model.rest.set', async (sent) => {
      script(CHAT_A, { status: 402, message: 'Payment Required' }, { times: 1 })
      await say(b, 'hết lượt')
      await vi.waitFor(() => expect(sent.map((x) => x.scopeId).sort()).toEqual(['space:s1', 'space:s2']), { timeout: 5000 })
      sent.length = 0
      // Khoá của credential tổ chức khác, hay credential riêng của space khác (cp thuộc s1), không được ghi hay đẩy.
      await rt.supervisor.noteRest('space:s1', 'cx', Date.now() + 3600_000, 'limit')
      await rt.supervisor.noteRest('space:s2', 'cp/chat-p', Date.now() + 3600_000, 'limit')
      // until hỏng không phải là xoá.
      await rt.supervisor.noteRest('space:s1', 'ca', Number.NaN, 'limit')
      expect(sent).toEqual([])
    })
    expect(await restKeys()).toEqual(['ca'])
    expect(await readRests(db, 'o2')).toEqual([])
  } finally { await rt.supervisor.restartRunners('o2') }
})

test('/internal/model-rest: đúng thì ghi và đẩy; credential khác tổ chức, giờ ngoài khoảng, thân sai kiểu thì bỏ; bridge nhận không báo ngược', async () => {
  await db.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' }).onConflictDoNothing()
  const b = await bot([CHAT_A, CHAT_B])
  await say(b, 'mở runner')
  const noted: string[] = []
  const note = rt.supervisor.noteRest.bind(rt.supervisor)
  rt.supervisor.noteRest = async (s, key, until, kind) => { noted.push(`${key}:${until > 0 ? 'đặt' : 'xoá'}`); return note(s, key, until, kind) }
  try {
    expect((await internal('model-rest', { orgId: 'o2', credentialId: 'ca', until: Date.now() + 3600_000 })).status).toBe(200)
    expect((await internal('model-rest', { orgId: 'o1', credentialId: 'ca', until: Date.now() + 10_000 })).status).toBe(200)
    expect((await internal('model-rest', { orgId: 'o1', credentialId: 'ca', until: Date.now() + 8 * 24 * 3600_000 })).status).toBe(200)
    expect((await internal('model-rest', { orgId: 'o1', credentialId: 'ca', until: 'mai' })).status).toBe(400)
    expect((await internal('model-checked', { orgId: 'o1' })).status).toBe(400)
    expect(await restKeys()).toEqual([])
    const until = Date.now() + 2 * 3600_000
    expect((await internal('model-rest', { orgId: 'o1', credentialId: 'ca', until })).status).toBe(200)
    expect((await readRests(db, 'o1'))).toMatchObject([{ key: 'ca', until, kind: 'limit' }])
    const from = requests.length
    await say(b, 'sau khi gateway báo hết')
    expect(modelsOf(from)).toEqual([CHAT_B])
    // Bridge đặt nghỉ từ tin của runtime mà không gửi model.rest ngược lên.
    expect(noted).toEqual([])
  } finally { rt.supervisor.noteRest = note }
})

test('phản hồi 200 kèm mức dùng 100%: model chạy được vẫn giữ nghỉ tới giờ reset, lượt sau đi dự phòng', async () => {
  const resetAt = Math.floor(Date.now() / 1000) + 2 * 3600
  await db.update(schema.modelCredential).set({ planUsage: { shortPercent: 100, shortResetAt: resetAt, weekPercent: 30, weekResetAt: resetAt + 86_400 } }).where(eq(schema.modelCredential.id, 'ca'))
  try {
    const b = await bot([CHAT_A, CHAT_B])
    await say(b, 'mở runner')
    await rt.supervisor.restFromGateway('o1', 'ca', resetAt * 1000)
    // Dự phòng lỗi mạng hai lần nên model đang nghỉ được thử và chạy được: bridge báo hết nghỉ.
    script(CHAT_B, { status: 500 }, { times: 2 })
    await spyHub('model.rest.set', async (sent) => {
      const from = requests.length
      await say(b, 'model đầu chạy được')
      expect(modelsOf(from)).toEqual([CHAT_B, CHAT_B, CHAT_A])
      await vi.waitFor(() => expect(sent.some((x) => x.m.key === 'ca' && x.m.until === resetAt * 1000)).toBe(true), { timeout: 5000 })
    })
    expect(await readRests(db, 'o1')).toMatchObject([{ key: 'ca', until: resetAt * 1000 }])
    const from = requests.length
    await say(b, 'lượt sau')
    expect(modelsOf(from)).toEqual([CHAT_B])
  } finally { await db.update(schema.modelCredential).set({ planUsage: null }).where(eq(schema.modelCredential.id, 'ca')) }
})

test('ghi bảng hỏng: vẫn đẩy, giữ trong bộ nhớ, runner mới nạp lại; xoá hỏng thì dòng cũ không sống lại', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  await say(b, 'mở runner')
  await spyHub('model.rest.set', async (sent) => {
    await dbWritesFail(() => rt.supervisor.noteRest('space:s1', 'ca', Date.now() + 3600_000, 'limit'))
    expect(sent.map((x) => x.m.key)).toEqual(['ca'])
  })
  expect(await restKeys()).toEqual([])
  await rt.supervisor.restartRunners('o1')
  let from = requests.length
  await say(b, 'runner mới nạp từ bộ nhớ')
  expect(modelsOf(from)).toEqual([CHAT_B])
  // Xoá hỏng: dòng cũ còn trong bảng nhưng bia mộ che nó.
  await rt.supervisor.restFromGateway('o1', 'cb', Date.now() + 3600_000)
  expect(await restKeys()).toEqual(['cb'])
  await dbWritesFail(() => rt.supervisor.noteRest('space:s1', 'cb', 0, 'limit'))
  await dbWritesFail(() => rt.supervisor.modelChecked('o1', 'ca'))
  expect(await restKeys()).toEqual(['cb'])
  await rt.supervisor.restartRunners('o1')
  from = requests.length
  await say(b, 'không ai sống lại')
  expect(modelsOf(from)).toEqual([CHAT_A])
})

test('model.return không phát cho subagent; lượt chính quay về model đầu mới báo', async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { status: 401 }, { times: 1 })
  await say(b, 'lượt một')
  await rt.supervisor.modelChecked('o1', 'ca')
  // Lượt hai: mọi lời gọi của lượt chính trên model đầu lỗi mạng (kể cả vòng dsh mới khi con xong) nên lượt chính chạy dự phòng,
  // rồi giao việc con; con chạy được bằng model đầu.
  const ofChild = (r: Rec) => says('việc con làm đi')(r) && !says('giao việc con')(r)
  script(CHAT_A, { status: 500 }, { when: (r) => says('giao việc con')(r) })
  script(CHAT_B, { tool: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con làm đi' } } }, { when: (r) => says('giao việc con')(r) && !isToolRound(r) })
  script(CHAT_A, { text: 'con xong' }, { when: ofChild })
  await say(b, 'giao việc con')
  await vi.waitFor(async () => expect((await rows(b.botId)).some((u) => u.kind === 'subagent' && u.model === CHAT_A)).toBe(true), { timeout: 60_000 })
  expect(notices('model.return', b.botId)).toEqual([])
  rules = []
  const back = await say(b, 'lượt ba')
  expect(notices('model.return', b.botId)).toMatchObject([{ to: CHAT_A, runId: back.id }])
})

/** Đổi danh sách model của 'ca' như API làm: ghi DB rồi báo runtime. Xong thì trả lại như cũ. */
const saveModels = async (models: string[]) => { await db.update(schema.modelCredential).set({ models }).where(eq(schema.modelCredential.id, 'ca')); await rt.supervisor.modelsChanged('o1') }
async function withModels(fn: () => Promise<void>) { try { await fn() } finally { await db.update(schema.modelCredential).set({ models: ['chat-a'] }).where(eq(schema.modelCredential.id, 'ca')) } }
const pidOf = () => rt.supervisor.runnerOf('s1')?.pid

test('thêm model lúc bot đang trả lời: câu đó chạy hết trên runner cũ, lượt sau dùng được model mới', () => withModels(async () => {
  const b = await bot([CHAT_A])
  script(CHAT_A, { reasoning: 'nghĩ', delayMs: 2500, tool: { name: 'recall_memory', args: {} } }, { when: (r) => !isToolRound(r) })
  script(CHAT_A, { text: 'xong cả hai bước' }, { when: isToolRound })
  const id = await start(b, 'việc dài')
  await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 60_000 })
  const pid = pidOf()
  await saveModels(['chat-a', 'chat-moi'])
  expect(requests).toHaveLength(1)
  await vi.waitFor(async () => expect((await runRow(id)).status).toBe('completed'), { timeout: 30_000 })
  expect(modelsOf()).toEqual([CHAT_A, CHAT_A])
  await setChain(b.botId, ['ca/chat-moi'])
  await rt.supervisor.botUpdated(b.botId)
  const from = requests.length
  expect((await say(b, 'bằng model mới')).status).toBe('completed')
  expect(modelsOf(from)).toEqual(['ca/chat-moi'])
  expect(requests.at(-1)!.raw).toContain('xong cả hai bước')
  expect(pidOf()).toBe(pid)
}))

test('bỏ model đang trả lời: lời gọi dở vẫn xong, bước sau chuyển sang model còn lại', () => withModels(async () => {
  const b = await bot([CHAT_A, CHAT_B])
  script(CHAT_A, { reasoning: 'nghĩ', delayMs: 2500, tool: { name: 'recall_memory', args: {} } })
  const id = await start(b, 'việc dài')
  await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 60_000 })
  const pid = pidOf()
  await saveModels(['chat-khac'])
  await vi.waitFor(async () => expect((await runRow(id)).status).toBe('completed'), { timeout: 30_000 })
  expect(modelsOf()).toEqual([CHAT_A, CHAT_B])
  const from = requests.length
  expect((await say(b, 'lượt sau')).status).toBe('completed')
  expect(modelsOf(from)).toEqual([CHAT_B])
  expect(pidOf()).toBe(pid)
}))

test('đổi hai lần sát nhau và gửi tin ngay: runner có danh sách mới nhất', () => withModels(async () => {
  const b = await bot([CHAT_A])
  await say(b, 'mở runner')
  const pid = pidOf()
  const c = await bot(['ca/chat-2'])
  await db.update(schema.modelCredential).set({ models: ['chat-a', 'chat-1'] }).where(eq(schema.modelCredential.id, 'ca'))
  const first = rt.supervisor.modelsChanged('o1')
  await db.update(schema.modelCredential).set({ models: ['chat-a', 'chat-2'] }).where(eq(schema.modelCredential.id, 'ca'))
  void rt.supervisor.modelsChanged('o1')
  expect((await say(c, 'chào')).status).toBe('completed')
  await first
  expect(modelsOf().at(-1)).toBe('ca/chat-2')
  expect(pidOf()).toBe(pid)
}))

test('runner không nhận được danh sách mới: mở lại runner, bot vẫn dùng được model mới', () => withModels(async () => {
  const b = await bot([CHAT_A])
  await say(b, 'mở runner')
  const pid = pidOf()
  const hub = (rt.supervisor as unknown as { o: { hub: { send(s: string, m: Record<string, unknown>): boolean } } }).o.hub
  const send = hub.send.bind(hub)
  hub.send = (s, m) => send(s, m.type === 'models.changed' ? { ...m, providers: { 'aris-gateway': { api: 'sai', models: [{ id: 'ca/chat-moi' }] } } } : m)
  try { await saveModels(['chat-a', 'chat-moi']) } finally { hub.send = send }
  expect(pidOf()).toBeUndefined()
  await setChain(b.botId, ['ca/chat-moi'])
  expect((await say(b, 'sau khi mở lại')).status).toBe('completed')
  expect(modelsOf().at(-1)).toBe('ca/chat-moi')
  expect(pidOf()).not.toBe(pid)
}))

type HubSend = (s: string, m: Record<string, unknown>) => boolean
/** Chen vào tin runtime gửi runner. Nhớ gọi hàm trả về để gỡ. */
function tapHub(f: (send: HubSend, s: string, m: Record<string, unknown>) => boolean) {
  const hub = (rt.supervisor as unknown as { o: { hub: { send: HubSend } } }).o.hub
  const send = hub.send.bind(hub)
  hub.send = (s, m) => f(send, s, m)
  return () => { hub.send = send }
}

test('bỏ model duy nhất lúc bot đang trả lời: lượt báo rõ cần chọn model khác', () => withModels(async () => {
  const b = await bot([CHAT_A])
  script(CHAT_A, { reasoning: 'nghĩ', delayMs: 2000, tool: { name: 'recall_memory', args: {} } })
  const id = await start(b, 'việc dài')
  await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 60_000 })
  await saveModels(['chat-khac'])
  await vi.waitFor(async () => expect((await runRow(id)).status).toBe('failed'), { timeout: 30_000 })
  expect(modelsOf()).toEqual([CHAT_A])
  expect(JSON.stringify((await runRow(id)).error)).toContain('Hãy chọn model khác cho bot')
}))

test('bỏ model đúng lúc phiên đang mở: phiên đó vẫn nhận chuỗi mới', () => withModels(async () => {
  await say(await bot([CHAT_B]), 'mở runner')
  const b = await bot([CHAT_A, CHAT_B])
  let once = false
  const off = tapHub((send, s, m) => {
    if (m.type !== 'session.ensure' || m.botId !== b.botId || once) return send(s, m)
    once = true
    void saveModels(['chat-khac']).then(() => send(s, m))
    return true
  })
  const from = requests.length
  try { expect((await say(b, 'chào')).status).toBe('completed') } finally { off() }
  expect(once).toBe(true)
  expect(modelsOf(from)).toEqual([CHAT_B])
}))

test('runner chết lúc đang nạp model: không chờ hết giờ, không tắt runner mở sau', () => withModels(async () => {
  const b = await bot([CHAT_A])
  await say(b, 'mở runner')
  const off = tapHub((send, s, m) => { if (m.type !== 'models.changed') return send(s, m); process.kill(pidOf()!, 'SIGKILL'); return true })
  const at = Date.now()
  try { await saveModels(['chat-a', 'chat-moi']) } finally { off() }
  expect(Date.now() - at).toBeLessThan(8000)
  expect((await say(b, 'tiếp')).status).toBe('completed')
  expect(pidOf()).toBeDefined()
}))

test('khoá trả theo gói bị xoá lúc lời gọi còn chạy: dòng sổ vẫn là gói', () => withModels(async () => {
  const b = await bot([CHAT_A, CHAT_B])
  const off = tapHub((send, s, m) => send(s, m.type === 'session.ensure' ? { ...m, planCredentials: ['ca'] } : m))
  try {
    script(CHAT_A, { text: 'xong', delayMs: 2000 })
    const id = await start(b, 'việc dài')
    await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 60_000 })
    await saveModels(['chat-khac'])
    await vi.waitFor(async () => expect((await runRow(id)).status).toBe('completed'), { timeout: 30_000 })
    expect(seen.find((m) => m.type === 'usage' && m.runId === id)).toMatchObject({ model: CHAT_A, billing: 'plan' })
  } finally { off() }
}))
