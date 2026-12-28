import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, setBudget, type Db } from '@aris/db'
import { budgetBlocks, charsOf, holdBudget, recordUsage, usagePerson, usageFromCompletion } from '../src/usage.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@x.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@x.vn' }, { id: 'tin', name: 'Tín', email: 'tin@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Mai' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tú' }])
  await db.insert(schema.thread).values([{ id: 'th-thao', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'thao' }, { id: 'th-nhom', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'group' }])
}, 120_000)
afterAll(async () => { await end?.(); await t?.drop() })

const run = (id: string, v: Partial<typeof schema.run.$inferInsert>) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th-thao', botId: 'b1', ...v })

test('người của dòng sổ: người của thread, người khởi động lượt nhóm, người đứng sau bot giao việc; lịch việc và không có lượt: chủ bot', async () => {
  await run('r-user', { userId: 'thao', trigger: 'user' })
  await run('r-group', { threadId: 'th-nhom', startedBy: 'tin', trigger: 'user' })
  await run('r-bm', { userId: null, trigger: 'bot_message' })
  await db.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c1', hop: 1, kind: 'ask', fromBotId: 'b2', toBotId: 'b1', toRunId: 'r-bm', text: 'x', originUserId: 'thao' })
  await run('r-bm-none', { userId: null, trigger: 'bot_message' })
  expect(await usagePerson(db, { botId: 'b1', runId: 'r-user' })).toBe('thao')
  expect(await usagePerson(db, { botId: 'b1', runId: 'r-group' })).toBe('tin')
  expect(await usagePerson(db, { botId: 'b1', runId: 'r-bm' })).toBe('thao')
  expect(await usagePerson(db, { botId: 'b1', runId: 'r-bm-none' })).toBe('lan')
  for (const trigger of ['routine', 'schedule', 'webhook', 'github', 'reminder', 'watch', 'manual']) {
    await run(`r-${trigger}`, { userId: 'thao', trigger })
    expect(await usagePerson(db, { botId: 'b1', runId: `r-${trigger}` })).toBe('lan')
  }
  expect(await usagePerson(db, { botId: 'b1' })).toBe('lan')
  expect(await usagePerson(db, { botId: 'b1', runId: 'khong-co' })).toBe('lan')
})

test('recordUsage tự điền user_id', async () => {
  await recordUsage(db, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r-user', kind: 'turn', model: 'm', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
  await recordUsage(db, { orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'vision', model: 'm', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
  const rows = await db.select({ runId: schema.usageRecord.runId, userId: schema.usageRecord.userId }).from(schema.usageRecord).where(eq(schema.usageRecord.botId, 'b1'))
  expect(rows).toEqual(expect.arrayContaining([{ runId: 'r-user', userId: 'thao' }, { runId: null, userId: 'lan' }]))
})

test('tách token cache khỏi đầu vào theo cả ba kiểu nhà cung cấp', () => {
  expect(usageFromCompletion({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } } }))
    .toEqual({ inputTokens: 40, outputTokens: 7, cacheReadTokens: 60, cacheWriteTokens: 0 })
  expect(usageFromCompletion({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_cache_hit_tokens: 30 } }))
    .toEqual({ inputTokens: 70, outputTokens: 7, cacheReadTokens: 30, cacheWriteTokens: 0 })
  expect(usageFromCompletion({ usage: { prompt_tokens: 100, completion_tokens: 7, cached_tokens: 10 } }))
    .toEqual({ inputTokens: 90, outputTokens: 7, cacheReadTokens: 10, cacheWriteTokens: 0 })
})

test('không có usage thì trả undefined', () => {
  expect(usageFromCompletion({})).toBeUndefined()
})

test('recordUsage nuốt lỗi insert: lời gọi đã xong không bị hỏng vì sổ', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const db = { insert: () => ({ values: () => Promise.reject(new Error('hỏng')) }) } as unknown as Db
  await expect(recordUsage(db, { orgId: 'o', spaceId: 's', botId: 'b', kind: 'turn', model: 'm', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })).resolves.toBeUndefined()
  expect(spy).toHaveBeenCalled()
  spy.mockRestore()
})

test('giữ token ghi cache thay vì bỏ đi', () => {
  expect(usageFromCompletion({ usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 25 } } }))
    .toEqual({ inputTokens: 15, outputTokens: 7, cacheReadTokens: 60, cacheWriteTokens: 25 })
})

test('NC15b: dòng sổ có tiền theo giá công ty', async () => {
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'gia-test', input: '2', output: '0' })
  await recordUsage(db, { orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'turn', model: 'c/gia-test', inputTokens: 500_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
  const [r] = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.model, 'c/gia-test'))
  expect(Number(r!.costUsd)).toBe(1)
})

test('NC15b: lượt bằng khoá gói (ChatGPT) không mang billing: tiền 0, không cộng tháng, không bị chặn dù trần rất nhỏ', async () => {
  await db.insert(schema.modelCredential).values({ id: 'goi-gpt', orgId: 'o1', ownerId: 'lan', label: 'ChatGPT', baseUrl: 'https://chatgpt.com', apiKey: 'x', models: ['gpt-5.4'], authKind: 'chatgpt' })
  await db.insert(schema.budget).values({ orgId: 'o1', scope: 'org', monthlyUsd: '0.000001' })
  try {
    const before = await db.select().from(schema.spendMonth)
    await recordUsage(db, { orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'turn', model: 'goi-gpt/gpt-5.4', inputTokens: 2_000_000, outputTokens: 500_000, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const [r] = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.model, 'goi-gpt/gpt-5.4'))
    expect(r!.billing).toBe('plan'); expect(Number(r!.costUsd)).toBe(0)
    expect(await db.select().from(schema.spendMonth)).toEqual(before)
    expect(await budgetBlocks(db, { orgId: 'o1', botId: 'b1', model: 'goi-gpt/gpt-5.4' })).toBe(false)
  } finally { await db.delete(schema.budget) }
})

test('GĐ 3 đợt 3: lời gọi phụ giữ chỗ trước khi gọi: hai lời cùng lúc đủ tiền cho một thì một đi; trả chỗ; lỗi DB là chặn', async () => {
  await db.delete(schema.budget); await db.delete(schema.spendMonth); await db.delete(schema.budgetHold)
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'phu', input: '0', output: '1000' })
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 3, by: 'lan' })
  const hold = () => holdBudget(db, { orgId: 'o1', botId: 'b1', model: 'c/phu', inputChars: 100, maxOutput: 2000 })
  const got = await Promise.all([hold(), hold()])
  expect(got.filter(Boolean)).toHaveLength(1)
  expect(await db.select().from(schema.budgetHold)).toHaveLength(1)
  await got.find(Boolean)!.release()
  expect(await db.select().from(schema.budgetHold)).toEqual([])
  expect(await holdBudget({ transaction: () => { throw new Error('mất db') } } as never, { orgId: 'o1', botId: 'b1', model: 'c/phu', inputChars: 1, maxOutput: 1 })).toBeNull()
  await db.delete(schema.budget)
})

test('chữ trong messages được đếm, ảnh thì không', () => {
  expect(charsOf([{ role: 'system', content: 'abcd' }, { role: 'user', content: [{ type: 'text', text: 'ef' }, { type: 'image_url', image_url: { url: 'x'.repeat(5000) } }] }])).toBe(6)
})
