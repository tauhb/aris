// apps/runtime/test/kb-librarian-lint.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addConflict, addNoteSource, createDb, createPage, newWrappedSpaceKey, runMigrations, schema, sha256, type Db } from '@aris/db'
import { extractLinks } from '../src/kb/librarian/links.ts'
import { lintCollection, type LintDeps } from '../src/kb/librarian/lint.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, faq: string, gia: string
const c1 = { collectionId: 'k1', orgId: 'o1' }
const day = (n: number) => new Date(`2026-11-${String(n).padStart(2, '0')}T19:00:00Z`)
let bad = new Set<string>()
const calls: string[] = []
const deps = (): LintDeps => ({ db, master, checkLink: async (url) => { calls.push(url); return bad.has(url) ? { ok: false, status: 404 } : { ok: true, status: 200 } } })
const issues = () => db.select().from(schema.kbLintIssue).where(eq(schema.kbLintIssue.collectionId, 'k1'))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  faq = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Câu hỏi thường gặp', body: 'Xem [khuyến mãi](https://anphat.vn/khuyen-mai-t10) và https://anphat.vn/bao-hanh.', addedBy: 'u1' })).id
  gia = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Bảng giá', body: 'Giá lẻ.', addedBy: 'u1' })).id
  await db.update(schema.kbSource).set({ status: 'ready', contentHash: 'hf' }).where(eq(schema.kbSource.id, faq))
  await db.update(schema.kbSource).set({ status: 'ready', contentHash: 'hg' }).where(eq(schema.kbSource.id, gia))
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { bad = new Set(); calls.length = 0; await db.delete(schema.kbLintIssue); await db.delete(schema.kbLinkCheck); await db.delete(schema.kbSource).where(eq(schema.kbSource.kind, 'page')) })

test('lấy link: Markdown và đường dẫn trần, bỏ dấu câu cuối, bỏ trùng', () => {
  expect(extractLinks('Xem [a](https://x.vn/a) và https://x.vn/b. Lại https://x.vn/a, còn ftp://x.vn thì không.')).toEqual(['https://x.vn/a', 'https://x.vn/b'])
})

test('link hỏng mở vấn đề; nhớ 7 ngày nên ngày sau không gọi lại; hết 7 ngày thì kiểm lại; sửa xong thì tự đóng', async () => {
  bad.add('https://anphat.vn/khuyen-mai-t10')
  expect(await lintCollection(deps(), c1, day(20))).toMatchObject({ opened: 1, checked: 2 })
  const [i] = await issues()
  expect(i).toMatchObject({ kind: 'broken_link', subjectId: faq, dedupeKey: `link:${faq}:${sha256('https://anphat.vn/khuyen-mai-t10')}` })
  calls.length = 0
  expect(await lintCollection(deps(), c1, day(21))).toMatchObject({ opened: 0, checked: 0 })
  expect(calls).toEqual([])
  expect((await issues())[0]!.status).toBe('open')
  bad.clear()
  expect(await lintCollection(deps(), c1, day(28))).toMatchObject({ checked: 2, resolved: 1 })
})

test('tối đa 50 link mỗi ngày, ưu tiên link chưa kiểm', async () => {
  const many = Array.from({ length: 60 }, (_, i) => `https://anphat.vn/p${i}`).join(' ')
  const id = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Nhiều link', body: many, addedBy: 'u1' })).id
  expect((await lintCollection(deps(), c1, day(20))).checked).toBe(50)
  expect((await lintCollection(deps(), c1, day(21))).checked).toBe(12)
  await db.delete(schema.kbSource).where(eq(schema.kbSource.id, id))
})

test('trang cũ hơn nguồn, nguồn đã xoá, nguồn lỗi quá 3 ngày, nguồn trùng', async () => {
  const p = (await createPage(db, master, { collectionId: 'k1', topicKey: 'gia', draft: { title: 'Giá', summary: '', body: 'Giá[^1][^2].', cites: [{ n: 1, sourceId: gia, loc: {} }, { n: 2, sourceId: 'da-xoa', loc: {} }], inputs: [{ sourceId: gia, contentHash: 'cu' }] } }))!
  const dup = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Bảng giá (bản sao)', body: 'Giá lẻ.', addedBy: 'u1' })).id
  await db.update(schema.kbSource).set({ status: 'ready', contentHash: 'hg' }).where(eq(schema.kbSource.id, dup))
  const err = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Tờ rơi', body: 'x', addedBy: 'u1' })).id
  await db.update(schema.kbSource).set({ status: 'error', error: 'Tệp hỏng', createdAt: day(10) }).where(eq(schema.kbSource.id, err))
  await lintCollection(deps(), c1, day(20))
  const kinds = (await issues()).map((x) => [x.kind, x.subjectId]).sort()
  expect(kinds).toEqual([['duplicate', gia], ['missing_source', p.sourceId], ['source_error', err], ['stale', p.sourceId]].sort())
  await db.delete(schema.kbSource).where(eq(schema.kbSource.id, dup))
  await db.delete(schema.kbSource).where(eq(schema.kbSource.id, err))
})

test('mâu thuẫn tự đóng khi một nguồn đổi nội dung', async () => {
  await addConflict(db, master, { collectionId: 'k1', pageId: null, a: { sourceId: faq, contentHash: 'hf' }, b: { sourceId: gia, contentHash: 'hg' }, note: 'x' })
  await lintCollection(deps(), c1, day(20))
  expect((await issues()).find((x) => x.kind === 'conflict')!.status).toBe('open')
  await db.update(schema.kbSource).set({ contentHash: 'hg2' }).where(eq(schema.kbSource.id, gia))
  await lintCollection(deps(), c1, day(21))
  expect((await issues()).find((x) => x.kind === 'conflict')!.status).toBe('resolved')
  await db.update(schema.kbSource).set({ contentHash: 'hg' }).where(eq(schema.kbSource.id, gia))
})

test('huỷ giữa lúc kiểm link: không lưu kết quả, không mở link hỏng', async () => {
  const ac = new AbortController()
  const d: LintDeps = { db, master, signal: ac.signal, checkLink: async () => { ac.abort(); throw new Error('aborted') } }
  expect(await lintCollection(d, c1, day(20))).toMatchObject({ opened: 0, checked: 0 })
  expect((await issues()).filter((x) => x.kind === 'broken_link')).toEqual([])
  expect((await db.select().from(schema.kbLinkCheck)).length).toBe(0)
})
