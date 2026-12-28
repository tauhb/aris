import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { botThreadOf, createDb, ensureBotThread, newWrappedSpaceKey, openSealedThread, ownerThreadOf, privateSessionKey, sealedThreadOf, runMigrations, schema, threadForPerson, threadPeople, threadPerson, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'minh', name: 'Minh Anh', email: 'm@x.vn' }, { id: 'lan', name: 'Lan', email: 'l@x.vn' }, { id: 'ngoai', name: 'Ngoài', email: 'n@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([
    { id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Kho nhập' },
    { id: 'cli', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'May', engine: 'agent' },
  ])
  await sys.insert(schema.thread).values([
    { id: 'th-kho', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' },
    { id: 'th-cli', orgId: 'o1', spaceId: 's1', botId: 'cli', userId: 'minh' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('tra và tạo lười thread theo (bot, người); hai lần tạo cùng lúc chỉ một dòng', async () => {
  expect(await sys.transaction((tx) => botThreadOf(tx, { botId: 'kho', userId: 'lan' }))).toBeNull()
  const [a, b] = await Promise.all([
    sys.transaction((tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' })),
    sys.transaction((tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' })),
  ])
  expect(a.id).toBe(b.id)
  expect(a).toMatchObject({ botId: 'kho', userId: 'lan', kind: 'bot', spaceId: 's1', orgId: 'o1' })
  expect((await sys.transaction((tx) => ownerThreadOf(tx, 'kho'))).id).toBe('th-kho')
  expect((await sys.transaction((tx) => threadPeople(tx, 'kho'))).map((x) => x.userId).sort()).toEqual(['lan', 'minh'])
})

test('thread cho việc của một người: thành viên thì của họ; null, người ngoài space, bot CLI thì của chủ bot', async () => {
  const pick = (botId: string, userId: string | null) => sys.transaction((tx) => threadForPerson(tx, { botId, userId }))
  expect((await pick('kho', 'lan')).userId).toBe('lan')
  expect((await pick('kho', null)).id).toBe('th-kho')
  expect((await pick('kho', 'ngoai')).id).toBe('th-kho')
  expect((await pick('cli', 'lan')).id).toBe('th-cli')
})

test('thread cũ chưa gắn người coi là của chủ bot', async () => {
  await sys.insert(schema.bot).values({ id: 'cu', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Cũ' })
  await sys.insert(schema.thread).values({ id: 'th-cu', orgId: 'o1', spaceId: 's1', botId: 'cu' })
  expect((await sys.transaction((tx) => botThreadOf(tx, { botId: 'cu', userId: 'minh' })))?.id).toBe('th-cu')
  expect(await sys.transaction((tx) => botThreadOf(tx, { botId: 'cu', userId: 'lan' }))).toBeNull()
  expect(threadPerson({ userId: null }, 'minh')).toBe('minh')
})

test('khoá phiên: chủ bot giữ khoá cũ, người khác <bot>+<thread>', () => {
  const bot = { id: 'kho', ownerId: 'minh' }
  expect(privateSessionKey({ id: 'th-kho', userId: 'minh' }, bot)).toBe('kho')
  expect(privateSessionKey({ id: 'th-cu', userId: null }, bot)).toBe('kho')
  expect(privateSessionKey({ id: 'th9', userId: 'lan' }, bot)).toBe('kho+th9')
  // Thread việc nền luôn có phiên riêng, kể cả của chủ bot.
  expect(privateSessionKey({ id: 'th-w', userId: 'minh', kind: 'work' }, bot)).toBe('kho+th-w')
})

test('GĐ 3 đợt 4: khoá phiên thread mật và loại lạ luôn <bot>+<thread>, kể cả của chủ bot', () => {
  const bot = { id: 'kho', ownerId: 'minh' }
  expect(privateSessionKey({ id: 'th-mat', userId: 'minh', kind: 'sealed' }, bot)).toBe('kho+th-mat')
  expect(privateSessionKey({ id: 'th-la', userId: 'minh', kind: 'later-kind' }, bot)).toBe('kho+th-la')
  expect(privateSessionKey({ id: 'th-kho', userId: 'minh', kind: 'bot' }, bot)).toBe('kho')
})

test('openSealedThread: chưa có thì tạo, có rồi thì trả lại, hai lời gọi cùng lúc ra một dòng', async () => {
  const of = () => sys.transaction((tx) => sealedThreadOf(tx, { botId: 'kho', userId: 'lan' }))
  const open = () => sys.transaction((tx) => openSealedThread(tx, { botId: 'kho', userId: 'lan' }))
  expect(await of()).toBeNull()
  const [a, b] = await Promise.all([open(), open()])
  expect(a.id).toBe(b.id)
  expect(a).toMatchObject({ kind: 'sealed', botId: 'kho', userId: 'lan', spaceId: 's1', orgId: 'o1' })
  expect((await open()).id).toBe(a.id)
  expect((await of())!.id).toBe(a.id)
  // Thread riêng thường không bị lẫn.
  expect((await sys.transaction((tx) => ensureBotThread(tx, { botId: 'kho', userId: 'lan' }))).id).not.toBe(a.id)
})
