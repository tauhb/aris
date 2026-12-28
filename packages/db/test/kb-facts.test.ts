// packages/db/test/kb-facts.test.ts
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFacts, claimFacts, collectionsNeedingRecheck, createDb, deleteFact, KbError, listFacts, newWrappedSpaceKey, queueFacts, runMigrations, schema, updateFact, withTenant, writeVerdict, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u2 = { userId: 'u2', orgId: 'o1' }
const item = (q: string, e = '', k: string[] = []) => ({ question: q, expected: e, keywords: k })
const rawOf = async (id: string) => (await sys.select().from(schema.kbFact).where(eq(schema.kbFact.id, id)))[0]!

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng U2', ownerId: 'u2' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  for (const sp of ['s1', 's2']) await sys.insert(schema.spaceKey).values({ spaceId: sp, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, sp) })
  await sys.insert(schema.kbCollection).values([
    { id: 'K', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'K2', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Quy trình', createdBy: 'u1' },
    { id: 'KX', orgId: 'o1', scope: 'space', spaceId: 's2', name: 'Của U2', createdBy: 'u2' },
    { id: 'KO', orgId: 'o1', scope: 'org', spaceId: null, name: 'Quy chế', orgScope: { all: true, spaceIds: [], departmentIds: [] }, createdBy: 'u1' },
    { id: 'KS', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'RLS', createdBy: 'u1' },
    { id: 'KR', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Kiểm lại', createdBy: 'u1' },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('addFacts mã hoá, listFacts giải mã theo position; vượt 200 thì INVALID', async () => {
  const ids = await addFacts(sys, master, { collectionId: 'K', items: [item('Thử việc bao lâu?', '2 tháng', ['thử việc']), item('Nghỉ phép?')], by: 'u1' })
  expect(ids).toHaveLength(2)
  const raw = await rawOf(ids[0]!)
  expect(raw.question).not.toContain('Thử việc'); expect(raw.expected).not.toContain('tháng'); expect(raw.keywords).not.toContain('thử việc')
  expect(raw.spaceId).toBe('s1'); expect(raw.orgId).toBe('o1')
  const list = await listFacts(sys, master, 'K')
  expect(list[0]).toMatchObject({ id: ids[0], question: 'Thử việc bao lâu?', expected: '2 tháng', keywords: ['thử việc'], status: 'unchecked', verdictBy: null, reason: null, evidence: [], checkedAt: null, position: 0, collectionId: 'K' })
  expect(list[1]).toMatchObject({ question: 'Nghỉ phép?', expected: '', keywords: [], position: 1 })
  // còn 198 chỗ: 199 mục thì vượt, và không ghi gì
  await expect(addFacts(sys, master, { collectionId: 'K', items: Array.from({ length: 199 }, () => item('q')), by: 'u1' })).rejects.toThrow(KbError)
  expect(await listFacts(sys, master, 'K')).toHaveLength(2)
  await expect(addFacts(sys, master, { collectionId: 'K', items: Array.from({ length: 198 }, () => item('q')), by: 'u1' })).resolves.toHaveLength(198)
  await expect(addFacts(sys, master, { collectionId: 'nope', items: [item('q')], by: 'u1' })).rejects.toThrow(KbError)
})

test('bộ công ty: khoá công ty, AAD org; ghi bằng systemDb', async () => {
  const [id] = await addFacts(sys, master, { collectionId: 'KO', items: [item('Quy chế thưởng?', 'Tháng 13')], by: 'u1' })
  const raw = await rawOf(id!)
  expect(raw.spaceId).toBeNull()
  expect((await listFacts(sys, master, 'KO'))[0]).toMatchObject({ question: 'Quy chế thưởng?', expected: 'Tháng 13' })
})

test('updateFact đưa về unchecked; queueFacts → claimFacts → writeVerdict', async () => {
  const [id] = await addFacts(sys, master, { collectionId: 'K2', items: [item('Giờ làm?', '8 giờ', ['giờ'])], by: 'u1' })
  expect(await queueFacts(sys, { collectionId: 'K2', by: 'u1' })).toBe(1)
  const [c] = await claimFacts(sys, master, { limit: 5, leaseMs: 60_000 })
  expect(c).toMatchObject({ id, orgId: 'o1', collectionId: 'K2', spaceId: 's1', question: 'Giờ làm?', expected: '8 giờ', keywords: ['giờ'], by: 'u1', attempts: 1 })
  expect((await rawOf(id!)).status).toBe('checking')
  // đang checking: queueFacts bỏ qua
  expect(await queueFacts(sys, { collectionId: 'K2', by: 'u1' })).toBe(0)
  // lockedUntil lệch thì không ghi
  expect(await writeVerdict(sys, master, { id: id!, lockedUntil: new Date(c!.lockedUntil.getTime() + 1000), status: 'covered', verdictBy: 'keywords', reason: 'x', evidence: [], model: null })).toBe(false)
  const ev = [{ chunkId: 'c1', sourceId: 's', title: 'FAQ', loc: { kind: 'text' } }] as never
  expect(await writeVerdict(sys, master, { id: id!, lockedUntil: c!.lockedUntil, status: 'partial', verdictBy: 'model', reason: 'Chỉ nói một phần', evidence: ev, model: 'm1' })).toBe(true)
  const raw = await rawOf(id!)
  expect(raw.reason).not.toContain('một phần'); expect(raw.lockedUntil).toBeNull(); expect(raw.checkedAt).not.toBeNull(); expect(raw.checkModel).toBe('m1')
  expect(await writeVerdict(sys, master, { id: id!, lockedUntil: c!.lockedUntil, status: 'covered', verdictBy: 'model', reason: 'y', evidence: [], model: null })).toBe(false)
  expect((await listFacts(sys, master, 'K2'))[0]).toMatchObject({ status: 'partial', verdictBy: 'model', reason: 'Chỉ nói một phần', evidence: ev })
  // sửa nội dung: về unchecked, xoá reason/evidence; ca có thể hỏi lại
  await updateFact(sys, master, { id: id!, expected: '7 giờ rưỡi' })
  expect((await listFacts(sys, master, 'K2'))[0]).toMatchObject({ status: 'unchecked', reason: null, evidence: [], verdictBy: null, question: 'Giờ làm?', expected: '7 giờ rưỡi', keywords: ['giờ'] })
  await updateFact(sys, master, { id: id!, keywords: [] })
  expect((await listFacts(sys, master, 'K2'))[0]!.keywords).toEqual([])
  await expect(updateFact(sys, master, { id: 'nope', question: 'a' })).rejects.toThrow(KbError)
  // queue theo ids; xoá
  expect(await queueFacts(sys, { collectionId: 'K2', ids: [id!], by: null })).toBe(1)
  await deleteFact(sys, id!)
  expect(await listFacts(sys, master, 'K2')).toHaveLength(0)
})

test('claimFacts: giữ chỗ hết hạn thì nhận lại; đủ 3 lần thì error; ids lạ collection không lọt', async () => {
  const [id] = await addFacts(sys, master, { collectionId: 'KR', items: [item('Hết hạn?')], by: 'u1' })
  await queueFacts(sys, { collectionId: 'KR', by: 'u1' })
  const now = new Date()
  const a = await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now })
  expect(a.map((x) => x.id)).toEqual([id])
  expect(await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now })).toHaveLength(0)
  const later = new Date(now.getTime() + 5000)
  const b = await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now: later })
  expect(b[0]).toMatchObject({ id, attempts: 2 })
  const later2 = new Date(later.getTime() + 5000)
  const c = await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now: later2 })
  expect(c[0]).toMatchObject({ id, attempts: 3 })
  const later3 = new Date(later2.getTime() + 5000)
  expect(await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now: later3 })).toHaveLength(0)
  // id của bộ khác không lọt vào queueFacts của bộ này
  await expect(queueFacts(sys, { collectionId: 'K2', ids: [id!], by: 'u1' })).resolves.toBe(0)
  const f = (await listFacts(sys, master, 'KR'))[0]!
  expect(f.status).toBe('error'); expect(f.reason).toContain('3 lần')
  // queue lại sau lỗi: đếm lại từ đầu
  await queueFacts(sys, { collectionId: 'KR', by: 'u1' })
  expect((await claimFacts(sys, master, { limit: 5, leaseMs: 1000, now: later3 }))[0]!.attempts).toBe(1)
})

test('collectionsNeedingRecheck chỉ trả bộ có nguồn mới hơn lần kiểm', async () => {
  await sys.insert(schema.kbCollection).values([
    { id: 'R1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'R1', createdBy: 'u1' },
    { id: 'R2', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'R2', createdBy: 'u1' },
    { id: 'R3', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'R3', createdBy: 'u1' },
    { id: 'R4', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'R4 chưa kiểm', createdBy: 'u1' },
  ])
  const checked = new Date(Date.now() - 3_600_000)
  for (const k of ['R1', 'R2', 'R3', 'R4']) {
    const [id] = await addFacts(sys, master, { collectionId: k, items: [item('q ' + k)], by: 'u1' })
    if (k !== 'R4') await sys.update(schema.kbFact).set({ status: 'covered', checkedAt: checked }).where(eq(schema.kbFact.id, id!))
  }
  // R1: nguồn mới xử lý sau lần kiểm; R2: nguồn cũ; R3: nguồn bị xoá (sources_changed_at mới)
  await sys.insert(schema.kbSource).values([
    { id: 'rs1', orgId: 'o1', collectionId: 'R1', spaceId: 's1', kind: 'note', title: 'mới', addedBy: 'u1', processedAt: new Date() },
    { id: 'rs2', orgId: 'o1', collectionId: 'R2', spaceId: 's1', kind: 'note', title: 'cũ', addedBy: 'u1', processedAt: new Date(checked.getTime() - 60_000) },
  ])
  await sys.update(schema.kbCollection).set({ sourcesChangedAt: new Date() }).where(eq(schema.kbCollection.id, 'R3'))
  expect((await collectionsNeedingRecheck(sys, 'o1')).sort()).toEqual(['R1', 'R3'])
  expect(await collectionsNeedingRecheck(sys, 'o-khac')).toEqual([])
})

test('RLS dưới aris_app: thành viên space ghi bộ space; người ngoài không thấy, không ghi; bộ công ty không ghi được', async () => {
  const [id] = await withTenant(app, u1, (tx) => addFacts(tx, master, { collectionId: 'KS', items: [item('Qua RLS?', 'có', ['rls'])], by: 'u1' }))
  expect((await withTenant(app, u1, (tx) => listFacts(tx, master, 'KS'))).some((f) => f.id === id)).toBe(true)
  await withTenant(app, u1, (tx) => updateFact(tx, master, { id: id!, expected: 'vẫn có' }))
  expect(await withTenant(app, u1, (tx) => queueFacts(tx, { collectionId: 'KS', ids: [id!], by: 'u1' }))).toBe(1)
  // u2 không thấy bộ K của space s1
  expect(await withTenant(app, u2, (tx) => listFacts(tx, master, 'KS'))).toEqual([])
  await expect(withTenant(app, u2, (tx) => addFacts(tx, master, { collectionId: 'KS', items: [item('lén')], by: 'u2' }))).rejects.toThrow()
  await expect(withTenant(app, u2, (tx) => updateFact(tx, master, { id: id!, expected: 'sửa lén' }))).rejects.toThrow(KbError)
  await withTenant(app, u2, (tx) => deleteFact(tx, id!))
  expect((await rawOf(id!)).id).toBe(id)
  // bộ công ty: u1 đọc được nhưng không ghi (chỉ systemDb)
  await expect(withTenant(app, u1, (tx) => addFacts(tx, master, { collectionId: 'KO', items: [item('ghi lén')], by: 'u1' }))).rejects.toThrow()
  // aris_app không ghi được cột giữ chỗ và chấm
  for (const col of ['locked_until = now()', 'attempts = 0', 'checked_at = now()', "check_model = 'x'"]) {
    const err = await withTenant(app, u1, (tx) => tx.execute(sql.raw(`update kb_fact set ${col} where id = '${id}'`))).then(() => null, (e: unknown) => e as { cause?: { message?: string } })
    expect(err?.cause?.message).toMatch(/permission denied/)
  }
})
