import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, createGroup, groupLines, newWrappedSpaceKey, runMigrations, schema, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>, threadId: string

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); sys = c.db; end = () => c.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'u1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'o', slug: 'o' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'b1' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'b2' }])
  ;({ threadId } = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'N', createdBy: 'u1', botIds: ['b1', 'b2'] })))
  const runOf = async (botId: string) => (await sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId, botId, status: 'completed' }).returning())[0]!.id
  const add = (role: 'user' | 'bot' | 'system', blocks: Parameters<typeof appendMessage>[2]['blocks'], extra: { runId?: string; authorId?: string } = {}) =>
    sys.transaction((tx) => appendMessage(tx, master, { threadId, role, blocks, ...extra }))
  await add('user', [{ type: 'text', text: 'chào' }], { authorId: 'u1' })
  await add('bot', [{ type: 'text', text: 'một' }], { runId: await runOf('b1') })
  await add('system', [{ type: 'card', card: { kind: 'x' } }])
  await add('bot', [{ type: 'text', text: 'hai' }, { type: 'file', fileId: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 1 }], { runId: await runOf('b2') })
  await add('user', [{ type: 'text', text: 'cuối' }], { authorId: 'u1' })
})
afterAll(async () => { await end(); await t.drop() })

test('bỏ tin hệ thống, có tác giả, chữ gồm tên tệp, tổng là số tin trong khoảng', async () => {
  const r = await sys.transaction((tx) => groupLines(tx, master, { threadId, afterSeq: 0, limit: 10 }))
  expect(r.total).toBe(4)
  expect(r.lines.map((l) => [l.seq, l.role, l.author, l.text])).toEqual([
    [1, 'user', 'u1', 'chào'], [2, 'bot', 'b1', 'một'], [4, 'bot', 'b2', 'hai\n[tệp: a.pdf]'], [5, 'user', 'u1', 'cuối'],
  ])
})
test('limit lấy các tin mới nhất, vẫn theo thứ tự tăng dần', async () => {
  const r = await sys.transaction((tx) => groupLines(tx, master, { threadId, afterSeq: 0, limit: 2 }))
  expect(r.lines.map((l) => l.seq)).toEqual([4, 5])
  expect(r.total).toBe(4)
})
test('selfBotId bỏ tin của chính bot, uptoSeq chặn trên', async () => {
  const r = await sys.transaction((tx) => groupLines(tx, master, { threadId, afterSeq: 1, uptoSeq: 4, limit: 10, selfBotId: 'b1' }))
  expect(r.lines.map((l) => l.seq)).toEqual([4])
})
