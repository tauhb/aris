import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, setBudget, type Db } from '@aris/db'
import { describeImage } from '../src/computers/vision.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://model.test', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['mat'], visionModels: ['mat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { await end(); await t?.drop() })

test('đọc ảnh hộ vào sổ với loại vision và đúng model đã xem', async () => {
  const fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Một trang web' } }], usage: { prompt_tokens: 500, completion_tokens: 20 } }), { status: 200 })) as unknown as typeof globalThis.fetch
  expect(await describeImage({ db, master, fetch }, 'b1', 'AAAA')).toContain('Một trang web')
  const [u] = await db.select().from(schema.usageRecord)
  expect(u).toMatchObject({ kind: 'vision', model: 'cr1/mat', botId: 'b1', runId: null, inputTokens: 500, outputTokens: 20 })
})

test('đọc ảnh hộ: phản hồi quá lớn thì không đọc hết, báo không xem được', async () => {
  const fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Một trang web' } }], pad: 'x'.repeat(5 * 1024 * 1024) }), { status: 200 })) as unknown as typeof globalThis.fetch
  expect(await describeImage({ db, master, fetch }, 'b1', 'AAAA')).toContain('Không xem được ảnh')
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

test('NC15b: chạm trần chi tiêu thì không gọi model nhận ảnh, báo không xem được', async () => {
  await hitCap()
  try {
    let calls = 0
    const fetch = (async () => { calls++; return new Response('{}', { status: 200 }) }) as unknown as typeof globalThis.fetch
    expect(await describeImage({ db, master, fetch }, 'b1', 'AAAA')).toBe('Không xem được ảnh: đã chạm trần chi tiêu.')
    expect(calls).toBe(0)
  } finally { await liftCap() }
})
