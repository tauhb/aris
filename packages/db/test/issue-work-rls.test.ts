// GĐ 4 đợt 2: RLS của issue_work. aris_app không ghi được; chỉ người bấm đọc được dòng của mình.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { sql } from 'drizzle-orm'
import { createDb, createRows, createTable, getTable, newWrappedSpaceKey, runMigrations, schema, startIssueWork, withTenant, type Db } from '../src/index.ts'

const master = Buffer.alloc(32, 7)
let t: TestDatabase, sys: Db, app: Db, workId: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }, { id: 'u2', name: 'Minh', email: 'u2@x.vn' }, { id: 'u3', name: 'Ngoài', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 's1', ownerId: 'u1' })
  await sys.insert(schema.member).values(['u1', 'u2'].map((userId) => ({ id: 'm-' + userId, organizationId: 'o1', userId, role: 'member', createdAt: new Date() })))
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  const { id } = await withTenant(app, u1, (tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))
  const map = (await getTable(sys, id))!.templateMap!
  const [rowId] = await withTenant(app, u1, (tx) => createRows(tx, { tableId: id, actor: 'user:u1', rows: [{ [map.columns.title]: 'x' }] }))
  workId = (await sys.transaction((tx) => startIssueWork(tx, master, { issueId: rowId!, botId: 'b1', userId: 'u1', title: 'x' }))).id
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

const select = (who: typeof u1) => withTenant(app, who, (tx) => tx.select().from(schema.issueWork))

test('select trực tiếp chỉ ra dòng của người bấm', async () => {
  expect((await select(u1)).map((w) => w.id)).toEqual([workId])
  expect(await select(u2)).toEqual([])
  expect(await select(u3)).toEqual([])
})

test('aris_app không ghi được', async () => {
  for (const q of [sql`update issue_work set state = 'done'`, sql`delete from issue_work`,
    sql`insert into issue_work (org_id, space_id, table_id, row_id, bot_id, thread_id, run_id, requested_by, snapshot) select org_id, space_id, table_id, 'r2', bot_id, thread_id, run_id, requested_by, snapshot from issue_work`])
    await expect(withTenant(app, u1, (tx) => tx.execute(q))).rejects.toMatchObject({ cause: { code: '42501' } })
})

test('hàm dừng: người ngoài space không có tác dụng, thành viên thì đặt dấu', async () => {
  const [w] = await sys.select().from(schema.issueWork)
  const mark = async (who: typeof u1) => {
    await withTenant(app, who, (tx) => tx.execute(sql`select aris_issue_work_stop(${w!.tableId}, null, 'stopped')`))
    return (await sys.select().from(schema.issueWork))[0]!.stopReason
  }
  expect(await mark(u3)).toBeNull()
  expect(await mark(u2)).toBe('stopped')
})
