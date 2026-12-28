import { randomBytes } from 'node:crypto'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appendMessage, createDb, newWrappedSpaceKey, openCardsOf, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db, msg = ''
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
  await sys.insert(schema.spaceMember).values(['u1', 'u2', 'u3'].map((userId) => ({ spaceId: 's1', userId, orgId: 'o1', role: userId === 'u1' ? 'admin' : 'member' })))
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.thread).values({ id: 'th-u2', orgId: 'o1', spaceId: 's1', kind: 'bot', botId: 'b1', userId: 'u2' })
  msg = (await appendMessage(sys as never, master, { threadId: 'th-u2', role: 'bot', blocks: [{ type: 'card', card: { kind: 'tool-approval', id: 'c1', state: 'waiting' } }] })).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const readAs = (userId: string, orgId = 'o1') => withTenant(app, as(userId, orgId), (tx) => tx.select().from(schema.waitingCard))

describe('RLS waiting_card', () => {
  it('người nhận đọc được thẻ của mình', async () => {
    expect((await readAs('u2')).map((r) => r.messageId)).toEqual([msg])
    expect((await withTenant(app, as('u2'), (tx) => openCardsOf(tx, 'u2'))).map((r) => r.messageId)).toEqual([msg])
  })
  it('người khác trong cùng space không đọc được', async () => { expect(await readAs('u3')).toEqual([]) })
  it('quản trị space và chủ bot không đọc được thẻ của người khác', async () => { expect(await readAs('u1')).toEqual([]) })
  it('org khác không đọc được, dù đúng user id', async () => {
    expect(await readAs('u2', 'o2')).toEqual([])
    expect(await readAs('u9', 'o2')).toEqual([])
  })
  it('aris_app không INSERT, UPDATE, DELETE được', async () => {
    const [row] = await sys.select().from(schema.waitingCard)
    const ins = await withTenant(app, as('u2'), (tx) => tx.insert(schema.waitingCard).values({ ...row!, messageId: 'x' })).then(() => 'ok', deny)
    const upd = await withTenant(app, as('u2'), (tx) => tx.update(schema.waitingCard).set({ closedAt: new Date() })).then(() => 'ok', deny)
    const del = await withTenant(app, as('u2'), (tx) => tx.delete(schema.waitingCard)).then(() => 'ok', deny)
    for (const r of [ins, upd, del]) expect(r).toMatch(/permission denied/)
    expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, msg)))[0]!.closedAt).toBeNull()
  })
  it('aris_close_waiting_card: chỉ người ghi được tin đó đóng được; người ngoài space, thành viên khác và quản trị không giấu được thẻ của người khác', async () => {
    await withTenant(app, as('u9', 'o2'), (tx) => tx.execute(sql`select aris_close_waiting_card(${msg})`))
    expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, msg)))[0]!.closedAt).toBeNull()
    for (const u of ['u3', 'u1']) {
      await withTenant(app, as(u), (tx) => tx.execute(sql`select aris_close_waiting_card(${msg})`))
      expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, msg)))[0]!.closedAt).toBeNull()
    }
    await withTenant(app, as('u2'), (tx) => tx.execute(sql`select aris_close_waiting_card(${msg})`))
    expect((await sys.select().from(schema.waitingCard).where(eq(schema.waitingCard.messageId, msg)))[0]!.closedAt).toBeInstanceOf(Date)
  })
})
