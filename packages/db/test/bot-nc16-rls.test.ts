// NC16: RLS của sáu bảng còn lại (bot_version đã có test riêng): người trong space thấy; space khác, tổ chức khác (kể cả khai orgId lạ) không thấy.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const in1 = { userId: 'u1', orgId: 'o1' }
const otherSpace = { userId: 'u3', orgId: 'o1' } // cùng org, space khác
const otherOrg = { userId: 'u4', orgId: 'o2' }
const wrongOrg = { userId: 'u1', orgId: 'o2' } // người của o1 khai org khác

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u3', 'u4'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'B', ownerId: 'u3' }, { id: 's4', orgId: 'o2', name: 'C', ownerId: 'u4' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o1', role: 'owner' }, { spaceId: 's4', userId: 'u4', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values(['s1', 's3'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'test' })
  await sys.insert(schema.botVersionSkill).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', skillId: 'k1', contentHash: 'h', body: 'x' })
  await sys.insert(schema.botDraft).values({ botId: 'b1', orgId: 'o1', spaceId: 's1', spec: 'x', skillOverrides: 'x', baseVersion: 1, createdBy: 'user:u1' })
  await sys.insert(schema.botTestThread).values({ threadId: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', purpose: 'draft', spec: 'x', skillOverrides: 'x' })
  await sys.insert(schema.botTestCase).values({ id: 'c1', orgId: 'o1', spaceId: 's1', botId: 'b1', position: 1, message: 'x', rubric: 'x', createdBy: 'user:u1' })
  await sys.insert(schema.botTestRun).values({ id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', candidateKind: 'draft', baselineVersion: 1, candidateSpec: 'x', candidateSkills: 'x', by: 'user:u1' })
  await sys.insert(schema.botTestResult).values({ runId: 'r1', caseId: 'c1', orgId: 'o1', spaceId: 's1', side: 'candidate', reply: 'x', reasons: 'x' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const tables = {
  bot_version_skill: schema.botVersionSkill, bot_draft: schema.botDraft, bot_test_thread: schema.botTestThread,
  bot_test_case: schema.botTestCase, bot_test_run: schema.botTestRun, bot_test_result: schema.botTestResult,
} as const

for (const [name, table] of Object.entries(tables)) {
  test(`RLS ${name}: người trong space thấy; space khác, org khác, khai org lạ không thấy`, async () => {
    expect(await withTenant(app, in1, (tx) => tx.select().from(table))).toHaveLength(1)
    expect(await withTenant(app, otherSpace, (tx) => tx.select().from(table))).toEqual([])
    expect(await withTenant(app, otherOrg, (tx) => tx.select().from(table))).toEqual([])
    expect(await withTenant(app, wrongOrg, (tx) => tx.select().from(table))).toEqual([])
  })
}
