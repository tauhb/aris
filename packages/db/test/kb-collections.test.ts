import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFacts, addNoteSource, archiveCollection, botCollections, createCollection, createOrgCollection, createDb, KbError, listCollections, listOrgCollections, listSources, newWrappedSpaceKey,
  runMigrations, schema, setBotCollections, updateCollection, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  for (const sp of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: sp, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, sp) })
  await sys.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' }, { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u2', name: 'Na' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('tạo bộ space, tên trùng (không phân biệt hoa thường) báo CONFLICT', async () => {
  const { id } = await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))
  expect(id).toBeTruthy()
  await expect(withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'sổ TAY', createdBy: 'u1' }))).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('listCollections: bộ space + bộ công ty trong phạm vi, kèm số nguồn và bot dùng', async () => {
  const { id: kAll } = await createOrgCollection(sys, { orgId: 'o1', name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' })
  await createOrgCollection(sys, { orgId: 'o1', name: 'Chỉ s2', orgScope: { all: false, spaceIds: ['s2'], departmentIds: [] }, createdBy: 'u1' })
  const rows = await withTenant(app, u1, (tx) => listCollections(tx, { spaceId: 's1' }))
  expect(rows.map((r) => r.name).sort()).toEqual(['Quy chế', 'Sổ tay'])
  const all = rows.find((r) => r.id === kAll)!
  expect(all).toMatchObject({ scope: 'org', sources: 0, chunks: 0, bots: [] })
})

test('gán bot: chỉ bộ thấy được; bỏ gán hết thì tắt docs-only', async () => {
  const rows = await withTenant(app, u1, (tx) => listCollections(tx, { spaceId: 's1' }))
  const ids = rows.map((r) => r.id)
  await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: ids }))
  expect((await botCollections(sys, 'b1')).map((c) => c.name).sort()).toEqual(['Quy chế', 'Sổ tay'])
  const [hidden] = await sys.select({ id: schema.kbCollection.id }).from(schema.kbCollection).where(eq(schema.kbCollection.name, 'Chỉ s2'))
  await expect(withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [hidden!.id] }))).rejects.toBeInstanceOf(KbError)
  await sys.update(schema.bot).set({ kbDocsOnly: true }).where(eq(schema.bot.id, 'b1'))
  const r = await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [] }))
  expect(r.docsOnlyOff).toBe(true)
  const [b] = await sys.select({ d: schema.bot.kbDocsOnly }).from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.d).toBe(false)
})

test('botCollections guest: chỉ bộ forGuests; lưu trữ bộ thì bot không thấy nữa', async () => {
  const { id: kg } = await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Cho khách', forGuests: true, createdBy: 'u1' }))
  const rows = await withTenant(app, u1, (tx) => listCollections(tx, { spaceId: 's1' }))
  await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: rows.map((r) => r.id) }))
  expect((await botCollections(sys, 'b1', { guest: true })).map((c) => c.id)).toEqual([kg])
  await sys.update(schema.bot).set({ kbDocsOnly: true }).where(eq(schema.bot.id, 'b1'))
  await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [kg] }))
  const r = await archiveCollection(sys, kg)
  expect(r.docsOnlyOff).toEqual(['b1'])
  expect(await botCollections(sys, 'b1', { guest: true })).toEqual([])
})

test('bot không thấy bộ công ty khi bot ở space ngoài phạm vi', async () => {
  const [k] = await sys.select({ id: schema.kbCollection.id }).from(schema.kbCollection).where(eq(schema.kbCollection.name, 'Chỉ s2'))
  await sys.insert(schema.botKbCollection).values({ botId: 'b1', collectionId: k!.id, orgId: 'o1', spaceId: 's1' })
  expect((await botCollections(sys, 'b1')).some((c) => c.id === k!.id)).toBe(false)
  const { id: k2 } = await createOrgCollection(sys, { orgId: 'o1', name: 'Toàn công ty 2', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' })
  await sys.insert(schema.botKbCollection).values({ botId: 'b2', collectionId: k2, orgId: 'o1', spaceId: 's2' })
  expect((await botCollections(sys, 'b2')).map((c) => c.id)).toEqual([k2])
})

test('người ở cả s1 và s2 không gán được bộ space của s2 cho bot của s1', async () => {
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'member' })
  const { id } = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's2', name: 'Riêng s2', createdBy: 'u1' }))
  await expect(withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [id] }))).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('bộ công ty theo phòng ban: theo phòng ban của chủ bot', async () => {
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kế toán' }, { id: 'd2', orgId: 'o1', name: 'Kinh doanh' }])
  await sys.insert(schema.memberDepartment).values([{ orgId: 'o1', userId: 'u1', departmentId: 'd1' }, { orgId: 'o1', userId: 'u2', departmentId: 'd2' }])
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
  const { id: kd1 } = await createOrgCollection(sys, { orgId: 'o1', name: 'Phòng KT', orgScope: { all: false, spaceIds: [], departmentIds: ['d1'] }, createdBy: 'u1' })
  const { id: kd2 } = await createOrgCollection(sys, { orgId: 'o1', name: 'Phòng KD', orgScope: { all: false, spaceIds: [], departmentIds: ['d2'] }, createdBy: 'u1' })
  await withTenant(app, u1, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [kd1] }))
  expect((await botCollections(sys, 'b1')).map((c) => c.id)).toEqual([kd1])
  // u2 nhìn thấy bộ của d2 nhưng chủ bot b1 (u1) không thuộc d2: từ chối
  await expect(withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => setBotCollections(tx, { botId: 'b1', collectionIds: [kd2] }))).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await sys.insert(schema.botKbCollection).values({ botId: 'b1', collectionId: kd2, orgId: 'o1', spaceId: 's1' })
  expect((await botCollections(sys, 'b1')).some((c) => c.id === kd2)).toBe(false)
})

test('updateCollection giữ ràng buộc hiện nguồn cho khách chỉ khi dành cho khách', async () => {
  const { id } = await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Không khách', createdBy: 'u1' }))
  await withTenant(app, u1, (tx) => updateCollection(tx, id, { showSourcesToGuests: true }))
  const [r] = await sys.select({ v: schema.kbCollection.showSourcesToGuests }).from(schema.kbCollection).where(eq(schema.kbCollection.id, id))
  expect(r!.v).toBe(false)
})

test('listCollections: facts null khi chưa có dữ kiện; đếm covered/partial/missing; openGaps chỉ tính chủ đề mở', async () => {
  const { id } = await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Có số liệu', createdBy: 'u1' }))
  const find = async () => (await withTenant(app, u1, (tx) => listCollections(tx, { spaceId: 's1' }))).find((c) => c.id === id)!
  expect(await find()).toMatchObject({ facts: null, openGaps: 0 })
  const it = (q: string) => ({ question: q, expected: 'đáp', keywords: [] })
  const ids = await addFacts(sys, master, { collectionId: id, items: [it('a'), it('b'), it('c'), it('d'), it('e')], by: 'u1' })
  for (const [i, st] of (['covered', 'covered', 'partial', 'missing'] as const).entries()) await sys.update(schema.kbFact).set({ status: st }).where(eq(schema.kbFact.id, ids[i]!))
  await sys.insert(schema.kbGapTopic).values([
    { id: 'g-open', orgId: 'o1', spaceId: 's1', collectionIds: [id], title: 'x' }, { id: 'g-open2', orgId: 'o1', spaceId: 's1', collectionIds: [id, 'k-khac'], title: 'x' },
    { id: 'g-off', orgId: 'o1', spaceId: 's1', collectionIds: [id], title: 'x', status: 'dismissed' }, { id: 'g-other', orgId: 'o1', spaceId: 's1', collectionIds: ['k-khac'], title: 'x' },
  ])
  expect(await find()).toMatchObject({ facts: { total: 5, covered: 2, partial: 1, missing: 1 }, openGaps: 2 })
})

test('listOrgCollections cũng trả facts và openGaps; listSources trả gapTopicId', async () => {
  const { id } = await createOrgCollection(sys, { orgId: 'o1', name: 'Công ty có số', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' })
  expect((await listOrgCollections(sys, 'o1')).find((c) => c.id === id)).toMatchObject({ facts: null, openGaps: 0 })
  await sys.insert(schema.kbGapTopic).values({ id: 'g-src', orgId: 'o1', spaceId: 's1', collectionIds: [id], title: 'x' })
  expect((await listOrgCollections(sys, 'o1')).find((c) => c.id === id)!.openGaps).toBe(1)
  const { id: sid } = await addNoteSource(sys, master, { collectionId: id, title: 't', body: 'b', addedBy: 'u1', gapTopicId: 'g-src' })
  const { id: sid2 } = await addNoteSource(sys, master, { collectionId: id, title: 't2', body: 'b', addedBy: 'u1' })
  const rows = await listSources(sys, id)
  expect(rows.find((r) => r.id === sid)!.gapTopicId).toBe('g-src'); expect(rows.find((r) => r.id === sid2)!.gapTopicId).toBeNull()
})
