import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, putSecret, readMemory, reviewBy, runMigrations, schema, seal, setBudget, writeMemory, type Db } from '@aris/db'
import { eligible, MemoryReview, reviewRun, type ReviewDeps, type ReviewOutcome } from '../src/memory-review/review.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const where = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'lan' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values([
    { id: 'cr1', orgId: 'o1', ownerId: 'lan', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k-ds', 'model_credential:cr1'), models: ['ds-chat'] },
    { id: 'cr2', orgId: 'o1', ownerId: 'lan', label: 'Khác', baseUrl: 'http://other.test/v1', apiKey: seal(master, 'k-o', 'model_credential:cr2'), models: ['o-mini'] },
    { id: 'cr3', orgId: 'o1', ownerId: 'lan', spaceId: 's1', label: 'Riêng', baseUrl: 'http://rieng.test/v1', apiKey: seal(master, 'k-r', 'model_credential:cr3'), models: ['r-1'] },
  ])
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.thread).values([{ id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' }, { id: 'th-thao', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'thao' }])
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'email/mat-khau', value: 'Bi-mat#2026', createdBy: 'lan' }))
})
afterAll(async () => { await end(); await t?.drop() })

let n = 0
/** Một lượt đã xong: tin người dùng và một câu trả lời của bot. */
async function turn(o: { user?: string | null; trigger?: string; status?: string; texts?: string[]; reply?: string; thread?: string } = {}) {
  const id = `r${++n}`
  const thread = o.thread ?? 'th-lan'
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId: 'b1', userId: o.user === undefined ? 'lan' : o.user, trigger: o.trigger ?? 'user', status: o.status ?? 'completed' })
  await db.transaction(async (tx) => {
    for (const text of o.texts ?? ['Báo cáo dài quá, anh chỉ cần gạch đầu dòng ngắn thôi']) await appendMessage(tx, master, { threadId: thread, role: 'user', blocks: [{ type: 'text', text }], runId: id, authorId: 'lan' })
    await appendMessage(tx, master, { threadId: thread, role: 'bot', blocks: [{ type: 'text', text: o.reply ?? 'Dạ, em gửi bản gạch đầu dòng.' }], runId: id })
  })
  return id
}

type Reply = { status?: number; content?: string; throws?: boolean; before?: () => Promise<unknown> }
let replies: Reply[] = []
const sent: Array<{ url: string; body: any }> = []
const fakeFetch = (async (url: string, init: RequestInit) => {
  sent.push({ url, body: JSON.parse(String(init.body)) })
  const r = replies.shift() ?? { content: '{"ops":[]}' }
  await r.before?.()
  if (r.throws) throw new Error('mạng')
  if (r.status && r.status !== 200) return new Response('lỗi', { status: r.status })
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }], usage: { prompt_tokens: 900, completion_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch

const posted: Array<{ botId: string; runId?: string; card: any; threadId?: string; messageId?: string }> = []
const revised: unknown[] = []
const changed: unknown[] = []
const deps = (over: Partial<ReviewDeps> = {}): ReviewDeps => ({
  db, master, fetch: fakeFetch, deepseekHosts: ['ds.test'],
  projector: {
    postCard: async (botId, runId, card, threadId, messageId) => { posted.push({ botId, runId, card, threadId, messageId }); return messageId ?? 'm' },
    memoryRevised: async (e) => { revised.push(e) },
  },
  changed: (s, b) => { changed.push([s, b]) },
  redactModel: async () => (x) => x.replaceAll('Bi-mat#2026', '[bí mật]'),
  redactCard: async () => (x) => x,
  ...over,
})
beforeEach(() => { sent.length = 0; posted.length = 0; revised.length = 0; changed.length = 0; replies = [] })
const mem = () => db.transaction((tx) => readMemory(tx, master, where))

test('chỉ rà lượt người ở thread riêng của chủ bot, đã xong; công tắc bot và công ty', async () => {
  expect((await eligible(db, await turn())).ok).toBe(true)
  expect(await eligible(db, 'khong-co')).toEqual({ ok: false, why: 'không có lượt' })
  expect(await eligible(db, await turn({ trigger: 'routine' }))).toEqual({ ok: false, why: 'không phải lượt người nhắn' })
  expect(await eligible(db, await turn({ user: null }))).toEqual({ ok: false, why: 'không phải thread riêng của chủ bot' })
  expect(await eligible(db, await turn({ user: 'thao', thread: 'th-thao' }))).toEqual({ ok: false, why: 'không phải thread riêng của chủ bot' })
  expect(await eligible(db, await turn({ status: 'failed' }))).toEqual({ ok: false, why: 'lượt chưa xong' })
  await db.update(schema.bot).set({ memoryReview: false }).where(eq(schema.bot.id, 'b1'))
  expect(await eligible(db, await turn())).toEqual({ ok: false, why: 'bot tắt tự nhớ' })
  await db.update(schema.bot).set({ memoryReview: true }).where(eq(schema.bot.id, 'b1'))
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', memoryReview: false })
  expect(await eligible(db, await turn())).toEqual({ ok: false, why: 'công ty tắt tự nhớ' })
  await db.update(schema.orgPolicy).set({ memoryReview: true }).where(eq(schema.orgPolicy.orgId, 'o1'))
  expect(await reviewRun(deps(), await turn({ trigger: 'routine' }))).toEqual({ status: 'skipped', why: 'không phải lượt người nhắn' })
  expect(sent).toEqual([])
})

test('ghi bằng by review:<bot>, đăng thẻ memory_saved (id = id tin), usage memory_review cho chủ bot, tắt suy luận DeepSeek, che bí mật', async () => {
  const runId = await turn({ texts: ['Báo cáo dài quá, anh chỉ cần gạch đầu dòng ngắn thôi', 'Mật khẩu là Bi-mat#2026 nha'] })
  replies = [{ content: '{"ops":[{"op":"add","text":"Thích báo cáo gạch đầu dòng ngắn"},{"op":"add","text":"Mật khẩu email: Bi-mat#2026"}]}' }]
  const out = await reviewRun(deps(), runId)
  expect(out.status).toBe('written')
  const m = await mem()
  expect(m.items).toEqual([expect.objectContaining({ text: 'Thích báo cáo gạch đầu dòng ngắn', by: reviewBy('b1') })])
  expect(sent[0]!.url).toBe('http://ds.test/v1/chat/completions')
  expect(sent[0]!.body).toMatchObject({ model: 'ds-chat', max_tokens: 1024, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } })
  expect(JSON.stringify(sent[0]!.body)).not.toContain('Bi-mat#2026')
  expect(sent[0]!.body.messages[1].content).toContain('Dạ, em gửi bản gạch đầu dòng.')
  const card = posted[0]!.card
  expect(posted[0]).toMatchObject({ botId: 'b1', runId, threadId: 'th-lan', messageId: card.id })
  expect(card).toEqual({ kind: 'memory_saved', id: card.id, botId: 'b1', revisionBefore: 0, revisionAfter: m.revision, ownerUserId: 'lan', batchId: expect.any(String), ops: [{ op: 'add', id: m.items[0]!.id, text: 'Thích báo cáo gạch đầu dòng ngắn' }] })
  expect(out.status === 'written' && out.dropped.map((x) => x.why)).toEqual(['giống bí mật'])
  expect(revised).toEqual([{ spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'lan', revision: m.revision }])
  expect(changed).toEqual([['s1', 'b1']])
  const usage = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, runId))
  expect(usage.map((u) => [u.kind, u.model, u.userId, u.inputTokens, u.outputTokens])).toEqual([['memory_review', 'cr1/ds-chat', 'lan', 900, 40]])
})

test('NC7: thẻ mang batchId của lần ghi; nhật ký nguồn review; chủ đề "Đã quên" của sổ không được ghi', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...where, by: 'user:lan', change: (items, forgotten) => ({ items, forgotten: [...forgotten, { id: 'qcf1', topic: 'cà phê sữa đá' }] }) }))
  const runId = await turn({ texts: ['Sáng nay anh lại uống cà phê sữa đá, báo cáo nhớ gửi trước 9h nhé'] })
  replies = [{ content: '{"ops":[{"op":"add","text":"Chủ shop hay uống cà phê sữa đá buổi sáng"},{"op":"add","text":"Gửi báo cáo trước 9 giờ"}]}' }]
  const out = await reviewRun(deps(), runId)
  expect(out.status).toBe('written')
  const card = posted.at(-1)!.card
  expect(card.batchId).toEqual(expect.any(String))
  expect(card.ops.map((o: { text: string }) => o.text)).toEqual(['Gửi báo cáo trước 9 giờ'])
  expect(out.status === 'written' && out.dropped.map((d) => d.why)).toEqual(['chủ đề đã quên'])
  expect(sent.at(-1)!.body.messages[1].content).toContain('- cà phê sữa đá')
  const rows = await db.select().from(schema.memoryChange).where(eq(schema.memoryChange.batchId, card.batchId))
  expect(rows.map((r) => [r.source, r.kind])).toEqual([['review', 'add']])
})

test('câu trả lời cuối là tin bot có chữ cuối cùng của lượt, cắt 1.500 ký tự, không nối các tin', async () => {
  const runId = await turn({ reply: 'Tin đầu của bot.' })
  await db.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: 'th-lan', role: 'bot', blocks: [{ type: 'text', text: 'Đ'.repeat(1700) }], runId })
    await appendMessage(tx, master, { threadId: 'th-lan', role: 'bot', blocks: [{ type: 'tool', name: 'x' } as any], runId })
  })
  replies = [{ content: '{"ops":[]}' }]
  await reviewRun(deps(), runId)
  const prompt: string = sent[0]!.body.messages[1].content
  expect(prompt).not.toContain('Tin đầu của bot.')
  expect(prompt).toContain('Đ'.repeat(1500))
  expect(prompt).not.toContain('Đ'.repeat(1501))
})

test('JSON hỏng gọi lại một lần; vẫn hỏng thì bỏ cả lượt; danh sách rỗng thì không ghi, không đăng thẻ', async () => {
  const before = (await mem()).revision
  replies = [{ content: 'không phải json' }, { content: '{"ops":[]}' }]
  expect(await reviewRun(deps(), await turn())).toEqual({ status: 'none', dropped: [] })
  expect(sent).toHaveLength(2)
  replies = [{ content: 'x' }, { content: 'y' }]
  expect(await reviewRun(deps(), await turn())).toEqual({ status: 'failed', why: 'model trả JSON hỏng hai lần' })
  expect(posted).toEqual([])
  expect((await mem()).revision).toBe(before)
})

test('model phụ của công ty trước, lỗi đổi được thì sang chuỗi của bot; khoá riêng không làm model phụ; lỗi khác thì dừng', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: 'cr2/o-mini' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  replies = [{ status: 503 }, { content: '{"ops":[]}' }]
  await reviewRun(deps(), await turn())
  expect(sent.map((s) => s.body.model)).toEqual(['o-mini', 'ds-chat'])
  expect(sent[0]!.body.thinking).toBeUndefined()
  sent.length = 0
  replies = [{ throws: true }, { content: '{"ops":[]}' }]
  await reviewRun(deps(), await turn())
  expect(sent.map((s) => s.body.model)).toEqual(['o-mini', 'ds-chat'])
  sent.length = 0
  replies = [{ status: 400 }, { status: 422 }]
  expect(await reviewRun(deps(), await turn())).toEqual({ status: 'failed', why: 'model cr2/o-mini trả lỗi 422' })
  // 400 lần đầu: hỏi lại không có response_format.
  expect(sent.map((s) => 'response_format' in s.body)).toEqual([true, false])
  sent.length = 0
  await db.update(schema.orgPolicy).set({ helperModel: 'cr3/r-1' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  await reviewRun(deps(), await turn())
  expect(sent.map((s) => s.body.model)).toEqual(['ds-chat'])
  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('chỉ sửa, xoá mục tự nhớ; xung đột revision thì đọc lại và áp lại một lần', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...where, by: 'user:lan', change: () => [{ id: 'ng01', text: 'Gọi tôi là anh Minh' }] }))
  await db.transaction((tx) => writeMemory(tx, master, { ...where, by: reviewBy('b1'), change: (i) => [...i, { id: 'bc01', text: 'Thích báo cáo dạng bảng' }] }))
  replies = [{
    content: '{"ops":[{"op":"update","id":"ng01","text":"Gọi tôi là sếp"},{"op":"update","id":"bc01","text":"Thích gạch đầu dòng"},{"op":"delete","id":"ng01"}]}',
    // Người dùng ghi tay đúng lúc model đang trả lời.
    before: () => db.transaction((tx) => writeMemory(tx, master, { ...where, by: 'user:lan', change: (i) => [...i, { id: 'gh01', text: 'Ghi chú tay' }] })),
  }]
  const out = await reviewRun(deps(), await turn())
  expect(out.status).toBe('written')
  const m = await mem()
  expect(m.items.map((i) => [i.id, i.text, i.by])).toEqual([['ng01', 'Gọi tôi là anh Minh', 'user:lan'], ['bc01', 'Thích gạch đầu dòng', reviewBy('b1')], ['gh01', 'Ghi chú tay', 'user:lan']])
  expect(out.status === 'written' && out.dropped.map((d) => d.why)).toEqual(['mục không phải tự nhớ', 'mục không phải tự nhớ'])
  expect(out.status === 'written' && [out.card.revisionBefore, out.card.revisionAfter]).toEqual([m.revision - 1, m.revision])
})

test('writeMemory báo TOO_LARGE thì bỏ cả lượt, không đăng thẻ', async () => {
  await db.transaction((tx) => writeMemory(tx, master, { ...where, by: 'user:lan', change: () => Array.from({ length: 53 }, (_, i) => ({ id: `u${String(i).padStart(3, '0')}`, text: 'x'.repeat(295) })) }))
  // Có khoảng trắng: chuỗi liền ≥ 32 ký tự bị KEY_LIKE coi là khoá.
  replies = [{ content: `{"ops":[{"op":"add","text":"${'zz '.repeat(100).trim()}"}]}` }]
  expect(await reviewRun(deps(), await turn())).toMatchObject({ status: 'failed', why: 'TOO_LARGE' })
  expect(posted).toEqual([])
  await db.transaction((tx) => writeMemory(tx, master, { ...where, by: 'user:lan', change: () => [] }))
})

test('hàng đợi mỗi bot: tuần tự, giữ tối đa 3 lượt chờ, bỏ lượt cũ nhất; lượt không đủ điều kiện không vào hàng', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const ran: string[] = [], logs: string[] = []
  const q = new MemoryReview(deps(), {
    review: async (id): Promise<ReviewOutcome> => { ran.push(id); if (ran.length === 1) await gate; return { status: 'none', dropped: [] } },
    log: (l) => logs.push(l),
  })
  const ids = [await turn(), await turn(), await turn(), await turn(), await turn()]
  const routine = await turn({ trigger: 'routine' })
  await q.enqueue(ids[0]!)
  for (const id of [...ids.slice(1), routine]) await q.enqueue(id)
  release()
  await q.idle()
  expect(ran).toEqual([ids[0], ids[2], ids[3], ids[4]])
  expect(logs).toEqual([`bỏ lượt chờ ${ids[1]} của bot b1: hàng đợi quá 3`])
})

test('close: bỏ lượt chờ, chờ lượt đang rà xong, không nhận lượt mới', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const ran: string[] = []
  const q = new MemoryReview(deps(), { review: async (id): Promise<ReviewOutcome> => { ran.push(id); if (ran.length === 1) await gate; return { status: 'none', dropped: [] } }, log: () => {} })
  const [a, b, c] = [await turn(), await turn(), await turn()]
  await q.enqueue(a); await q.enqueue(b)
  let closed = false
  const closing = q.close().then(() => { closed = true })
  await new Promise((r) => setTimeout(r, 50))
  expect(closed).toBe(false)
  release()
  await closing
  await q.enqueue(c)
  await q.idle()
  expect(ran).toEqual([a])
})

test('attach: chỉ lượt completed vào hàng; lỗi lượt rà chỉ ghi log', async () => {
  const listeners: Array<(runId: string, status: 'completed' | 'failed' | 'cancelled') => Promise<void>> = []
  const seen: string[] = [], logs: string[] = []
  const q = new MemoryReview(deps(), { review: async (id) => { seen.push(id); return { status: 'failed', why: 'chưa có model' } }, log: (l) => logs.push(l) })
  q.attach({ onFinish: (fn) => { listeners.push(fn) } })
  const a = await turn(), b = await turn()
  await listeners[0]!(a, 'completed')
  await listeners[0]!(b, 'failed')
  await q.idle()
  expect(seen).toEqual([a])
  expect(logs).toEqual([`${a}: chưa có model`])
})

/** NC15b: công ty có trần 1 USD và đã chi 2 USD trong tháng này. */
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)
async function hitCap() {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'lan' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
}
async function liftCap() {
  await db.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, 'o1'))
  await db.delete(schema.budget).where(eq(schema.budget.orgId, 'o1'))
}

test('NC15b: chạm trần chi tiêu thì không gọi model rà, bỏ lượt rà', async () => {
  const runId = await turn({ texts: ['Em nhớ giúp anh: gửi báo cáo trước 9 giờ sáng'] })
  replies = [{ content: '{"ops":[{"op":"add","text":"Gửi báo cáo trước 9 giờ"}]}' }]
  await hitCap()
  try {
    const out = await reviewRun(deps(), runId)
    expect(out.status).not.toBe('written')
    expect(sent).toHaveLength(0)
  } finally { await liftCap() }
})

test('NC15b: có trần, model phụ chưa có giá vẫn được gọi, không bỏ lượt rà (đổi theo anh 25/11/2026)', async () => {
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr2/o-mini' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr2/o-mini' } })
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'lan' })
  sent.length = 0
  replies = [{ content: '{"ops":[]}' }]
  try {
    const out = await reviewRun(deps(), await turn())
    expect(out.status).not.toBe('failed')
    expect(sent.map((s) => s.body.model)).toEqual(['o-mini'])
  } finally {
    await liftCap()
    await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  }
})

test('chủ bot chat mật với bot của mình: không soát trí nhớ', async () => {
  await db.insert(schema.thread).values({ id: 'th-mat', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan', kind: 'sealed' })
  const runId = await turn({ thread: 'th-mat' })
  expect(await eligible(db, runId)).toEqual({ ok: false, why: 'trò chuyện mật' })
  const before = sent.length
  expect(await reviewRun(deps(), runId)).toEqual({ status: 'skipped', why: 'trò chuyện mật' })
  expect(sent.length).toBe(before)
})
