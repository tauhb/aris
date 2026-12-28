import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, putSecret, recordDecision, runMigrations, schema, seal, setBudget, writeRest, type Db } from '@aris/db'
import { autoJudge } from '../src/approvals/auto.ts'
import { Gate } from '../src/approvals/gate.ts'

const master = randomBytes(32)
const SECRET = 'Bi-mat#2026-xyz'
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://model.test/v1', apiKey: seal(master, 'k-test', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'cr1', modelId: 'ds-chat', approvalMode: 'auto' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: SECRET, createdBy: 'u1' }))
})
afterAll(async () => { await end(); await t?.drop() })

/** Lượt chạy có tin người dùng và một tin của bot chứa output tool (không được gửi cho model duyệt). */
async function runWith(id: string, userText: string) {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: userText }], runId: id, authorId: 'u1' })
    await appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'OUTPUT-CUA-TOOL: công nợ 12 tỷ' }], runId: id })
  })
}

type Sent = { url: string; auth: string; body: { model: string; messages: Array<{ role: string; content: string }>; response_format?: unknown } }
/** Model giả: cho phép khi thao tác nằm trong câu người dùng, không thì hỏi. */
function fakeModel(o: { reply?: (prompt: string) => string; status?: (n: number) => number; hang?: boolean } = {}) {
  const sent: Sent[] = []
  const fn = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    sent.push({ url, auth: String((init.headers as Record<string, string>).authorization), body })
    if (o.hang) return new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
    const status = o.status?.(sent.length) ?? 200
    if (status !== 200) return new Response('{}', { status })
    const prompt = body.messages.map((m: { content: string }) => m.content).join('\n')
    const content = o.reply ? o.reply(prompt)
      : prompt.includes('ghi-chu.txt') && prompt.includes('tạo file ghi-chu.txt') ? '{"decision":"allow","reason":"Người dùng yêu cầu tạo đúng tệp này"}'
        : '{"decision":"ask","reason":"Xoá dữ liệu không nằm trong yêu cầu"}'
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
  }) as unknown as typeof fetch
  return { fn, sent }
}

test('thao tác nằm rõ trong yêu cầu thì allow, kèm lý do', async () => {
  await runWith('r1', 'tạo file ghi-chu.txt')
  const m = fakeModel()
  const v = await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })
  expect(v).toEqual({ verdict: 'allow', reason: 'Người dùng yêu cầu tạo đúng tệp này' })
  expect(m.sent[0]).toMatchObject({ url: 'http://model.test/v1/chat/completions', auth: 'Bearer k-test', body: { model: 'ds-chat', response_format: { type: 'json_object' } } })
})

test('thao tác ngoài yêu cầu thì ask', async () => {
  await runWith('r2', 'xem công nợ')
  const m = fakeModel()
  expect(await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r2', tool: 'shell', summary: 'rm -rf data' }))
    .toMatchObject({ verdict: 'ask', reason: expect.stringContaining('Xoá') })
})

test('mỗi lời gọi approval model vào sổ, kể cả khi trả lời không hợp lệ', async () => {
  await runWith('r-usage', 'xem tệp')
  const reply = (content: string) => (async () => new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_cache_hit_tokens: 20 } }), { status: 200 })) as unknown as typeof fetch
  await autoJudge({ db, master, fetch: reply('{"verdict":"allow","reason":"ok"}') }, { spaceId: 's1', botId: 'b1', runId: 'r-usage', tool: 'shell', summary: 'ls' })
  await autoJudge({ db, master, fetch: reply('không phải JSON') }, { spaceId: 's1', botId: 'b1', runId: 'r-usage', tool: 'shell', summary: 'ls' })
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, 'r-usage'))
  // Mỗi câu trả lời không hợp lệ được gọi lại một lần nên có 4 lời gọi, cả 4 đều vào sổ.
  expect(rows).toHaveLength(4)
  expect(rows[0]).toMatchObject({ kind: 'approval', inputTokens: 30, outputTokens: 5, cacheReadTokens: 20 })
  expect(rows[0].model).toBe('cr1/ds-chat')
})

test('model trả rác, lỗi, hoặc quá hạn thì ask', async () => {
  const rac = fakeModel({ reply: () => 'tôi nghĩ là được' })
  expect(await autoJudge({ db, master, fetch: rac.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'ask' })
  const loi = fakeModel({ status: () => 500 })
  expect(await autoJudge({ db, master, fetch: loi.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'ask' })
  const treo = fakeModel({ hang: true })
  const t0 = Date.now()
  expect(await autoJudge({ db, master, fetch: treo.fn, timeoutMs: 100 }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'ask' })
  expect(Date.now() - t0).toBeLessThan(5000)
})

test('JSON hỏng thì gọi lại đúng một lần: lần sau hợp lệ thì dùng phán quyết đó, vẫn hỏng thì ask', async () => {
  const hong = '{"reason":"Đúng yêu cầu",&quot;decision&quot;:&quot;allow&quot;}'
  let n = 0
  const lanSauOn = fakeModel({ reply: () => (++n === 1 ? hong : '{"reason":"Đúng yêu cầu","decision":"allow"}') })
  expect(await autoJudge({ db, master, fetch: lanSauOn.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toEqual({ verdict: 'allow', reason: 'Đúng yêu cầu' })
  expect(lanSauOn.sent).toHaveLength(2)
  const vanHong = fakeModel({ reply: () => hong })
  expect(await autoJudge({ db, master, fetch: vanHong.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toEqual({ verdict: 'ask', reason: 'Approval model trả lời không hợp lệ' })
  expect(vanHong.sent).toHaveLength(2)
})

test('gọi lại vẫn nằm trong cùng hạn giờ: treo ở lần sau thì ask đúng hạn', async () => {
  let n = 0
  const fn = (async (_url: string, init: RequestInit) => {
    if (++n === 1) return new Response(JSON.stringify({ choices: [{ message: { content: 'không phải JSON' } }] }), { status: 200 })
    return new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
  }) as unknown as typeof fetch
  const t0 = Date.now()
  expect(await autoJudge({ db, master, fetch: fn, timeoutMs: 100 }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'ask' })
  expect(n).toBe(2)
  expect(Date.now() - t0).toBeLessThan(5000)
})

test('hết token thì không gọi lại', async () => {
  let n = 0
  const fn = (async () => { n++; return new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }), { status: 200 }) }) as unknown as typeof fetch
  expect(await autoJudge({ db, master, fetch: fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toEqual({ verdict: 'ask', reason: 'Approval model hết token trước khi trả lời' })
  expect(n).toBe(1)
})

test('model không hỗ trợ response_format (400) thì hỏi lại không kèm trường đó', async () => {
  const m = fakeModel({ status: (n) => (n === 1 ? 400 : 200) })
  expect(await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r1', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'allow' })
  expect(m.sent).toHaveLength(2)
  expect(m.sent[1].body.response_format).toBeUndefined()
})

test('request không chứa output tool, không chứa giá trị bí mật; tin người dùng tối đa 4 KiB', async () => {
  await runWith('r3', `đăng nhập bằng ${SECRET} rồi xem công nợ ${'x'.repeat(6000)}`)
  const m = fakeModel()
  await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r3', tool: 'shell', summary: `echo ${SECRET} > pass.txt` })
  const raw = JSON.stringify(m.sent[0].body)
  expect(raw).not.toContain(SECRET)
  expect(raw).not.toContain('OUTPUT-CUA-TOOL')
  expect(raw).toContain('pass.txt')
  const user = m.sent[0].body.messages.at(-1)!.content
  expect(Buffer.byteLength(user)).toBeLessThan(4096 + 2048 + 500)
})

test('bí mật tạm của lượt cũng được che trước khi gửi approval model', async () => {
  const TMP = 'TAM-gia-tri-chi-trong-luot'
  await runWith('r3t', `token tạm là ${TMP}`)
  const m = fakeModel()
  await autoJudge({ db, master, fetch: m.fn, ephemeral: { values: () => [{ name: 'api/tam', value: TMP }] } }, { spaceId: 's1', botId: 'b1', runId: 'r3t', tool: 'shell', summary: `echo ${TMP}` })
  const raw = JSON.stringify(m.sent[0].body)
  expect(raw).not.toContain(TMP)
  expect(raw).toContain('[bí mật: api/tam]')
})

test('NC3 phần D: khoá lạ trong tham số tool (chữ bot viết) bị che theo tiền tố; khoá người tự gõ trong tin giữ nguyên', async () => {
  // Khoá giả ghép lúc chạy.
  const k = (p: string) => `${p}${Array.from({ length: 36 }, (_, i) => 'abcdefghijklmnopqrstuvwxyz0123456789'[(i * 7 + p.length) % 36]).join('')}`
  const typed = k('ghp_'), bot = k('gho_')
  await runWith('r3k', `dùng khoá ${typed} để đẩy code`)
  const m = fakeModel()
  await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r3k', tool: 'shell', summary: `git push https://${bot}@github.com/x/y` })
  const raw = JSON.stringify(m.sent[0].body)
  expect(raw).not.toContain(bot)
  expect(raw).toContain('[khoá bị che · 40 ký tự]@github.com')
  expect(raw).toContain(typed)
})

test('Gate ở chế độ Auto gọi approval model và lưu lý do vào quyết định', async () => {
  await runWith('r4', 'tạo file ghi-chu.txt')
  const m = fakeModel()
  const projector = { postCard: async () => 'm', updateCard: async () => {} }
  const gate = new Gate({ db, master, projector, judge: (p) => autoJudge({ db, master, fetch: m.fn }, p) })
  expect(await gate.check({ botId: 'b1', runId: 'r4', toolCallId: 'a1', tool: 'write_file', args: { path: 'ghi-chu.txt', content: 'x' } })).toEqual({ verdict: 'allow' })
  // Ghi lại cùng (runId, toolCallId) để đọc bản đã mã hoá.
  const { existing } = await db.transaction((tx) => recordDecision(tx, master, { spaceId: 's1', botId: 'b1', runId: 'r4', toolCallId: 'a1', tool: 'write_file', summary: '', verdict: 'ask', source: 'mode' }))
  expect(existing).toMatchObject({ verdict: 'allow', source: 'auto', reason: 'Người dùng yêu cầu tạo đúng tệp này' })
})

test('model có suy luận (reasoning) cần nhiều token: vẫn đủ chỗ để trả JSON', async () => {
  await runWith('r-think', 'tạo file ghi-chu.txt')
  // Giống DeepSeek: phần suy luận ăn ~800 token; max_tokens thấp hơn thì content rỗng, finish_reason "length".
  const fn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { max_tokens: number }
    const cut = body.max_tokens < 800
    const message = cut ? { content: '', reasoning_content: 'Người dùng muốn tạo tệp…' } : { content: '{"decision":"allow","reason":"Đúng tệp người dùng yêu cầu"}', reasoning_content: 'Người dùng muốn tạo tệp…' }
    return new Response(JSON.stringify({ choices: [{ finish_reason: cut ? 'length' : 'stop', message }] }), { status: 200 })
  }) as unknown as typeof fetch
  const v = await autoJudge({ db, master, fetch: fn }, { spaceId: 's1', botId: 'b1', runId: 'r-think', tool: 'write_file', summary: 'ghi-chu.txt' })
  expect(v).toEqual({ verdict: 'allow', reason: 'Đúng tệp người dùng yêu cầu' })
})

// Chuỗi model: bot b2 chạy cr1/ds-chat rồi dự phòng cr2/ds-b.
async function chainBot() {
  if ((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b2'))).length) return
  await db.insert(schema.modelCredential).values({ id: 'cr2', orgId: 'o1', ownerId: 'u1', label: 'DS2', baseUrl: 'http://model2.test/v1', apiKey: seal(master, 'k-test-2', 'model_credential:cr2'), models: ['ds-b'] })
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', modelProvider: 'cr1', modelId: 'ds-chat', approvalMode: 'auto' })
  await db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  await db.transaction((tx) => writeRest(tx, 'b2', 'o1', [{ credentialId: 'cr2', modelId: 'ds-b' }]))
}
async function chainRun(id: string, userText: string) {
  await chainBot()
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th2', role: 'user', blocks: [{ type: 'text', text: userText }], runId: id, authorId: 'u1' }))
}
const ALLOW = '{"decision":"allow","reason":"Đúng yêu cầu"}'
type Call = { model: string; auth: string; signal: AbortSignal | null | undefined; json: boolean }
/** Model giả theo tên model: mỗi model có dãy phản hồi riêng (số = mã HTTP, 'net' = lỗi mạng, 'hang' = treo, chuỗi = nội dung trả lời). */
function chainModels(script: Record<string, Array<number | 'net' | 'hang' | string>>) {
  const calls: Call[] = []
  const left = Object.fromEntries(Object.entries(script).map(([k, v]) => [k, [...v]]))
  const fn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ model: body.model, auth: String((init.headers as Record<string, string>).authorization), signal: init.signal, json: !!body.response_format })
    const step = left[body.model]?.shift() ?? ALLOW
    if (step === 'net') throw new TypeError('fetch failed')
    if (step === 'hang') return new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('aborted'))))
    if (typeof step === 'number') return new Response('{}', { status: step })
    return new Response(JSON.stringify({ choices: [{ message: { content: step } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { status: 200 })
  }) as unknown as typeof fetch
  return { fn, calls, models: () => calls.map((c) => c.model) }
}
const judgeB2 = (runId: string, fetch: typeof globalThis.fetch, timeoutMs?: number) =>
  autoJudge({ db, master, fetch, timeoutMs }, { spaceId: 's1', botId: 'b2', runId, tool: 'write_file', summary: 'ghi-chu.txt' })

test('model đầu trả 503 thì hỏi model sau trong chuỗi, cùng hạn 10 giây', async () => {
  await chainRun('rc1', 'tạo file ghi-chu.txt')
  const m = chainModels({ 'ds-chat': [503] })
  expect(await judgeB2('rc1', m.fn)).toEqual({ verdict: 'allow', reason: 'Đúng yêu cầu' })
  expect(m.models()).toEqual(['ds-chat', 'ds-b'])
  // Mỗi model dùng đúng khoá của mình, và hai lời gọi dùng chung một tín hiệu huỷ (một hạn giờ cho cả chuỗi).
  expect(m.calls.map((c) => c.auth)).toEqual(['Bearer k-test', 'Bearer k-test-2'])
  expect(m.calls[0].signal).toBe(m.calls[1].signal)
  // Lỗi mạng cũng sang model sau; hạn giờ cắt cả chuỗi chứ không cho mỗi model một hạn mới.
  await chainRun('rc1b', 'tạo file ghi-chu.txt')
  const net = chainModels({ 'ds-chat': ['net'] })
  expect(await judgeB2('rc1b', net.fn)).toMatchObject({ verdict: 'allow' })
  expect(net.models()).toEqual(['ds-chat', 'ds-b'])
  await chainRun('rc1c', 'tạo file ghi-chu.txt')
  const treo = chainModels({ 'ds-chat': [500], 'ds-b': ['hang'] })
  const t0 = Date.now()
  expect(await judgeB2('rc1c', treo.fn, 150)).toMatchObject({ verdict: 'ask' })
  expect(Date.now() - t0).toBeLessThan(5000)
  expect(treo.models()).toEqual(['ds-chat', 'ds-b'])
})

test('ARIS_APPROVAL_MODEL vẫn được thử trước chuỗi', async () => {
  await chainRun('rc2', 'tạo file ghi-chu.txt')
  process.env.ARIS_APPROVAL_MODEL = 'cr2/ds-b'
  try {
    const ok = chainModels({})
    expect(await judgeB2('rc2', ok.fn)).toMatchObject({ verdict: 'allow' })
    expect(ok.models()).toEqual(['ds-b'])
    // Model ưu tiên lỗi thì sang chuỗi; model trùng với chuỗi không bị hỏi hai lần.
    const loi = chainModels({ 'ds-b': [429] })
    expect(await judgeB2('rc2', loi.fn)).toMatchObject({ verdict: 'allow' })
    expect(loi.models()).toEqual(['ds-b', 'ds-chat'])
    // Khoá không dùng được trong space thì bỏ qua, chuỗi vẫn chạy.
    process.env.ARIS_APPROVAL_MODEL = 'khong-co/ds-x'
    const bo = chainModels({})
    expect(await judgeB2('rc2', bo.fn)).toMatchObject({ verdict: 'allow' })
    expect(bo.models()).toEqual(['ds-chat'])
  } finally { delete process.env.ARIS_APPROVAL_MODEL }
})

test('400 không chuyển: gọi lại không response_format như hiện nay', async () => {
  await chainRun('rc3', 'tạo file ghi-chu.txt')
  const m = chainModels({ 'ds-chat': [400] })
  expect(await judgeB2('rc3', m.fn)).toMatchObject({ verdict: 'allow' })
  expect(m.models()).toEqual(['ds-chat', 'ds-chat'])
  expect(m.calls.map((c) => c.json)).toEqual([true, false])
  // 400 lần nữa khi đã bỏ response_format là lỗi của yêu cầu, không phải của model: không sang model sau.
  await chainRun('rc3b', 'tạo file ghi-chu.txt')
  const hong = chainModels({ 'ds-chat': [400, 400] })
  expect(await judgeB2('rc3b', hong.fn)).toEqual({ verdict: 'ask', reason: 'Approval model trả lỗi 400' })
  expect(hong.models()).toEqual(['ds-chat', 'ds-chat'])
})

test('hết chuỗi thì verdict ask, không allow', async () => {
  await chainRun('rc4', 'tạo file ghi-chu.txt')
  const m = chainModels({ 'ds-chat': [503], 'ds-b': [401] })
  expect(await judgeB2('rc4', m.fn)).toEqual({ verdict: 'ask', reason: 'Approval model trả lỗi 401' })
  expect(m.models()).toEqual(['ds-chat', 'ds-b'])
  // Chỉ có một model và nó lỗi: giữ nguyên hành vi cũ.
  const one = chainModels({ 'ds-chat': [500] })
  await runWith('rc4b', 'tạo file ghi-chu.txt')
  expect(await autoJudge({ db, master, fetch: one.fn }, { spaceId: 's1', botId: 'b1', runId: 'rc4b', tool: 'write_file', summary: 'ghi-chu.txt' })).toEqual({ verdict: 'ask', reason: 'Approval model trả lỗi 500' })
  expect(one.models()).toEqual(['ds-chat'])
})

test('ghi sổ usage theo đúng model đã trả lời', async () => {
  await chainRun('rc5', 'tạo file ghi-chu.txt')
  const m = chainModels({ 'ds-chat': [503] })
  await judgeB2('rc5', m.fn)
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, 'rc5'))
  expect(rows.map((r) => [r.kind, r.model])).toEqual([['approval', 'cr2/ds-b']])
})

test('phản hồi của approval model quá lớn thì bỏ, hỏi người dùng thay vì đọc hết vào bộ nhớ', async () => {
  await runWith('r-lon', 'tạo file ghi-chu.txt')
  // Câu trả lời hợp lệ nhưng đi kèm 5 MB đệm: server do thành viên chọn có thể gửi vô hạn.
  const lon = (async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"allow","reason":"ok"}' } }], pad: 'x'.repeat(5 * 1024 * 1024) }), { status: 200 })) as unknown as typeof fetch
  expect(await autoJudge({ db, master, fetch: lon }, { spaceId: 's1', botId: 'b1', runId: 'r-lon', tool: 'write_file', summary: 'ghi-chu.txt' })).toMatchObject({ verdict: 'ask' })
})

/** NC15b: công ty có trần 1 USD và đã chi 2 USD trong tháng này. */
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)
async function hitCap() {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
}
async function liftCap() {
  await db.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, 'o1'))
  await db.delete(schema.budget).where(eq(schema.budget.orgId, 'o1'))
}

test('NC15b: chạm trần chi tiêu thì không gọi approval model, hỏi người', async () => {
  await runWith('r-budget', 'tạo file ghi-chu.txt')
  await hitCap()
  try {
    const m = fakeModel()
    const v = await autoJudge({ db, master, fetch: m.fn }, { spaceId: 's1', botId: 'b1', runId: 'r-budget', tool: 'write_file', summary: 'ghi-chu.txt' })
    expect(v).toMatchObject({ verdict: 'ask', reason: expect.stringContaining('trần') })
    expect(m.sent).toHaveLength(0)
  } finally { await liftCap() }
})

test('NC15b: có trần, model đầu chưa có giá vẫn được hỏi, không bị bỏ qua (đổi theo anh 25/11/2026)', async () => {
  await chainRun('rc-unpriced', 'tạo file ghi-chu.txt')
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
  try {
    const m = chainModels({})
    expect(await judgeB2('rc-unpriced', m.fn)).toEqual({ verdict: 'allow', reason: 'Đúng yêu cầu' })
    expect(m.models()).toEqual(['ds-chat'])
  } finally { await liftCap() }
})
