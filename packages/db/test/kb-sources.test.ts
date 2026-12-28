// packages/db/test/kb-sources.test.ts
import { randomBytes, randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFileSource, addNoteSource, addUrlSource, chunkAad, claimSources, createCollection, createDb, deleteSource, failSource, finishSource, kbKey, listSources, newWrappedSpaceKey,
  open, purgeArchived, readNoteBody, readSourceOriginal, renameSource, replaceFileSource, retrySource, runMigrations, schema, skipUnchanged, sourceChunks, sourceInput, updateNoteSource, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const vec = (x: number) => Array.from({ length: 1024 }, (_, i) => (i === 0 ? x : 0.001))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('thêm ba loại nguồn qua RLS; tệp gốc mã hoá, đọc lại đúng bytes', async () => {
  const data = Buffer.from('xin chào')
  const f = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'a.txt', mime: 'text/plain', data, addedBy: 'u1' }))
  await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/huong-dan', addedBy: 'u1' }))
  await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'FAQ', body: '## Hỏi\nĐáp', addedBy: 'u1' }))
  await expect(withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'file:///etc/passwd', addedBy: 'u1' }))).rejects.toMatchObject({ code: 'INVALID' })
  const [raw] = await sys.select({ d: schema.kbSource.data }).from(schema.kbSource).where(eq(schema.kbSource.id, f.id))
  expect(raw!.d).not.toContain('xin')
  expect((await withTenant(app, u1, (tx) => readSourceOriginal(tx, master, f.id)))!.data.toString()).toBe('xin chào')
  const list = await withTenant(app, u1, (tx) => listSources(tx, kid))
  expect(list.map((s) => [s.kind, s.status, s.addedByName])).toEqual([['file', 'pending', 'Hà'], ['url', 'pending', 'Hà'], ['note', 'pending', 'Hà']])
})

test('claimSources: hai worker không nhận trùng; quá hạn giữ chỗ thì nhận lại', async () => {
  const [a, b] = await Promise.all([claimSources(sys, { limit: 2, leaseMs: 300_000 }), claimSources(sys, { limit: 2, leaseMs: 300_000 })])
  const ids = [...a, ...b].map((x) => x.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids.length).toBe(3)
  expect(await claimSources(sys, { limit: 5, leaseMs: 300_000 })).toEqual([])
  const later = new Date(Date.now() + 301_000)
  expect((await claimSources(sys, { limit: 5, leaseMs: 300_000, now: later })).length).toBe(3)
})

test('finishSource thay đoạn trong một giao dịch, ghi tsv đã bỏ dấu, đọc đoạn đã giải mã', async () => {
  const [src] = await claimSources(sys, { limit: 1, leaseMs: 1, now: new Date(Date.now() + 20 * 60_000) })
  expect(src!.kind).toBe('file')
  expect((await sourceInput(sys, master, src!)).data!.toString()).toBe('xin chào')
  expect(await finishSource(sys, master, { source: src!, contentHash: 'h1', embedModel: 'm1', chunks: [
    { text: 'Nghỉ phép năm 12 ngày', indexText: 'Sổ tay — Nghỉ phép năm 12 ngày', loc: { page: 1 }, embedding: vec(1) },
    { text: 'Đơn gửi trước 3 ngày', indexText: 'Đơn gửi trước 3 ngày', loc: { page: 2 }, embedding: null },
  ] })).toBe(true)
  const [row] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, src!.id))
  expect(row).toMatchObject({ status: 'ready_lexical', chunkCount: 2, contentHash: 'h1' })
  const hit = await sys.execute(sql`select count(*)::int as n from kb_chunk where tsv @@ websearch_to_tsquery('simple', 'nghi phep')`)
  expect((hit.rows[0] as { n: number }).n).toBe(1)
  const page = await withTenant(app, u1, (tx) => sourceChunks(tx, master, { sourceId: src!.id }))
  expect(page.total).toBe(2)
  expect(page.items.map((c) => c.text)).toEqual(['Nghỉ phép năm 12 ngày', 'Đơn gửi trước 3 ngày'])
  expect(await skipUnchanged(sys, { id: src!.id, lockedUntil: src!.lockedUntil })).toBe(false) // đã finish, không còn giữ chỗ
  await sys.update(schema.kbSource).set({ status: 'processing', lockedUntil: src!.lockedUntil }).where(eq(schema.kbSource.id, src!.id))
  expect(await skipUnchanged(sys, { id: src!.id, lockedUntil: src!.lockedUntil })).toBe(true)
  const [again] = await sys.select({ s: schema.kbSource.status }).from(schema.kbSource).where(eq(schema.kbSource.id, src!.id))
  expect(again!.s).toBe('ready_lexical')
})


const wipe = async () => { await sys.execute(sql`delete from kb_source`) }
const newKb = async (name: string) => (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name, createdBy: 'u1' }))).id
const state = async (id: string) => (await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, id)))[0]!
const chunkRows = async (id: string) => ((await sys.execute(sql`select count(*)::int as n from kb_chunk where source_id = ${id}`)).rows[0] as { n: number }).n
const mins = (m: number) => new Date(Date.now() + m * 60_000)

test('failSource: giãn 1/5 phút, lần thứ 3 thành lỗi; retrySource đặt lại; sập quá hạn đủ 3 lần thì đánh lỗi', async () => {
  await wipe()
  const k = await newKb('Thử lại')
  const { id } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: k, url: 'https://anphat.vn/a', addedBy: 'u1' }))
  const now = new Date('2026-11-25T10:00:00Z')
  let [c] = await claimSources(sys, { limit: 1, leaseMs: 1, now })
  expect(c!.attempts).toBe(1)
  expect(await failSource(sys, { id, lockedUntil: c!.lockedUntil, error: 'mạng', retry: true, attempts: c!.attempts, now })).toBe(true)
  let r = await state(id)
  expect(r).toMatchObject({ status: 'pending', attempts: 1 })
  expect(r.nextTryAt!.toISOString()).toBe('2026-11-25T10:01:00.000Z')
  ;[c] = await claimSources(sys, { limit: 1, leaseMs: 1, now: new Date('2026-11-25T10:02:00Z') })
  expect(c!.attempts).toBe(2)
  await failSource(sys, { id, lockedUntil: c!.lockedUntil, error: 'mạng', retry: true, attempts: c!.attempts, now })
  r = await state(id)
  expect(r.nextTryAt!.toISOString()).toBe('2026-11-25T10:05:00.000Z')
  ;[c] = await claimSources(sys, { limit: 1, leaseMs: 1, now: new Date('2026-11-25T10:06:00Z') })
  expect(c!.attempts).toBe(3)
  await failSource(sys, { id, lockedUntil: c!.lockedUntil, error: 'Xử lý quá lâu, đã thử 3 lần.', retry: true, attempts: c!.attempts, now })
  expect(await state(id)).toMatchObject({ status: 'error', error: 'Xử lý quá lâu, đã thử 3 lần.' })
  await withTenant(app, u1, (tx) => retrySource(tx, id))
  expect(await state(id)).toMatchObject({ status: 'pending', attempts: 0, error: null, contentHash: null })
  // worker sập: đã nhận 3 lần mà vẫn treo quá hạn thì đánh lỗi, không nhận lại
  await sys.update(schema.kbSource).set({ status: 'processing', attempts: 3, lockedUntil: new Date('2026-11-25T11:00:00Z') }).where(eq(schema.kbSource.id, id))
  expect(await claimSources(sys, { limit: 1, leaseMs: 1, now: new Date('2026-11-25T12:00:00Z') })).toEqual([])
  expect(await state(id)).toMatchObject({ status: 'error', error: 'Xử lý quá lâu, đã thử 3 lần.' })
})

test('claimSources: bộ đã lưu trữ không chiếm chỗ của nguồn bộ còn sống', async () => {
  await wipe()
  const dead = await newKb('Cũ'), live = await newKb('Mới')
  await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: dead, title: 'cũ', body: 'x', addedBy: 'u1' }))
  const l = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: live, title: 'mới', body: 'y', addedBy: 'u1' }))
  await sys.update(schema.kbCollection).set({ archivedAt: new Date() }).where(eq(schema.kbCollection.id, dead))
  const got = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  expect(got.map((x) => x.id)).toEqual([l.id])
})

test('giữ chỗ: sửa mục giữa chừng hoặc worker khác nhận lại thì finish/fail/skip muộn trả false, không đụng đoạn', async () => {
  await wipe()
  const k = await newKb('Giữ chỗ')
  const chunk = [{ text: 'a', indexText: 'a', loc: {}, embedding: null }]
  const n = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: k, title: 'N', body: 'một', addedBy: 'u1' }))
  const [c1] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  expect((await sourceInput(sys, master, c1!)).body).toBe('một')
  await withTenant(app, u1, (tx) => updateNoteSource(tx, master, { id: n.id, body: 'hai' }))
  expect(await finishSource(sys, master, { source: c1!, contentHash: 'h', embedModel: null, chunks: chunk })).toBe(false)
  expect(await state(n.id)).toMatchObject({ status: 'pending', chunkCount: 0 })
  expect(await chunkRows(n.id)).toBe(0)
  expect(await failSource(sys, { id: n.id, lockedUntil: c1!.lockedUntil, error: 'x', retry: false, attempts: 1 })).toBe(false)
  expect(await skipUnchanged(sys, { id: n.id, lockedUntil: c1!.lockedUntil })).toBe(false)
  // worker A giữ chỗ hết hạn, B nhận lại; A về muộn
  const [a] = await claimSources(sys, { limit: 1, leaseMs: 1000 })
  const [b] = await claimSources(sys, { limit: 1, leaseMs: 60_000, now: mins(5) })
  expect(b!.id).toBe(a!.id)
  expect(await finishSource(sys, master, { source: a!, contentHash: 'h', embedModel: null, chunks: chunk })).toBe(false)
  expect(await chunkRows(n.id)).toBe(0)
  expect(await finishSource(sys, master, { source: b!, contentHash: 'h', embedModel: null, chunks: chunk })).toBe(true)
  expect(await chunkRows(n.id)).toBe(1)
})

test('đường ready: đủ vector thì ready; skipUnchanged giữ ready nếu không đoạn nào thiếu vector', async () => {
  await wipe()
  const k = await newKb('Vector')
  const n = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: k, title: 'N', body: 'b', addedBy: 'u1' }))
  const [c] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  expect(await finishSource(sys, master, { source: c!, contentHash: 'h', embedModel: 'm1', title: 'Tên mới', chunks: [
    { text: 'a', indexText: 'a', loc: {}, embedding: vec(1) }, { text: 'b', indexText: 'b', loc: {}, embedding: vec(2) }] })).toBe(true)
  expect(await state(n.id)).toMatchObject({ status: 'ready', chunkCount: 2, title: 'Tên mới' })
  await sys.update(schema.kbSource).set({ status: 'processing', lockedUntil: c!.lockedUntil }).where(eq(schema.kbSource.id, n.id))
  expect(await skipUnchanged(sys, { id: n.id, lockedUntil: c!.lockedUntil })).toBe(true)
  expect((await state(n.id)).status).toBe('ready')
})

test('sửa mục soạn tay, thay tệp, đổi tên', async () => {
  await wipe()
  const k = await newKb('Sửa')
  const n = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: k, title: 'N', body: 'cũ', addedBy: 'u1' }))
  const f = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: k, title: 'f', mime: 'text/plain', data: Buffer.from('v1'), addedBy: 'u1' }))
  await sys.update(schema.kbSource).set({ status: 'ready', attempts: 2 }).where(eq(schema.kbSource.id, n.id))
  await withTenant(app, u1, (tx) => updateNoteSource(tx, master, { id: n.id, title: 'N2', body: 'mới' }))
  expect(await state(n.id)).toMatchObject({ status: 'pending', attempts: 0, title: 'N2' })
  expect(await withTenant(app, u1, (tx) => readNoteBody(tx, master, n.id))).toBe('mới')
  await expect(withTenant(app, u1, (tx) => updateNoteSource(tx, master, { id: f.id, body: 'x' }))).rejects.toMatchObject({ code: 'INVALID' })
  await sys.update(schema.kbSource).set({ status: 'ready' }).where(eq(schema.kbSource.id, f.id))
  await withTenant(app, u1, (tx) => replaceFileSource(tx, master, { id: f.id, mime: 'text/csv', data: Buffer.from('v2'), title: 'g.csv' }))
  expect(await state(f.id)).toMatchObject({ status: 'pending', mime: 'text/csv', title: 'g.csv' })
  expect((await withTenant(app, u1, (tx) => readSourceOriginal(tx, master, f.id)))!.data.toString()).toBe('v2')
  await withTenant(app, u1, (tx) => renameSource(tx, f.id, '  Tên khác  '))
  expect((await state(f.id)).title).toBe('Tên khác')
  await expect(withTenant(app, u1, (tx) => renameSource(tx, randomUUID(), 'x'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('xoá nguồn xoá đoạn; purgeArchived xoá hẳn bộ, nguồn và đoạn quá hạn', async () => {
  await wipe()
  const k = await newKb('Xoá')
  const mk = async (t: string) => {
    const n = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: k, title: t, body: 'b', addedBy: 'u1' }))
    const [c] = await claimSources(sys, { limit: 1, leaseMs: 60_000, now: mins(100 + Math.random()) })
    await finishSource(sys, master, { source: c!, contentHash: t, embedModel: null, chunks: [{ text: t, indexText: t, loc: {}, embedding: null }] })
    return n.id
  }
  const a = await mk('a'), b = await mk('b')
  await withTenant(app, u1, (tx) => deleteSource(tx, a))
  expect(await chunkRows(a)).toBe(0)
  expect(await chunkRows(b)).toBe(1)
  await sys.update(schema.kbCollection).set({ archivedAt: new Date('2026-10-01T00:00:00Z') }).where(eq(schema.kbCollection.id, k))
  expect(await purgeArchived(sys, new Date('2026-09-01T00:00:00Z'))).toBe(0)
  expect(await purgeArchived(sys, new Date('2026-10-31T00:00:00Z'))).toBeGreaterThanOrEqual(1)
  expect(await chunkRows(b)).toBe(0)
  expect((await sys.select().from(schema.kbSource).where(eq(schema.kbSource.collectionId, k))).length).toBe(0)
})

test('AAD: đoạn mã hoá cho bộ này không đọc được bằng khoá/AAD của chỗ khác', async () => {
  await wipe()
  const k = await newKb('AAD')
  const n = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: k, title: 'N', body: 'b', addedBy: 'u1' }))
  const [c] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  await finishSource(sys, master, { source: c!, contentHash: 'h', embedModel: null, chunks: [{ text: 'bí mật', indexText: 'bi mat', loc: {}, embedding: null }] })
  const [row] = await sys.select({ id: schema.kbChunk.id, body: schema.kbChunk.body }).from(schema.kbChunk).where(eq(schema.kbChunk.sourceId, n.id))
  const seat = { scope: 'space' as const, orgId: 'o1', spaceId: 's1' }
  const key = await kbKey(sys, master, seat)
  expect(open(key, row!.body, chunkAad(row!.id, seat))).toBe('bí mật')
  expect(() => open(key, row!.body, chunkAad(row!.id, { scope: 'org', orgId: 'o1' }))).toThrow()
  expect(() => open(key, row!.body, chunkAad(randomUUID(), seat))).toThrow()
  expect(() => open(randomBytes(32), row!.body, chunkAad(row!.id, seat))).toThrow()
})
