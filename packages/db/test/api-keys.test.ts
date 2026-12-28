import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  apiKeyUsable, createApiThread, createDb, findApiKey, hashApiKey, insertApiKey, newApiKey, privateSessionKey, runMigrations, schema, touchApiKey, withTenant, type Db,
} from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
// drizzle bọc lỗi Postgres: thông điệp gốc nằm ở cause.
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const as = (userId: string) => ({ userId, orgId: 'o1' })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['uA', 'uB', 'uC'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'uA' })
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'uA', orgId: 'o1', role: 'admin' }, { spaceId: 's1', userId: 'uB', orgId: 'o1', role: 'member' },
  ])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'uA', name: 'Aris' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('newApiKey đúng dạng, hash là sha256 của cả chuỗi', () => {
  const k = newApiKey()
  expect(k.key).toMatch(/^aris_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/)
  expect(k.key.startsWith(`aris_${k.prefix}_`)).toBe(true)
  expect(hashApiKey(k.key)).toBe(k.hash)
  expect(k.hash).toMatch(/^[0-9a-f]{64}$/)
})

test('insert rồi find; khoá sai dạng không chạm DB; hết hạn hoặc thu hồi thì không dùng được; touch giới hạn 60 giây', async () => {
  const { row, key } = await insertApiKey(sys, { orgId: 'o1', spaceId: 's1', userId: 'uB', name: 'CI', level: 'run', expiresAt: null })
  expect((await findApiKey(sys, key))?.id).toBe(row.id)
  expect(await findApiKey(sys, 'aris_xxx')).toBeNull()
  expect(await findApiKey(sys, key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'))).toBeNull()
  const now = new Date()
  expect(apiKeyUsable(row, now)).toBe(true)
  expect(apiKeyUsable({ ...row, expiresAt: new Date(now.getTime() - 1) }, now)).toBe(false)
  expect(apiKeyUsable({ ...row, revokedAt: now }, now)).toBe(false)
  await touchApiKey(sys, row, now)
  const [r1] = await sys.select().from(schema.apiKey).where(eq(schema.apiKey.id, row.id))
  expect(r1!.lastUsedAt?.getTime()).toBe(now.getTime())
  await touchApiKey(sys, r1!, new Date(now.getTime() + 30_000))
  const [r2] = await sys.select().from(schema.apiKey).where(eq(schema.apiKey.id, row.id))
  expect(r2!.lastUsedAt?.getTime()).toBe(now.getTime())
})

test('RLS: aris_app không đọc secret_hash; người tạo thấy khoá mình; admin space thấy mọi khoá space; người khác không thấy', async () => {
  const { row } = await insertApiKey(sys, { orgId: 'o1', spaceId: 's1', userId: 'uB', name: 'B1', level: 'read', expiresAt: null })
  const sel = (u: string) => withTenant(app, as(u), (tx) => tx.select({ id: schema.apiKey.id }).from(schema.apiKey).where(eq(schema.apiKey.id, row.id)))
  expect(await sel('uB')).toHaveLength(1); expect(await sel('uA')).toHaveLength(1); expect(await sel('uC')).toHaveLength(0)
  await failsWith(withTenant(app, as('uB'), (tx) => tx.select({ h: schema.apiKey.secretHash }).from(schema.apiKey)), /permission denied/)
  await failsWith(withTenant(app, as('uB'), (tx) => tx.insert(schema.apiKey).values({ orgId: 'o1', spaceId: 's1', userId: 'uB', name: 'x', prefix: 'zzzzzzzz', secretHash: 'h', level: 'read' })), /permission denied/)
})

test('thread api: chỉ chủ thread đọc (admin space và chủ bot không đọc); aris_app không tự tạo; phiên riêng <bot>+<thread>', async () => {
  const th = await createApiThread(sys, { orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'uB' })
  expect(th.kind).toBe('api')
  const read = (userId: string) => withTenant(app, as(userId), (tx) => tx.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.id, th.id)))
  expect(await read('uB')).toHaveLength(1)
  expect(await read('uA')).toHaveLength(0) // uA là admin space và chủ bot b1
  await failsWith(withTenant(app, as('uB'), (tx) => tx.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'uB', kind: 'api' })), /row-level security/)
  expect(privateSessionKey(th, { id: 'b1', ownerId: 'uB' })).toBe(`b1+${th.id}`) // dù người của thread là chủ bot
})

test('thu hồi khoá là cuối cùng: chủ khoá không bỏ thu hồi hay đổi mốc; admin thu hồi khoá người khác được', async () => {
  const { row } = await insertApiKey(sys, { orgId: 'o1', spaceId: 's1', userId: 'uB', name: 'R', level: 'read', expiresAt: null })
  const upd = (u: string, v: Date | null) => withTenant(app, as(u), (tx) => tx.update(schema.apiKey).set({ revokedAt: v }).where(eq(schema.apiKey.id, row.id)))
  await failsWith(upd('uB', null), /row-level security/) // chưa thu hồi mà đặt NULL cũng bị WITH CHECK chặn
  await upd('uA', new Date()) // admin thu hồi
  await failsWith(upd('uB', null), /permission denied|row-level security/)
  await failsWith(upd('uB', new Date(Date.now() + 1000)), /permission denied/)
  const [r] = await sys.select().from(schema.apiKey).where(eq(schema.apiKey.id, row.id))
  expect(r!.revokedAt).not.toBeNull()
})

test('chủ thread api không đổi bot hay người của thread qua aris_app', async () => {
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'uA', name: 'B2' }).onConflictDoNothing()
  const th = await createApiThread(sys, { orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'uB' })
  const upd = (set: Partial<typeof schema.thread.$inferInsert>) => withTenant(app, as('uB'), (tx) => tx.update(schema.thread).set(set).where(eq(schema.thread.id, th.id)))
  await failsWith(upd({ botId: 'b2' }), /permission denied/)
  await failsWith(upd({ userId: 'uA' }), /permission denied|row-level security/)
  await failsWith(upd({ kind: 'bot' }), /permission denied/)
})

test('lượt ở thread api: chỉ chủ thread thấy; private_to do trigger điền, aris_app không đặt lại được; app.user_id trống không thấy lượt khách', async () => {
  const th = await createApiThread(sys, { orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'uB' })
  await sys.insert(schema.run).values({ id: 'r-api', orgId: 'o1', spaceId: 's1', threadId: th.id, botId: 'b1', trigger: 'api', status: 'completed', privateTo: null })
  const [row] = await sys.select({ p: schema.run.privateTo }).from(schema.run).where(eq(schema.run.id, 'r-api'))
  expect(row.p).toBe('uB') // giá trị truyền vào bị trigger ghi đè
  const see = (userId: string, id = 'r-api') => withTenant(app, as(userId), (tx) => tx.select({ id: schema.run.id }).from(schema.run).where(eq(schema.run.id, id)))
  expect(await see('uB')).toHaveLength(1)
  expect(await see('uA')).toHaveLength(0) // admin space, chủ bot
  await withTenant(app, as('uB'), (tx) => tx.update(schema.run).set({ privateTo: null }).where(eq(schema.run.id, 'r-api')))
  expect((await sys.select({ p: schema.run.privateTo }).from(schema.run).where(eq(schema.run.id, 'r-api')))[0].p).toBe('uB')
  await failsWith(withTenant(app, as('uA'), (tx) => tx.insert(schema.run).values({ id: 'r-api2', orgId: 'o1', spaceId: 's1', threadId: th.id, botId: 'b1' })), /row-level security/)
  await sys.insert(schema.thread).values({ id: 'g-api', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'channel' })
  await sys.insert(schema.run).values({ id: 'r-guest', orgId: 'o1', spaceId: 's1', threadId: 'g-api', botId: 'b1', trigger: 'channel', status: 'completed' })
  expect(await see('', 'r-guest')).toHaveLength(0)
  expect(await see('uA', 'r-guest')).toHaveLength(0)
})
