import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, monthOf, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { askModel, candidates } from '../src/memory-review/review.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Chủ', email: 'u1@x.vn' }, { id: 'u2', name: 'Người nhận', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' })
  await db.insert(schema.modelPrice).values({ orgId: 'o1', model: 'ds-chat', input: '1', output: '2' })
})
afterAll(async () => { await end(); await t?.drop() })

let calls = 0
const fakeFetch = (async () => {
  calls++
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"a":1}' } }], usage: { prompt_tokens: 3000, completion_tokens: 200 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const parse = (x: string) => JSON.parse(x) as { a: number }

test('userId được truyền: sổ usage ghi người nhận, kind proactive; chạm trần của người đó thì dừng, không gọi model', async () => {
  const bot = (await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!
  const cands = await candidates(db, bot)
  const deps = { db, master, fetch: fakeFetch }
  const msgs = [{ role: 'user', content: 'x' }]

  const ok = await askModel(deps, bot, null, cands, msgs, { kind: 'proactive', parse, userId: 'u2' })
  expect(ok).toEqual({ value: { a: 1 } })
  expect(calls).toBe(1)
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.orgId, 'o1'))
  expect(rows.map((r) => [r.kind, r.userId, r.priced])).toEqual([['proactive', 'u2', true]])

  // Trần của u2 nhỏ xíu, tháng này đã vượt: chặn theo u2 (chủ bot u1 không có trần).
  await db.insert(schema.budget).values({ orgId: 'o1', scope: 'user', scopeId: 'u2', monthlyUsd: '0.000001' })
  const { timezone } = (await db.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, 'o1')))[0]! as { timezone?: string }
  const month = monthOf(new Date(), timezone ?? 'Asia/Ho_Chi_Minh')
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month, scope: 'user', scopeId: 'u2', usd: '0.01' }).onConflictDoUpdate({ target: [schema.spendMonth.orgId, schema.spendMonth.month, schema.spendMonth.scope, schema.spendMonth.scopeId], set: { usd: '0.01' } })
  const blocked = await askModel(deps, bot, null, cands, msgs, { kind: 'proactive', parse, userId: 'u2' })
  expect(blocked).toEqual({ why: 'đã chạm trần chi tiêu' })
  expect(calls).toBe(1)

  // Không truyền userId: giữ hành vi cũ (người theo usagePerson = chủ bot u1, không có trần) nên vẫn gọi được và ghi u1.
  const old = await askModel(deps, bot, null, cands, msgs, { kind: 'memory_review', parse })
  expect(old).toEqual({ value: { a: 1 } })
  const last = (await db.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.orgId, 'o1'), eq(schema.usageRecord.kind, 'memory_review'))))[0]!
  expect(last.userId).toBe('u1')
})
