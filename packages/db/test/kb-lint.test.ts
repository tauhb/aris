// packages/db/test/kb-lint.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addConflict, addNoteSource, createDb, createPage, dismissIssue, linkChecks, lintInputs, listIssues, listReviews, markReviewNotified, newWrappedSpaceKey, openConflicts, readReview,
  resolveIssues, runMigrations, saveLinkCheck, saveReview, schema, syncIssues, withTenant, type Db, type LintFinding,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, s1: string, s2: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const at = (iso: string) => new Date(iso)
// Gọi sau beforeAll (s1 đã có).
const f = (over: Partial<LintFinding> = {}): LintFinding => ({ kind: 'broken_link', dedupeKey: `link:${s1}:h`, subjectId: s1, refs: [s1], detail: 'https://anphat.vn/khuyen-mai-t10', ...over })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  s1 = (await addNoteSource(sys, master, { collectionId: 'k1', title: 'Câu hỏi thường gặp', body: 'Xem [khuyến mãi](https://anphat.vn/khuyen-mai-t10).', addedBy: 'u1' })).id
  s2 = (await addNoteSource(sys, master, { collectionId: 'k1', title: 'Bảng giá', body: 'Giá lẻ.', addedBy: 'u1' })).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.kbLintIssue) })

test('đầu vào lint: nguồn, trang, chữ mục soạn tay và trang', async () => {
  await createPage(sys, master, { collectionId: 'k1', topicKey: 'gia', draft: { title: 'Giá', summary: '', body: 'Giá ở https://anphat.vn/gia[^1].', cites: [{ n: 1, sourceId: s2, loc: {} }], inputs: [{ sourceId: s2, contentHash: 'h' }] } })
  const i = await lintInputs(sys, master, 'k1')
  expect(i.sources.map((s) => s.kind).sort()).toEqual(['note', 'note', 'page'])
  expect(i.pages[0]).toMatchObject({ title: 'Giá', inputs: [{ sourceId: s2, contentHash: 'h' }] })
  expect(i.texts.map((x) => x.text)).toEqual(expect.arrayContaining(['Xem [khuyến mãi](https://anphat.vn/khuyen-mai-t10).', 'Giá ở https://anphat.vn/gia[^1].']))
  await sys.delete(schema.kbSource).where(eq(schema.kbSource.kind, 'page'))
})

test('mở, cập nhật, tự đóng; vấn đề đã bỏ qua không mở lại', async () => {
  expect(await syncIssues(sys, master, { collectionId: 'k1', findings: [f(), f({ kind: 'source_error', dedupeKey: `err:${s2}`, subjectId: s2, refs: [s2], detail: '' })], now: at('2026-11-24T19:00:00Z') })).toEqual({ opened: 2, resolved: 0 })
  const open = await withTenant(app, u1, (tx) => listIssues(tx, master, { collectionId: 'k1' }))
  expect(open.map((x) => [x.kind, x.detail])).toEqual(expect.arrayContaining([['broken_link', 'https://anphat.vn/khuyen-mai-t10'], ['source_error', '']]))
  expect(open.find((x) => x.kind === 'source_error')!.refs).toEqual([{ id: s2, title: 'Bảng giá', kind: 'note' }])
  const link = open.find((x) => x.kind === 'broken_link')!
  await withTenant(app, u1, (tx) => dismissIssue(tx, { id: link.id, by: 'u1' }))
  // Lần sau: link vẫn hỏng (giữ dismissed), nguồn hết lỗi (resolved).
  expect(await syncIssues(sys, master, { collectionId: 'k1', findings: [f()], now: at('2026-11-25T19:00:00Z') })).toEqual({ opened: 0, resolved: 1 })
  expect(await withTenant(app, u1, (tx) => listIssues(tx, master, { collectionId: 'k1' }))).toEqual([])
  expect((await withTenant(app, u1, (tx) => listIssues(tx, master, { collectionId: 'k1', status: 'dismissed' }))).map((x) => x.id)).toEqual([link.id])
  // Vấn đề đã đóng mà gặp lại thì mở lại, tính là mới mở.
  await syncIssues(sys, master, { collectionId: 'k1', findings: [f(), f({ kind: 'source_error', dedupeKey: `err:${s2}`, subjectId: s2, refs: [s2], detail: '' })], now: at('2026-11-26T19:00:00Z') })
  const [again] = await sys.select().from(schema.kbLintIssue).where(eq(schema.kbLintIssue.kind, 'source_error'))
  expect(again).toMatchObject({ status: 'open', firstSeenAt: at('2026-11-26T19:00:00Z'), resolvedAt: null })
})

test('mâu thuẫn: không bị syncIssues đóng; mở lại không tạo trùng; đọc hash để đóng khi nguồn đổi', async () => {
  await addConflict(sys, master, { collectionId: 'k1', pageId: null, a: { sourceId: s2, contentHash: 'h2' }, b: { sourceId: s1, contentHash: 'h1' }, note: 'Đổi trả 7 hay 10 ngày' })
  await addConflict(sys, master, { collectionId: 'k1', pageId: null, a: { sourceId: s1, contentHash: 'h1' }, b: { sourceId: s2, contentHash: 'h2' }, note: 'Đổi trả 7 hay 10 ngày' })
  await syncIssues(sys, master, { collectionId: 'k1', findings: [] })
  const c = await openConflicts(sys, master, 'k1')
  expect(c.length).toBe(1)
  expect(c[0]!.hashes).toEqual({ [s1]: 'h1', [s2]: 'h2' })
  expect((await withTenant(app, u1, (tx) => listIssues(tx, master, { collectionId: 'k1' })))[0]!.detail).toBe('Đổi trả 7 hay 10 ngày')
  await resolveIssues(sys, [c[0]!.id])
  expect(await openConflicts(sys, master, 'k1')).toEqual([])
})

test('nhớ kết quả kiểm link theo công ty', async () => {
  await saveLinkCheck(sys, { orgId: 'o1', urlHash: 'abc', ok: false, status: 404, now: at('2026-11-24T19:00:00Z') })
  await saveLinkCheck(sys, { orgId: 'o1', urlHash: 'abc', ok: true, status: 200, now: at('2026-11-25T19:00:00Z') })
  expect((await linkChecks(sys, 'o1', ['abc', 'zzz'])).get('abc')).toEqual({ ok: true, status: 200, checkedAt: at('2026-11-25T19:00:00Z') })
})

test('review: lưu một lần mỗi tuần, đọc kèm tên hiện hành', async () => {
  const p = (await createPage(sys, master, { collectionId: 'k1', topicKey: 'gia-2', draft: { title: 'Giá bán lẻ', summary: '', body: 'x[^1]', cites: [], inputs: [] } }))!
  await syncIssues(sys, master, { collectionId: 'k1', findings: [f()] })
  const [iss] = await sys.select().from(schema.kbLintIssue)
  const sections = { pages: { created: [p.sourceId, 'da-xoa'], updated: [], humanEdits: 1 }, lint: { open: { broken_link: 1 }, opened: [iss!.id] }, gaps: { n: 4 } }
  const r = await saveReview(sys, { collectionId: 'k1', week: '2026-11-23', sections })
  expect(r.created).toBe(true)
  expect((await saveReview(sys, { collectionId: 'k1', week: '2026-11-23', sections: {} })).created).toBe(false)
  await markReviewNotified(sys, r.id, at('2026-11-30T01:30:00Z'))
  expect((await withTenant(app, u1, (tx) => listReviews(tx, 'k1'))).map((x) => x.week)).toEqual(['2026-11-23'])
  const v = (await withTenant(app, u1, (tx) => readReview(tx, r.id)))!
  expect(v.sections.gaps).toEqual({ n: 4 })
  expect(v.labels).toEqual({ [p.sourceId]: 'Giá bán lẻ', 'da-xoa': null, [iss!.id]: 'Link hỏng · Câu hỏi thường gặp' })
})
