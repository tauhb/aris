import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { canDecide, canDecideAsPerson, canDecideOwned } from '../src/approvals/who.ts'
import { groupSession, guestSession, personSession, privateSession } from '../src/session-key.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values(['minh', 'lan', 'hoa', 'qt', 'cu'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await db.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' },
    { spaceId: 's1', userId: 'hoa', orgId: 'o1', role: 'member' }, { spaceId: 's1', userId: 'qt', orgId: 'o1', role: 'admin' },
  ])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(randomBytes(32), 's1') })
  await db.insert(schema.bot).values({ id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Kho' })
  await db.insert(schema.thread).values([
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' },
    { id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'lan' },
    { id: 'th-cu', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'cu' },
    { id: 'th-nhom', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' },
  ])
})
afterAll(async () => { await end(); await t.drop() })

test('thẻ ở thread Lan: Lan là người của thread, chủ bot và quản trị là control, người khác không', async () => {
  const s = personSession('kho', 'th-lan')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'minh' })).toBe('control')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'qt' })).toBe('control')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'hoa' })).toBeNull()
})

test('thread chủ bot và nhóm: chỉ control', async () => {
  expect(await canDecide(db, { botId: 'kho', session: privateSession('kho'), userId: 'lan' })).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: groupSession('kho', 'th-nhom'), userId: 'lan' })).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: groupSession('kho', 'th-nhom'), userId: 'minh' })).toBe('control')
})

test('người của thread đã rời space (thread còn giữ): không được bấm', async () => {
  expect(await canDecide(db, { botId: 'kho', session: personSession('kho', 'th-cu'), userId: 'cu' })).toBeNull()
})

test('thẻ use_tool trên kết nối riêng (R14): chỉ người sở hữu kết nối, chủ bot và quản trị không duyệt thay; rời space thì không', async () => {
  expect(await canDecideOwned(db, { botId: 'kho', owner: 'lan', userId: 'lan' })).toBe('person')
  expect(await canDecideOwned(db, { botId: 'kho', owner: 'lan', userId: 'minh' })).toBeNull()
  expect(await canDecideOwned(db, { botId: 'kho', owner: 'lan', userId: 'qt' })).toBeNull()
  expect(await canDecideOwned(db, { botId: 'kho', owner: 'minh', userId: 'minh' })).toBe('control')
  expect(await canDecideOwned(db, { botId: 'kho', owner: 'cu', userId: 'cu' })).toBeNull()
})

test('trả lời qua kênh Slack/Lark (chỉ người của thread): chủ bot, quản trị không duyệt thay thread của Lan; chủ bot duyệt thread của chính mình', async () => {
  const s = personSession('kho', 'th-lan')
  expect(await canDecideAsPerson(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  expect(await canDecideAsPerson(db, { botId: 'kho', session: s, userId: 'minh' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: s, userId: 'qt' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: privateSession('kho'), userId: 'minh' })).toBe('control')
  expect(await canDecideAsPerson(db, { botId: 'kho', session: privateSession('kho'), userId: 'lan' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: groupSession('kho', 'th-nhom'), userId: 'minh' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: guestSession('kho', 'th-lan'), userId: 'lan' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: personSession('kho', 'th-cu'), userId: 'cu' })).toBeNull()
})

test('thread api (NC11): người của thread là user_id, bấm được thẻ như thread riêng; người khác và người đã rời không', async () => {
  await db.insert(schema.thread).values({ id: 'th-api-lan', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'lan', kind: 'api' })
  const s = personSession('kho', 'th-api-lan')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'hoa' })).toBeNull()
  expect(await canDecideAsPerson(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  // Chủ bot dùng khoá của mình: thread api vẫn là phiên `<bot>+<thread>`, người của thread là chủ bot, control.
  await db.insert(schema.thread).values({ id: 'th-api-minh', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh', kind: 'api' })
  expect(await canDecide(db, { botId: 'kho', session: personSession('kho', 'th-api-minh'), userId: 'minh' })).toBe('control')
})

test('thread API (NC11): chỉ người của thread duyệt; chủ bot và quản trị không duyệt thay', async () => {
  const s = personSession('kho', 'th-api-lan')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'minh' })).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'qt' })).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'hoa' })).toBeNull()
})

test('chat mật của Lan (GĐ 3 đợt 4): chỉ Lan bấm được; chủ bot, quản trị không; thread đã xoá hay đã rời space thì không ai', async () => {
  await db.insert(schema.thread).values([
    { id: 'tm-lan', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'lan', kind: 'sealed' },
    { id: 'tm-cu', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'cu', kind: 'sealed' },
  ])
  const s = personSession('kho', 'tm-lan')
  expect(await canDecide(db, { botId: 'kho', session: s, userId: 'lan' })).toBe('person')
  for (const userId of ['minh', 'qt', 'hoa']) expect(await canDecide(db, { botId: 'kho', session: s, userId }), userId).toBeNull()
  expect(await canDecide(db, { botId: 'kho', session: personSession('kho', 'tm-cu'), userId: 'cu' })).toBeNull()
  for (const userId of ['minh', 'qt', 'lan']) expect(await canDecide(db, { botId: 'kho', session: personSession('kho', 'da-xoa'), userId }), userId).toBeNull()
})
