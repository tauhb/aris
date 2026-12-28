import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, type Db } from '@aris/db'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'
import { isSealedSession, sessionOfThread } from '../src/session-thread.ts'

test('lượt ở thread nhóm thuộc phiên nhóm; thread riêng của chủ bot giữ khoá <bot>; thread riêng của người khác là <bot>+<thread>', () => {
  expect(sessionOfThread({ botId: 'b1', threadId: 't9', threadKind: 'group', threadUserId: null, ownerId: 'u1' })).toBe(groupSession('b1', 't9'))
  expect(sessionOfThread({ botId: 'b1', threadId: 'th', threadKind: 'bot', threadUserId: 'u1', ownerId: 'u1' })).toBe(privateSession('b1'))
  // Thread cũ chưa gắn người là của chủ bot.
  expect(sessionOfThread({ botId: 'b1', threadId: 'th', threadKind: 'bot', threadUserId: null, ownerId: 'u1' })).toBe(privateSession('b1'))
  expect(sessionOfThread({ botId: 'b1', threadId: 'th', threadKind: 'bot', threadUserId: 'u2', ownerId: 'u1' })).toBe(personSession('b1', 'th'))
})

test('thread kênh (GĐ 6D) là phiên khách <bot>!<thread>, kể cả khi thread không gắn người', () => {
  expect(sessionOfThread({ botId: 'b1', threadId: 'tc', threadKind: 'channel', threadUserId: null, ownerId: 'u1' })).toBe('b1!tc')
})

test('thread mật (GĐ 3 đợt 4) và loại lạ là <bot>+<thread>, kể cả khi người của thread là chủ bot', () => {
  expect(sessionOfThread({ botId: 'b1', threadId: 'tm', threadKind: 'sealed', threadUserId: 'u1', ownerId: 'u1' })).toBe(personSession('b1', 'tm'))
  expect(sessionOfThread({ botId: 'b1', threadId: 'tl', threadKind: 'later-kind', threadUserId: 'u1', ownerId: 'u1' })).toBe(personSession('b1', 'tl'))
})

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await db.insert(schema.thread).values([
    { id: 'tm', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'sealed' },
    { id: 'tb', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' },
  ])
})
afterAll(async () => { await end(); await t.drop() })

test('isSealedSession: đọc loại thread; thread không còn thì ném lỗi, không coi là chat thường', async () => {
  expect(await isSealedSession(db, personSession('b1', 'tm'))).toBe(true)
  expect(await isSealedSession(db, personSession('b1', 'tb'))).toBe(false)
  expect(await isSealedSession(db, privateSession('b1'))).toBe(false)
  expect(await isSealedSession(db, groupSession('b1', 'x'))).toBe(false)
  await expect(isSealedSession(db, personSession('b1', 'da-xoa'))).rejects.toThrow()
})
