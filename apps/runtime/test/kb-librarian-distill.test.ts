// apps/runtime/test/kb-librarian-distill.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addNoteSource, createDb, editPage, newWrappedSpaceKey, pageStates, readPage, runMigrations, schema, seal, setBudget, type Db } from '@aris/db'
import { distillCollection, type DistillDeps } from '../src/kb/librarian/distill.ts'
import { KbIngest } from '../src/kb/ingest.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, a: string, b: string
const c1 = { collectionId: 'k1', orgId: 'o1', spaceId: 's1', name: 'Sản phẩm' }
let replies: string[] = []
const sent: Array<{ messages: Array<{ role: string; content: string }>; max_tokens: number }> = []
const fakeFetch = (async (_url: string, init: RequestInit) => {
  sent.push(JSON.parse(String(init.body)))
  const content = replies.shift() ?? '{}'
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const deps = (over: Partial<DistillDeps> = {}): DistillDeps => ({ db, master, fetch: fakeFetch, redact: async () => (x) => x.replaceAll('MK-2026', '[đã che]'), ...over })
const ingestAll = async () => { const k = new KbIngest({ db, master, fetchPage: async () => { throw new Error('không') } }); while ((await k.tick()) > 0) { /* hết hàng */ } }
const topics = (list: Array<{ title: string; sources: string[]; page?: string }>) => JSON.stringify({ topics: list.map((x) => ({ summary: `Về ${x.title}`, ...x })) })
const write = (body: string, conflicts: unknown[] = []) => JSON.stringify({ title: 'Chính sách đổi trả', summary: 'Đổi trả, bảo hành', body, conflicts })
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'lan', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sản phẩm', createdBy: 'lan' })
  a = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Chính sách', body: '## Đổi trả\nĐổi máy trong 7 ngày. Mật khẩu kho MK-2026.', addedBy: 'lan' })).id
  b = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Thông báo', body: '## Đổi trả\nTừ 01/12 đổi máy trong 10 ngày.', addedBy: 'lan' })).id
  await ingestAll()
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => {
  replies = []; sent.length = 0
  await db.delete(schema.kbSource).where(eq(schema.kbSource.kind, 'page'))
  await db.delete(schema.kbLintIssue)
  await db.delete(schema.usageRecord)
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr1/ds-chat' } })
})

test('chưa có model phụ: dừng no_model, không gọi model', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: null })
  expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ stopped: 'no_model', pagesCreated: 0 })
  expect(sent).toEqual([])
})

test('lần đầu: lập chủ đề rồi viết trang có chú thích theo nguồn; mâu thuẫn thành vấn đề lint; sổ dùng kb_librarian', async () => {
  replies = [
    topics([{ title: 'Chính sách đổi trả', sources: ['s1', 's2', 's9'] }]),
    write('## Đổi trả\nĐổi trong 7 ngày [1], từ 01/12 là 10 ngày [2].', [{ a: 1, b: 2, note: '7 hay 10 ngày' }]),
  ]
  const run = await distillCollection(deps(), c1, new Date())
  expect(run).toMatchObject({ pagesCreated: 1, pagesUpdated: 0, proposals: 0, skipped: [], tokensIn: 2000, tokensOut: 400 })
  expect(run.stopped).toBeUndefined()
  // Lời nhắc: khung dữ liệu, đã che bí mật, max_tokens 4096 ở bước viết.
  expect(sent[0]!.messages[1]!.content).toContain('<kb_data note=')
  expect(JSON.stringify(sent)).not.toContain('MK-2026')
  expect(sent[1]!.max_tokens).toBe(4096)
  const [st] = await pageStates(db, master, 'k1')
  const page = (await readPage(db, master, st!.sourceId))!
  expect(page.body).toBe('## Đổi trả\nĐổi trong 7 ngày [^1], từ 01/12 là 10 ngày [^2].')
  expect(page.cites.map((c) => [c.n, c.sourceId, c.loc.heading])).toEqual([[1, a, 'Đổi trả'], [2, b, 'Đổi trả']])
  expect(st!.inputs.map((i) => i.sourceId).sort()).toEqual([a, b].sort())
  const [iss] = await db.select().from(schema.kbLintIssue)
  expect(iss).toMatchObject({ kind: 'conflict', status: 'open' })
  const usage = await db.select().from(schema.usageRecord)
  expect(usage.map((u) => [u.kind, u.botId, u.spaceId])).toEqual([['kb_librarian', 'kb:k1', 's1'], ['kb_librarian', 'kb:k1', 's1']])
})

test('trang không có trích dẫn hợp lệ bị bỏ; JSON hỏng hai lần bị bỏ', async () => {
  replies = [topics([{ title: 'Đổi trả', sources: ['s1'] }, { title: 'Bảo hành', sources: ['s2'] }]), write('Không trích [9].'), 'hỏng', 'vẫn hỏng']
  const run = await distillCollection(deps(), c1, new Date())
  expect(run.pagesCreated).toBe(0)
  expect(run.skipped).toEqual([{ topic: 'Đổi trả', why: 'không có trích dẫn' }, { topic: 'Bảo hành', why: 'model trả JSON hỏng' }])
})

test('nguồn đổi: trang chưa sửa tay được ghi thẳng; trang đã sửa tay thành đề xuất; không lập chủ đề lại khi không có nguồn mới', async () => {
  // Trang dùng cả hai nguồn để lần sau không còn nguồn mới (không lập chủ đề lại).
  replies = [topics([{ title: 'Chính sách đổi trả', sources: ['s1', 's2'] }]), write('Đổi 7 ngày [1].')]
  await distillCollection(deps(), c1, new Date())
  // Giả lập nguồn a đã nạp lại với nội dung khác.
  await db.update(schema.kbSource).set({ contentHash: 'khac' }).where(eq(schema.kbSource.id, a))
  replies = [write('Đổi 7 ngày, có hoá đơn [1].')]
  expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ pagesUpdated: 1, proposals: 0 })
  expect(sent.at(-1)!.messages[1]!.content).toContain('kb_trang_hien_tai')
  const [st] = await pageStates(db, master, 'k1')
  await editPage(db, master, { sourceId: st!.sourceId, body: 'Lan sửa [^1].', baseRevision: st!.revision, by: 'lan' })
  await db.update(schema.kbSource).set({ contentHash: 'khac-nua' }).where(eq(schema.kbSource.id, a))
  replies = [write('Bản mới [1].')]
  expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ pagesUpdated: 0, proposals: 1 })
  // Đề xuất đang chờ có đúng tập nguồn hiện tại: đêm sau không gọi model nữa.
  sent.length = 0
  expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ proposals: 0 })
  expect(sent).toEqual([])
})

test('viết lại trang: bản hiện tại gửi model không còn [^k]; [^k] model chép lại bị bỏ', async () => {
  replies = [topics([{ title: 'Chính sách đổi trả', sources: ['s1', 's2'] }]), write('Đổi 7 ngày [1], 10 ngày [2].')]
  await distillCollection(deps(), c1, new Date())
  await db.update(schema.kbSource).set({ contentHash: 'khac-3' }).where(eq(schema.kbSource.id, a))
  replies = [write('Đổi 7 ngày[^2], có hoá đơn [1].')]
  expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ pagesUpdated: 1 })
  const cur = sent.at(-1)!.messages[1]!.content
  expect(cur).toContain('kb_trang_hien_tai')
  expect(cur).not.toMatch(/\[\^\d+\]/)
  const [st] = await pageStates(db, master, 'k1')
  const page = (await readPage(db, master, st!.sourceId))!
  expect(page.body).toBe('Đổi 7 ngày, có hoá đơn [^1].')
  expect(page.cites).toHaveLength(1)
})

test('đề mục đoạn được che khi gửi model nhưng cites giữ vị trí gốc', async () => {
  const x = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Kho', body: '## Mật khẩu MK-2026\nMở cửa kho lúc 8 giờ.', addedBy: 'lan' })).id
  try {
    await ingestAll()
    replies = [topics([{ title: 'Kho', sources: ['s1', 's2', 's3'] }]), write('Kho mở 8 giờ [1][2][3].')]
    expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ pagesCreated: 1 })
    expect(JSON.stringify(sent)).not.toContain('MK-2026')
    const [st] = await pageStates(db, master, 'k1')
    const page = (await readPage(db, master, st!.sourceId))!
    expect(page.cites.some((c) => c.sourceId === x && c.loc.heading === 'Mật khẩu MK-2026')).toBe(true)
  } finally {
    await db.delete(schema.kbSource).where(eq(schema.kbSource.id, x))
  }
})

test('chạm trần chi tiêu: dừng budget, không gọi model', async () => {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'lan' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
  try {
    expect(await distillCollection(deps(), c1, new Date())).toMatchObject({ stopped: 'budget' })
    expect(sent).toEqual([])
  } finally {
    await db.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, 'o1'))
    await db.delete(schema.budget).where(eq(schema.budget.orgId, 'o1'))
  }
})

test('model lỗi 500 hai lần: dừng error', async () => {
  const failing = (async () => new Response('lỗi', { status: 500 })) as unknown as typeof fetch
  expect(await distillCollection(deps({ fetch: failing }), c1, new Date())).toMatchObject({ stopped: 'error' })
})
