// packages/db/test/kb-pages.test.ts
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  commitLibrarianPage, createCollection, createDb, createPage, decideProposal, deletePage, editPage, finishSource, listKbPages, listProposals, listPageRevisions, listSources,
  newWrappedSpaceKey, pageStates, PAGE_CHANGED, readPage, readProposal, readRevision, releasePage, restorePageRevision, runMigrations, schema, searchKb, sourceOutlines, withTenant,
  addNoteSource, claimSources, type Db, type PageDraft,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string, src1: string, src2: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const draft = (over: Partial<PageDraft> = {}): PageDraft => ({
  title: 'Chính sách đổi trả', summary: 'Đổi trả và bảo hành', body: '## Đổi trả\nĐổi trong 7 ngày[^1].', cites: [{ n: 1, sourceId: src1, loc: { heading: 'Điều kiện' } }],
  inputs: [{ sourceId: src1, contentHash: 'h1' }], ...over,
})
/** Nạp xong một nguồn soạn tay với một đoạn, hash cho trước (bỏ qua runtime). */
async function ready(id: string, hash: string, text: string, heading?: string) {
  const [c] = (await claimSources(sys, { limit: 1, leaseMs: 60_000 })).filter((x) => x.id === id)
  await finishSource(sys, master, { source: c!, contentHash: hash, embedModel: null, chunks: [{ text, indexText: text, loc: heading ? { heading } : {}, embedding: null }] })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
  src1 = (await addNoteSource(sys, master, { collectionId: kid, title: 'Chính sách.docx', body: 'x', addedBy: 'u1' })).id
  src2 = (await addNoteSource(sys, master, { collectionId: kid, title: 'Bảng giá', body: 'y', addedBy: 'u1' })).id
  await ready(src1, 'h1', 'Khách được đổi trả trong 7 ngày.', 'Điều kiện')
  await ready(src2, 'h2', 'Giá lẻ 4,9 triệu.')
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.kbSource).where(eq(schema.kbSource.kind, 'page')) })

test('tạo trang: nguồn kind page chờ nạp, bản 1 của Thủ thư, đầu vào có hash; chủ đề trùng thì null', async () => {
  const r = await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() })
  const [s] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, r!.sourceId))
  expect(s).toMatchObject({ kind: 'page', status: 'pending', addedBy: 'librarian', mime: 'text/markdown', title: 'Chính sách đổi trả' })
  expect(await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() })).toBeNull()
  const v = await withTenant(app, u1, (tx) => readPage(tx, master, r!.sourceId))
  expect(v).toMatchObject({ body: '## Đổi trả\nĐổi trong 7 ngày[^1].', revision: 1, humanEditedAt: null, stale: false, proposal: null })
  expect(v!.cites).toEqual([{ n: 1, sourceId: src1, loc: { heading: 'Điều kiện' }, title: 'Chính sách.docx' }])
  expect((await withTenant(app, u1, (tx) => listPageRevisions(tx, r!.sourceId))).map((x) => [x.revision, x.author])).toEqual([[1, 'librarian']])
  // Bảng nguồn 6a không liệt kê trang.
  expect((await withTenant(app, u1, (tx) => listSources(tx, kid))).map((x) => x.kind)).toEqual(['note', 'note'])
})

test('ghi thẳng khi chưa ai sửa; đề xuất stale khi đã sửa tay; conflict khi bản đổi trong lúc chờ', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() }))!
  expect(await commitLibrarianPage(sys, master, { sourceId, baseRevision: 1, draft: draft({ body: 'Đổi trong 10 ngày[^1].', inputs: [{ sourceId: src1, contentHash: 'h1b' }] }) })).toEqual({ kind: 'written', revision: 2 })
  const [s] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, sourceId))
  expect(s!.status).toBe('pending')
  await withTenant(app, u1, (tx) => editPage(tx, master, { sourceId, body: 'Hà sửa[^1].', baseRevision: 2, by: 'u1' }))
  const r = await commitLibrarianPage(sys, master, { sourceId, baseRevision: 3, draft: draft({ body: 'Thủ thư viết lại[^1].' }) })
  expect(r).toMatchObject({ kind: 'proposed', reason: 'stale' })
  // Bản đã là 3 mà Thủ thư đọc bản 2: conflict, đề xuất mới thay đề xuất cũ.
  const r2 = await commitLibrarianPage(sys, master, { sourceId, baseRevision: 2, draft: draft({ body: 'Lần khác[^1].' }) })
  expect(r2).toMatchObject({ kind: 'proposed', reason: 'conflict' })
  const rows = await sys.select({ status: schema.kbPageProposal.status }).from(schema.kbPageProposal).where(eq(schema.kbPageProposal.pageId, sourceId)).orderBy(schema.kbPageProposal.createdAt)
  expect(rows.map((x) => x.status)).toEqual(['superseded', 'pending'])
  expect((await withTenant(app, u1, (tx) => readPage(tx, master, sourceId)))!.body).toBe('Hà sửa[^1].')
})

test('sửa trang với baseRevision sai thì CONFLICT; trả lại cho Thủ thư thì ghi thẳng lại được', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() }))!
  await expect(withTenant(app, u1, (tx) => editPage(tx, master, { sourceId, body: 'x', baseRevision: 7, by: 'u1' }))).rejects.toMatchObject({ code: 'CONFLICT' })
  await withTenant(app, u1, (tx) => editPage(tx, master, { sourceId, title: 'Đổi trả (Hà)', body: 'Hà sửa.', baseRevision: 1, by: 'u1', note: 'Bỏ ý cũ' }))
  const v = (await withTenant(app, u1, (tx) => readPage(tx, master, sourceId)))!
  expect(v).toMatchObject({ title: 'Đổi trả (Hà)', revision: 2, humanEditedByName: 'Hà' })
  await withTenant(app, u1, (tx) => releasePage(tx, sourceId))
  expect(await commitLibrarianPage(sys, master, { sourceId, baseRevision: 2, draft: draft() })).toEqual({ kind: 'written', revision: 3 })
})

test('khôi phục bản cũ tạo bản mới, coi như sửa tay; giữ 50 bản', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() }))!
  for (let i = 0; i < 55; i++) await commitLibrarianPage(sys, master, { sourceId, baseRevision: i + 1, draft: draft({ body: `Bản ${i + 2}[^1].` }) })
  const revs = await withTenant(app, u1, (tx) => listPageRevisions(tx, sourceId))
  expect(revs.length).toBe(50)
  expect(revs[0]!.revision).toBe(56)
  const old = revs.find((x) => x.revision === 10)!
  expect((await withTenant(app, u1, (tx) => readRevision(tx, master, old.id)))!.body).toBe('Bản 10[^1].')
  expect(await withTenant(app, u1, (tx) => restorePageRevision(tx, master, { id: old.id, by: 'u1' }))).toEqual({ revision: 57 })
  const v = (await withTenant(app, u1, (tx) => readPage(tx, master, sourceId)))!
  expect(v.body).toBe('Bản 10[^1].')
  expect(v.humanEditedAt).not.toBeNull()
  expect((await withTenant(app, u1, (tx) => listPageRevisions(tx, sourceId)))[0]!.note).toBe('Khôi phục bản 10')
})

test('nhận đề xuất: hỏi xác nhận khi trang đã đổi, ghi bản mới, cập nhật đầu vào; từ chối thì không đề xuất lại cùng nguồn', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() }))!
  await withTenant(app, u1, (tx) => editPage(tx, master, { sourceId, body: 'Hà sửa.', baseRevision: 1, by: 'u1' }))
  const p = await commitLibrarianPage(sys, master, { sourceId, baseRevision: 2, draft: draft({ body: 'Đề xuất[^1].', inputs: [{ sourceId: src1, contentHash: 'h1' }] }) })
  if (p.kind !== 'proposed') throw new Error('phải là đề xuất')
  expect((await withTenant(app, u1, (tx) => listProposals(tx, kid))).map((x) => x.pageTitle)).toEqual(['Chính sách đổi trả'])
  await withTenant(app, u1, (tx) => editPage(tx, master, { sourceId, body: 'Hà sửa lần hai.', baseRevision: 2, by: 'u1' }))
  expect((await withTenant(app, u1, (tx) => readProposal(tx, master, p.proposalId)))).toMatchObject({ changed: true, baseRevision: 2, currentRevision: 3, current: { body: 'Hà sửa lần hai.' } })
  await expect(withTenant(app, u1, (tx) => decideProposal(tx, master, { id: p.proposalId, accept: true, by: 'u1' }))).rejects.toThrow(PAGE_CHANGED)
  expect(await withTenant(app, u1, (tx) => decideProposal(tx, master, { id: p.proposalId, accept: true, by: 'u1', confirmChanged: true }))).toEqual({ status: 'accepted', revision: 4 })
  const v = (await withTenant(app, u1, (tx) => readPage(tx, master, sourceId)))!
  expect(v).toMatchObject({ body: 'Đề xuất[^1].', proposal: null })
  expect(v.humanEditedAt).not.toBeNull()
  // Từ chối: cùng chữ ký đầu vào thì bỏ qua; nguồn đổi tiếp thì đề xuất lại.
  const q = await commitLibrarianPage(sys, master, { sourceId, baseRevision: 4, draft: draft({ inputs: [{ sourceId: src1, contentHash: 'h1c' }] }) })
  if (q.kind !== 'proposed') throw new Error('phải là đề xuất')
  await withTenant(app, u1, (tx) => decideProposal(tx, master, { id: q.proposalId, accept: false, by: 'u1' }))
  expect(await commitLibrarianPage(sys, master, { sourceId, baseRevision: 4, draft: draft({ inputs: [{ sourceId: src1, contentHash: 'h1c' }] }) })).toMatchObject({ kind: 'skipped' })
  expect(await commitLibrarianPage(sys, master, { sourceId, baseRevision: 4, draft: draft({ inputs: [{ sourceId: src1, contentHash: 'h1d' }] }) })).toMatchObject({ kind: 'proposed' })
})

test('xoá trang thêm chủ đề vào danh sách đã xoá', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() }))!
  expect(await withTenant(app, u1, (tx) => deletePage(tx, sourceId))).toEqual({ collectionId: kid, topicKey: 'doi-tra' })
  const [l] = await sys.select().from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, kid))
  expect(l!.dismissedTopics).toEqual(['doi-tra'])
  expect((await sys.select().from(schema.kbPage)).length).toBe(0)
})

test('danh sách trang, trạng thái trang cho runtime: cũ hơn nguồn, đề xuất cuối', async () => {
  const { sourceId } = (await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft({ inputs: [{ sourceId: src1, contentHash: 'h0' }, { sourceId: src2, contentHash: 'h2' }] }) }))!
  const [item] = await withTenant(app, u1, (tx) => listKbPages(tx, kid))
  expect(item).toMatchObject({ sourceId, stale: true, hasProposal: false, sourceCount: 2, humanEdited: false })
  const [st] = await pageStates(sys, master, kid)
  expect(st).toMatchObject({ sourceId, topicKey: 'doi-tra', revision: 1, summary: 'Đổi trả và bảo hành', lastProposal: null })
  expect(st!.inputs).toEqual(expect.arrayContaining([{ sourceId: src1, contentHash: 'h0', current: 'h1' }, { sourceId: src2, contentHash: 'h2', current: 'h2' }]))
})

test('mục lục nguồn: chỉ nguồn sẵn sàng khác trang, đề mục khác nhau, 200 ký tự đầu', async () => {
  await createPage(sys, master, { collectionId: kid, topicKey: 'doi-tra', draft: draft() })
  const o = await sourceOutlines(sys, master, kid)
  expect(o.map((x) => [x.title, x.contentHash, x.headings, x.lead])).toEqual([
    ['Chính sách.docx', 'h1', ['Điều kiện'], 'Khách được đổi trả trong 7 ngày.'],
    ['Bảng giá', 'h2', [], 'Giá lẻ 4,9 triệu.'],
  ])
})

test('searchKb giới hạn theo nguồn và trả sourceKind', async () => {
  // "đổi trả giá lẻ": mỗi nguồn khớp 2 trong 4 từ nên không lọc thì cả hai cùng trúng.
  expect((await searchKb(sys, master, { collectionIds: [kid], query: 'đổi trả giá lẻ' })).hits.length).toBe(2)
  const r = await searchKb(sys, master, { collectionIds: [kid], query: 'đổi trả giá lẻ', sourceIds: [src2] })
  expect(r.hits.map((h) => [h.sourceId, h.sourceKind])).toEqual([[src2, 'note']])
})
