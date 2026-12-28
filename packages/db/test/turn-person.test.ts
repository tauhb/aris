import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, personOfTurn, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values(['minh', 'lan', 'quan'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'B1' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'quan', name: 'B2' },
  ])
  await sys.insert(schema.thread).values([
    { id: 'th-b1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'minh' },
    { id: 'th-b1-lan', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'lan' },
    { id: 'th-g', orgId: 'o1', spaceId: 's1', botId: null, kind: 'group' },
    { id: 'th-b2', orgId: 'o1', spaceId: 's1', botId: 'b2', userId: 'quan' },
  ])
  await sys.insert(schema.run).values([
    { id: 'r-g', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'lan' },
    { id: 'r-g0', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1' },
    { id: 'r-giao', orgId: 'o1', spaceId: 's1', threadId: 'th-b2', botId: 'b2' },
  ])
  await sys.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c1', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', toRunId: 'r-giao', text: 'x', originUserId: 'lan' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('personOfTurn: phiên riêng, phiên nhóm theo started_by, lượt được giao theo origin_user_id', async () => {
  expect(await personOfTurn(sys, { session: 'b1' })).toBe('minh')
  expect(await personOfTurn(sys, { session: 'b1+th-b1-lan' })).toBe('lan')
  expect(await personOfTurn(sys, { session: 'b1~th-g', runId: 'r-g' })).toBe('lan')
  expect(await personOfTurn(sys, { session: 'b2', runId: 'r-giao' })).toBe('lan')
})

test('personOfTurn: không ra người thì null', async () => {
  expect(await personOfTurn(sys, { session: 'b1~th-g', runId: 'r-g0' })).toBeNull()
  expect(await personOfTurn(sys, { session: 'b1~th-g' })).toBeNull()
  expect(await personOfTurn(sys, { session: 'khong-co' })).toBeNull()
})

test('personOfTurn: lượt nhóm đã có lời người khác (others_joined) thì null', async () => {
  await sys.insert(schema.run).values({ id: 'r-g-chung', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b1', startedBy: 'lan', othersJoined: true })
  expect(await personOfTurn(sys, { session: 'b1~th-g', runId: 'r-g-chung' })).toBeNull()
})

test('personOfTurn: lượt của lịch theo người đặt lịch; lịch bot tự đặt không có người thì theo phiên', async () => {
  await sys.insert(schema.run).values([
    { id: 'r-lich-ho', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', trigger: 'routine' },
    { id: 'r-lich-nguoi', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', trigger: 'routine' },
    { id: 'r-lich-bot', orgId: 'o1', spaceId: 's1', threadId: 'th-b1', botId: 'b1', trigger: 'routine' },
  ])
  const base = { orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'L', instruction: 'x', trigger: { kind: 'schedule', every: 'day', at: '07:00' }, timezone: 'Asia/Ho_Chi_Minh' }
  await sys.insert(schema.routine).values([
    { ...base, id: 'l-ho', createdBy: 'bot:b1', userId: 'lan' },
    { ...base, id: 'l-nguoi', createdBy: 'user:quan' },
    { ...base, id: 'l-bot', createdBy: 'bot:b1' },
  ])
  const at = new Date()
  await sys.insert(schema.routineRun).values([
    { orgId: 'o1', spaceId: 's1', routineId: 'l-ho', runId: 'r-lich-ho', scheduledFor: at, trigger: 'schedule' },
    { orgId: 'o1', spaceId: 's1', routineId: 'l-nguoi', runId: 'r-lich-nguoi', scheduledFor: at, trigger: 'schedule' },
    { orgId: 'o1', spaceId: 's1', routineId: 'l-bot', runId: 'r-lich-bot', scheduledFor: at, trigger: 'schedule' },
  ])
  expect(await personOfTurn(sys, { session: 'b1', runId: 'r-lich-ho' })).toBe('lan')
  expect(await personOfTurn(sys, { session: 'b1', runId: 'r-lich-nguoi' })).toBe('quan')
  expect(await personOfTurn(sys, { session: 'b1', runId: 'r-lich-bot' })).toBe('minh')
})

test('personOfTurn: cờ others_joined thắng cả origin_user_id của tin giao việc', async () => {
  await sys.insert(schema.run).values({ id: 'r-giao-chung', orgId: 'o1', spaceId: 's1', threadId: 'th-g', botId: 'b2', startedBy: 'lan', trigger: 'bot_message', othersJoined: true })
  await sys.insert(schema.botMessage).values({ orgId: 'o1', spaceId: 's1', chainId: 'c2', hop: 1, kind: 'ask', fromBotId: 'b1', toBotId: 'b2', toRunId: 'r-giao-chung', text: 'x', originUserId: 'lan' })
  expect(await personOfTurn(sys, { session: 'b2~th-g', runId: 'r-giao-chung' })).toBeNull()
})
