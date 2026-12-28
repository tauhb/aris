import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, sealChannelCredential, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
// An Phát: Lan nối kênh, Minh trực, Thảo cùng space nhưng không trực. Công ty o2 là người ngoài.
const lan = { userId: 'lan', orgId: 'o1' }, minh = { userId: 'minh', orgId: 'o1' }, thao = { userId: 'thao', orgId: 'o1' }, ngoai = { userId: 'ngoai', orgId: 'o2' }
const as = <T>(who: typeof lan, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(app, who, fn)
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const handoff = (id: string, closedAt: Date | null = null) => ({ id, orgId: 'o1', channelId: 'c1', threadId: 't1', reason: 'buying', source: 'bot', closedAt })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values(['lan', 'minh', 'thao', 'ngoai'].map((id) => ({ id, name: id, email: `${id}@anphat.vn` })))
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Ngoài', slug: 'ngoai' }])
  await sys.insert(schema.member).values([
    { id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'minh', role: 'member' },
    { id: 'm3', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm4', organizationId: 'o2', userId: 'ngoai', role: 'owner' },
  ])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Bán hàng', ownerId: 'lan' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.spaceMember).values(['lan', 'minh', 'thao'].map((u) => ({ spaceId: 's1', userId: u, orgId: 'o1', role: u === 'lan' ? 'owner' : 'member' })))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
  await sys.insert(schema.channel).values({ id: 'c1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', kind: 'telegram', name: 'Shop An Phát', defaultBotId: 'b1', autoReplyStrangers: true,
    credential: sealChannelCredential(master, 'c1', { kind: 'telegram', token: '123:BI-MAT', webhookSecret: 'sec' }), externalRef: '@shop_anphat_bot' })
  await sys.insert(schema.channelMember).values({ channelId: 'c1', userId: 'minh', orgId: 'o1', addedBy: 'lan' })
  await sys.insert(schema.channelContact).values({ id: 'k1', orgId: 'o1', channelId: 'c1', externalId: '501', displayName: 'Chị Hạnh', state: 'allowed' })
  await sys.insert(schema.channelThread).values({ id: 't1', orgId: 'o1', channelId: 'c1', kind: 'direct', externalId: '501', contactId: 'k1', botId: 'b1' })
  await sys.insert(schema.orgFeature).values([{ orgId: 'o1', key: 'customer_care', enabled: true }, { orgId: 'o2', key: 'customer_care', enabled: false }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('kênh mới có giá trị mặc định chăm sóc khách; kênh cũ giữ giờ làm việc trống', async () => {
  const [c] = await sys.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  expect(c).toMatchObject({ afterHours: 'reply', remindMin: 15, yieldMin: 10, batchSec: 5, voiceListen: true, hoursFrom: null, hoursTo: null, afterHoursText: null })
})

test('CHECK từ chối nhắc quá 240 phút và giờ không hợp lệ', async () => {
  const upd = (set: Partial<typeof schema.channel.$inferInsert>) => as(lan, (tx) => tx.update(schema.channel).set(set).where(eq(schema.channel.id, 'c1')))
  await failsWith(upd({ remindMin: 241 }), /channel_care_chk/)
  await failsWith(upd({ hoursFrom: '25:00' }), /channel_care_chk/)
  await upd({ remindMin: 30, hoursFrom: '08:00', hoursTo: '18:00' })
  const [c] = await sys.select().from(schema.channel).where(eq(schema.channel.id, 'c1'))
  expect(c).toMatchObject({ remindMin: 30, hoursFrom: '08:00', hoursTo: '18:00' })
})

test('mỗi hội thoại chỉ một lần chuyển người đang mở', async () => {
  await sys.insert(schema.channelHandoff).values(handoff('h1'))
  await failsWith(sys.insert(schema.channelHandoff).values(handoff('h2')), /channel_handoff_open_uidx/)
  await sys.update(schema.channelHandoff).set({ closedAt: new Date() }).where(eq(schema.channelHandoff.id, 'h1'))
  await sys.insert(schema.channelHandoff).values(handoff('h2'))
  expect(await sys.select({ id: schema.channelHandoff.id }).from(schema.channelHandoff)).toHaveLength(2)
})

test('RLS channel_handoff: người nối và người trực đọc; người không trực và người ngoài thì không; aris_app không ghi', async () => {
  const read = (who: typeof lan) => as(who, (tx) => tx.select({ id: schema.channelHandoff.id }).from(schema.channelHandoff))
  expect(await read(lan)).toHaveLength(2); expect(await read(minh)).toHaveLength(2)
  expect(await read(thao)).toHaveLength(0); expect(await read(ngoai)).toHaveLength(0)
  await failsWith(as(minh, (tx) => tx.insert(schema.channelHandoff).values(handoff('h3', new Date()))), /permission denied/)
  await failsWith(as(minh, (tx) => tx.update(schema.channelHandoff).set({ answeredAt: new Date() })), /permission denied/)
})

test('RLS org_feature: thành viên cùng công ty đọc; công ty khác không thấy; aris_app không ghi', async () => {
  const read = (who: typeof lan) => as(who, (tx) => tx.select({ orgId: schema.orgFeature.orgId, enabled: schema.orgFeature.enabled }).from(schema.orgFeature))
  expect(await read(thao)).toEqual([{ orgId: 'o1', enabled: true }])
  expect(await read(ngoai)).toEqual([{ orgId: 'o2', enabled: false }])
  await failsWith(as(lan, (tx) => tx.insert(schema.orgFeature).values({ orgId: 'o1', key: 'voice', enabled: true })), /permission denied/)
  await failsWith(as(lan, (tx) => tx.update(schema.orgFeature).set({ enabled: false })), /permission denied/)
})
