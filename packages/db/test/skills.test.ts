import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { and, eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, listSkillRevisions, newWrappedSpaceKey, open, orgKeyFor, readSkill, readTeachDraft, restoreSkillRevision, runMigrations, saveSkill, saveTeachDraft, schema, setSkillScope, SkillNameTaken, unwrapSpaceKey, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.space).values([{ id: 's2', orgId: 'o1', name: 'Kho', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'Kế toán', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('lưu skill mã hoá thân, đọc lại đúng, sửa theo id, người ngoài space không đọc được', async () => {
  const u1 = { userId: 'u1', orgId: 'o1' }
  const saved = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'tra-cuu-hoa-don', description: 'Tra hoá đơn', body: '# Bước\nMở trang Hoá đơn', source: 'taught' }))
  const [row] = await sys.select().from(schema.skill)
  expect(row!.body).not.toContain('Hoá đơn')
  const got = await withTenant(app, u1, (tx) => readSkill(tx, master, { id: saved.id }))
  expect(got).toMatchObject({ name: 'tra-cuu-hoa-don', description: 'Tra hoá đơn', body: '# Bước\nMở trang Hoá đơn', source: 'taught', archivedAt: null })
  await withTenant(app, u1, (tx) => saveSkill(tx, master, { id: saved.id, spaceId: 's1', ownerUserId: 'u1', name: 'tra-cuu-hoa-don', description: 'Mới', body: 'Thân mới', source: 'taught' }))
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: saved.id })))?.body).toBe('Thân mới')
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => readSkill(tx, master, { id: saved.id }))).toBeNull()
})

test('từ chối tên không phải kebab-case, mô tả và thân quá dài', async () => {
  const u1 = { userId: 'u1', orgId: 'o1' }
  const base = { spaceId: 's1', ownerUserId: 'u1', name: 'ok-name', description: '', body: 'x', source: 'manual' as const }
  await expect(withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'Tên Có Dấu' }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'a'.repeat(65) }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, description: 'x'.repeat(301) }))).rejects.toThrow()
  await expect(withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, body: 'x'.repeat(20_001) }))).rejects.toThrow()
})

test('nháp của phiên dạy mã hoá theo space, đọc lại đúng, người ngoài không đọc được', async () => {
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.computer).values({ id: 'c1', orgId: 'o1', spaceId: 's1' })
  const [ts] = await sys.insert(schema.teachSession).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', computerId: 'c1', userId: 'u1' }).returning()
  const u1 = { userId: 'u1', orgId: 'o1' }
  await withTenant(app, u1, (tx) => saveTeachDraft(tx, master, { id: ts.id, draft: { name: 'xem-cong-no', example: 'thang-10' }, state: 'draft', error: null }))
  const [row] = await sys.select().from(schema.teachSession)
  expect(row.state).toBe('draft')
  expect(row.draft).not.toContain('xem-cong-no')
  expect(await withTenant(app, u1, (tx) => readTeachDraft(tx, master, { id: ts.id }))).toEqual({ name: 'xem-cong-no', example: 'thang-10' })
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => readTeachDraft(tx, master, { id: ts.id }))).toBeNull()
  await withTenant(app, u1, (tx) => saveTeachDraft(tx, master, { id: ts.id, draft: null, error: 'model trả JSON hỏng' }))
  expect(await withTenant(app, u1, (tx) => readTeachDraft(tx, master, { id: ts.id }))).toBeNull()
})

test('tạo skill: space gốc luôn có trong skill_space; phạm vi chỉ nhận space chủ là thành viên', async () => {
  const u1 = { userId: 'u1', orgId: 'o1' }
  const base = { spaceId: 's1', ownerUserId: 'u1', description: 'd', body: 'b', source: 'manual' as const }
  const a = await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'pham-vi-a' }))
  expect(a.revision).toBe(0)
  expect(await withTenant(app, u1, (tx) => readSkill(tx, master, { id: a.id }))).toMatchObject({ allSpaces: false, spaceIds: ['s1'], sourceUrl: null })
  const b = await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'pham-vi-b', source: 'github', sourceUrl: 'https://github.com/x/y/tree/main/s', scope: { allSpaces: true, spaceIds: ['s2'] } }))
  expect(await withTenant(app, u1, (tx) => readSkill(tx, master, { id: b.id }))).toMatchObject({ source: 'github', sourceUrl: 'https://github.com/x/y/tree/main/s', allSpaces: true, spaceIds: ['s1', 's2'] })
  await expect(withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'pham-vi-c', scope: { allSpaces: false, spaceIds: ['s3'] } }))).rejects.toThrow('thành viên')
  expect(await sys.select().from(schema.skill).where(eq(schema.skill.name, 'pham-vi-c'))).toEqual([])

  expect(await withTenant(app, u1, (tx) => setSkillScope(tx, { id: a.id, allSpaces: false, spaceIds: ['s2'] }))).toEqual(['s1', 's2'])
  await expect(withTenant(app, u1, (tx) => setSkillScope(tx, { id: a.id, allSpaces: false, spaceIds: ['s2', 's3'] }))).rejects.toThrow('thành viên')
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: a.id })))!.spaceIds).toEqual(['s1', 's2'])
  // Bỏ hết space khác: space gốc vẫn còn.
  expect(await withTenant(app, u1, (tx) => setSkillScope(tx, { id: a.id, allSpaces: true, spaceIds: [] }))).toEqual(['s1'])
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: a.id })))!.allSpaces).toBe(true)
})

test('phạm vi: space chủ đã rời trong hàng cũ thì bỏ lặng lẽ, không chặn sửa; thêm mới space đã rời vẫn bị từ chối', async () => {
  await sys.insert(schema.space).values({ id: 's4', orgId: 'o1', name: 'Tạm', ownerId: 'u2' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's4', userId: 'u1', orgId: 'o1', role: 'member' })
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'roi-space', description: '', body: 'b', source: 'manual', scope: { allSpaces: false, spaceIds: ['s2', 's4'] } }))
  await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.spaceId, 's4'))
  // Form gửi lại phạm vi cũ (có s4 đã rời): không lỗi, s4 bị bỏ.
  expect(await sys.transaction((tx) => setSkillScope(tx, { id, allSpaces: true, spaceIds: ['s1', 's2', 's4'] }))).toEqual(['s1', 's2'])
  await expect(sys.transaction((tx) => setSkillScope(tx, { id, allSpaces: true, spaceIds: ['s4'] }))).rejects.toThrow('thành viên')
  // Chủ rời cả space gốc: hàng gốc vẫn giữ (giữ khoá), sửa phạm vi vẫn được.
  await sys.delete(schema.spaceMember).where(and(eq(schema.spaceMember.spaceId, 's1'), eq(schema.spaceMember.userId, 'u1')))
  try {
    expect(await sys.transaction((tx) => setSkillScope(tx, { id, allSpaces: false, spaceIds: ['s1', 's2'] }))).toEqual(['s1', 's2'])
  } finally { await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }) }
})

test('sửa skill ghi bản cũ (mã hoá, ghi bot), chỉ giữ 10 bản; khôi phục tạo bản mới bằng nội dung cũ', async () => {
  const u1 = { userId: 'u1', orgId: 'o1' }
  const base = { spaceId: 's1', ownerUserId: 'u1', description: 'v0', source: 'bot' as const }
  const { id } = await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, name: 'ban-cu', body: 'than 0' }))
  const r1 = await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, id, name: 'ban-cu', description: 'v1', body: 'than 1', revisionBy: { botId: 'b-x' } }))
  expect(r1.revision).toBe(1)
  const [row] = await sys.select().from(schema.skillRevision).where(eq(schema.skillRevision.skillId, id))
  expect(row).toMatchObject({ revision: 1, name: 'ban-cu', description: 'v0', createdByBot: 'b-x' })
  expect(row!.body).not.toContain('than 0')
  // Số saveSkill trả về là bản giữ nội dung TRƯỚC lần sửa: hoàn tác = khôi phục đúng số đó.
  expect((await withTenant(app, u1, (tx) => listSkillRevisions(tx, master, id))).find((r) => r.revision === r1.revision)).toMatchObject({ body: 'than 0', description: 'v0' })
  for (let i = 2; i <= 12; i++) await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, id, name: 'ban-cu', description: `v${i}`, body: `than ${i}` }))
  const revs = await withTenant(app, u1, (tx) => listSkillRevisions(tx, master, id))
  expect(revs.map((r) => r.revision)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
  expect(revs[0]).toMatchObject({ description: 'v11', body: 'than 11', createdByBot: null })
  // Khôi phục bản 5 (nội dung "than 4"): bản đang có ("than 12") thành bản 13.
  const back = await withTenant(app, u1, (tx) => restoreSkillRevision(tx, master, { id, revision: 5 }))
  expect(back.revision).toBe(13)
  expect(await withTenant(app, u1, (tx) => readSkill(tx, master, { id }))).toMatchObject({ body: 'than 4', description: 'v4' })
  expect((await withTenant(app, u1, (tx) => listSkillRevisions(tx, master, id)))[0]).toMatchObject({ revision: 13, body: 'than 12' })
  await expect(withTenant(app, u1, (tx) => restoreSkillRevision(tx, master, { id, revision: 1 }))).rejects.toThrow()
  // Hoàn tác một lần sửa: khôi phục đúng số vừa trả về.
  const edit = await withTenant(app, u1, (tx) => saveSkill(tx, master, { ...base, id, name: 'ban-cu', description: 'sai', body: 'sửa nhầm', revisionBy: { botId: 'b-x' } }))
  await withTenant(app, u1, (tx) => restoreSkillRevision(tx, master, { id, revision: edit.revision }))
  expect(await withTenant(app, u1, (tx) => readSkill(tx, master, { id }))).toMatchObject({ body: 'than 4', description: 'v4' })
  // Người ngoài không thấy bản cũ.
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => listSkillRevisions(tx, master, id))).toEqual([])
})

test('0055 thêm hàng skill_space cho space gốc của mọi skill cũ', async () => {
  const folder = fileURLToPath(new URL('../drizzle', import.meta.url))
  const db0 = await createTestDatabase()
  const { db, pool } = createDb(db0.ownerUrl, 1)
  try {
    const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
    cpSync(folder, old, { recursive: true })
    const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
    const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0055'))
    expect(at).toBeGreaterThan(0)
    journal.entries = journal.entries.slice(0, at)
    writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    await migrate(db, { migrationsFolder: old })
    await db.execute(sql`insert into "user" (id, name, email) values ('minh', 'Minh', 'm@x.vn')`)
    await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
    await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'A', 'minh'), ('s2', 'o1', 'B', 'minh')`)
    await db.execute(sql`insert into skill (id, org_id, space_id, owner_user_id, name, body, source) values ('k1', 'o1', 's1', 'minh', 'mot', 'x', 'taught'), ('k2', 'o1', 's2', 'minh', 'hai', 'x', 'manual')`)
    await migrate(db, { migrationsFolder: folder })
    expect((await db.execute(sql`select skill_id, space_id, org_id from skill_space order by skill_id`)).rows).toEqual([
      { skill_id: 'k1', space_id: 's1', org_id: 'o1' }, { skill_id: 'k2', space_id: 's2', org_id: 'o1' },
    ])
    expect((await db.execute(sql`select all_spaces, source_url from skill where id = 'k1'`)).rows).toEqual([{ all_spaces: false, source_url: null }])
  } finally { await pool.end(); await db0.drop() }
})

test('sửa đồng thời cùng skill: khoá dòng, các bản cũ không đụng số', async () => {
  const base = { spaceId: 's1', ownerUserId: 'u1', name: 'sua-cung-luc', description: 'd', source: 'manual' as const }
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { ...base, body: 'than 0' }))
  const got = await Promise.all([1, 2, 3, 4, 5].map((i) => sys.transaction((tx) => saveSkill(tx, master, { ...base, id, body: `than ${i}` }))))
  expect(got.map((r) => r.revision).sort()).toEqual([1, 2, 3, 4, 5])
})

test('khôi phục bản cũ mang tên đã có skill khác dùng: lỗi rõ, không ghi', async () => {
  const base = { spaceId: 's1', ownerUserId: 'u1', description: 'd', source: 'manual' as const }
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { ...base, name: 'ten-cu', body: 'than cu' }))
  const r = await sys.transaction((tx) => saveSkill(tx, master, { ...base, id, name: 'ten-moi', body: 'than moi' }))
  await sys.transaction((tx) => saveSkill(tx, master, { ...base, name: 'ten-cu', body: 'skill khac' }))
  await expect(sys.transaction((tx) => restoreSkillRevision(tx, master, { id, revision: r.revision }))).rejects.toThrow(SkillNameTaken)
  await expect(sys.transaction((tx) => restoreSkillRevision(tx, master, { id, revision: r.revision }))).rejects.toThrow('Đã có skill khác tên "ten-cu"')
  expect(await sys.transaction((tx) => readSkill(tx, master, { id }))).toMatchObject({ name: 'ten-moi', body: 'than moi' })
})

test('skill công ty: mã hoá khoá công ty (AAD skill:<id>:org:<orgId>), sửa ghi bản cũ AAD công ty, khôi phục, không ghi skill_space', async () => {
  const base = { ownerKind: 'org' as const, orgId: 'o1', spaceId: null, ownerUserId: 'u1', description: 'd', source: 'manual' as const }
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { ...base, name: 'quy-trinh-cong-ty', body: 'than cong ty 0' }))
  const [row] = await sys.select().from(schema.skill).where(eq(schema.skill.id, id))
  expect(row).toMatchObject({ ownerKind: 'org', spaceId: null, orgId: 'o1', mandatory: false, disabledAt: null })
  const ok = await sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))
  expect(open(ok, row!.body, `skill:${id}:org:o1`)).toBe('than cong ty 0')
  expect(await sys.select().from(schema.skillSpace).where(eq(schema.skillSpace.skillId, id))).toEqual([])
  const r1 = await sys.transaction((tx) => saveSkill(tx, master, { ...base, id, name: 'quy-trinh-cong-ty', body: 'than cong ty 1' }))
  const [rev] = await sys.select().from(schema.skillRevision).where(and(eq(schema.skillRevision.skillId, id), eq(schema.skillRevision.revision, r1.revision)))
  expect(open(ok, rev!.body, `skill_revision:${id}:${r1.revision}:org:o1`)).toBe('than cong ty 0')
  expect((await sys.transaction((tx) => listSkillRevisions(tx, master, id)))[0]).toMatchObject({ revision: 1, body: 'than cong ty 0' })
  await sys.transaction((tx) => restoreSkillRevision(tx, master, { id, revision: r1.revision }))
  expect(await sys.transaction((tx) => readSkill(tx, master, { id }))).toMatchObject({ ownerKind: 'org', spaceId: null, body: 'than cong ty 0', departmentIds: [], mandatory: false })
  // Skill công ty không đổi phạm vi qua setSkillScope (đường cá nhân).
  await expect(sys.transaction((tx) => setSkillScope(tx, { id, allSpaces: true, spaceIds: [] }))).rejects.toThrow()
  // Skill công ty thiếu orgId hoặc có spaceId: từ chối.
  await expect(sys.transaction((tx) => saveSkill(tx, master, { ...base, orgId: undefined, name: 'thieu-org', body: 'x' }))).rejects.toThrow()
  await expect(sys.transaction((tx) => saveSkill(tx, master, { ...base, spaceId: 's1', name: 'co-space', body: 'x' }))).rejects.toThrow()
})

test('skill cá nhân giữ nguyên AAD skill:<id>:<spaceId> và trả ownerKind user', async () => {
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'aad-ca-nhan', description: '', body: 'than rieng', source: 'manual' }))
  const [row] = await sys.select().from(schema.skill).where(eq(schema.skill.id, id))
  const [k] = await sys.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1'))
  expect(open(unwrapSpaceKey(master, k!.wrappedKey, 's1'), row!.body, `skill:${id}:s1`)).toBe('than rieng')
  expect(await sys.transaction((tx) => readSkill(tx, master, { id }))).toMatchObject({ ownerKind: 'user', spaceId: 's1', departmentIds: [] })
})

test('khôi phục skill công ty: tên trùng xét theo skill công ty, không theo skill cá nhân của tác giả', async () => {
  const base = { ownerKind: 'org' as const, orgId: 'o1', spaceId: null, ownerUserId: 'u1', description: 'd', source: 'manual' as const }
  const { id } = await sys.transaction((tx) => saveSkill(tx, master, { ...base, name: 'cty-ten-cu', body: 'a' }))
  const r = await sys.transaction((tx) => saveSkill(tx, master, { ...base, id, name: 'cty-ten-moi', body: 'b' }))
  // Skill cá nhân của tác giả cùng tên không chặn khôi phục.
  await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'cty-ten-cu', description: '', body: 'rieng', source: 'manual' }))
  const back = await sys.transaction((tx) => restoreSkillRevision(tx, master, { id, revision: r.revision }))
  expect(back.name).toBe('cty-ten-cu')
  // Skill công ty khác cùng tên thì chặn.
  const r2 = await sys.transaction((tx) => saveSkill(tx, master, { ...base, id, name: 'cty-ten-3', body: 'c' }))
  await sys.transaction((tx) => saveSkill(tx, master, { ...base, name: 'cty-ten-cu', body: 'khac' }))
  await expect(sys.transaction((tx) => restoreSkillRevision(tx, master, { id, revision: r2.revision }))).rejects.toThrow(SkillNameTaken)
})
