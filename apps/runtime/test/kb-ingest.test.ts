import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startFakeEmbeddings, type TestDatabase } from '@aris/testkit'
import { addFileSource, addNoteSource, addUrlSource, createCollection, createDb, newWrappedSpaceKey, retrySource, runMigrations, schema, seal, withTenant, type Db } from '@aris/db'
import { KbIngest } from '../src/kb/ingest.ts'
import { pdf } from './kb-fixtures.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, app: Db, ends: Array<() => Promise<void>> = [], fake: Awaited<ReturnType<typeof startFakeEmbeddings>>, kid: string
const u1 = { userId: 'u1', orgId: 'o1' }
const pages: Record<string, string> = {}
const ingest = () => new KbIngest({ db, master, fetch, fetchPage: async (url) => { if (!pages[url]) throw Object.assign(new Error('404'), { status: 404 }); return { html: pages[url]!, url } } })
const src = (id: string) => db.select().from(schema.kbSource).where(eq(schema.kbSource.id, id)).then((r) => r[0]!)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl); db = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  fake = await startFakeEmbeddings()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cred1', orgId: 'o1', ownerId: 'u1', label: 'OpenAI', baseUrl: fake.url, apiKey: seal(master, 'k', 'model_credential:cred1'), authKind: 'api_key', models: [], embeddingModel: 'emb-1' } as never)
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
})
afterAll(async () => { await fake.close(); for (const e of ends) await e(); await t?.drop() })

test('chưa có model embedding: nạp xong ở trạng thái chỉ từ khoá; có model thì bù vector', async () => {
  const { id } = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'FAQ', body: '## Giao hàng\nNội thành 1–2 ngày.', addedBy: 'u1' }))
  const k = ingest()
  expect(await k.tick()).toBe(1)
  expect(await src(id)).toMatchObject({ status: 'ready_lexical', chunkCount: 1 })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', kbEmbedding: 'cred1/emb-1' })
  expect(await k.backfill()).toBe(1)
  expect((await src(id)).status).toBe('ready')
})

test('PDF: có model thì ready ngay; nạp lại cùng nội dung thì bỏ qua, không gọi embedding', async () => {
  const data = pdf(['Nghi phep nam 12 ngay cho nhan vien chinh thuc cong ty'])
  const { id } = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'so-tay.pdf', mime: 'application/pdf', data, addedBy: 'u1' }))
  const k = ingest()
  await k.tick()
  expect(await src(id)).toMatchObject({ status: 'ready', chunkCount: 1 })
  const before = fake.calls.length
  const hash = (await src(id)).contentHash
  await withTenant(app, u1, (tx) => retrySource(tx, id))
  await db.update(schema.kbSource).set({ contentHash: hash }).where(eq(schema.kbSource.id, id))
  await k.tick()
  expect(fake.calls.length).toBe(before)
  expect((await src(id)).status).toBe('ready')
})

test('lỗi trích chữ không thử lại; URL 404 báo lỗi ngay; trang tốt thì ready', async () => {
  const { id: bad } = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'scan.pdf', mime: 'application/pdf', data: pdf(['']), addedBy: 'u1' }))
  await ingest().tick()
  expect(await src(bad)).toMatchObject({ status: 'error', error: 'PDF chỉ có ảnh, chưa đọc được (cần OCR).' })
  const { id: u } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/mat', addedBy: 'u1' }))
  await ingest().tick()
  expect(await src(u)).toMatchObject({ status: 'error', error: 'Không mở được trang web (404).' })
  pages['https://anphat.vn/ok'] = '<title>Hướng dẫn</title><main><p>Mở hộp, lắp lõi lọc.</p></main>'
  const { id: ok } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/ok', addedBy: 'u1' }))
  await ingest().tick()
  expect(await src(ok)).toMatchObject({ status: 'ready', title: 'Hướng dẫn' })
})

test('embedding lỗi khi nạp: vẫn ghi đoạn, trạng thái chỉ từ khoá', async () => {
  fake.fail(500)
  const { id } = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'Lương', body: 'Trả ngày 5.', addedBy: 'u1' }))
  await ingest().tick()
  expect(await src(id)).toMatchObject({ status: 'ready_lexical', chunkCount: 1 })
  fake.fail(null)
})

test('usage nạp ghi bot kb:<bộ> và người thêm nguồn', async () => {
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, `kb:${kid}`))
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.some((r) => r.userId === 'u1' && r.kind === 'embedding')).toBe(true)
  expect(rows.every((r) => r.kind === 'embedding')).toBe(true)
})

const drain = async (k: KbIngest) => { while (await k.tick()) { /* đến khi hết việc */ } }

test('bù vector: lô lẫn hai bộ được tính usage đúng bộ và đúng space', async () => {
  const kid2 = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Quy trình', createdBy: 'u1' }))).id
  fake.fail(500)
  for (const [c, n] of [[kid, 'A1'], [kid2, 'B1'], [kid, 'A2'], [kid2, 'B2']] as const) {
    await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: c, title: n, body: `Nội dung ${n}.`, addedBy: 'u1' }))
  }
  const k = ingest()
  await drain(k)
  fake.fail(null)
  await db.delete(schema.usageRecord).where(eq(schema.usageRecord.kind, 'embedding'))
  expect(await k.backfill()).toBeGreaterThanOrEqual(4)
  for (const c of [kid, kid2]) {
    const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, `kb:${c}`))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.spaceId === 's1' && r.userId === null)).toBe(true)
  }
})

test('không chạy chồng: tick và backfill gọi đồng thời thì lần sau trả 0', async () => {
  await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'C1', body: 'Chồng.', addedBy: 'u1' }))
  const k = ingest()
  const [a, b] = await Promise.all([k.tick(), k.tick()])
  expect([a, b].sort()).toEqual([0, 1])
  const [x, y] = await Promise.all([k.backfill(), k.backfill()])
  expect(Math.min(x, y)).toBe(0)
  await k.idle()
})

test('lỗi tạm 503: giãn thử lại, đến lần 3 thì báo lỗi', async () => {
  let now = new Date()
  const k = new KbIngest({ db, master, fetch, now: () => now, fetchPage: async () => { throw Object.assign(new Error('503'), { status: 503 }) } })
  const { id } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/lỗi-tạm', addedBy: 'u1' }))
  const t0 = now
  expect(await k.tick()).toBeGreaterThanOrEqual(1)
  expect(await src(id)).toMatchObject({ status: 'pending', attempts: 1 })
  expect((await src(id)).nextTryAt!.getTime()).toBeGreaterThan(t0.getTime())
  now = new Date(t0.getTime() + 2 * 60_000)
  await k.tick()
  expect(await src(id)).toMatchObject({ status: 'pending', attempts: 2 })
  now = new Date(t0.getTime() + 20 * 60_000)
  await k.tick()
  const s3 = await src(id)
  expect(s3).toMatchObject({ status: 'error', attempts: 3 })
  expect(s3.error).toMatch(/đã thử 3 lần\.$/)
})

test('nguồn bị xếp lại hàng giữa chừng: dừng, không ghi lỗi, không ghi đoạn', async () => {
  let id = ''
  const k = new KbIngest({ db, master, fetch, fetchPage: async (url) => {
    await db.update(schema.kbSource).set({ status: 'pending', lockedUntil: null, attempts: 0 }).where(eq(schema.kbSource.id, id))
    return { html: '<main><p>Nội dung mới.</p></main>', url }
  } })
  ;({ id } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/xếp-lại', addedBy: 'u1' })))
  await k.tick()
  expect(await src(id)).toMatchObject({ status: 'pending', error: null, chunkCount: 0 })
  await db.delete(schema.kbSource).where(eq(schema.kbSource.id, id))
})

test('model trả sai số chiều: bù vector dừng cho công ty đó (không gọi lại mỗi phút), nạp nguồn không nhúng; đổi model thì chạy lại', async () => {
  const bad = await startFakeEmbeddings({ dims: 768 })
  await db.insert(schema.modelCredential).values({ id: 'cred768', orgId: 'o1', ownerId: 'u1', label: 'Lạ', baseUrl: bad.url, apiKey: seal(master, 'k', 'model_credential:cred768'), authKind: 'api_key', models: [], embeddingModel: 'emb-768' } as never)
  await db.update(schema.orgPolicy).set({ kbEmbedding: 'cred768/emb-768' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  const warn = console.warn; const warns: string[] = []
  console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')) }
  try {
    const k = ingest()
    expect(await k.backfill()).toBe(0)
    expect(bad.calls.length).toBe(1)
    expect(await k.backfill()).toBe(0)
    expect(bad.calls.length).toBe(1)
    expect(warns.filter((w) => w.includes('768 chiều')).length).toBe(1)
    // Nguồn mới: không gọi embedding với model đã biết là sai.
    const { id } = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'Sai chiều', body: 'Nội dung sai chiều.', addedBy: 'u1' }))
    await drain(k)
    expect(await src(id)).toMatchObject({ status: 'ready_lexical' })
    expect(bad.calls.length).toBe(1)
    // Quản trị chọn lại model đúng: chạy lại.
    await db.update(schema.orgPolicy).set({ kbEmbedding: 'cred1/emb-1' }).where(eq(schema.orgPolicy.orgId, 'o1'))
    expect(await k.backfill()).toBeGreaterThan(0)
  } finally { console.warn = warn; await bad.close() }
})

test('lỗi không phải lỗi trích chữ (lỗi lập trình, giải mã, ràng buộc DB): sau 3 lần báo câu trung tính, không nói "quá lâu"', async () => {
  let now = new Date()
  const k = new KbIngest({ db, master, fetch, now: () => now, fetchPage: async (url) => ({ html: undefined as never, url }) })
  const { id } = await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://anphat.vn/lỗi-lạ', addedBy: 'u1' }))
  const warn = console.warn; console.warn = () => {}
  try {
    for (const m of [0, 2, 20]) { now = new Date(Date.now() + m * 60_000); await k.tick() }
  } finally { console.warn = warn }
  expect(await src(id)).toMatchObject({ status: 'error', attempts: 3, error: 'Lỗi khi xử lý, đã thử 3 lần.' })
  await db.delete(schema.kbSource).where(eq(schema.kbSource.id, id))
})
