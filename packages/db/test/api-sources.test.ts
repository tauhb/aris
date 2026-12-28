import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { apiKeyHint, apiSecretOf, ApiSourceNotFound, createDb, open, orgKeyFor, orgPolicyOf, putApiKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const keyed = { baseUrl: 'https://kho.test', auth: { type: 'api_key' as const, in: 'header' as const, name: 'X-Api-Key' }, operations: [] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Khác', slug: 'khac' }])
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }])
  await sys.insert(schema.connector).values([
    { id: 'cn-o2', orgId: 'o2', kind: 'openapi', label: 'Khác', createdBy: 'lan', spec: keyed },
    { id: 'cn-mcp', orgId: 'o1', kind: 'mcp', label: 'MCP', url: 'https://mcp.test', createdBy: 'lan' },
    { id: 'cn-thao', orgId: 'o1', kind: 'openapi', label: 'Của Thảo', createdBy: 'thao', ownerUserId: 'thao', spec: keyed },
    { id: 'cn-cu', orgId: 'o1', kind: 'openapi', label: 'Đã gỡ', createdBy: 'lan', spec: keyed, archivedAt: new Date() },
    { id: 'cn-basic', orgId: 'o1', kind: 'openapi', label: 'Basic', createdBy: 'lan', spec: { baseUrl: 'https://b.test', auth: { type: 'basic' }, operations: [] } },
  ])
  await sys.insert(schema.connector).values({ id: 'cn-api', orgId: 'o1', kind: 'openapi', label: 'Kho', createdBy: 'lan', ownerUserId: 'lan', spec: { baseUrl: 'https://kho.test', auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, operations: [] } })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('apiKeyHint: bốn ký tự cuối khi khoá từ 12 ký tự; ngắn hơn chỉ chấm; Basic tính trên mật khẩu', () => {
  expect(apiKeyHint('sk-live-9f8e7d6cab12')).toBe('•••• ab12')
  expect(apiKeyHint('abc')).toBe('••••')
  expect(apiKeyHint('abcdefgh123')).toBe('••••')
  expect(apiKeyHint('abcdefgh1234')).toBe('•••• 1234')
  expect(apiKeyHint('quantri-dai-ten:hunter2-xyz', 'basic')).toBe('••••')
  expect(apiKeyHint('lan:mat-khau-rat-dai-9999', 'basic')).toBe('•••• 9999')
})

test('putApiKey từ chối nguồn công ty khác, không phải nguồn API, đã gỡ, nguồn cá nhân của người khác', async () => {
  const put = (connectorId: string) => sys.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId, userId: 'lan', value: 'sk-live-9f8e7d6cab12' }))
  for (const id of ['cn-o2', 'cn-mcp', 'cn-cu', 'cn-thao', 'khong-co']) await expect(put(id)).rejects.toBeInstanceOf(ApiSourceNotFound)
  // Dưới tenant: nguồn cá nhân của Thảo bị RLS ẩn với Lan, cũng bị từ chối.
  await expect(withTenant(app, { userId: 'lan', orgId: 'o1' }, (tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-thao', userId: 'lan', value: 'sk-live-9f8e7d6cab12' }))).rejects.toBeInstanceOf(ApiSourceNotFound)
  expect(await sys.select().from(schema.connection).where(eq(schema.connection.userId, 'lan'))).toEqual([])
})

test('putApiKey Basic: nhãn tính trên mật khẩu, khoá lưu nguyên user:pass', async () => {
  const r = await sys.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-basic', userId: 'lan', value: 'lan:mat-khau-rat-dai-9999' }))
  expect(r.accountLabel).toBe('•••• 9999')
  expect(await apiSecretOf(sys, master, r.id)).toBe('lan:mat-khau-rat-dai-9999')
})

test('putApiKey mã hoá bằng khoá công ty, AAD connection:<id>:secret; không mở được bằng khoá chính; ghi lại thì đè', async () => {
  const r = await sys.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-api', userId: 'lan', value: 'sk-live-9f8e7d6cab12' }))
  expect(r.accountLabel).toBe('•••• ab12')
  const [row] = await sys.select().from(schema.connection).where(eq(schema.connection.id, r.id))
  expect(row!.accessToken).not.toContain('sk-live')
  expect(row!.refreshToken).toBeNull()
  expect(() => open(master, row!.accessToken!, `connection:${r.id}:secret`)).toThrow()
  const orgKey = await sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))
  expect(open(orgKey, row!.accessToken!, `connection:${r.id}:secret`)).toBe('sk-live-9f8e7d6cab12')
  expect(await apiSecretOf(sys, master, r.id)).toBe('sk-live-9f8e7d6cab12')
  await sys.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, r.id))
  const again = await sys.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-api', userId: 'lan', value: 'user:pass-moi-9999' }))
  expect(again.id).toBe(r.id)
  expect(await apiSecretOf(sys, master, r.id)).toBe('user:pass-moi-9999')
  expect((await sys.select().from(schema.connection).where(eq(schema.connection.id, r.id)))[0]!.status).toBe('ok')
})

test('apiSecretOf: kết nối không giữ khoá trả null', async () => {
  await sys.insert(schema.connection).values({ id: 'c-none', orgId: 'o1', connectorId: 'cn-api', userId: 'lan', accountLabel: '' }).onConflictDoNothing()
  expect(await apiSecretOf(sys, master, 'khong-co')).toBeNull()
})

test('orgPolicyOf: chưa có dòng thì mặc định bật, danh sách rỗng', async () => {
  expect(await orgPolicyOf(sys, 'o1')).toEqual({ memberInstall: true, internalAllow: [], chatShare: true })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', memberInstall: false, internalAllow: ['10.20.0.0/16'] })
  expect(await orgPolicyOf(sys, 'o1')).toEqual({ memberInstall: false, internalAllow: ['10.20.0.0/16'], chatShare: true })
})
