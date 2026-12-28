import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addGroupRoute, appendMessage, cancelGroupRoutes, createDb, createGroup, groupMembers, newWrappedSpaceKey, pruneGroupRoutes, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
let threadId = '', msg = ''
const ends: Array<() => Promise<void>> = []
const master = randomBytes(32)
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })
const deny = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['u1', 'u2', 'u3', 'u9'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.member).values([
    { id: 'm1', organizationId: 'o1', userId: 'u1', role: 'admin' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' },
    { id: 'm3', organizationId: 'o1', userId: 'u3', role: 'member' }, { id: 'm9', organizationId: 'o2', userId: 'u9', role: 'member' },
  ])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values(['u1', 'u2'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'u1' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Minh' }])
  const g = await sys.transaction((tx) => createGroup(tx, { orgId: 'o1', spaceId: 's1', name: 'Đội', createdBy: 'u1', botIds: ['b1', 'b2'] }))
  threadId = g.threadId
  msg = (await appendMessage(sys as never, master, { threadId, role: 'user', authorId: 'u2', blocks: [{ type: 'text', text: 'chào' }] })).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const row = { status: 'pending' as const, stage: null, reason: 'needs_model' as const, errorCode: null, candidateBotIds: ['b1', 'b2'], selectedBotIds: [], runIds: [] }
const readAs = (userId: string, orgId = 'o1') => withTenant(app, as(userId, orgId), (tx) => tx.select().from(schema.groupRoute))

it('người gửi ghi được dòng cho tin của mình, đúng một lần', async () => {
  await withTenant(app, as('u2'), (tx) => addGroupRoute(tx, { messageId: msg, ...row }))
  await withTenant(app, as('u2'), (tx) => addGroupRoute(tx, { messageId: msg, ...row, reason: 'ack' }))
  expect(await sys.select().from(schema.groupRoute)).toMatchObject([{ messageId: msg, orgId: 'o1', spaceId: 's1', threadId, reason: 'needs_model', candidateBotIds: ['b1', 'b2'] }])
})
it('không ghi được dòng cho tin của người khác', async () => {
  const other = (await appendMessage(sys as never, master, { threadId, role: 'user', authorId: 'u1', blocks: [{ type: 'text', text: 'x' }] })).id
  await withTenant(app, as('u2'), (tx) => addGroupRoute(tx, { messageId: other, ...row }))
  expect(await sys.select().from(schema.groupRoute).where(eq(schema.groupRoute.messageId, other))).toEqual([])
})
it('người trong space đọc được, ngoài space và org khác thì không', async () => {
  expect(await readAs('u1')).toHaveLength(1)
  expect(await readAs('u3')).toEqual([])
  expect(await readAs('u9', 'o2')).toEqual([])
})
it('aris_app không ghi thẳng được', async () => {
  const upd = await withTenant(app, as('u2'), (tx) => tx.update(schema.groupRoute).set({ status: 'decided' })).then(() => 'ok', deny)
  const del = await withTenant(app, as('u2'), (tx) => tx.delete(schema.groupRoute)).then(() => 'ok', deny)
  for (const r of [upd, del]) expect(r).toMatch(/permission denied/)
})
it('cancelGroupRoutes chỉ đóng dòng pending của thread người đó thấy', async () => {
  expect(await withTenant(app, as('u3'), (tx) => cancelGroupRoutes(tx, threadId))).toEqual([])
  expect((await readAs('u1'))[0]!.status).toBe('pending')
  expect(await withTenant(app, as('u9', 'o2'), (tx) => cancelGroupRoutes(tx, threadId))).toEqual([])
  expect((await readAs('u1'))[0]!.status).toBe('pending')
  expect(await withTenant(app, as('u1'), (tx) => cancelGroupRoutes(tx, threadId))).toMatchObject([{ messageId: msg, status: 'cancelled', reason: 'needs_model' }])
  // Đã đóng rồi thì không trả lại lần nữa.
  expect(await withTenant(app, as('u1'), (tx) => cancelGroupRoutes(tx, threadId))).toEqual([])
  expect((await readAs('u1'))[0]!.status).toBe('cancelled')
})
it('pruneGroupRoutes xoá dòng cũ', async () => {
  await sys.update(schema.groupRoute).set({ createdAt: new Date('2026-01-01') })
  await pruneGroupRoutes(sys, new Date('2026-02-01'))
  expect(await sys.select().from(schema.groupRoute)).toEqual([])
})
it('aris_app không INSERT thẳng được', async () => {
  const ins = await withTenant(app, as('u2'), (tx) => tx.insert(schema.groupRoute).values({ messageId: msg, orgId: 'o1', spaceId: 's1', threadId, status: 'decided', reason: 'ack' })).then(() => 'ok', deny)
  expect(ins).toMatch(/permission denied/)
})
it('aris_app đọc, ghi được auto_reply và may_pass', async () => {
  await withTenant(app, as('u1'), (tx) => tx.update(schema.groupMember).set({ autoReply: false }).where(and(eq(schema.groupMember.botId, 'b2'), eq(schema.groupMember.orgId, 'o1'))))
  const [g] = await sys.select().from(schema.botGroup)
  expect((await withTenant(app, as('u1'), (tx) => groupMembers(tx, g!.id))).map((m) => m.autoReply)).toEqual([true, false])
  const priv = await app.execute(sql`select has_column_privilege('run', 'may_pass', 'SELECT') as r, has_column_privilege('run', 'may_pass', 'INSERT') as i, has_column_privilege('run', 'may_pass', 'UPDATE') as u`)
  expect(priv.rows).toEqual([{ r: true, i: true, u: true }])
})
