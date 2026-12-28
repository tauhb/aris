import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, logKbSearch, newWrappedSpaceKey, runMigrations, schema, type Db } from '@aris/db'
import { randomBytes } from 'node:crypto'
import { CitationBook, citeAndMark } from '../src/kb/citations.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const hit = { chunkId: 'ch1', sourceId: 's', collectionId: 'c', title: 'Sổ tay', sourceKind: 'file' as const, loc: {}, text: 't', score: 1, via: 'lexical' as const, similarity: null }
/** Chờ ghi nền xong: poll tới 2 giây cho tới khi điều kiện đúng. */
const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 40 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 50)) }
const cited = async (runId: string) => (await db.select({ c: schema.kbSearchLog.answerCited }).from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, runId)))[0]?.c

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); db = s.db; end = () => s.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  for (const runId of ['r-yes', 'r-no', 'r-none', 'r-multi']) await logKbSearch(db, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId, query: 'q', collectionIds: [], hits: 1, topSimilarity: null, guest: false })
})
afterAll(async () => { await end?.(); await t?.drop() })

test('finalize ghi answer_cited=true khi có trích, false khi không; lượt không gọi kb_search không ghi gì', async () => {
  const book = new CitationBook()
  const cite = citeAndMark(book, db)
  book.assign('r-yes', [hit]); book.assign('r-no', [hit])
  expect(cite('r-yes', 'Theo sổ tay [1].').card).not.toBeNull()
  expect(cite('r-no', 'Không trích.').card).toBeNull()
  expect(cite('r-none', 'Trả lời khác [1].')).toEqual({ text: 'Trả lời khác [1].', card: null })
  await until(async () => (await cited('r-yes')) === true && (await cited('r-no')) === false)
  expect(await cited('r-yes')).toBe(true)
  expect(await cited('r-no')).toBe(false)
  expect(await cited('r-none')).toBeNull()
})

test('nhiều tin trong một lượt: tin đầu không trích, tin sau có trích → true; kb_search mới giữa lượt cũng được ghi', async () => {
  const book = new CitationBook()
  const cite = citeAndMark(book, db)
  book.assign('r-multi', [hit])
  cite('r-multi', 'Đang tra cứu.')
  await until(async () => (await cited('r-multi')) === false)
  expect(await cited('r-multi')).toBe(false)
  await logKbSearch(db, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r-multi', query: 'q2', collectionIds: [], hits: 1, topSimilarity: null, guest: false })
  cite('r-multi', 'Chưa trích.')
  await until(async () => (await db.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'r-multi'))).every((r) => r.answerCited === false))
  cite('r-multi', 'Theo sổ tay [1].')
  await until(async () => (await db.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'r-multi'))).every((r) => r.answerCited === true))
  const rows = await db.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'r-multi'))
  expect(rows).toHaveLength(2)
  expect(rows.every((r) => r.answerCited === true)).toBe(true)
})
