import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { approveInstallPromotion, createDb, newWrappedSpaceKey, open, orgKeyFor, readSkill, rejectInstallPromotion, requestInstallPromotion, runMigrations, saveSkill, schema, withdrawInstallPromotion, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const ids: Record<string, string> = {}

async function personalPlugin(id: string, names: string[]) {
  await sys.insert(schema.pluginInstall).values({ id, orgId: 'o1', ownerUserId: 'lan', repoUrl: 'https://github.com/an-phat/ban-hang-b2b', ref: 'main', commitSha: SHA, name: 'ban-hang-b2b',
    manifest: { description: '', taken: names.map((n) => ({ type: 'skill' as const, path: `skills/${n}/SKILL.md`, name: n, description: '', hash: 'h' })), skipped: [] }, createdBy: 'lan' })
  for (const n of names) {
    const r = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: n, description: '', body: `thân ${n}`, source: 'plugin', scope: { allSpaces: true, spaceIds: [] } }))
    await sys.transaction((tx) => saveSkill(tx, master, { id: r.id, spaceId: 's1', ownerUserId: 'lan', name: n, description: '', body: `thân mới ${n}`, source: 'plugin' }))
    await sys.update(schema.skill).set({ installId: id }).where(eq(schema.skill.id, r.id))
    ids[`${id}:${n}`] = r.id
  }
  await sys.insert(schema.connector).values({ id: `${id}-crm`, orgId: 'o1', kind: 'mcp', label: 'crm-banhang', url: 'https://crm.test/mcp', createdBy: 'lan', ownerUserId: 'lan', installId: id })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'an-phat' }, { id: 'o2', name: 'Khác', slug: 'khac' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'lan', isPersonal: true })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'lan', orgId: 'o1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kinh doanh' }, { id: 'dx', orgId: 'o2', name: 'Lạ' }])
  await sys.transaction((tx) => saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'minh', name: 'lap-bao-gia-b2b', description: '', body: 'của công ty', source: 'manual' }))
})
afterAll(async () => { await end(); await t?.drop() })

test('đề xuất: chỉ chủ; mỗi đồ một đề xuất chờ; nguồn MCP của plugin phải đề xuất cả plugin; rút được', async () => {
  await personalPlugin('p1', ['lap-bao-gia-b2b', 'viet-email-khach'])
  await expect(sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p1', userId: 'minh' }))).rejects.toMatchObject({ message: 'Không tìm thấy plugin này', code: 'not_found' })
  await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p1', userId: 'lan' }))
  await expect(sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p1', userId: 'lan' }))).rejects.toMatchObject({ message: 'Đồ này đang chờ duyệt', code: 'pending' })
  await expect(sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'connector', targetId: 'p1-crm', userId: 'lan' }))).rejects.toThrow('Nguồn này thuộc plugin; đề xuất cả plugin')
  expect(await sys.transaction((tx) => withdrawInstallPromotion(tx, { targetKind: 'plugin', targetId: 'p1', userId: 'lan' }))).toBe(true)
})

test('duyệt hỏng giữa chừng (phạm vi có phòng ban công ty khác): không đổi gì, skill vẫn là cá nhân và đọc được bằng khoá space', async () => {
  const { id } = await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p1', userId: 'lan' }))
  await expect(sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: id, orgId: 'o1', scope: { all: false, spaceIds: [], departmentIds: ['dx'] }, decidedBy: 'minh' }))).rejects.toThrow()
  const s = (await sys.select().from(schema.skill).where(eq(schema.skill.id, ids['p1:viet-email-khach']!)))[0]!
  expect(s).toMatchObject({ ownerKind: 'user', spaceId: 's1', name: 'viet-email-khach' })
  expect((await sys.transaction((tx) => readSkill(tx, master, { id: s.id })))!.body).toBe('thân mới viet-email-khach')
  expect((await sys.select().from(schema.pluginInstall).where(eq(schema.pluginInstall.id, 'p1')))[0]!.ownerUserId).toBe('lan')
  expect((await sys.select().from(schema.installPromotionRequest).where(eq(schema.installPromotionRequest.id, id)))[0]!.status).toBe('pending')
})

test('duyệt plugin: một giao dịch — skill thành công ty, mã hoá lại thân và bản cũ bằng khoá công ty, trùng tên công ty thì thêm tiền tố; nguồn và bản cài thành của công ty kèm phạm vi', async () => {
  const [pending] = await sys.select().from(schema.installPromotionRequest).where(eq(schema.installPromotionRequest.status, 'pending'))
  const scope = { all: false, spaceIds: [], departmentIds: ['d1'] }
  const r = await sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: pending!.id, orgId: 'o1', scope, decidedBy: 'minh' }))
  expect(r.renamed).toEqual([{ from: 'lap-bao-gia-b2b', to: 'ban-hang-b2b-lap-bao-gia-b2b' }])
  expect(r.connectorIds).toEqual(['p1-crm'])
  const orgKey = await sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))
  for (const n of ['lap-bao-gia-b2b', 'viet-email-khach']) {
    const id = ids[`p1:${n}`]!
    const [s] = await sys.select().from(schema.skill).where(eq(schema.skill.id, id))
    expect(s).toMatchObject({ ownerKind: 'org', spaceId: null, installId: 'p1', source: 'plugin' })
    expect(open(orgKey, s!.body, `skill:${id}:org:o1`)).toBe(`thân mới ${n}`)
    const [rev] = await sys.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, id))
    expect(open(orgKey, rev!.body, `skill_revision:${id}:${rev!.revision}:org:o1`)).toBe(`thân ${n}`)
    expect((await sys.select().from(schema.skillDepartment).where(eq(schema.skillDepartment.skillId, id))).map((x) => x.departmentId)).toEqual(['d1'])
  }
  const [ins] = await sys.select().from(schema.pluginInstall).where(eq(schema.pluginInstall.id, 'p1'))
  expect(ins).toMatchObject({ ownerUserId: null, scope })
  expect(ins!.manifest.taken.map((x) => x.name)).toEqual(['ban-hang-b2b-lap-bao-gia-b2b', 'viet-email-khach'])
  expect((await sys.select().from(schema.connector).where(eq(schema.connector.id, 'p1-crm')))[0]).toMatchObject({ ownerUserId: null, scope })
  expect((await sys.select().from(schema.installPromotionRequest).where(eq(schema.installPromotionRequest.id, pending!.id)))[0]).toMatchObject({ status: 'approved', decidedBy: 'minh' })
})

test('duyệt nguồn API cá nhân và từ chối có lý do', async () => {
  await sys.insert(schema.connector).values({ id: 'cn-kho', orgId: 'o1', kind: 'openapi', label: 'Kho', createdBy: 'lan', ownerUserId: 'lan', spec: { baseUrl: 'https://kho.test', auth: { type: 'none' }, operations: [] }, specSourceUrl: 'https://u:p@kho.test/openapi.json?token=bi-mat#x' })
  const a = await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'connector', targetId: 'cn-kho', userId: 'lan' }))
  await expect(sys.transaction((tx) => rejectInstallPromotion(tx, { requestId: a.id, orgId: 'o1', reason: '  ', decidedBy: 'minh' }))).rejects.toThrow('Cần lý do từ chối')
  expect(await sys.transaction((tx) => rejectInstallPromotion(tx, { requestId: a.id, orgId: 'o1', reason: 'Trùng ERP', decidedBy: 'minh' }))).toEqual({ targetKind: 'connector', targetId: 'cn-kho', requestedBy: 'lan', name: 'Kho' })
  const b = await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'connector', targetId: 'cn-kho', userId: 'lan' }))
  await sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: b.id, orgId: 'o1', scope: { all: true, spaceIds: [], departmentIds: [] }, decidedBy: 'minh' }))
  expect((await sys.select().from(schema.connector).where(eq(schema.connector.id, 'cn-kho')))[0]).toMatchObject({ ownerUserId: null, scope: { all: true, spaceIds: [], departmentIds: [] }, specSourceUrl: 'https://kho.test/openapi.json' })
})

test('đổi tên khi duyệt tránh cả skill cá nhân khác của người đề xuất', async () => {
  await sys.transaction((tx) => saveSkill(tx, master, { ownerKind: 'org', orgId: 'o1', spaceId: null, ownerUserId: 'minh', name: 'tom-tat', description: '', body: 'của công ty', source: 'manual' }))
  await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'ban-hang-b2b-tom-tat', description: '', body: 'riêng của Lan', source: 'manual' }))
  await personalPlugin('p2', ['tom-tat'])
  const { id } = await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p2', userId: 'lan' }))
  const r = await sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: id, orgId: 'o1', scope: { all: true, spaceIds: [], departmentIds: [] }, decidedBy: 'minh' }))
  expect(r.renamed).toEqual([{ from: 'tom-tat', to: 'ban-hang-b2b-tom-tat-2' }])
  await expect(sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: id, orgId: 'o1', scope: { all: true, spaceIds: [], departmentIds: [] }, decidedBy: 'minh' }))).rejects.toThrow('Đề xuất không còn chờ duyệt')
})

test('duyệt hay từ chối đề xuất của công ty khác: không thấy', async () => {
  await personalPlugin('p3', ['khac-cong-ty'])
  const { id } = await sys.transaction((tx) => requestInstallPromotion(tx, { orgId: 'o1', targetKind: 'plugin', targetId: 'p3', userId: 'lan' }))
  await expect(sys.transaction((tx) => approveInstallPromotion(tx, master, { requestId: id, orgId: 'o2', scope: { all: true, spaceIds: [], departmentIds: [] }, decidedBy: 'x' }))).rejects.toThrow('Đề xuất không còn chờ duyệt')
  await expect(sys.transaction((tx) => rejectInstallPromotion(tx, { requestId: id, orgId: 'o2', reason: 'x', decidedBy: 'x' }))).rejects.toThrow('Đề xuất không còn chờ duyệt')
})
