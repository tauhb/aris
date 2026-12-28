import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listChanges, listSuggestions, newWrappedSpaceKey, readMemory, runMigrations, schema, seal, undoBatch, writeMemory, type Db } from '@aris/db'
import { claimDue, MemorySweep, sweepBook, type SweepDeps } from '../src/memory-sweep/sweep.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const lan = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'lan' }
const ny = { spaceId: 's1', scope: 'bot' as const, botId: 'b1', userId: 'ny' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@x.vn' }, { id: 'ny', name: 'Ny', email: 'ny@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values(['lan', 'ny'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.userProfile).values({ userId: 'ny', orgId: 'o1', timezone: 'America/New_York' })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'lan', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' })
})
afterAll(async () => { await end(); await t?.drop() })

let replies: Array<{ status?: number; content?: string }> = []
const sent: unknown[] = []
const fakeFetch = (async (_url: string, init: RequestInit) => {
  sent.push(JSON.parse(String(init.body)))
  const r = replies.shift() ?? { content: '{"ops":[]}' }
  if (r.status && r.status !== 200) return new Response('lỗi', { status: r.status })
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }], usage: { prompt_tokens: 300, completion_tokens: 20 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const changed: unknown[] = []
const deps = (over: Partial<SweepDeps> = {}): SweepDeps => ({
  db, master, fetch: fakeFetch, changed: (s, b) => { changed.push([s, b]) }, redactModel: async () => (x) => x, log: () => {}, ...over,
})
beforeEach(() => { replies = []; sent.length = 0; changed.length = 0 })
const seed = (p: typeof lan, items: Array<{ id: string; text: string; by: string; exp?: string }>) =>
  db.transaction((tx) => writeMemory(tx, master, { ...p, by: 'user:lan', keepMeta: true, change: () => items.map((i) => ({ ...i, at: '2026-11-01T00:00:00.000Z' })) }))
const docId = async (userId: string) => (await db.select().from(schema.memoryDocument).where(eq(schema.memoryDocument.userId, userId)))[0]!

test('claimDue: chỉ sổ đã qua 3 giờ sáng theo giờ sổ; giữ chỗ (swept_at) nên gọi lại không chọn lại; đêm sau mới tới lượt', async () => {
  await seed(lan, [{ id: 'a1', text: 'A', by: 'user:lan' }])
  await seed(ny, [{ id: 'b1x', text: 'B', by: 'user:lan' }])
  const at = (iso: string) => new Date(iso)
  // 19:30Z: Việt Nam 02:30 (chưa tới), New York 14:30 (đã qua 3 giờ).
  expect((await claimDue(db, at('2026-11-24T19:30:00Z'))).map((r) => r.tz)).toEqual(['America/New_York'])
  // 20:05Z: Việt Nam 03:05 ngày 25 tới lượt; New York vừa giữ chỗ 35 phút trước thì không.
  expect((await claimDue(db, at('2026-11-24T20:05:00Z'))).map((r) => r.tz)).toEqual(['Asia/Ho_Chi_Minh'])
  // 16:05Z ngày 25: Việt Nam 23:05 cùng đêm, đã đủ 20 giờ nhưng chưa sang đêm mới thì không (điều chỉnh 1 của plan);
  // New York 11:05 ngày 25, đã sang đêm mới và đủ 20 giờ thì tới lượt.
  expect((await claimDue(db, at('2026-11-25T16:05:00Z'))).map((r) => r.tz)).toEqual(['America/New_York'])
  // 20:05Z ngày 25: Việt Nam 03:05 ngày 26, đêm mới.
  expect((await claimDue(db, at('2026-11-25T20:05:00Z'))).map((r) => r.tz)).toEqual(['Asia/Ho_Chi_Minh'])
})

test('bước 1: xoá mục hết hạn theo giờ sổ, kể cả mục người dặn, nguồn expire; không cần model phụ', async () => {
  await seed(lan, [
    { id: 'km1', text: 'Khuyến mãi 11/11', by: 'user:lan', exp: '2026-11-24' },
    { id: 'km2', text: 'Hội chợ', by: 'review:b1', exp: '2026-11-25' },
    { id: 'za1', text: 'Báo cáo qua Zalo', by: 'user:lan' },
  ])
  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  const d = await docId('lan')
  // 2026-11-24T17:30Z là 00:30 ngày 25 giờ Việt Nam: km1 (hết ngày 24) đã hết hạn, km2 còn.
  const out = await sweepBook(deps(), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-11-24T17:30:00Z'))
  expect(out).toMatchObject({ expired: 1, step2: 'skipped' })
  expect((await db.transaction((tx) => readMemory(tx, master, lan))).items.map((i) => i.id)).toEqual(['km2', 'za1'])
  const b = (await db.transaction((tx) => listChanges(tx, master, lan)))[0]!
  expect([b.source, b.actor, b.ops.map((o) => o.itemId)]).toEqual(['expire', 'system', ['km1']])
  expect(changed).toEqual([['s1', 'b1']])
  expect(sent).toEqual([])
  const after = await docId('lan')
  expect(after.sweptRevision).toBe(after.revision)
  await db.update(schema.orgPolicy).set({ helperModel: 'cr1/ds-chat' }).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('bước 2: mục bot ghi bị xoá (sweep, có lý do và loại); mục người dặn thành đề xuất; usage memory_sweep; sổ không đổi thì không gọi model', async () => {
  await seed(lan, [
    { id: 'cu', text: 'Giờ mở cửa: 8h sáng', by: 'review:b1' },
    { id: 'moi', text: 'Giờ mở cửa: 9h sáng (thay cho 8h)', by: 'review:b1' },
    { id: 'ng1', text: 'Nghỉ trưa 12h', by: 'user:lan' },
    { id: 'ng2', text: 'Nghỉ trưa lúc 12 giờ', by: 'review:b1' },
  ])
  const d = await docId('lan')
  replies = [{ content: '{"ops":[{"giu":"moi","bo":["cu"],"loai":"mau_thuan","ly_do":"Giờ mới thay 8h"},{"giu":"ng2","bo":["ng1"],"loai":"trung","ly_do":"Cùng một ý"}]}' }]
  const out = await sweepBook(deps(), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-11-24T21:00:00Z'))
  expect(out).toMatchObject({ expired: 0, removed: 1, suggested: 1, step2: 'ran' })
  expect((await db.transaction((tx) => readMemory(tx, master, lan))).items.map((i) => i.id)).toEqual(['moi', 'ng1', 'ng2'])
  const b = (await db.transaction((tx) => listChanges(tx, master, lan)))[0]!
  expect(b.source).toBe('sweep')
  expect(b.ops[0]!.body).toMatchObject({ reason: 'Giờ mới thay 8h', issue: 'conflict' })
  expect((await db.transaction((tx) => listSuggestions(tx, master, lan))).map((s) => [s.keep, s.drop])).toEqual([['ng2', ['ng1']]])
  const usage = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'memory_sweep'))
  expect(usage.map((u) => [u.botId, u.model])).toEqual([['b1', 'cr1/ds-chat']])
  // Không đổi gì thêm: đêm sau không gọi model.
  const again = await sweepBook(deps(), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-11-25T21:00:00Z'))
  expect(again.step2).toBe('skipped')
  expect(sent).toHaveLength(1)
})

test('bước 2: model lỗi thì bỏ bước 2 đêm đó, không cập nhật swept_revision; công ty tắt tự nhớ thì không gọi', async () => {
  await seed(lan, [{ id: 'x1', text: 'X một', by: 'review:b1' }, { id: 'x2', text: 'X hai', by: 'review:b1' }])
  const d = await docId('lan')
  replies = [{ status: 500 }]
  const out = await sweepBook(deps(), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-11-26T21:00:00Z'))
  expect(out.step2).toBe('failed')
  const row = await docId('lan')
  expect(row.sweptRevision).not.toBe(row.revision)
  await db.update(schema.orgPolicy).set({ memoryReview: false }).where(eq(schema.orgPolicy.orgId, 'o1'))
  sent.length = 0
  expect((await sweepBook(deps(), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-11-27T21:00:00Z'))).step2).toBe('skipped')
  expect(sent).toEqual([])
  await db.update(schema.orgPolicy).set({ memoryReview: true }).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('MemorySweep.run: một sổ lỗi không chặn sổ khác, lỗi chỉ ghi mã', async () => {
  const logs: string[] = []
  await seed(ny, [{ id: 'n1', text: 'Ny một', by: 'review:b1' }, { id: 'n2', text: 'Ny hai', by: 'review:b1' }])
  // Cả hai sổ đều có ≥ 2 mục và đổi từ lần dọn trước, nên cả hai vào bước 2 (gọi redactModel).
  await db.update(schema.memoryDocument).set({ sweptAt: null, sweptRevision: null })
  let calls = 0
  const redactModel = async () => { if (++calls === 1) throw new Error('hỏng-bí-mật'); return (x: string) => x }
  const s = new MemorySweep(deps({ log: (l) => logs.push(l), redactModel }))
  await s.run({ now: new Date('2026-11-28T21:00:00Z') })
  expect((await db.select().from(schema.memoryDocument)).every((r) => r.sweptAt !== null)).toBe(true)
  expect(logs.every((l) => !l.includes('Giờ mở cửa') && !l.includes('hỏng-bí-mật'))).toBe(true)
  // Đường lỗi đã chạy đúng một lần (log chỉ có id sổ và mã lỗi), sổ còn lại vẫn được dọn (gọi model một lần).
  expect(logs).toHaveLength(1)
  expect(logs[0]).toMatch(/^sổ [0-9a-f-]+: Error$/)
  expect(calls).toBe(2)
  expect(sent).toHaveLength(1)
})

test('F1: trong lúc chờ model phụ người sửa mục bot ghi (thành mục người dặn) và xoá mục giữ: đêm dọn không xoá gì', async () => {
  await seed(lan, [
    { id: 'r1', text: 'Họp thứ hai 9h', by: 'review:b1' }, { id: 'r2', text: 'Họp thứ hai lúc 9 giờ', by: 'review:b1' },
    { id: 'r3', text: 'Ăn trưa 12h', by: 'bot:b1' }, { id: 'r4', text: 'Ăn trưa lúc 12 giờ', by: 'bot:b1' },
  ])
  const d = await docId('lan')
  let release!: () => void, reached!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const asked = new Promise<void>((r) => { reached = r })
  const hanging = (async (url: string, init: RequestInit) => { reached(); await gate; return fakeFetch(url, init) }) as unknown as typeof fetch
  replies = [{ content: '{"ops":[{"giu":"r1","bo":["r2"],"loai":"trung","ly_do":"Cùng ý"},{"giu":"r3","bo":["r4"],"loai":"trung","ly_do":"Cùng ý"}]}' }]
  const run = sweepBook(deps({ fetch: hanging }), d.id, 'Asia/Ho_Chi_Minh', new Date('2026-12-01T21:00:00Z'))
  await asked
  await db.transaction((tx) => writeMemory(tx, master, { ...lan, by: 'user:lan', change: (items) => items.filter((i) => i.id !== 'r3').map((i) => (i.id === 'r2' ? { ...i, text: 'Họp thứ hai lúc 9 giờ, phòng 2' } : i)) }))
  release()
  expect(await run).toMatchObject({ step2: 'ran', removed: 0 })
  const items = (await db.transaction((tx) => readMemory(tx, master, lan))).items
  expect(items.map((i) => [i.id, i.by])).toEqual([['r1', 'review:b1'], ['r2', 'user:lan'], ['r4', 'bot:b1']])
})

test('F2: hoàn tác lô dọn đêm thì các đêm sau model đề xuất lại cùng cặp (cả chiều ngược) cũng không xoá lại', async () => {
  await seed(lan, [{ id: 't1', text: 'Thích trà', by: 'review:b1' }, { id: 't2', text: 'Thích uống trà', by: 'review:b1' }])
  const d = await docId('lan')
  const tz = 'Asia/Ho_Chi_Minh'
  replies = [{ content: '{"ops":[{"giu":"t1","bo":["t2"],"loai":"trung","ly_do":"Cùng ý"}]}' }]
  expect((await sweepBook(deps(), d.id, tz, new Date('2026-12-02T21:00:00Z'))).removed).toBe(1)
  const b = (await db.transaction((tx) => listChanges(tx, master, lan)))[0]!
  expect(b.source).toBe('sweep')
  await db.transaction((tx) => undoBatch(tx, master, { batchId: b.batchId, by: 'user:lan' }))
  replies = [{ content: '{"ops":[{"giu":"t1","bo":["t2"],"loai":"trung","ly_do":"Cùng ý"}]}' }]
  expect(await sweepBook(deps(), d.id, tz, new Date('2026-12-03T21:00:00Z'))).toMatchObject({ step2: 'ran', removed: 0 })
  await db.transaction((tx) => writeMemory(tx, master, { ...lan, by: 'user:lan', change: (items) => [...items, { id: 't3', text: 'Đi làm bằng xe buýt' }] }))
  replies = [{ content: '{"ops":[{"giu":"t2","bo":["t1"],"loai":"trung","ly_do":"Cùng ý"}]}' }]
  expect(await sweepBook(deps(), d.id, tz, new Date('2026-12-04T21:00:00Z'))).toMatchObject({ step2: 'ran', removed: 0 })
  expect((await db.transaction((tx) => readMemory(tx, master, lan))).items.map((i) => i.id)).toEqual(['t1', 't2', 't3'])
})

test('F8: múi giờ người dùng Postgres không nhận được thì claimDue không hỏng cả lượt, sổ đó dùng giờ mặc định', async () => {
  await db.insert(schema.user).values({ id: 'kha', name: 'Kha', email: 'kha@x.vn' })
  await db.insert(schema.member).values({ id: 'm-kha', organizationId: 'o1', userId: 'kha', role: 'member' })
  await db.insert(schema.userProfile).values({ userId: 'kha', orgId: 'o1', timezone: 'Sao_Hoa/Olympus' })
  await seed({ ...lan, userId: 'kha' }, [{ id: 'k1', text: 'Kha một', by: 'user:kha' }])
  await db.update(schema.memoryDocument).set({ sweptAt: null })
  const due = await claimDue(db, new Date('2026-12-10T21:00:00Z'))
  const kha = await docId('kha')
  expect(due.find((r) => r.id === kha.id)?.tz).toBe('Asia/Ho_Chi_Minh')
})

test('sổ của người không còn trong công ty thì không được quét', async () => {
  await db.delete(schema.member).where(eq(schema.member.userId, 'ny'))
  await db.update(schema.memoryDocument).set({ sweptAt: null })
  const due = await claimDue(db, new Date('2026-12-11T21:00:00Z'))
  expect(due.map((r) => r.id)).not.toContain((await docId('ny')).id)
  expect(due.map((r) => r.id)).toContain((await docId('lan')).id)
})
