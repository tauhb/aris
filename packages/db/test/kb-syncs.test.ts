// packages/db/test/kb-syncs.test.ts — NC6c Task 2: CRUD đồng bộ, token mã hoá, nguồn con chỉ đọc
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFileSource, createCollection, createDb, createSync, deleteSource, deleteSync, listSources, listSyncRuns, listSyncs, newWrappedSpaceKey, renameSource, replaceFileSource, requestSyncRun,
  runMigrations, schema, SYNCED_READONLY, setSyncPaused, setSyncSecret, updateNoteSource, updateSync, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string, syncId: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const web = { startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix' as const, prefix: 'https://anphat.vn/ho-tro', maxPages: 100 }
const gh = { owner: 'a', repo: 'b', branch: 'main', path: '', exts: ['md'] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Hà', email: 'u1@x.vn' }, { id: 'u3', name: 'Lan', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u3', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('tạo đồng bộ thì xếp chạy ngay; danh sách có chữ trạng thái', async () => {
  const now = new Date('2026-11-29T00:00:00Z')
  const { id } = await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 'anphat.vn/ho-tro', config: web, schedule: { every: 'day', at: '07:00' }, createdBy: 'u1', now }))
  syncId = id
  const [v] = await withTenant(app, u1, (tx) => listSyncs(tx, kid, now))
  expect(v).toMatchObject({ id, kind: 'website', paused: false, running: false, hasSecret: false, sourceCount: 0, chunkCount: 0, createdByName: 'Hà', nextRunAt: null })
  expect(v!.runRequestedAt?.toISOString()).toBe(now.toISOString())
  const [row] = await sys.select().from(schema.kbSync).where(eq(schema.kbSync.id, id))
  expect(row!.runRequestedAt?.toISOString()).toBe(now.toISOString())
  expect(row!.nextRunAt).toBeNull()
  await expect(withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'drive', title: 'D', config: { fileId: 'f', isFolder: true, recursive: true, name: 'D' }, schedule: { every: 'hour' }, createdBy: 'u1' })))
    .rejects.toMatchObject({ code: 'INVALID' })
})

test('trần 10 đồng bộ mỗi bộ', async () => {
  const k2 = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Bộ hai', createdBy: 'u1' }))).id
  for (let i = 0; i < 10; i++) await withTenant(app, u1, (tx) => createSync(tx, { collectionId: k2, kind: 'website', title: `w${i}`, config: web, schedule: { every: 'hour' }, createdBy: 'u1' }))
  await expect(withTenant(app, u1, (tx) => createSync(tx, { collectionId: k2, kind: 'website', title: 'w10', config: web, schedule: { every: 'hour' }, createdBy: 'u1' })))
    .rejects.toMatchObject({ code: 'CONFLICT', message: 'Bộ này đã có 10 đồng bộ' })
})

test('Đồng bộ ngay: chặn khi vừa chạy dưới 5 phút', async () => {
  const now = new Date('2026-11-29T01:00:00Z')
  await sys.update(schema.kbSync).set({ runRequestedAt: null, lastRunAt: new Date(now.getTime() - 60_000) }).where(eq(schema.kbSync.id, syncId))
  await expect(withTenant(app, u1, (tx) => requestSyncRun(tx, syncId, now))).rejects.toMatchObject({ code: 'CONFLICT', message: 'Vừa đồng bộ, thử lại sau ít phút' })
  await withTenant(app, u1, (tx) => requestSyncRun(tx, syncId, new Date(now.getTime() + 5 * 60_000)))
  // đã có yêu cầu chờ chạy thì chặn
  await expect(withTenant(app, u1, (tx) => requestSyncRun(tx, syncId, new Date(now.getTime() + 20 * 60_000)))).rejects.toMatchObject({ code: 'CONFLICT' })
  // đang chạy thì chặn
  await sys.update(schema.kbSync).set({ runRequestedAt: null, lockedUntil: new Date(now.getTime() + 3_600_000) }).where(eq(schema.kbSync.id, syncId))
  await expect(withTenant(app, u1, (tx) => requestSyncRun(tx, syncId, now))).rejects.toMatchObject({ code: 'CONFLICT' })
  await sys.update(schema.kbSync).set({ lockedUntil: null, lastRunAt: null }).where(eq(schema.kbSync.id, syncId))
})

test('token GitHub mã hoá, aris_app chỉ thấy hasSecret', async () => {
  const { id } = await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'github', title: 'a/b', config: gh, schedule: { every: '6h' }, createdBy: 'u1' }))
  await setSyncSecret(sys, master, id, 'github_pat_x')
  const [raw] = await sys.select({ secret: schema.kbSync.secret }).from(schema.kbSync).where(eq(schema.kbSync.id, id))
  expect(raw!.secret).not.toContain('github_pat_x')
  expect((await withTenant(app, u1, (tx) => listSyncs(tx, kid))).find((s) => s.id === id)!.hasSecret).toBe(true)
  await setSyncSecret(sys, master, id, null)
  expect((await withTenant(app, u1, (tx) => listSyncs(tx, kid))).find((s) => s.id === id)!.hasSecret).toBe(false)
})

test('nguồn con chỉ đọc; xoá đồng bộ giữ hoặc xoá nguồn con', async () => {
  const src = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'a.md', mime: 'text/markdown', data: Buffer.from('# A'), addedBy: 'u1' }))
  await sys.update(schema.kbSource).set({ syncId, externalId: 'a.md', externalVersion: 'v1' }).where(eq(schema.kbSource.id, src.id))
  await expect(withTenant(app, u1, (tx) => renameSource(tx, src.id, 'x'))).rejects.toMatchObject({ code: 'FORBIDDEN', message: SYNCED_READONLY })
  await expect(withTenant(app, u1, (tx) => deleteSource(tx, src.id))).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(withTenant(app, u1, (tx) => replaceFileSource(tx, master, { id: src.id, mime: 'text/plain', data: Buffer.from('x') }))).rejects.toMatchObject({ code: 'FORBIDDEN', message: SYNCED_READONLY })
  await expect(withTenant(app, u1, (tx) => updateNoteSource(tx, master, { id: src.id, title: 'x' }))).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const listed = await withTenant(app, u1, (tx) => listSources(tx, kid))
  expect(listed.find((s) => s.id === src.id)).toMatchObject({ syncId, externalPath: null, externalUrl: null })
  await withTenant(app, u1, (tx) => deleteSync(tx, syncId, { keepSources: true }))
  const [kept] = await sys.select({ syncId: schema.kbSource.syncId, ext: schema.kbSource.externalId }).from(schema.kbSource).where(eq(schema.kbSource.id, src.id))
  expect(kept).toEqual({ syncId: null, ext: 'a.md' })
  await withTenant(app, u1, (tx) => renameSource(tx, src.id, 'đổi tên được'))
})

test('xoá đồng bộ mặc định xoá nguồn con và đoạn', async () => {
  const { id } = await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 's2', config: web, schedule: { every: 'hour' }, createdBy: 'u1' }))
  const src = await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'b.md', mime: 'text/markdown', data: Buffer.from('# B'), addedBy: 'u1' }))
  await sys.update(schema.kbSource).set({ syncId: id, externalId: 'b.md' }).where(eq(schema.kbSource.id, src.id))
  await withTenant(app, u1, (tx) => deleteSync(tx, id, { keepSources: false }))
  expect(await sys.select({ id: schema.kbSource.id }).from(schema.kbSource).where(eq(schema.kbSource.id, src.id))).toEqual([])
  await expect(withTenant(app, u1, (tx) => deleteSync(tx, id, { keepSources: false }))).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tạm dừng rồi tiếp tục đặt lại next_run_at; sửa lịch và cấu hình', async () => {
  const { id } = await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 's3', config: web, schedule: { every: 'hour' }, createdBy: 'u1' }))
  const at = new Date('2026-11-29T02:00:00Z')
  await sys.update(schema.kbSync).set({ nextRunAt: at, runRequestedAt: null }).where(eq(schema.kbSync.id, id))
  await withTenant(app, u1, (tx) => setSyncPaused(tx, id, true))
  const [p] = await withTenant(app, u1, (tx) => listSyncs(tx, kid)).then((l) => l.filter((s) => s.id === id))
  expect(p).toMatchObject({ paused: true })
  expect(p!.nextRunAt?.toISOString()).toBe(at.toISOString())
  await withTenant(app, u1, (tx) => setSyncPaused(tx, id, false))
  const [r] = await withTenant(app, u1, (tx) => listSyncs(tx, kid)).then((l) => l.filter((s) => s.id === id))
  expect(r).toMatchObject({ paused: false, nextRunAt: null })
  await sys.update(schema.kbSync).set({ nextRunAt: at }).where(eq(schema.kbSync.id, id))
  const now = new Date('2026-11-29T03:00:00Z')
  await withTenant(app, u1, (tx) => updateSync(tx, id, { schedule: { every: 'week', at: '08:00', weekday: 1 }, now }))
  const [row] = await sys.select().from(schema.kbSync).where(eq(schema.kbSync.id, id))
  expect(row).toMatchObject({ nextRunAt: null, runRequestedAt: null })
  await withTenant(app, u1, (tx) => updateSync(tx, id, { config: { ...web, maxPages: 50 }, now }))
  const [row2] = await sys.select().from(schema.kbSync).where(eq(schema.kbSync.id, id))
  expect(row2!.runRequestedAt?.toISOString()).toBe(now.toISOString())
  expect(await withTenant(app, u1, (tx) => listSyncRuns(tx, id))).toEqual([])
})

test('trần 100 đồng bộ mỗi công ty tính cả đồng bộ ở space khác', async () => {
  await sys.insert(schema.user).values({ id: 'u2', name: 'Bình', email: 'u2@x.vn' })
  await sys.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'Hai', ownerId: 'u2' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') })
  const k2 = (await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's2', name: 'Của Bình', createdBy: 'u2' }))).id
  const [{ n }] = (await sys.execute(sql`select count(*)::int as n from kb_sync where org_id = 'o1'`)).rows as Array<{ n: number }>
  await sys.execute(sql`insert into kb_sync (org_id, collection_id, space_id, kind, title, config, schedule, created_by)
    select 'o1', ${k2}, 's2', 'website', 'x' || g, '{}'::jsonb, '{"every":"hour"}'::jsonb, 'u2' from generate_series(1, ${100 - n}) g`)
  // u1 không thấy các đồng bộ của s2, vẫn bị chặn vì công ty đã đủ 100
  expect((await withTenant(app, u1, (tx) => listSyncs(tx, k2))).length).toBe(0)
  await expect(withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 'thừa', config: web, schedule: { every: 'hour' }, createdBy: 'u1' })))
    .rejects.toMatchObject({ code: 'CONFLICT', message: 'Công ty đã có 100 đồng bộ' })
})
