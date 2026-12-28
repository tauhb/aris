// Ghi lượt sang "running" và bỏ lời nhắn đã lưu là một: ghi hỏng thì lời còn để gửi lại, và chưa thao tác nào được chạy.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, saveRunPrompt, schema, withTenant, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.execute(sql`CREATE FUNCTION fail_start() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'db stall'; END $$`)
})
afterAll(async () => { await end(); await t?.drop() })

test('ghi "running" hỏng: lời nhắn còn nguyên, thao tác bị giữ; ghi được rồi thì bỏ lời và cho chạy', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' })
  await withTenant(db, { userId: 'u1', orgId: 'o1' }, (tx) => saveRunPrompt(tx, master, { runId: 'r1', spaceId: 's1', prompt: { text: 'ghi tệp' } }))
  const p = new Projector(db, master)
  const status = async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!.status
  const stored = async () => (await db.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, 'r1'))).length
  const start = () => p.handle({ type: 'event.durable', botId: 'b1', runId: 'r1', eventType: 'turn/start', data: { turn: 1 } })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await stored()).toBe(1)

  await db.execute(sql`CREATE TRIGGER fail_start BEFORE UPDATE ON run FOR EACH ROW WHEN (NEW.status = 'running') EXECUTE FUNCTION fail_start()`)
  const failed = start()
  const during = p.startRecorded('r1')
  await failed
  expect([await status(), await stored()]).toEqual(['queued', 1])
  expect(await during).toBe(false)
  expect(await p.startRecorded('r1')).toBe(false)

  await db.execute(sql`DROP TRIGGER fail_start ON run`)
  const ok = start()
  const waiting = p.startRecorded('r1')
  expect(waiting).toBeDefined()
  expect(await waiting).toBe(true)
  await ok
  expect([await status(), await stored()]).toEqual(['running', 0])
  expect(p.startRecorded('r1')).toBeUndefined()
  log.mockRestore()
})
