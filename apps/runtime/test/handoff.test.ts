import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, type Db } from '@aris/db'
import { handoffMessages, parseHandoff, writeHandoff } from '../src/handoff.ts'
import { CLAUDE_CASES, CLAUDE_URL, claudeFetch, type Sent } from './claude-fake.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'lan', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k-ds', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' }, { id: 'th-trong', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'thao' }])
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'email/mat-khau', value: 'mat-khau-123', createdBy: 'lan' }))
  await db.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Gửi báo giá cho anh Tùng nhé' }], authorId: 'lan' })
    await appendMessage(tx, master, { threadId: 'th1', role: 'bot', blocks: [{ type: 'text', text: 'Dạ, em đã gửi báo giá.' }] })
  })
})
afterAll(async () => { await end(); await t?.drop() })

const fetchReturning = (line: string): typeof fetch => (async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ lines: [line] }) } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } })) as never
const base = { botId: 'b1', threadId: 'th1', since: new Date(0), runId: null }

describe('parseHandoff', () => {
  it('đọc dòng, bỏ gạch đầu, cắt 8 dòng', () => {
    expect(parseHandoff(JSON.stringify({ lines: ['- Đã gửi báo giá', '', 'Chờ anh Tùng', ...Array(10).fill('x')] }))).toEqual(['Đã gửi báo giá', 'Chờ anh Tùng', 'x', 'x', 'x', 'x', 'x', 'x'])
  })
  it('hỏng thì null', () => { expect(parseHandoff('không phải json')).toBeNull(); expect(parseHandoff('{"lines":[]}')).toBeNull() })
  it('lời dặn có rào dữ liệu', () => expect(JSON.stringify(handoffMessages('Người dùng: chào'))).toContain('<doan_tro_chuyen>'))
})

describe('writeHandoff', () => {
  it('model trả JSON: ra dòng, ghi usage handoff', async () => {
    const lines = await writeHandoff({ db, master, fetch: fetchReturning('Đã gửi báo giá cho anh Tùng'), deepseekHosts: ['ds.test'] }, base)
    expect(lines).toEqual(['Đã gửi báo giá cho anh Tùng'])
    const u = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'handoff'))
    expect(u.length).toBe(1)
  })
  it('không có chữ: null, không gọi model', async () => {
    let called = 0
    const r = await writeHandoff({ db, master, fetch: (async () => { called++; throw new Error('x') }) as never }, { ...base, threadId: 'th-trong', since: new Date() })
    expect(r).toBeNull(); expect(called).toBe(0)
  })
  it('quá giờ: null', async () => {
    const slow = ((_u: unknown, init?: RequestInit) => new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('abort'))))) as never
    expect(await writeHandoff({ db, master, fetch: slow, timeoutMs: 50 }, base)).toBeNull()
  })
  it('chứa giá trị bí mật: null', async () => {
    expect(await writeHandoff({ db, master, fetch: fetchReturning('Mật khẩu là mat-khau-123') }, base)).toBeNull()
  })
})

describe('writeHandoff theo nhà cung cấp', () => {
  it.each([
    ['DeepSeek', 'cr1', 'http://ds.test/v1', 'ds-chat', 'k-ds', { thinking: { type: 'disabled' } }],
    ['OpenAI thường', 'cr-oa', 'https://api.khac.vn/v1', 'gpt-x', 'k-oa', {}],
  ] as const)('%s: yêu cầu giữ nguyên từng byte', async (_n, id, baseUrl, model, key, extra) => {
    if (id !== 'cr1') {
      await db.insert(schema.modelCredential).values({ id, orgId: 'o1', ownerId: 'lan', label: id, baseUrl, apiKey: seal(master, key, `model_credential:${id}`), models: [model] })
      const helperModel = `${id}/${model}`
      await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel } })
    }
    const got: Sent[] = []
    await writeHandoff({ db, master, fetch: claudeFetch('{}', got), deepseekHosts: ['ds.test'] }, base)
    expect(got[0]!.url).toBe(`${baseUrl}/chat/completions`)
    expect(got[0]!.headers).toEqual({ 'content-type': 'application/json', authorization: `Bearer ${key}` })
    const messages = handoffMessages('Người dùng: Gửi báo giá cho anh Tùng nhé\nBot: Dạ, em đã gửi báo giá.')
    expect(got[0]!.raw).toBe(JSON.stringify({ model, max_tokens: 600, messages, ...extra, response_format: { type: 'json_object' } }))
  })
  it.each(CLAUDE_CASES)('Model phụ %s: ghi chú đi Messages API gốc', async (model, extra, fields) => {
    await db.insert(schema.modelCredential).values({ id: `cr-${model}`, orgId: 'o1', ownerId: 'lan', label: model, baseUrl: CLAUDE_URL, apiKey: seal(master, 'k-claude', `model_credential:cr-${model}`), models: [model] })
    const helperModel = `cr-${model}/${model}`
    await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel } })
    const got: Sent[] = []
    const lines = await writeHandoff({ db, master, fetch: claudeFetch('{"lines":["Đã gửi báo giá"]}', got) }, base)
    expect(got.map((x) => x.url)).toEqual([`${CLAUDE_URL}/messages`])
    expect(got[0]!.body).toMatchObject({ model, max_tokens: 600 + extra, ...fields })
    expect(lines).toEqual(['Đã gửi báo giá'])
  })
})
