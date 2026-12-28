import { randomBytes } from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addSuggestion, createDb, diffMemory, dismissedPairs, listChanges, listSuggestions, memoryCounts, MemoryError, newWrappedSpaceKey, pruneMemoryChanges, readMemory, resolveSuggestion, reverseBatch,
  runMigrations, schema, undoBatch, withTenant, writeMemory, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }
const mine = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u1' }
const shared = { spaceId: 's1', scope: 'shared' as const }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('diffMemory: thêm, sửa nội dung hoặc hạn, xoá; thêm và gỡ dòng "Đã quên"', () => {
  const before = { items: [{ id: 'a1', text: 'A' }, { id: 'b2', text: 'B' }, { id: 'c3', text: 'C', exp: '2026-12-01' }], forgotten: [{ id: 'q1', topic: 'trà đá' }] }
  const after = { items: [{ id: 'b2', text: 'B mới' }, { id: 'c3', text: 'C', exp: '2026-12-05' }, { id: 'd4', text: 'D' }], forgotten: [{ id: 'q2', topic: 'cà phê' }] }
  expect(diffMemory(before, after)).toEqual([
    { kind: 'remove', itemId: 'a1', before: { id: 'a1', text: 'A' } },
    { kind: 'edit', itemId: 'b2', before: { id: 'b2', text: 'B' }, after: { id: 'b2', text: 'B mới' } },
    { kind: 'edit', itemId: 'c3', before: { id: 'c3', text: 'C', exp: '2026-12-01' }, after: { id: 'c3', text: 'C', exp: '2026-12-05' } },
    { kind: 'add', itemId: 'd4', after: { id: 'd4', text: 'D' } },
    { kind: 'forget_remove', itemId: 'q1', before: { id: 'q1', text: 'trà đá' } },
    { kind: 'forget_add', itemId: 'q2', after: { id: 'q2', text: 'cà phê' } },
  ])
})

test('writeMemory ghi mỗi thao tác một dòng cùng lô: nguồn suy từ by, revision sau khi ghi, thân mã hoá; lô gom đúng, mới trước', async () => {
  const r1 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', change: () => [{ id: 'gio1', text: 'Giờ mở cửa: 8h sáng' }, { id: 'zalo', text: 'Báo cáo qua Zalo' }] }))
  const r2 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...mine, by: 'bot:b1', change: (items) => items.filter((i) => i.id !== 'zalo') }))
  const r3 = await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...mine, by: 'system', source: 'sweep', notes: { gio1: { reason: 'Trùng ý', issue: 'duplicate' } }, change: (items) => items.filter((i) => i.id !== 'gio1') }))
  expect(new Set([r1.batchId, r2.batchId, r3.batchId]).size).toBe(3)
  const rows = await sys.select().from(schema.memoryChange)
  expect(rows).toHaveLength(4)
  expect(rows.every((r) => !r.body.includes('Giờ mở cửa') && !r.body.includes('Zalo'))).toBe(true)
  const batches = await withTenant(app, u1, (tx) => listChanges(tx, master, mine))
  expect(batches.map((b) => [b.source, b.actor, b.undone, b.ops.map((o) => [o.kind, o.itemId])])).toEqual([
    ['sweep', 'system', false, [['remove', 'gio1']]],
    ['bot', 'bot:b1', false, [['remove', 'zalo']]],
    ['user', 'user:u1', false, [['add', 'gio1'], ['add', 'zalo']]],
  ])
  expect(batches[0]!.ops[0]!.body).toEqual({ before: expect.objectContaining({ id: 'gio1', text: 'Giờ mở cửa: 8h sáng' }), reason: 'Trùng ý', issue: 'duplicate' })
  expect(rows.find((r) => r.batchId === r3.batchId)!.revision).toBe(r3.revision)
  expect((await withTenant(app, u1, (tx) => listChanges(tx, master, { ...mine, limit: 1 })))).toHaveLength(1)
})

test('RLS: người khác cùng space không đọc được nhật ký sổ riêng của u1, đọc được nhật ký sổ chung', async () => {
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: () => [{ id: 'quy1', text: 'Quy định nghỉ phép' }] }))
  expect(await withTenant(app, u2, (tx) => tx.select().from(schema.memoryChange))).toEqual(
    expect.not.arrayContaining([expect.objectContaining({ itemId: 'gio1' })]),
  )
  const seen = await withTenant(app, u2, (tx) => tx.select({ itemId: schema.memoryChange.itemId }).from(schema.memoryChange))
  expect(seen.map((r) => r.itemId)).toEqual(['quy1'])
  expect((await withTenant(app, u2, (tx) => listChanges(tx, master, shared))).map((b) => b.ops.map((o) => o.itemId))).toEqual([['quy1']])
})

test('pruneMemoryChanges xoá dòng cũ hơn mốc, giữ dòng mới', async () => {
  const [old] = await sys.select().from(schema.memoryChange).limit(1)
  await sys.update(schema.memoryChange).set({ createdAt: new Date(Date.now() - 91 * 86_400_000) }).where(eq(schema.memoryChange.id, old!.id))
  const before = (await sys.select().from(schema.memoryChange)).length
  expect(await pruneMemoryChanges(sys, new Date(Date.now() - 90 * 86_400_000))).toBe(1)
  expect((await sys.select().from(schema.memoryChange)).length).toBe(before - 1)
  expect((await withTenant(app, u1, (tx) => readMemory(tx, master, mine))).revision).toBeGreaterThan(0)
})

test('listChanges chỉ trả dòng của đúng sổ dù hai sổ chung batchId', async () => {
  const batchId = crypto.randomUUID()
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', batchId, change: (i) => [...i, { id: 'rieng9', text: 'Ghi chú riêng chung lô' }] }))
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...shared, by: 'bot:b1', batchId, source: 'forget', change: (i) => [...i, { id: 'chung9', text: 'Mục chung chung lô' }] }))
  const a = (await withTenant(app, u1, (tx) => listChanges(tx, master, mine))).find((b) => b.batchId === batchId)!
  const b = (await withTenant(app, u1, (tx) => listChanges(tx, master, shared))).find((x) => x.batchId === batchId)!
  expect([a.source, a.ops.map((o) => o.itemId)]).toEqual(['user', ['rieng9']])
  expect([b.source, b.ops.map((o) => o.itemId)]).toEqual(['forget', ['chung9']])
})
test('reverseBatch: đảo từ cuối về đầu; mục đã đổi sau lô thì bỏ qua và đếm', () => {
  const cur = { items: [{ id: 'a1', text: 'A sửa tay' }, { id: 'b2', text: 'B mới', exp: '2026-12-01' }, { id: 'd4', text: 'D' }], forgotten: [{ id: 'q2', topic: 'cà phê' }] }
  const ops = [
    { kind: 'remove' as const, itemId: 'c3', body: { before: { id: 'c3', text: 'C', by: 'user:u1', at: '2026-11-01T00:00:00.000Z' } } },
    { kind: 'edit' as const, itemId: 'b2', body: { before: { id: 'b2', text: 'B' }, after: { id: 'b2', text: 'B mới', exp: '2026-12-01' } } },
    { kind: 'add' as const, itemId: 'a1', body: { after: { id: 'a1', text: 'A' } } },
    { kind: 'add' as const, itemId: 'd4', body: { after: { id: 'd4', text: 'D' } } },
    { kind: 'forget_add' as const, itemId: 'q2', body: { after: { id: 'q2', text: 'cà phê' } } },
    { kind: 'forget_remove' as const, itemId: 'q1', body: { before: { id: 'q1', text: 'trà đá' } } },
  ]
  const r = reverseBatch(cur, ops)
  expect(r.undone).toBe(5)
  expect(r.skipped).toBe(1)
  expect(r.items).toEqual([{ id: 'a1', text: 'A sửa tay' }, { id: 'b2', text: 'B' }, { id: 'c3', text: 'C', by: 'user:u1', at: '2026-11-01T00:00:00.000Z' }])
  expect(r.forgotten).toEqual([{ id: 'q1', topic: 'trà đá' }])
})

test('undoBatch: đảo một lô trên sổ hiện tại bằng một lần ghi nguồn undo; giữ sửa sau; lô đã hoàn tác không hoàn tác lại', async () => {
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u2' }
  await withTenant(app, u2, (tx) => writeMemory(tx, master, { ...p, by: 'user:u2', change: () => [{ id: 'cu00', text: 'Giờ mở cửa: 8h sáng' }, { id: 'moi0', text: 'Giờ mở cửa: 9h sáng' }, { id: 'zalo', text: 'Báo cáo qua Zalo' }] }))
  const sweep = await withTenant(app, u2, (tx) => writeMemory(tx, master, { ...p, by: 'system', source: 'sweep', change: (items) => items.filter((i) => i.id !== 'cu00' && i.id !== 'zalo') }))
  // Người thêm lại "Báo cáo qua Zalo" bằng tay sau lô: hoàn tác không thêm trùng.
  await withTenant(app, u2, (tx) => writeMemory(tx, master, { ...p, by: 'user:u2', change: (items) => [...items, { id: 'za02', text: 'Báo cáo qua Zalo' }] }))
  const r = await withTenant(app, u2, (tx) => undoBatch(tx, master, { batchId: sweep.batchId, by: 'user:u2' }))
  expect([r.undone, r.skipped]).toEqual([1, 1])
  expect(r.state!.items.map((i) => i.id)).toEqual(['moi0', 'za02', 'cu00'])
  const batches = await withTenant(app, u2, (tx) => listChanges(tx, master, p))
  expect(batches[0]!.source).toBe('undo')
  expect(batches.find((b) => b.batchId === sweep.batchId)!.undone).toBe(true)
  const again = await withTenant(app, u2, (tx) => undoBatch(tx, master, { batchId: sweep.batchId, by: 'user:u2' })).catch((e) => e)
  expect(again).toBeInstanceOf(MemoryError)
  expect(again.code).toBe('INVALID')
  const none = await withTenant(app, u2, (tx) => undoBatch(tx, master, { batchId: 'khong-co', by: 'user:u2' })).catch((e) => e)
  expect(none.code).toBe('NOT_FOUND')
  // u1 không thấy lô trong sổ riêng của u2 (RLS): như không có.
  const other = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: batches[0]!.batchId, by: 'user:u1' })).catch((e) => e)
  expect(other.code).toBe('NOT_FOUND')
})

test('đề xuất "Cần xem": không ghi trùng, dismissed không đề xuất lại; drop xoá mục còn tồn tại, keep_both chỉ đổi trạng thái; đếm ở memoryCounts', async () => {
  const p = { spaceId: 's1', scope: 'shared' as const }
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...p, by: 'user:u1', change: (items) => [...items, { id: 'gio8', text: 'Giờ mở cửa: 8h sáng' }, { id: 'gio9', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)' }, { id: 'ngh1', text: 'Nghỉ trưa 12h' }, { id: 'ngh2', text: 'Nghỉ trưa lúc 12 giờ' }] }))
  const doc = (await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared')))[0]!
  const add = (keep: string, drop: string[], issue: 'duplicate' | 'conflict') => withTenant(app, u1, (tx) => addSuggestion(tx, master, { documentId: doc.id, keep, drop, reason: 'Lý do thử', issue }))
  expect(await add('gio9', ['gio8'], 'conflict')).toBe('added')
  expect(await add('gio9', ['gio8'], 'conflict')).toBe('exists')
  expect(await add('ngh1', ['ngh2'], 'duplicate')).toBe('added')
  const list = await withTenant(app, u2, (tx) => listSuggestions(tx, master, p))
  expect(list.map((s) => [s.keep, s.drop, s.reason, s.issue])).toEqual([['gio9', ['gio8'], 'Lý do thử', 'conflict'], ['ngh1', ['ngh2'], 'Lý do thử', 'duplicate']])
  expect((await withTenant(app, u1, (tx) => memoryCounts(tx, master, 'u1'))).pendingShared.get('s1')).toBe(2)
  const dropped = await withTenant(app, u1, (tx) => resolveSuggestion(tx, master, { id: list[0]!.id, documentId: doc.id, action: 'drop', by: 'user:u1' }))
  expect(dropped.state!.items.some((i) => i.id === 'gio8')).toBe(false)
  const kept = await withTenant(app, u1, (tx) => resolveSuggestion(tx, master, { id: list[1]!.id, documentId: doc.id, action: 'keep_both', by: 'user:u1' }))
  expect(kept.state).toBeNull()
  expect(await withTenant(app, u1, (tx) => listSuggestions(tx, master, p))).toEqual([])
  expect(await add('ngh1', ['ngh2'], 'duplicate')).toBe('exists')
  const twice = await withTenant(app, u1, (tx) => resolveSuggestion(tx, master, { id: list[1]!.id, documentId: doc.id, action: 'drop', by: 'user:u1' })).catch((e) => e)
  expect(twice.code).toBe('NOT_FOUND')
})

test('undoBatch lô chung batchId giữa sổ riêng và sổ chung: đảo cả lô, canUndo, gọi lại, hoàn tác riêng từng sổ', async () => {
  const lo = async (id: string) => {
    const batchId = crypto.randomUUID()
    await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...mine, by: 'user:u1', batchId, change: (i) => [...i, { id, text: `Mục riêng ${id}` }] }))
    await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...shared, by: 'bot:b1', batchId, source: 'forget', change: (i) => [...i, { id: `s${id}`, text: `Mục chung ${id}` }] }))
    return batchId
  }
  const ids = async () => ({
    m: (await withTenant(app, u1, (tx) => readMemory(tx, master, mine))).items.map((i) => i.id),
    s: (await withTenant(app, u1, (tx) => readMemory(tx, master, shared))).items.map((i) => i.id),
  })
  const undoneCount = async (book: typeof mine | typeof shared) => (await withTenant(app, u1, (tx) => listChanges(tx, master, { ...book, limit: 100 }))).filter((b) => b.source === 'undo').length
  const docs = await sys.select().from(schema.memoryDocument)
  const mineDoc = docs.find((d) => d.scope === 'bot' && d.botId === 'b1' && d.userId === 'u1')!

  // (a) cả lô: cả hai sổ đảo, mỗi sổ một lần ghi undo.
  const a = await lo('ua01')
  const [m0, s0] = [await undoneCount(mine), await undoneCount(shared)]
  const ra = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: a, by: 'user:u1' }))
  expect([ra.undone, ra.skipped, ra.books.length]).toEqual([2, 0, 2])
  expect((await ids()).m).not.toContain('ua01')
  expect((await ids()).s).not.toContain('sua01')
  expect([await undoneCount(mine) - m0, await undoneCount(shared) - s0]).toEqual([1, 1])
  // (c) gọi lần hai: đã hoàn tác.
  const again = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: a, by: 'user:u1' })).catch((e) => e)
  expect(again.code).toBe('INVALID')

  // (b) canUndo false cho sổ chung: sổ chung bỏ qua (skipped), sổ riêng vẫn đảo; sổ chung chưa đánh dấu nên hoàn tác tiếp được.
  const b = await lo('ub01')
  const rb = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: b, by: 'user:u1', canUndo: (d) => d.scope !== 'shared' }))
  expect([rb.undone, rb.skipped, rb.books.length]).toEqual([1, 1, 1])
  expect((await ids()).m).not.toContain('ub01')
  expect((await ids()).s).toContain('sub01')
  const rb2 = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: b, by: 'user:u1' }))
  expect([rb2.undone, rb2.books.length]).toEqual([1, 1])
  expect((await ids()).s).not.toContain('sub01')

  // (d) hoàn tác riêng sổ riêng bằng documentId, rồi cả lô: sổ chung được đảo.
  const d = await lo('ud01')
  const rd1 = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: d, by: 'user:u1', documentId: mineDoc.id }))
  expect([rd1.undone, rd1.books.length]).toEqual([1, 1])
  expect((await ids()).s).toContain('sud01')
  const rd2 = await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: d, by: 'user:u1' }))
  expect([rd2.undone, rd2.books.length]).toEqual([1, 1])
  expect((await ids()).s).not.toContain('sud01')
  expect((await withTenant(app, u1, (tx) => undoBatch(tx, master, { batchId: d, by: 'user:u1' })).catch((e) => e)).code).toBe('INVALID')
})

test('F3: đề xuất có mục giữ đã mất hoặc mọi mục bỏ đã mất tự đóng (stale) khi ghi sổ; số pending khớp danh sách; stale không chặn đề xuất lại', async () => {
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: (items) => [...items, { id: 'st1', text: 'Sáng mở 7h' }, { id: 'st2', text: 'Sáng mở lúc 7 giờ' }, { id: 'st3', text: 'Sáng mở bảy giờ' }, { id: 'st4', text: 'Chiều đóng 17h' }] }))
  const doc = (await sys.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.scope, 'shared')))[0]!
  const add = (keep: string, drop: string[]) => withTenant(app, u1, (tx) => addSuggestion(tx, master, { documentId: doc.id, keep, drop, reason: 'Trùng', issue: 'duplicate' }))
  await add('st1', ['st2']); await add('st3', ['st2']); await add('st4', ['st3'])
  const pend = async () => ({
    list: (await withTenant(app, u1, (tx) => listSuggestions(tx, master, shared))).map((s) => `${s.keep}>${s.drop.join(',')}`),
    n: (await withTenant(app, u1, (tx) => memoryCounts(tx, master, 'u1'))).pendingShared.get('s1') ?? 0,
  })
  expect(await pend()).toEqual({ list: ['st1>st2', 'st3>st2', 'st4>st3'], n: 3 })
  // "Xoá mục cũ" ở đề xuất đầu xoá st2: đề xuất thứ hai (mọi mục bỏ đã mất) đóng luôn.
  const first = (await withTenant(app, u1, (tx) => listSuggestions(tx, master, shared)))[0]!
  await withTenant(app, u1, (tx) => resolveSuggestion(tx, master, { id: first.id, documentId: doc.id, action: 'drop', by: 'user:u1' }))
  expect(await pend()).toEqual({ list: ['st4>st3'], n: 1 })
  // Người xoá tay mục giữ st4: đề xuất còn lại đóng.
  await withTenant(app, u1, (tx) => writeMemory(tx, master, { ...shared, by: 'user:u1', change: (items) => items.filter((i) => i.id !== 'st4') }))
  expect(await pend()).toEqual({ list: [], n: 0 })
  const states = await sys.select({ itemId: schema.memoryChange.itemId, state: schema.memoryChange.state }).from(schema.memoryChange)
    .where(and(eq(schema.memoryChange.documentId, doc.id), eq(schema.memoryChange.kind, 'suggest'), inArray(schema.memoryChange.itemId, ['st1>st2', 'st3>st2', 'st4>st3'])))
  expect(Object.fromEntries(states.map((s) => [s.itemId, s.state]))).toEqual({ 'st1>st2': 'accepted', 'st3>st2': 'stale', 'st4>st3': 'stale' })
  // stale khác dismissed: cùng cặp được đề xuất lại (id 4 ký tự có thể được dùng lại cho mục khác).
  expect(await add('st3', ['st2'])).toBe('added')
  await sys.update(schema.memoryChange).set({ state: 'stale' }).where(and(eq(schema.memoryChange.documentId, doc.id), eq(schema.memoryChange.itemId, 'st3>st2'), eq(schema.memoryChange.state, 'pending')))
})

test('F2: hoàn tác lô dọn đêm ghi khoá cặp (giữ, bỏ) dismissed; lô khác không ghi', async () => {
  const p = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'u2' }
  await withTenant(app, u2, (tx) => writeMemory(tx, master, { ...p, by: 'bot:b1', change: (items) => [...items, { id: 'sw1', text: 'Thích trà' }, { id: 'sw2', text: 'Thích uống trà' }, { id: 'sw3', text: 'Thích trà nóng' }] }))
  const swept = await withTenant(app, u2, (tx) => writeMemory(tx, master, {
    ...p, by: 'system', source: 'sweep', keepMeta: true, notes: { sw2: { reason: 'Trùng', issue: 'duplicate', keep: 'sw1' }, sw3: { reason: 'Trùng', issue: 'duplicate', keep: 'sw1' } },
    change: (items) => items.filter((i) => i.id !== 'sw2' && i.id !== 'sw3'),
  }))
  const b = (await withTenant(app, u2, (tx) => listChanges(tx, master, p))).find((x) => x.batchId === swept.batchId)!
  expect(b.ops.map((o) => o.body.keep)).toEqual(['sw1', 'sw1'])
  const doc = (await sys.select().from(schema.memoryDocument).where(and(eq(schema.memoryDocument.scope, 'bot'), eq(schema.memoryDocument.userId, 'u2'))))[0]!
  expect(await withTenant(app, u2, (tx) => dismissedPairs(tx, doc.id))).toEqual(new Set())
  await withTenant(app, u2, (tx) => undoBatch(tx, master, { batchId: swept.batchId, by: 'user:u2' }))
  expect(await withTenant(app, u2, (tx) => dismissedPairs(tx, doc.id))).toEqual(new Set(['sw1>sw2', 'sw1>sw3']))
  expect((await withTenant(app, u2, (tx) => readMemory(tx, master, p))).items.map((i) => i.id).filter((id) => id.startsWith('sw')).sort()).toEqual(['sw1', 'sw2', 'sw3'])
  // Hoàn tác lô thường (không phải dọn đêm) không ghi khoá.
  const plain = await withTenant(app, u2, (tx) => writeMemory(tx, master, { ...p, by: 'user:u2', change: (items) => items.filter((i) => i.id !== 'sw3') }))
  await withTenant(app, u2, (tx) => undoBatch(tx, master, { batchId: plain.batchId, by: 'user:u2' }))
  expect((await withTenant(app, u2, (tx) => dismissedPairs(tx, doc.id))).size).toBe(2)
})
