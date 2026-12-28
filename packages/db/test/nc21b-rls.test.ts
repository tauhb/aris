import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })
const err = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return String((e as { cause?: { message?: string } })?.cause?.message ?? e) } }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.routine).values({ id: 'r1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Theo dõi', instruction: 'x', trigger: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1', userId: 'u1' })
  await sys.insert(schema.watchItem).values([
    { id: 'w1', orgId: 'o1', spaceId: 's1', userId: 'u1', routineId: 'r1', botId: 'b1', title: 'T1', summary: 'S1' },
    { id: 'w2', orgId: 'o1', spaceId: 's1', userId: 'u2', routineId: 'r1', botId: 'b1', title: 'T2', summary: 'S2' },
  ])
  await sys.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'telegram', name: 'K', autoReplyStrangers: false, credential: 'x', audience: 'member' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('RLS NC21b', () => {
  it('watch_item: chỉ thấy của mình, chỉ sửa state, không chèn', async () => {
    expect((await withTenant(app, as('u1'), (tx) => tx.select().from(schema.watchItem))).map((r) => r.id)).toEqual(['w1'])
    expect((await withTenant(app, as('u2'), (tx) => tx.select().from(schema.watchItem))).map((r) => r.id)).toEqual(['w2'])
    await withTenant(app, as('u1'), (tx) => tx.update(schema.watchItem).set({ state: 'done', doneAt: new Date() }).where(eq(schema.watchItem.id, 'w1')))
    await withTenant(app, as('u1'), (tx) => tx.update(schema.watchItem).set({ state: 'done', doneAt: new Date() }).where(eq(schema.watchItem.id, 'w2')))
    const rows = await sys.select().from(schema.watchItem)
    expect(rows.find((r) => r.id === 'w1')?.state).toBe('done')
    expect(rows.find((r) => r.id === 'w2')?.state).toBe('open')
    expect(await err(withTenant(app, as('u1'), (tx) => tx.update(schema.watchItem).set({ title: 'x' }).where(eq(schema.watchItem.id, 'w1'))))).toMatch(/permission denied/)
    expect(await err(withTenant(app, as('u1'), (tx) => tx.insert(schema.watchItem).values({ orgId: 'o1', spaceId: 's1', userId: 'u1', routineId: 'r1', botId: 'b1', title: 'x', summary: 'x' })))).toMatch(/permission denied/)
  })
  it('channel_link_code, channel_link_fail: aris_app không đọc được', async () => {
    expect(await err(withTenant(app, as('u1'), (tx) => tx.select().from(schema.channelLinkCode)))).toMatch(/permission denied/)
    expect(await err(withTenant(app, as('u1'), (tx) => tx.select().from(schema.channelLinkFail)))).toMatch(/permission denied/)
  })
  it('CHECK kênh Thành viên: telegram được, messenger lỗi', async () => {
    const [c] = await sys.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
    expect(c.audience).toBe('member')
    for (const kind of ['zalo_bot', 'zalo_personal'] as const) {
      expect(await err(sys.insert(schema.channel).values({ id: `c-${kind}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind, name: kind, autoReplyStrangers: false, credential: 'x', audience: 'member' }))).toBe('')
    }
    expect(await err(sys.insert(schema.channel).values({ id: 'c2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'messenger', name: 'M', autoReplyStrangers: false, credential: 'x', audience: 'member' }))).toMatch(/channel_audience_chk/)
  })
  it('CHECK routine.kind và max_turns', async () => {
    const base = { orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'n', instruction: 'x', trigger: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' }
    expect(await err(sys.insert(schema.routine).values({ ...base, kind: 'x' }))).toMatch(/routine_kind_chk/)
    expect(await err(sys.insert(schema.routine).values({ ...base, kind: 'watch_account', maxTurns: 11 }))).toMatch(/routine_max_turns_chk/)
    expect(await err(sys.insert(schema.routine).values({ ...base, kind: 'watch_account', maxTurns: 3 }))).toBe('')
  })
})
