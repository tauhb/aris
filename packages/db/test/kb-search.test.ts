// packages/db/test/kb-search.test.ts
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { foldVi } from '@aris/contracts'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addNoteSource, archiveCollection, chunksNeedingEmbedding, claimSources, createCollection, createDb, finishSource, logKbSearch, newWrappedSpaceKey, pruneKbSearchLog, readChunk,
  markAnswerCited, open, queryAad, runMigrations, schema, spaceKeyOf, searchKb, setChunkEmbeddings, withTenant, type Db, type Tx,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
/** Vector một chiều nổi: hai câu cùng "trục" thì gần nhau. */
const axis = (i: number) => Array.from({ length: 1024 }, (_, j) => (j === i ? 1 : 0))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
  await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'Sổ tay nhân sự', body: 'x', addedBy: 'u1' }))
  const [src] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  await finishSource(sys, master, { source: src!, contentHash: 'h', embedModel: 'm1', chunks: [
    { text: 'Nhân viên chính thức được nghỉ phép năm 12 ngày.', indexText: 'Sổ tay nhân sự — Nghỉ phép — Nhân viên chính thức được nghỉ phép năm 12 ngày.', loc: { heading: 'Nghỉ phép' }, embedding: axis(1) },
    { text: 'Lương trả vào ngày 5 hằng tháng.', indexText: 'Sổ tay nhân sự — Lương — Lương trả vào ngày 5 hằng tháng.', loc: { heading: 'Lương' }, embedding: axis(2) },
    { text: 'Thời gian được tạm ngừng làm việc có lương mỗi năm là mười hai ngày.', indexText: 'Sổ tay nhân sự — Thời gian được tạm ngừng làm việc có lương mỗi năm là mười hai ngày.', loc: {}, embedding: null },
  ] })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('toàn văn: hỏi không dấu vẫn ra đoạn có dấu', async () => {
  const r = await searchKb(sys, master, { collectionIds: [kid], query: 'nghi phep nam' })
  expect(r.hits[0]!.text).toContain('nghỉ phép năm')
  expect(r.hits[0]!.via).toBe('lexical')
  expect(r.topSimilarity).toBeNull()
})

test('lai ghép: vector bù câu dùng từ khác, trộn RRF, giữ cosine cao nhất', async () => {
  const r = await searchKb(sys, master, { collectionIds: [kid], query: 'được nghỉ bao nhiêu ngày', embedding: axis(1), embedModel: 'm1', limit: 3 })
  expect(r.hits[0]!.text).toContain('nghỉ phép năm')
  expect(r.hits[0]!.via).toBe('both')
  expect(r.topSimilarity).toBeCloseTo(1, 5)
  expect(r.hits.length).toBeLessThanOrEqual(3)
})

test('vector khác model bị bỏ qua; ngoài bộ cho phép không trả gì', async () => {
  const r = await searchKb(sys, master, { collectionIds: [kid], query: 'zzz', embedding: axis(1), embedModel: 'm2' })
  expect(r.hits).toEqual([])
  expect((await searchKb(sys, master, { collectionIds: ['khong-co'], query: 'nghi phep' })).hits).toEqual([])
})

test('bù vector: liệt kê đoạn null, ghi xong thì nguồn thành ready', async () => {
  const need = await chunksNeedingEmbedding(sys, master, { orgId: 'o1', model: 'm1', limit: 10 })
  expect(need.length).toBe(1)
  expect(need[0]!.indexText).toContain('mười hai ngày')
  await setChunkEmbeddings(sys, 'm1', [{ id: need[0]!.id, embedding: axis(1) }])
  const [s] = await sys.select({ s: schema.kbSource.status }).from(schema.kbSource).where(eq(schema.kbSource.collectionId, kid))
  expect(s!.s).toBe('ready')
})

test('readChunk qua RLS và nhật ký tìm mã hoá câu tìm, dọn theo hạn', async () => {
  const r = await searchKb(sys, master, { collectionIds: [kid], query: 'luong' })
  const c = await withTenant(app, u1, (tx) => readChunk(tx, master, r.hits[0]!.chunkId))
  expect(c).toMatchObject({ title: 'Sổ tay nhân sự', collectionName: 'Sổ tay', loc: { heading: 'Lương' } })
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: null, query: 'lương bí mật', collectionIds: [kid], hits: 1, topSimilarity: null, guest: false })
  const [row] = await sys.select().from(schema.kbSearchLog)
  expect(row!.query).not.toContain('lương')
  expect(await pruneKbSearchLog(sys, new Date(Date.now() + 1000))).toBe(1)
})

test('nhật ký tìm: cắt 1.000 ký tự đầu, giải mã được bằng khoá space', async () => {
  const long = Array.from({ length: 1500 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('')
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: null, query: long, collectionIds: [kid], hits: 0, topSimilarity: 0.5, guest: true })
  const [row] = await sys.select().from(schema.kbSearchLog)
  const key = await spaceKeyOf(sys as unknown as Tx, master, 's1')
  expect(open(key, row!.query, queryAad(row!.id, 's1'))).toBe(long.slice(0, 1000))
  expect(row).toMatchObject({ hits: 0, guest: true, botId: 'b1', collectionIds: [kid] })
  await pruneKbSearchLog(sys, new Date(Date.now() + 1000))
})

/** Tạo bộ mới ở space s1 (hoặc tuỳ chọn khác), thêm một nguồn và nạp đoạn cho nguồn đó. */
async function seed(name: string, chunks: Array<{ text: string; embedding?: number[] | null }>, who = u1, org = 'o1', space = 's1') {
  const cid = (await withTenant(app, who, (tx) => createCollection(tx, { orgId: org, spaceId: space, name, createdBy: who.userId }))).id
  await withTenant(app, who, (tx) => addNoteSource(tx, master, { collectionId: cid, title: name, body: 'x', addedBy: who.userId }))
  const claimed = await claimSources(sys, { limit: 10, leaseMs: 60_000 })
  const src = claimed.find((c) => c.collectionId === cid)!
  expect(await finishSource(sys, master, { source: src, contentHash: 'h' + name, embedModel: 'm1',
    chunks: chunks.map((c) => ({ text: c.text, indexText: `${name} — ${c.text}`, loc: {}, embedding: c.embedding ?? null })) })).toBe(true)
  return { cid, sourceId: src.id }
}

test('bỏ đoạn liền kề cùng nguồn, giữ đoạn điểm cao và đoạn không liền kề', async () => {
  const { cid } = await seed('Liền kề', [
    { text: 'quokka quokka quokka quokka' }, { text: 'quokka và vài chữ khác nữa cho dài' }, { text: 'chữ đệm một' }, { text: 'chữ đệm hai' }, { text: 'quokka quokka' },
  ])
  const r = await searchKb(sys, master, { collectionIds: [cid], query: 'quokka' })
  const ords: number[] = []
  for (const h of r.hits) ords.push((await readChunk(sys, master, h.chunkId))!.ord)
  expect(ords.sort()).toEqual([0, 4])
})

test('nguồn còn đoạn chưa có vector thì giữ ready_lexical', async () => {
  const { cid, sourceId } = await seed('Một phần', [{ text: 'alpha một' }, { text: 'beta hai' }])
  const need = await chunksNeedingEmbedding(sys, master, { orgId: 'o1', model: 'm1', limit: 50 })
  const mine = need.filter((n) => n.collectionId === cid)
  expect(mine.length).toBe(2)
  await setChunkEmbeddings(sys, 'm1', [{ id: mine[0]!.id, embedding: axis(3) }])
  const status = async () => (await sys.select({ s: schema.kbSource.status }).from(schema.kbSource).where(eq(schema.kbSource.id, sourceId)))[0]!.s
  expect(await status()).toBe('ready_lexical')
  await setChunkEmbeddings(sys, 'm1', [{ id: mine[1]!.id, embedding: axis(4) }])
  expect(await status()).toBe('ready')
})

test('bù vector chỉ lấy đoạn của đúng công ty, bỏ bộ đã lưu trữ; tìm cũng bỏ bộ đã lưu trữ', async () => {
  await sys.insert(schema.user).values({ id: 'u2', name: 'B', email: 'u2@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' })
  await sys.insert(schema.space).values({ id: 's2', orgId: 'o2', name: 'Chung', ownerId: 'u2' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u2', orgId: 'o2', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o2', wrappedKey: newWrappedSpaceKey(master, 's2') })
  const other = await seed('Công ty khác', [{ text: 'omega khác công ty' }], { userId: 'u2', orgId: 'o2' }, 'o2', 's2')
  const arch = await seed('Đã lưu trữ', [{ text: 'sigma đã lưu trữ' }])
  expect(await searchKb(sys, master, { collectionIds: [arch.cid], query: 'sigma' })).toMatchObject({ hits: [{ via: 'lexical' }] })
  await archiveCollection(sys, arch.cid)
  const need = await chunksNeedingEmbedding(sys, master, { orgId: 'o1', model: 'm1', limit: 100 })
  expect(need.some((n) => n.collectionId === other.cid)).toBe(false)
  expect(need.some((n) => n.collectionId === arch.cid)).toBe(false)
  expect((await chunksNeedingEmbedding(sys, master, { orgId: 'o2', model: 'm1', limit: 100 })).map((n) => n.collectionId)).toEqual([other.cid])
  expect((await searchKb(sys, master, { collectionIds: [arch.cid], query: 'sigma' })).hits).toEqual([])
})

test('câu tìm lạ hoặc rỗng không gây lỗi', async () => {
  const q = "nghi phep & | ! ( ) :* ' \\"
  const r = await searchKb(sys, master, { collectionIds: [kid], query: q })
  expect(r.hits[0]!.text).toContain('nghỉ phép năm')
  for (const bad of ["a & | ! ( ) :* ' \\", '???', '', '   ']) {
    const x = await searchKb(sys, master, { collectionIds: [kid], query: bad })
    expect(Array.isArray(x.hits)).toBe(true)
  }
  expect((await searchKb(sys, master, { collectionIds: [kid], query: '???' })).hits).toEqual([])
  expect((await searchKb(sys, master, { collectionIds: [kid], query: '' })).hits).toEqual([])
})

test('vector sai số chiều hoặc không hữu hạn thì bỏ nhánh vector', async () => {
  const short = await searchKb(sys, master, { collectionIds: [kid], query: 'zzz', embedding: [1, 0], embedModel: 'm1' })
  expect(short).toEqual({ hits: [], topSimilarity: null })
  const nan = await searchKb(sys, master, { collectionIds: [kid], query: 'zzz', embedding: axis(1).map((x, i) => (i === 0 ? Number.NaN : x)), embedModel: 'm1' })
  expect(nan).toEqual({ hits: [], topSimilarity: null })
})

test('đoạn chỉ khớp chữ phải trúng ít nhất nửa số từ: câu hỏi phần lớn từ không có thì không trả gì', async () => {
  const { cid } = await seed('Phủ từ', [{ text: 'Đổi trả hàng trong vòng bảy ngày kể từ ngày mua.' }, { text: 'Giờ mở cửa từ tám giờ sáng.' }])
  // 6 từ khác nhau, chỉ "ngay" có trong đoạn: 1 < 3 nên bị bỏ.
  expect((await searchKb(sys, master, { collectionIds: [cid], query: 'công ty có bao nhiêu ngày' })).hits).toEqual([])
  // Kể cả khi có nhánh vector nhưng vector không trúng đoạn đó (khác model).
  expect((await searchKb(sys, master, { collectionIds: [cid], query: 'công ty có bao nhiêu ngày', embedding: axis(9), embedModel: 'm1' })).hits).toEqual([])
})

test('đoạn chỉ khớp chữ trúng phần lớn từ vẫn ra; đoạn nhánh vector trúng thì không bị lọc', async () => {
  const { cid } = await seed('Phủ từ 2', [{ text: 'Đổi trả hàng trong vòng bảy ngày kể từ ngày mua.', embedding: axis(7) }, { text: 'Giờ mở cửa từ tám giờ sáng.' }])
  // doi, tra, hang, bao, ngay: 4/5 từ có trong đoạn đầu (ngưỡng 3).
  const r = await searchKb(sys, master, { collectionIds: [cid], query: 'đổi trả hàng bao ngày' })
  expect(r.hits.map((h) => h.text)).toEqual(['Đổi trả hàng trong vòng bảy ngày kể từ ngày mua.'])
  expect(r.hits[0]!.via).toBe('lexical')
  // Câu chỉ khớp 1 từ nhưng nhánh vector trúng đoạn đó: giữ, via both.
  const v = await searchKb(sys, master, { collectionIds: [cid], query: 'công ty có bao nhiêu ngày', embedding: axis(7), embedModel: 'm1', limit: 1 })
  expect(v.hits[0]).toMatchObject({ via: 'both', text: 'Đổi trả hàng trong vòng bảy ngày kể từ ngày mua.' })
  // Nhánh vector trúng nhưng cosine dưới minSimilarity: không được miễn, đoạn chỉ còn ở nhánh vector (runtime lọc tiếp bằng ngưỡng).
  const w = await searchKb(sys, master, { collectionIds: [cid], query: 'công ty có bao nhiêu ngày', embedding: axis(8), embedModel: 'm1', minSimilarity: 0.3 })
  expect(w.hits.map((h) => h.via)).toEqual(['vector'])
})

test('nhánh vector vẫn trúng bộ của mình khi bảng có rất nhiều đoạn gần hơn của công ty khác (HNSW quét lặp)', async () => {
  // Bộ của công ty khác (o2 đã tạo ở test trên): 2.000 đoạn gần trục 5 hơn đoạn của bộ cần tìm.
  const other = await seed('Đông đoạn', [{ text: 'gốc' }], { userId: 'u2', orgId: 'o2' }, 'o2', 's2')
  await sys.execute(sql`insert into kb_chunk (org_id, collection_id, source_id, space_id, ord, body, tsv, embedding, embed_model)
    select 'o2', ${other.cid}, ${other.sourceId}, 's2', g + 1, 'x', to_tsvector('simple', 'x'),
      (select array_agg(case when j = 5 then 1 else random() * 0.01 end order by j) from generate_series(0, 1023) j where g > -1)::vector, 'm1'
    from generate_series(1, 2000) g`)
  const near = axis(5).map((x, i) => (i === 6 ? 0.6 : x * 0.8))
  const { cid } = await seed('Ít đoạn', [{ text: 'đoạn cần tìm', embedding: near }, { text: 'đệm' }, { text: 'đoạn thứ hai', embedding: near.map((x, i) => (i === 7 ? 0.3 : x)) }])
  // Bảng thật lớn thì planner chọn quét chỉ mục HNSW toàn cục rồi mới lọc theo bộ. Ở đây ép đúng kế hoạch đó trong một giao dịch
  // (bỏ chỉ mục btree theo bộ và theo nguồn, tắt seqscan) rồi huỷ giao dịch để không đổi cơ sở dữ liệu.
  let r: Awaited<ReturnType<typeof searchKb>> | undefined
  let plan = ''
  await sys.transaction(async (tx) => {
    await tx.execute(sql`drop index kb_chunk_collection_idx`)
    await tx.execute(sql`drop index kb_chunk_source_idx`)
    await tx.execute(sql`set local enable_seqscan = off`)
    plan = (await tx.execute(sql`explain select c.id from kb_chunk c where c.collection_id in (${cid}) order by c.embedding <=> ${`[${axis(5).join(',')}]`}::vector limit 30`)).rows.map((x) => Object.values(x)[0]).join('\n')
    r = await searchKb(tx, master, { collectionIds: [cid], query: 'zzz', embedding: axis(5), embedModel: 'm1', minSimilarity: 0.3 })
    tx.rollback()
  }).catch((e) => { if (!String(e).includes('Rollback')) throw e })
  expect(plan).toContain('kb_chunk_embedding_idx')
  expect(r!.hits.map((h) => h.text).sort()).toEqual(['đoạn cần tìm', 'đoạn thứ hai'])
  expect(r!.topSimilarity).toBeCloseTo(0.8, 2)
})

test('NC6d: filter.titleLike chỉ giữ đoạn của nguồn có tên khớp (không dấu)', async () => {
  const a = await seed('Quy trình thưởng', [{ text: 'thưởng tết gấp đôi lương tháng' }])
  const b = await seed('Sổ tay lễ tân', [{ text: 'thưởng chuyên cần cho lễ tân' }])
  const r = await searchKb(sys, master, { collectionIds: [a.cid, b.cid], query: 'thưởng', filter: { titleLike: ['so tay'] } })
  expect(r.hits.length).toBeGreaterThan(0)
  expect(r.hits.every((h) => foldVi(h.title).includes('so tay'))).toBe(true)
  expect((await searchKb(sys, master, { collectionIds: [a.cid, b.cid], query: 'thưởng', filter: { titleLike: ['khong co ten nay'] } })).hits).toEqual([])
})

test('NC6d: filter.updatedAfter bỏ nguồn cập nhật trước ngày', async () => {
  const { cid, sourceId } = await seed('Chính sách cũ', [{ text: 'hoàn ứng công tác phí trong bảy ngày' }])
  await sys.update(schema.kbSource).set({ contentUpdatedAt: new Date('2025-06-01') }).where(eq(schema.kbSource.id, sourceId))
  const r = await searchKb(sys, master, { collectionIds: [cid], query: 'hoàn ứng công tác phí', filter: { updatedAfter: new Date('2026-01-01') } })
  expect(r.hits.some((h) => h.sourceId === sourceId)).toBe(false)
  const r2 = await searchKb(sys, master, { collectionIds: [cid], query: 'hoàn ứng công tác phí', filter: { updatedAfter: new Date('2025-01-01') } })
  expect(r2.hits.some((h) => h.sourceId === sourceId)).toBe(true)
})

test('NC6d: candidates trả nhiều hơn limit', async () => {
  const { cid } = await seed('Nhiều đoạn', ['một', 'hai', 'ba', 'bốn', 'năm', 'sáu'].map((n) => ({ text: `zebra ${n} chữ đệm ${'x'.repeat(n.length)}`.replace(/x+/, 'y' + n) + ' ' + (n.length > 2 ? 'zebra' : '') })).flatMap((c, i) => [c, { text: `đệm lẻ số ${i} khác hẳn` }]))
  const r = await searchKb(sys, master, { collectionIds: [cid], query: 'zebra', limit: 2, candidates: 20 })
  expect(r.hits.length).toBeGreaterThan(2)
  expect((await searchKb(sys, master, { collectionIds: [cid], query: 'zebra', limit: 2 })).hits.length).toBe(2)
})

test('NC6d: logKbSearch lưu vector câu tìm; markAnswerCited: false chỉ đụng dòng null, true nâng cả dòng false', async () => {
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r-nc6d', query: 'q', collectionIds: [kid], hits: 0, topSimilarity: null, guest: false, queryEmbedding: axis(7), queryEmbedModel: 'm', reranked: true })
  expect(await markAnswerCited(sys, 'r-nc6d', false)).toBe(1)
  expect(await markAnswerCited(sys, 'r-nc6d', false)).toBe(0)
  expect(await markAnswerCited(sys, 'r-nc6d', true)).toBe(1)
  expect(await markAnswerCited(sys, 'r-nc6d', true)).toBe(0)
  expect(await markAnswerCited(sys, 'r-nc6d', false)).toBe(0)
  const [row] = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'r-nc6d'))
  expect(row!.answerCited).toBe(true); expect(row!.queryEmbedModel).toBe('m'); expect(row!.reranked).toBe(true)
  expect(row!.queryEmbedding).not.toBeNull()
  await logKbSearch(sys, master, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'r-bad', query: 'q', collectionIds: [kid], hits: 0, topSimilarity: null, guest: false, queryEmbedding: [1, 2], queryEmbedModel: 'm' })
  const [bad] = await sys.select().from(schema.kbSearchLog).where(eq(schema.kbSearchLog.runId, 'r-bad'))
  expect(bad!.queryEmbedding).toBeNull()
})
