import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, readSkill, runMigrations, saveSkill, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const lan = { userId: 'lan', orgId: 'o1' }, thao = { userId: 'thao', orgId: 'o1' }, minh = { userId: 'minh', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'thao', name: 'Thảo', email: 'thao@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Khác', slug: 'khac' }])
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'thao', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'minh' }, { id: 's2', orgId: 'o1', name: 'Bán hàng', ownerId: 'minh' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'lan', orgId: 'o1' }, { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'thao', orgId: 'o1' }, { spaceId: 's2', userId: 'minh', orgId: 'o1', role: 'owner' }])
  for (const s of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: s, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, s) })
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kế toán' }, { id: 'd2', orgId: 'o1', name: 'Kinh doanh' }])
  await sys.insert(schema.memberDepartment).values([{ orgId: 'o1', userId: 'lan', departmentId: 'd1' }])
  // Bốn skill công ty: toàn công ty, phòng Kế toán, space Bán hàng, phòng Kinh doanh. Không đổi id sau khi tạo (AAD gắn id).
  await sys.transaction(async (tx) => {
    for (const [key, name] of [['all', 'quy-dinh-chung'], ['d1', 'doi-soat-hoa-don'], ['s2', 'bang-gia'], ['d2', 'chot-don']] as const) {
      k[key] = (await saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'minh', name, description: '', body: `thân ${name}`, source: 'manual' })).id
    }
    await tx.update(schema.skill).set({ allSpaces: true }).where(sql`${schema.skill.id} = ${k.all}`)
    await tx.insert(schema.skillDepartment).values([{ skillId: k.d1!, departmentId: 'd1', orgId: 'o1' }, { skillId: k.d2!, departmentId: 'd2', orgId: 'o1' }])
    await tx.insert(schema.skillSpace).values({ skillId: k.s2!, spaceId: 's2', orgId: 'o1' })
  })
})
const k: Record<string, string> = {}
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

/** Drizzle bọc lỗi Postgres ('Failed query: …'); lỗi gốc nằm ở cause. */
const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const orgSkillNames = (u: typeof lan) => withTenant(app, u, async (tx) => (await tx.select({ n: schema.skill.name }).from(schema.skill).where(sql`${schema.skill.ownerKind} = 'org'`)).map((r) => r.n).sort())

test('thành viên chỉ thấy skill công ty có phạm vi khớp mình (toàn công ty, phòng ban, space)', async () => {
  expect(await orgSkillNames(lan)).toEqual(['doi-soat-hoa-don', 'quy-dinh-chung'])
  expect(await orgSkillNames(thao)).toEqual(['bang-gia', 'quy-dinh-chung'])
})

test('thành viên không sửa, không xoá, không chèn được skill công ty; không chèn phạm vi cho skill công ty', async () => {
  const upd = await withTenant(app, lan, (tx) => tx.update(schema.skill).set({ name: 'bi-sua' }).where(sql`${schema.skill.id} = ${k.all}`).returning({ id: schema.skill.id }))
  expect(upd).toEqual([])
  const del = await withTenant(app, lan, (tx) => tx.delete(schema.skill).where(sql`${schema.skill.id} = ${k.all}`).returning({ id: schema.skill.id }))
  expect(del).toEqual([])
  await expect(withTenant(app, lan, (tx) => tx.insert(schema.skill).values({ orgId: 'o1', spaceId: null, ownerKind: 'org', ownerUserId: 'lan', name: 'gia-mao', body: 'x', source: 'manual' }))).rejects.toThrow()
  await expect(withTenant(app, lan, (tx) => tx.insert(schema.skillSpace).values({ skillId: k.all!, spaceId: 's1', orgId: 'o1' }))).rejects.toThrow()
})

test('aris_app không đọc được org_key, audit_event, connection_space, connection_department; không ghi được bảng quản trị', async () => {
  for (const table of ['org_key', 'audit_event', 'connection_space', 'connection_department']) {
    await failsWith(withTenant(app, minh, (tx) => tx.execute(sql.raw(`select * from ${table}`))), /permission denied/)
  }
  await failsWith(withTenant(app, minh, (tx) => tx.insert(schema.department).values({ orgId: 'o1', name: 'Mới' })), /permission denied/)
  await failsWith(withTenant(app, minh, (tx) => tx.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'google_gmail', blocked: true })), /permission denied/)
  await failsWith(withTenant(app, minh, (tx) => tx.insert(schema.skillPromotionRequest).values({ orgId: 'o1', skillId: k.all!, requestedBy: 'minh' })), /permission denied/)
})

test('phòng ban và chính sách app đọc được trong công ty, công ty khác không thấy', async () => {
  await sys.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'composio:slack', noMemberConnect: true })
  expect((await withTenant(app, thao, (tx) => tx.select().from(schema.department))).map((d) => d.name).sort()).toEqual(['Kinh doanh', 'Kế toán'])
  expect(await withTenant(app, thao, (tx) => tx.select().from(schema.orgAppPolicy))).toHaveLength(1)
  expect(await withTenant(app, { userId: 'lan', orgId: 'o2' }, (tx) => tx.select().from(schema.department))).toEqual([])
})

test('đề xuất: người gửi chỉ đọc đề xuất của mình', async () => {
  await sys.insert(schema.skillPromotionRequest).values([{ orgId: 'o1', skillId: k.all!, requestedBy: 'lan' }, { orgId: 'o1', skillId: k.d1!, requestedBy: 'thao', status: 'rejected', reason: 'trùng' }])
  expect((await withTenant(app, lan, (tx) => tx.select().from(schema.skillPromotionRequest))).map((r) => r.requestedBy)).toEqual(['lan'])
})

test('connection_own giữ nguyên: quản trị đọc qua tenant cũng không thấy kết nối của người khác, kể cả cột mới', async () => {
  await sys.insert(schema.connector).values({ id: 'cn-g', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'minh' })
  await sys.insert(schema.connection).values({ id: 'c-lan', orgId: 'o1', connectorId: 'cn-g', userId: 'lan', accountLabel: 'lan@anphat.vn', accessToken: 'v1.a.b', shared: false })
  expect(await withTenant(app, minh, (tx) => tx.select().from(schema.connection))).toEqual([])
})

test('ràng buộc: skill công ty không có space_id, skill cá nhân phải có; tên công ty duy nhất; quyền kết nối hợp lệ', async () => {
  await failsWith(sys.insert(schema.skill).values({ orgId: 'o1', spaceId: 's1', ownerKind: 'org', ownerUserId: 'minh', name: 'sai-cho', body: 'x', source: 'manual' }), /skill_owner_kind_chk/)
  await failsWith(sys.insert(schema.skill).values({ orgId: 'o1', spaceId: null, ownerKind: 'user', ownerUserId: 'lan', name: 'sai-cho-2', body: 'x', source: 'manual' }), /skill_owner_kind_chk/)
  await failsWith(sys.insert(schema.skill).values({ orgId: 'o1', spaceId: null, ownerKind: 'org', ownerUserId: 'lan', name: 'quy-dinh-chung', body: 'x', source: 'manual' }), /skill_org_name_uidx/)
  // Người khác (và cả tác giả skill công ty) vẫn tạo được skill cá nhân cùng tên với skill công ty.
  await withTenant(app, lan, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'quy-dinh-chung', description: '', body: 'riêng', source: 'manual' }))
  await failsWith(sys.update(schema.connection).set({ permissions: ['read', 'delete'] as never }).where(sql`${schema.connection.id} = 'c-lan'`), /connection_permissions_chk/)
  await failsWith(sys.update(schema.connection).set({ permissions: [] }).where(sql`${schema.connection.id} = 'c-lan'`), /connection_permissions_chk/)
})

test('thân skill công ty mã hoá bằng khoá công ty, đọc lại đúng; thành viên đọc được thân skill trong phạm vi', async () => {
  const [row] = await sys.select().from(schema.skill).where(sql`${schema.skill.id} = ${k.d1}`)
  expect(row!.body).not.toContain('thân')
  expect((await withTenant(app, lan, (tx) => readSkill(tx, master, { id: k.d1! })))?.body).toBe('thân doi-soat-hoa-don')
  expect(await withTenant(app, thao, (tx) => readSkill(tx, master, { id: k.d1! }))).toBeNull()
})

test('cột chỉ quản trị đặt: tenant không sửa/chèn shared, permissions, connection_all, disabled_* của kết nối mình; nối lại vẫn chạy; hệ thống đặt được', async () => {
  await sys.insert(schema.connector).values({ id: 'cn-c', orgId: 'o1', kind: 'google_calendar', label: 'Lịch', createdBy: 'minh' })
  const put = () => withTenant(app, lan, (tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-c', userId: 'lan', accountLabel: 'lan@anphat.vn', access: 'tok', refresh: 'ref', expiresAt: null, scopes: ['x'] }))
  const { id } = await put()
  expect((await put()).id).toBe(id) // nối lại: ghi đè token, không đụng cột quản trị
  const where = sql`${schema.connection.id} = ${id}`
  for (const set of [{ shared: true }, { permissions: ['read', 'write'] as ('read' | 'write')[] }, { connectionAll: true }, { disabledAt: new Date() }, { disabledBy: 'lan' }]) {
    await failsWith(withTenant(app, lan, (tx) => tx.update(schema.connection).set(set).where(where)), /permission denied/)
  }
  // Sửa cột thường của chính mình vẫn được.
  expect(await withTenant(app, lan, (tx) => tx.update(schema.connection).set({ accountLabel: 'mới', toolsCache: null }).where(where).returning({ id: schema.connection.id }))).toEqual([{ id }])
  for (const extra of [{ shared: true }, { permissions: ['read', 'send'] as ('read' | 'send')[] }, { connectionAll: true }, { disabledAt: new Date() }, { disabledBy: 'lan' }]) {
    await failsWith(withTenant(app, lan, (tx) => tx.insert(schema.connection).values({ orgId: 'o1', connectorId: 'cn-g', userId: 'lan', ...extra })), /permission denied/)
  }
  // Hệ thống (quản trị qua systemDb) đặt được; tenant sau đó vẫn nối lại được mà không đụng cột đó.
  await sys.update(schema.connection).set({ shared: true, permissions: ['read', 'send'], connectionAll: true, disabledAt: new Date(), disabledBy: 'minh' }).where(where)
  await put()
  const [row] = await sys.select().from(schema.connection).where(where)
  expect(row).toMatchObject({ shared: true, permissions: ['read', 'send'], connectionAll: true, disabledBy: 'minh' })
  await failsWith(withTenant(app, lan, (tx) => tx.update(schema.connection).set({ disabledAt: null }).where(where)), /permission denied/)
})

test('cột chỉ quản trị đặt: tenant không đặt mandatory, disabled_*, owner_kind của skill cá nhân; sửa thường vẫn chạy; hệ thống đặt được', async () => {
  const { id } = await withTenant(app, lan, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'cot-quan-tri', description: '', body: 'a', source: 'manual' }))
  const where = sql`${schema.skill.id} = ${id}`
  for (const set of [{ mandatory: true }, { disabledAt: new Date() }, { disabledBy: 'lan' }]) {
    await failsWith(withTenant(app, lan, (tx) => tx.update(schema.skill).set(set).where(where)), /permission denied/)
  }
  for (const extra of [{ mandatory: true }, { disabledAt: new Date() }, { disabledBy: 'lan' }]) {
    await failsWith(withTenant(app, lan, (tx) => tx.insert(schema.skill).values({ orgId: 'o1', spaceId: 's1', ownerUserId: 'lan', name: `chen-${Object.keys(extra)[0]!.toLowerCase()}`, body: 'x', source: 'manual', ...extra })), /permission denied/)
  }
  await withTenant(app, lan, (tx) => saveSkill(tx, master, { id, spaceId: 's1', ownerUserId: 'lan', name: 'cot-quan-tri', description: 'sửa', body: 'b', source: 'manual' }))
  await sys.update(schema.skill).set({ disabledAt: new Date(), disabledBy: 'minh' }).where(where)
  await failsWith(withTenant(app, lan, (tx) => tx.update(schema.skill).set({ disabledAt: null }).where(where)), /permission denied/)
  await withTenant(app, lan, (tx) => saveSkill(tx, master, { id, spaceId: 's1', ownerUserId: 'lan', name: 'cot-quan-tri', description: 'sửa 2', body: 'c', source: 'manual' }))
  expect((await sys.select().from(schema.skill).where(where))[0]).toMatchObject({ description: 'sửa 2', disabledBy: 'minh' })
})

test('skill_bot: tenant không gán skill của tổ chức khác cho bot mình; skill cùng tổ chức gán được', async () => {
  await sys.insert(schema.bot).values({ id: 'b-lan', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Bot Lan' })
  const [other] = await sys.insert(schema.skill).values({ orgId: 'o2', spaceId: null, ownerKind: 'org', ownerUserId: 'minh', name: 'cua-cong-ty-khac', body: 'x', source: 'manual' }).returning({ id: schema.skill.id })
  await failsWith(withTenant(app, lan, (tx) => tx.insert(schema.skillBot).values({ skillId: other!.id, botId: 'b-lan', orgId: 'o1' })), /row-level security/)
  const mine = await withTenant(app, lan, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'gan-bot-lan', description: '', body: 'a', source: 'manual' }))
  await withTenant(app, lan, (tx) => tx.insert(schema.skillBot).values({ skillId: mine.id, botId: 'b-lan', orgId: 'o1' }))
  expect(await sys.select().from(schema.skillBot).where(sql`${schema.skillBot.botId} = 'b-lan'`)).toHaveLength(1)
})
