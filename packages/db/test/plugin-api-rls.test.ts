import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, saveSkill, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const lan = { userId: 'lan', orgId: 'o1' }, thao = { userId: 'thao', orgId: 'o1' }, minh = { userId: 'minh', orgId: 'o1' }
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const manifest = { description: '', taken: [], skipped: [] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Khác', slug: 'khac' }])
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'minh' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'minh' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1' }, { spaceId: 's2', userId: 'thao', orgId: 'o1' }, { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Kế toán' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'lan', departmentId: 'd1' })
  await sys.insert(schema.pluginInstall).values([
    { id: 'p-lan', orgId: 'o1', ownerUserId: 'lan', repoUrl: 'https://github.com/an-phat/ban-hang', ref: 'main', commitSha: SHA, name: 'ban-hang-b2b', manifest, createdBy: 'lan' },
    { id: 'p-kt', orgId: 'o1', ownerUserId: null, repoUrl: 'https://github.com/an-phat/hoa-don', ref: 'main', commitSha: SHA, name: 'hoa-don-dien-tu', manifest, scope: { all: false, spaceIds: [], departmentIds: ['d1'] }, createdBy: 'minh' },
    { id: 'p-all', orgId: 'o1', ownerUserId: null, repoUrl: 'https://github.com/an-phat/chung', ref: 'main', commitSha: SHA, name: 'chung', manifest, createdBy: 'minh' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

/** Drizzle bọc lỗi Postgres ('Failed query: …'); lỗi gốc nằm ở cause. */
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}

const installs = (u: typeof lan) => withTenant(app, u, async (tx) => (await tx.select({ id: schema.pluginInstall.id }).from(schema.pluginInstall)).map((r) => r.id).sort())

test('plugin_install: chủ thấy bản cài của mình; bản cài công ty chỉ hiện khi phạm vi khớp (null = toàn công ty)', async () => {
  expect(await installs(lan)).toEqual(['p-all', 'p-kt', 'p-lan'])
  expect(await installs(thao)).toEqual(['p-all'])
  expect(await withTenant(app, { userId: 'lan', orgId: 'o2' }, (tx) => tx.select().from(schema.pluginInstall))).toEqual([])
})

test('aris_app không ghi được plugin_install, install_promotion_request, org_policy; chỉ đọc đề xuất của mình', async () => {
  await failsWith(withTenant(app, lan, (tx) => tx.insert(schema.pluginInstall).values({ orgId: 'o1', ownerUserId: 'lan', repoUrl: 'x', ref: 'main', commitSha: SHA, name: 'gia', manifest, createdBy: 'lan' })), /permission denied/)
  await failsWith(withTenant(app, minh, (tx) => tx.insert(schema.orgPolicy).values({ orgId: 'o1', memberInstall: false })), /permission denied/)
  await failsWith(withTenant(app, lan, (tx) => tx.insert(schema.installPromotionRequest).values({ orgId: 'o1', targetKind: 'plugin', targetId: 'p-lan', requestedBy: 'lan' })), /permission denied/)
  await sys.insert(schema.installPromotionRequest).values([{ orgId: 'o1', targetKind: 'plugin', targetId: 'p-lan', requestedBy: 'lan' }, { orgId: 'o1', targetKind: 'connector', targetId: 'cn-x', requestedBy: 'thao', status: 'rejected', reason: 'trùng' }])
  expect((await withTenant(app, lan, (tx) => tx.select().from(schema.installPromotionRequest))).map((r) => r.requestedBy)).toEqual(['lan'])
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', memberInstall: false, internalAllow: ['erp.anphat.local'] })
  // Chỉ admin của công ty đọc org_policy qua tenant; thành viên thường không thấy internal_allow.
  expect(await withTenant(app, minh, (tx) => tx.select().from(schema.orgPolicy))).toHaveLength(1)
  expect(await withTenant(app, thao, (tx) => tx.select().from(schema.orgPolicy))).toEqual([])
  expect(await withTenant(app, { userId: 'lan', orgId: 'o2' }, (tx) => tx.select().from(schema.orgPolicy))).toEqual([])
})

test('mỗi đồ tối đa một đề xuất đang chờ', async () => {
  await failsWith(sys.insert(schema.installPromotionRequest).values({ orgId: 'o1', targetKind: 'plugin', targetId: 'p-lan', requestedBy: 'lan' }), /install_promotion_pending_uidx/)
})

test('connector_kind_chk nhận openapi, graphql; plugin_install_sha_chk chỉ nhận sha 40 ký tự hex', async () => {
  await sys.insert(schema.connector).values([
    { id: 'cn-api', orgId: 'o1', kind: 'openapi', label: 'Kho hàng nội bộ', createdBy: 'lan', ownerUserId: 'lan', spec: { baseUrl: 'https://kho.test', auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, operations: [] } },
    { id: 'cn-gql', orgId: 'o1', kind: 'graphql', label: 'Tỷ giá', createdBy: 'minh', spec: { baseUrl: 'https://ty-gia.test/graphql', auth: { type: 'none' }, operations: [] } },
  ])
  await failsWith(sys.insert(schema.connector).values({ orgId: 'o1', kind: 'soap' as never, label: 'x', createdBy: 'lan' }), /connector_kind_chk/)
  await failsWith(sys.insert(schema.pluginInstall).values({ orgId: 'o1', repoUrl: 'x', ref: 'main', commitSha: 'main', name: 'x', manifest, createdBy: 'minh' }), /plugin_install_sha_chk/)
})

test('aris_app không đặt được install_id hay source plugin cho skill (chỉ hệ thống)', async () => {
  const id = await withTenant(app, lan, async (tx) => (await saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'rieng', description: '', body: 'x', source: 'manual' })).id)
  await failsWith(withTenant(app, lan, (tx) => tx.update(schema.skill).set({ installId: 'p-lan' }).where(sql`${schema.skill.id} = ${id}`)), /permission denied/)
  await failsWith(withTenant(app, lan, (tx) => tx.update(schema.skill).set({ source: 'plugin' }).where(sql`${schema.skill.id} = ${id}`)), /permission denied/)
  await sys.update(schema.skill).set({ installId: 'p-lan', source: 'plugin' }).where(sql`${schema.skill.id} = ${id}`)
  // Skill plugin: người dùng không gỡ install_id để biến thành skill sửa được.
  await failsWith(withTenant(app, lan, (tx) => tx.update(schema.skill).set({ installId: null, source: 'manual' }).where(sql`${schema.skill.id} = ${id}`)), /permission denied/)
})

test('skill plugin chỉ đọc qua tenant: chủ và thành viên khác cùng space không sửa, lưu trữ, xoá được; hệ thống thì được', async () => {
  const id = await withTenant(app, lan, async (tx) => (await saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'tu-plugin', description: '', body: 'x', source: 'manual' })).id)
  await sys.update(schema.skill).set({ installId: 'p-lan', source: 'plugin' }).where(sql`${schema.skill.id} = ${id}`)
  const where = sql`${schema.skill.id} = ${id}`
  for (const u of [lan, minh]) {
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ name: 'doi-ten' }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ description: 'mô tả mới' }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ body: 'thân mới' }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ sourceUrl: 'https://x.test' }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ archivedAt: new Date() }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ allSpaces: true }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.update(schema.skill).set({ spaceId: 's2' }).where(where)), /permission denied/)
    await failsWith(withTenant(app, u, (tx) => tx.delete(schema.skill).where(where)), /permission denied/)
  }
  // Sửa cột khác (updated_at) vẫn chạy; skill thường của Lan vẫn xoá được.
  await withTenant(app, lan, (tx) => tx.update(schema.skill).set({ updatedAt: new Date() }).where(where))
  const plain = await withTenant(app, lan, async (tx) => (await saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'thuong', description: '', body: 'x', source: 'manual' })).id)
  expect(await withTenant(app, lan, (tx) => tx.delete(schema.skill).where(sql`${schema.skill.id} = ${plain}`).returning({ id: schema.skill.id }))).toHaveLength(1)
  await sys.update(schema.skill).set({ name: 'tu-plugin-moi', archivedAt: new Date() }).where(where)
  expect((await sys.delete(schema.skill).where(where).returning({ id: schema.skill.id }))).toHaveLength(1)
})
