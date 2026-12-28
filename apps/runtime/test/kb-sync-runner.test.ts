import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, startFakeEmbeddings, type TestDatabase } from '@aris/testkit'
import { createCollection, createDb, createSync, newWrappedSpaceKey, runMigrations, schema, seal, withTenant, type Db } from '@aris/db'
import { KbIngest } from '../src/kb/ingest.ts'
import { KbSync } from '../src/kb/sync/runner.ts'
import { SyncError, type Lister } from '../src/kb/sync/types.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, app: Db, ends: Array<() => Promise<void>> = [], fake: Awaited<ReturnType<typeof startFakeEmbeddings>>, kid: string, sid: string
const u1 = { userId: 'u1', orgId: 'o1' }
const T0 = Date.parse('2026-03-01T00:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000)

type F = { id: string; v: string; body: string; fail?: SyncError }
type State = { files: F[]; complete?: boolean; listError?: SyncError; gone?: string[]; failed?: Array<{ title: string; reason: string; externalId?: string }>; onDownload?: () => void }
const fakeLister = (state: State): Lister => ({
  list: async () => {
    if (state.listError) throw state.listError
    return { items: state.files.map((f) => ({ externalId: f.id, version: f.v, title: f.id, path: f.id, url: 'https://a.vn/' + f.id, mime: 'text/markdown', size: f.body.length })),
      complete: state.complete ?? true, skipped: 0, failed: state.failed ?? [], gone: state.gone }
  },
  download: async (i) => { state.onDownload?.(); const f = state.files.find((x) => x.id === i.externalId)!; if (f.fail) throw f.fail; return { data: Buffer.from(f.body), mime: 'text/markdown' } },
})
const run = async (state: State, now: Date | (() => Date), extra: { runBytes?: number } = {}) => {
  await db.update(schema.kbSync).set({ runRequestedAt: new Date(T0), lockedUntil: null, lastRunAt: null }).where(eq(schema.kbSync.id, sid))
  const clock = typeof now === 'function' ? now : () => now
  return new KbSync({ db, master, listerFor: async () => fakeLister(state), now: clock, ...extra }).tick()
}
const children = () => db.select({ ext: schema.kbSource.externalId, ver: schema.kbSource.externalVersion, status: schema.kbSource.status }).from(schema.kbSource).where(eq(schema.kbSource.syncId, sid)).orderBy(schema.kbSource.externalId)
const syncRow = () => db.select().from(schema.kbSync).where(eq(schema.kbSync.id, sid)).then((r) => r[0]!)
const lastRun = () => db.select().from(schema.kbSyncRun).where(eq(schema.kbSyncRun.syncId, sid)).then((r) => r.at(-1)!)
const sched = { every: 'day', at: '03:00' } as const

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
beforeEach(async () => {
  await db.delete(schema.kbSync).where(eq(schema.kbSync.collectionId, kid))
  await db.delete(schema.notification)
  sid = (await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 'Trang hỗ trợ', config: { startUrl: 'https://a.vn/', mode: 'prefix', prefix: 'https://a.vn/', maxPages: 100 }, schedule: sched, createdBy: 'u1', now: at(0) }))).id
})

test('lần đầu thêm hết; lần sau thêm, sửa, giữ, xoá đúng', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }, { id: 'b', v: '1', body: '# B' }] }, at(0))
  expect(await children()).toEqual([{ ext: 'a', ver: '1', status: 'pending' }, { ext: 'b', ver: '1', status: 'pending' }])
  await db.update(schema.kbSource).set({ status: 'ready' }).where(eq(schema.kbSource.syncId, sid))
  await run({ files: [{ id: 'a', v: '2', body: '# A2' }, { id: 'c', v: '1', body: '# C' }] }, at(10))
  expect(await children()).toEqual([{ ext: 'a', ver: '2', status: 'pending' }, { ext: 'c', ver: '1', status: 'pending' }])
  const s = await syncRow()
  expect(s.lastStats).toEqual({ added: 1, updated: 1, removed: 1, unchanged: 0, failed: 0 })
  expect(s.lastStatus).toBe('ok')
  expect((await lastRun()).items).toContainEqual({ title: 'b', change: 'removed' })
})

test('danh sách không đủ thì không xoá gì', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }, { id: 'c', v: '1', body: '# C' }] }, at(0))
  await run({ files: [{ id: 'a', v: '1', body: '# A' }], complete: false }, at(10))
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'c'])
  expect((await syncRow()).lastStatus).toBe('partial')
})

test('lỗi liệt kê giữ nguyên dữ liệu; auth → needs_reauth và báo người tạo một lần', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }] }, at(0))
  const err = new SyncError('Cần nối lại Google Drive', 'auth')
  await run({ files: [], listError: err }, at(10))
  expect((await children()).map((c) => c.ext)).toEqual(['a'])
  expect((await syncRow()).lastStatus).toBe('needs_reauth')
  const n = () => db.select().from(schema.notification).where(eq(schema.notification.type, 'kb.sync_failed'))
  const first = await n()
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ userId: 'u1', title: 'Đồng bộ cần nối lại', link: `/app/knowledge/${kid}` })
  await run({ files: [], listError: err }, at(20))
  expect(await n()).toHaveLength(1)
})

test('lỗi lạ khi liệt kê: ghi lỗi chung, không đụng nguồn con', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }] }, at(0))
  const l = { list: async () => { throw new TypeError('boom') }, download: async () => { throw new Error('x') } } as Lister
  await db.update(schema.kbSync).set({ runRequestedAt: new Date(T0), lockedUntil: null }).where(eq(schema.kbSync.id, sid))
  await new KbSync({ db, master, listerFor: async () => l, now: () => at(10) }).tick()
  expect((await children()).map((c) => c.ext)).toEqual(['a'])
  expect(await syncRow()).toMatchObject({ lastStatus: 'error', lastError: 'Lỗi khi đồng bộ, sẽ thử lại theo lịch.' })
})

test('tải lỗi từng tệp: đếm failed, tệp cũ không bị xoá', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }] }, at(0))
  await run({ files: [{ id: 'a', v: '2', body: '# A', fail: new SyncError('Tệp lớn hơn 10 MB, bỏ qua.', 'invalid') }, { id: 'b', v: '1', body: '# B' }] }, at(10))
  expect(await children()).toEqual([{ ext: 'a', ver: '1', status: 'pending' }, { ext: 'b', ver: '1', status: 'pending' }])
  const s = await syncRow()
  expect(s.lastStats).toMatchObject({ added: 1, failed: 1 })
  expect(s.lastStatus).toBe('partial')
  expect((await lastRun()).items).toContainEqual({ title: 'a', change: 'failed', reason: 'Tệp lớn hơn 10 MB, bỏ qua.' })
})

test('download ném gone chỉ ảnh hưởng một mục', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A', fail: new SyncError('Không tìm thấy', 'gone') }, { id: 'b', v: '1', body: '# B' }] }, at(0))
  expect((await children()).map((c) => c.ext)).toEqual(['b'])
  expect((await syncRow()).lastStats).toMatchObject({ added: 1, failed: 1 })
})

test('download auth: needs_reauth, không xoá gì', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }, { id: 'b', v: '1', body: '# B' }] }, at(0))
  await run({ files: [{ id: 'a', v: '2', body: '# A', fail: new SyncError('Token hết hạn', 'auth') }] }, at(10))
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'b'])
  expect((await syncRow()).lastStatus).toBe('needs_reauth')
})

test('website: trang 404 bị xoá kể cả khi không đủ', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }, { id: 'c', v: '1', body: '# C' }] }, at(0))
  await run({ files: [{ id: 'a', v: '1', body: '# A' }], complete: false, gone: ['c'] }, at(10))
  expect((await children()).map((c) => c.ext)).toEqual(['a'])
})

test('mục nằm trong failed (quá lớn) thì con cũ không bị xoá dù danh sách đủ', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A' }, { id: 'big', v: '1', body: '# Big' }] }, at(0))
  await run({ files: [{ id: 'a', v: '1', body: '# A' }], failed: [{ title: 'big', reason: 'Tệp lớn hơn 10 MB, bỏ qua.', externalId: 'big' }] }, at(10))
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'big'])
  expect((await syncRow()).lastStats).toMatchObject({ removed: 0, failed: 1 })
})

test('hết hạn mức tải thì để phần còn lại lần sau', async () => {
  const st = { files: [{ id: 'a', v: '1', body: '# AAAAAA' }, { id: 'b', v: '1', body: '# B' }] }
  await run(st, at(0), { runBytes: 5 })
  expect((await children()).map((c) => c.ext)).toEqual(['a'])
  expect(await syncRow()).toMatchObject({ lastStatus: 'partial', lastError: 'Hết hạn mức 200 MB của lần chạy, phần còn lại lấy ở lần sau' })
  await run(st, at(10), { runBytes: 5 })
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'b'])
})

const asGithub = () => db.update(schema.kbSync).set({ kind: 'github', config: { owner: 'o', repo: 'r', branch: 'main', path: '', exts: ['md'] } }).where(eq(schema.kbSync.id, sid))

test('hết giờ (12 phút từ lúc nhận): dừng tải, partial, không xoá gì', async () => {
  await asGithub()
  await run({ files: [{ id: 'old', v: '1', body: '# Old' }] }, at(0))
  let now = at(100)
  const st: State = { files: [{ id: 'a', v: '1', body: '# A' }, { id: 'b', v: '1', body: '# B' }], onDownload: () => { now = at(100 + 12) } }
  await run(st, () => now)
  // 'a' tải xong rồi đồng hồ nhảy 12 phút, 'b' để lần sau; 'old' vắng mặt nhưng không xoá vì chưa đủ.
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'old'])
  expect(await syncRow()).toMatchObject({ lastStatus: 'partial', lastError: 'Hết giờ, lần sau làm tiếp.' })
})

test('tick không chạy chồng; không có việc thì false', async () => {
  const gate: { open: () => void } = { open: () => {} }
  const slow: Lister = { list: () => new Promise((r) => { gate.open = () => r({ items: [], complete: true, skipped: 0, failed: [] }) }), download: async () => { throw new Error('x') } }
  const k = new KbSync({ db, master, listerFor: async () => slow, now: () => at(0) })
  const first = k.tick()
  await new Promise((r) => setTimeout(r, 100))
  expect(await k.tick()).toBe(false)
  gate.open()
  expect(await first).toBe(true)
  expect(await k.tick()).toBe(false)
})

test('nội dung không đổi thì không gọi embedding lại', async () => {
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', kbEmbedding: 'cred1/emb-1' }).onConflictDoNothing()
  const ingest = new KbIngest({ db, master, fetch, fetchPage: async () => { throw new Error('không dùng') } })
  await run({ files: [{ id: 'a', v: '1', body: '# A\nNội dung một.' }] }, at(0))
  await ingest.tick()
  expect((await children())[0]).toMatchObject({ status: 'ready' })
  const n = fake.calls.length
  await run({ files: [{ id: 'a', v: '2', body: '# A\nNội dung một.' }] }, at(10))
  expect((await children())[0]).toMatchObject({ ver: '2', status: 'pending' })
  await ingest.tick()
  expect(fake.calls.length).toBe(n)
  expect((await children())[0]).toMatchObject({ ver: '2', status: 'ready' })
})

test('mọi tệp tải đều hỏng: status error, 3 lần liền thì báo một lần', async () => {
  const st: State = { files: [{ id: 'a', v: '1', body: '# A', fail: new SyncError('x', 'temporary') }, { id: 'b', v: '1', body: '# B', fail: new SyncError('x', 'temporary') }] }
  await run(st, at(0))
  expect(await syncRow()).toMatchObject({ lastStatus: 'error', lastError: 'x' })
  await run(st, at(10))
  const n = () => db.select().from(schema.notification).where(eq(schema.notification.type, 'kb.sync_failed'))
  expect(await n()).toHaveLength(0)
  await run(st, at(20))
  const got = await n()
  expect(got).toHaveLength(1)
  expect(got[0]).toMatchObject({ title: 'Đồng bộ lỗi 3 lần liền' })
})

test('một tệp tải được, một tệp hỏng: vẫn partial', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A', fail: new SyncError('x', 'temporary') }, { id: 'b', v: '1', body: '# B' }] }, at(0))
  expect((await syncRow()).lastStatus).toBe('partial')
})

test('download auth giữ nguyên câu báo của lister', async () => {
  await run({ files: [{ id: 'a', v: '1', body: '# A', fail: new SyncError('Token GitHub không còn dùng được', 'auth') }] }, at(0))
  expect(await syncRow()).toMatchObject({ lastStatus: 'needs_reauth', lastError: 'Token GitHub không còn dùng được' })
})

test('ghi chú của danh sách và ghi chú hạn mức được nối', async () => {
  const st = { files: [{ id: 'a', v: '1', body: '# AAAAAA' }, { id: 'b', v: '1', body: '# B' }] }
  await db.update(schema.kbSync).set({ runRequestedAt: new Date(T0), lockedUntil: null, lastRunAt: null }).where(eq(schema.kbSync.id, sid))
  const l = fakeLister(st); const base = l.list
  l.list = async (s) => ({ ...(await base(s)), note: 'A' })
  await new KbSync({ db, master, listerFor: async () => l, now: () => at(0), runBytes: 5 }).tick()
  const e = (await syncRow()).lastError
  expect(e).toContain('A')
  expect(e).toContain('Hết hạn mức 200 MB của lần chạy, phần còn lại lấy ở lần sau')
})

test('website: nội dung đã có trong bộ nhớ thì không bị bỏ vì quá giờ; hạn giờ của lister nhỏ hơn hạn của runner', async () => {
  let now = at(100)
  const st: State = { files: [{ id: 'a', v: '1', body: '# A' }, { id: 'b', v: '1', body: '# B' }], onDownload: () => { now = at(100 + 12) } }
  const seen: Array<Date | undefined> = []
  await db.update(schema.kbSync).set({ runRequestedAt: new Date(T0), lockedUntil: null, lastRunAt: null }).where(eq(schema.kbSync.id, sid))
  await new KbSync({ db, master, listerFor: async (_s, _t, o) => { seen.push(o?.deadline); return fakeLister(st) }, now: () => now }).tick()
  expect((await children()).map((c) => c.ext)).toEqual(['a', 'b'])
  expect((await syncRow()).lastStatus).toBe('ok')
  // leaseMs 15 phút − 3 phút (chừa kết thúc) − 2 phút (chừa ghi) = 10 phút kể từ lúc nhận.
  expect(seen[0]?.getTime()).toBe(at(100).getTime() + 10 * 60_000)
})

test('thông báo theo từng đợt: ok thì resolve, lần cần nối lại sau báo lại', async () => {
  const err = new SyncError('Cần nối lại', 'auth')
  const n = () => db.select().from(schema.notification).where(eq(schema.notification.type, 'kb.sync_failed'))
  await run({ files: [], listError: err }, at(0))
  expect(await n()).toHaveLength(1)
  expect((await n())[0]!.resolvedAt).toBeNull()
  await run({ files: [{ id: 'a', v: '1', body: '# A' }] }, at(10))
  expect((await syncRow()).lastStatus).toBe('ok')
  expect((await n())[0]!.resolvedAt).not.toBeNull()
  await run({ files: [], listError: err }, at(20))
  const rows = await n()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.resolvedAt).toBeNull()
  expect(rows[0]!.readAt).toBeNull()
})

test('partial không resolve thông báo đang mở', async () => {
  await run({ files: [], listError: new SyncError('Cần nối lại', 'auth') }, at(0))
  await run({ files: [{ id: 'a', v: '1', body: '# A' }], complete: false }, at(10))
  expect((await syncRow()).lastStatus).toBe('partial')
  expect((await db.select().from(schema.notification).where(eq(schema.notification.type, 'kb.sync_failed')))[0]!.resolvedAt).toBeNull()
})
