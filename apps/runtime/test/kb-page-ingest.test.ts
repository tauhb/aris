import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addNoteSource, createDb, createPage, newWrappedSpaceKey, runMigrations, schema, searchKb, sourceChunks, type Db, type KbHit } from '@aris/db'
import { hitLabel } from '../src/kb/calls.ts'
import { CitationBook } from '../src/kb/citations.ts'
import { extractSource } from '../src/kb/extract.ts'
import { KbIngest } from '../src/kb/ingest.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
})
afterAll(async () => { await end(); await t?.drop() })

test('trích chữ trang: bỏ chú thích, hash theo chữ gốc', async () => {
  const r = await extractSource({ kind: 'page', mime: 'text/markdown', title: 'Đổi trả', body: '## Đổi trả\nĐổi trong 7 ngày[^1].' }, { fetchPage: async () => { throw new Error('không gọi') } })
  expect(r.sections.map((s) => s.text)).toEqual(['## Đổi trả\nĐổi trong 7 ngày.'])
  expect(r.hashInput.toString()).toBe('## Đổi trả\nĐổi trong 7 ngày[^1].')
})

test('nạp trang Thủ thư viết: đoạn không còn [^k], tìm thấy với sourceKind page, usage không gắn người', async () => {
  const src = (await addNoteSource(db, master, { collectionId: 'k1', title: 'Chính sách', body: 'x', addedBy: 'u1' })).id
  const { sourceId } = (await createPage(db, master, { collectionId: 'k1', topicKey: 'doi-tra', draft: { title: 'Đổi trả', summary: '', body: '## Đổi trả\nKhách đổi máy trong 7 ngày[^1].', cites: [{ n: 1, sourceId: src, loc: {} }], inputs: [] } }))!
  const k = new KbIngest({ db, master, fetchPage: async () => { throw new Error('không gọi') } })
  while ((await k.tick()) > 0) { /* nạp hết hàng */ }
  const [p] = await db.select().from(schema.kbSource).where(eq(schema.kbSource.id, sourceId))
  expect(p).toMatchObject({ status: 'ready_lexical', chunkCount: 1 })
  expect((await sourceChunks(db, master, { sourceId })).items[0]!.text).not.toContain('[^1]')
  const hit = (await searchKb(db, master, { collectionIds: ['k1'], query: 'đổi máy 7 ngày' })).hits.find((h) => h.sourceId === sourceId)!
  expect(hit.sourceKind).toBe('page')
  expect(hitLabel(hit)).toBe('Trang wiki · Đổi trả')
  expect(hitLabel({ title: 'Bảng giá.xlsx', sourceKind: 'file' })).toBe('Bảng giá.xlsx')
})

test('sổ trích dẫn đánh dấu đoạn của trang', () => {
  const book = new CitationBook()
  const hit = (sourceKind: KbHit['sourceKind']): KbHit => ({ chunkId: `c-${sourceKind}`, sourceId: `s-${sourceKind}`, collectionId: 'k1', title: 'T', loc: {}, text: 'x', score: 1, via: 'lexical', similarity: null, sourceKind })
  book.assign('r1', [hit('page'), hit('note')])
  const { card } = book.finalize('r1', 'A [1] B [2]')
  expect(card!.items.map((i) => i.page ?? false)).toEqual([true, false])
})
