import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appKeyOf, createDb, resolveBotCapabilities, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, end: () => Promise<void>
const open = { baseUrl: 'https://ty-gia.test', auth: { type: 'none' as const }, operations: [] }
const keyed = { baseUrl: 'https://kho.test', auth: { type: 'api_key' as const, in: 'header' as const, name: 'X-Api-Key' }, operations: [] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'thao' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1' }, { spaceId: 's2', userId: 'thao', orgId: 'o1' }])
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Kế toán' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'lan', departmentId: 'd1' })
  await sys.insert(schema.bot).values([{ id: 'tin', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' }, { id: 'ha', orgId: 'o1', spaceId: 's2', ownerId: 'thao', name: 'Hà' }])
  await sys.insert(schema.connector).values([
    { id: 'cn-open', orgId: 'o1', kind: 'graphql', label: 'Tỷ giá ngoại tệ', createdBy: 'lan', spec: open },
    { id: 'cn-kt', orgId: 'o1', kind: 'openapi', label: 'ERP An Phát', createdBy: 'lan', spec: keyed, scope: { all: false, spaceIds: [], departmentIds: ['d1'] } },
    { id: 'cn-mine', orgId: 'o1', kind: 'openapi', label: 'Kho hàng nội bộ', createdBy: 'lan', ownerUserId: 'lan', spec: keyed },
    { id: 'cn-mine-open', orgId: 'o1', kind: 'openapi', label: 'Tra cứu riêng', createdBy: 'lan', ownerUserId: 'lan', spec: open },
  ])
})
afterAll(async () => { await end(); await t?.drop() })

const conns = async (botId: string, personId: string | null) => (await resolveBotCapabilities(sys, { botId, personId }))!.connections

test('nguồn không cần đăng nhập: lý do open, trạng thái ok, không có kết nối', async () => {
  const c = (await conns('tin', 'lan')).find((x) => x.connectorId === 'cn-open')!
  expect(c).toMatchObject({ reason: 'open', status: 'ok', connectionId: null, connectable: false })
})

test('nguồn công ty có phạm vi: ngoài phạm vi thì bot không có nguồn; trong phạm vi thì mời nối (cần khoá)', async () => {
  expect((await conns('tin', 'lan')).find((x) => x.connectorId === 'cn-kt')).toMatchObject({ reason: 'none', connectable: true })
  expect((await conns('ha', 'thao')).find((x) => x.connectorId === 'cn-kt')).toBeUndefined()
})

test('nguồn API cá nhân: chỉ chủ nguồn; công tắc "Chỉ dùng kết nối được gán" bật thì nguồn open cũng không có', async () => {
  expect((await conns('ha', 'thao')).find((x) => x.connectorId === 'cn-mine')).toBeUndefined()
  await sys.update(schema.bot).set({ connectorsOnlyAssigned: true }).where(eq(schema.bot.id, 'tin'))
  expect((await conns('tin', 'lan')).find((x) => x.connectorId === 'cn-open')).toBeUndefined()
  await sys.update(schema.bot).set({ connectorsOnlyAssigned: false }).where(eq(schema.bot.id, 'tin'))
})

test('nguồn open cá nhân của Lan: bot của Lan có (open); bot của người khác thì không', async () => {
  expect((await conns('tin', 'lan')).find((x) => x.connectorId === 'cn-mine-open')).toMatchObject({ reason: 'open', status: 'ok' })
  expect((await conns('ha', 'thao')).find((x) => x.connectorId === 'cn-mine-open')).toBeUndefined()
  expect((await conns('ha', null)).find((x) => x.connectorId === 'cn-mine-open')).toBeUndefined()
})

test('appKeyOf nguồn API là api:<id> (org_app_policy không gom chung mọi nguồn OpenAPI)', () => {
  expect(appKeyOf({ id: 'cn-kt', kind: 'openapi', composioApp: null })).toBe('api:cn-kt')
  expect(appKeyOf({ id: 'cn-open', kind: 'graphql', composioApp: null })).toBe('api:cn-open')
})
