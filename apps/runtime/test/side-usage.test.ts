// NC23b: dòng usage của hỏi ngang không thuộc run nào và tính cho người hỏi (userId do bridge mang theo), không theo usagePerson(run).
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector
const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
const rows = () => db.select().from(schema.usageRecord)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })

test('usage side có userId: ghi cho người đó, không gắn run', async () => {
  await p.handle({ type: 'usage', botId: privateSession('b1'), kind: 'side', model: 'c1/mock-a', userId: 'u2', usage })
  const r = (await rows()).find((x) => x.kind === 'side')!
  expect(r).toMatchObject({ userId: 'u2', runId: null, botId: 'b1', orgId: 'o1', inputTokens: 10 })
})

test('usage không có userId: vẫn lần người theo usagePerson như cũ (chủ bot khi không có run)', async () => {
  await p.handle({ type: 'usage', botId: privateSession('b1'), kind: 'proactive', model: 'c1/mock-a', usage })
  const r = (await rows()).find((x) => x.kind === 'proactive')!
  expect(r.userId).not.toBe('u2')
})
