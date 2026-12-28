// packages/db/test/kb-sync-queue.test.ts — NC6c Task 3: hàng đợi đồng bộ phía runtime
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFileSource, claimSources, claimSync, createCollection, createDb, createSync, finishSyncRun, kbSyncTrigger, newWrappedSpaceKey, nextRun, putSyncedFile, readSyncToken, removeSyncedSource,
  runMigrations, schema, setSyncSecret, syncChildren, touchSyncedMeta, updateSync, withTenant, type ClaimedSync, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string, sid: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const web = { startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix' as const, prefix: 'https://anphat.vn/ho-tro', maxPages: 100 }
const sched = { every: 'day' as const, at: '07:00' }
const t0 = new Date('2026-11-29T00:00:00Z')
const stats = { added: 0, updated: 0, removed: 0, unchanged: 0, failed: 0 }
const syncRow = async () => (await sys.select().from(schema.kbSync).where(eq(schema.kbSync.id, sid)))[0]!
const request = (at: Date) => sys.update(schema.kbSync).set({ runRequestedAt: at, lockedUntil: null }).where(eq(schema.kbSync.id, sid))
const file = { externalId: 'https://anphat.vn/ho-tro/a', externalVersion: 'h1', externalUrl: 'https://anphat.vn/ho-tro/a', externalPath: '/ho-tro/a', title: 'A', mime: 'text/markdown', data: Buffer.from('# A') }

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
  sid = (await withTenant(app, u1, (tx) => createSync(tx, { collectionId: kid, kind: 'website', title: 'anphat.vn/ho-tro', config: web, schedule: sched, createdBy: 'u1', now: t0 }))).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('hai worker không nhận trùng một đồng bộ; claim đặt last_run_at là lúc bắt đầu', async () => {
  const now = new Date('2026-11-29T00:00:00Z')
  const [a, b] = await Promise.all([claimSync(sys, { leaseMs: 900_000, now }), claimSync(sys, { leaseMs: 900_000, now })])
  expect([a, b].filter(Boolean)).toHaveLength(1)
  const c = (a ?? b)!
  expect(c.trigger).toBe('manual')
  expect(c.timezone).toBe('Asia/Ho_Chi_Minh')
  expect(c.startedAt.toISOString()).toBe(now.toISOString())
  const row = await syncRow()
  expect(row.lastRunAt?.toISOString()).toBe(now.toISOString())
  expect(row.lockedUntil?.toISOString()).toBe(new Date(now.getTime() + 900_000).toISOString())
  // còn giữ chỗ thì không nhận lại
  expect(await claimSync(sys, { leaseMs: 900_000, now: new Date(now.getTime() + 1000) })).toBeNull()
})

test('thêm, sửa, xoá nguồn con; mất giữ chỗ thì không ghi', async () => {
  await request(t0)
  const s = (await claimSync(sys, { leaseMs: 900_000, now: t0 }))!
  expect(s).not.toBeNull()
  expect(await putSyncedFile(sys, master, s, file, null)).toBe('added')
  const [child] = await syncChildren(sys, s.id)
  expect(child).toMatchObject({ externalId: file.externalId, externalVersion: 'h1' })
  expect(await putSyncedFile(sys, master, s, { ...file, externalVersion: 'h2', data: Buffer.from('# A2') }, child!.id)).toBe('updated')
  const [row] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, child!.id))
  expect(row).toMatchObject({ status: 'pending', externalVersion: 'h2', attempts: 0, addedBy: 'u1', syncId: s.id, kind: 'file' })
  expect(await touchSyncedMeta(sys, s, child!.id, { title: 'A mới', externalPath: '/x', externalUrl: 'https://anphat.vn/x' })).toBe(true)
  expect((await syncChildren(sys, s.id))[0]).toMatchObject({ title: 'A mới', externalPath: '/x' })
  expect(await removeSyncedSource(sys, s, child!.id)).toBe(true)
  const lost = { ...s, lockedUntil: new Date(0) }
  expect(await putSyncedFile(sys, master, lost, file, null)).toBe('lost')
  expect(await syncChildren(sys, s.id)).toHaveLength(0)
  expect(await touchSyncedMeta(sys, lost, child!.id, { title: 'x', externalPath: 'x', externalUrl: 'x' })).toBe(false)
  expect(await removeSyncedSource(sys, lost, child!.id)).toBe(false)
  expect(await finishSyncRun(sys, lost, { status: 'ok', stats, items: [] })).toEqual({ ok: false, notify: null })
  await finishSyncRun(sys, s, { status: 'ok', stats, items: [], now: t0 })
})

test('đọc token đã mã hoá', async () => {
  await sys.update(schema.kbSync).set({ kind: 'github', config: { owner: 'a', repo: 'b', branch: 'main', path: '', exts: ['md'] } }).where(eq(schema.kbSync.id, sid))
  await setSyncSecret(sys, master, sid, 'github_pat_x')
  await request(t0)
  const s = (await claimSync(sys, { leaseMs: 900_000, now: t0 }))!
  expect(await readSyncToken(sys, master, s)).toBe('github_pat_x')
  await setSyncSecret(sys, master, sid, null)
  expect(await readSyncToken(sys, master, s)).toBeNull()
  await finishSyncRun(sys, s, { status: 'ok', stats, items: [], now: t0 })
  await sys.update(schema.kbSync).set({ kind: 'website', config: web }).where(eq(schema.kbSync.id, sid))
})

test('kết thúc lần chạy: nhật ký, lịch kế tiếp, giữ 30 lần', async () => {
  await sys.delete(schema.kbSyncRun).where(eq(schema.kbSyncRun.syncId, sid))
  let last: ClaimedSync | null = null, finish = t0
  for (let i = 0; i < 32; i++) {
    const start = new Date(t0.getTime() + i * 3_600_000)
    await request(start)
    last = (await claimSync(sys, { leaseMs: 900_000, now: start }))!
    finish = new Date(start.getTime() + 60_000)
    const items = Array.from({ length: 60 }, (_, k) => ({ title: `t${k}`, change: 'added' as const }))
    expect(await finishSyncRun(sys, last, { status: 'ok', stats, items, now: finish })).toEqual({ ok: true, notify: null })
  }
  const runs = await sys.select().from(schema.kbSyncRun).where(eq(schema.kbSyncRun.syncId, sid))
  expect(runs).toHaveLength(30)
  expect(runs[0]!.items).toHaveLength(50)
  const row = await syncRow()
  expect(row.nextRunAt?.toISOString()).toBe(nextRun(kbSyncTrigger(sched), 'Asia/Ho_Chi_Minh', finish)!.toISOString())
  expect(row.runRequestedAt).toBeNull()
  expect(row.lockedUntil).toBeNull()
  expect(row.lastRunAt?.toISOString()).toBe(last!.startedAt.toISOString())
  expect(row.lastStatus).toBe('ok')
})

test('báo người tạo đúng một lần: cần nối lại, lỗi 3 lần liền', async () => {
  let n = 0
  const run = async (status: 'ok' | 'error' | 'needs_reauth') => {
    const start = new Date(Date.UTC(2027, 0, 1) + (n++) * 3_600_000)
    await request(start)
    const s = (await claimSync(sys, { leaseMs: 900_000, now: start }))!
    return finishSyncRun(sys, s, { status, stats, error: status === 'ok' ? null : 'lỗi', items: [], now: new Date(start.getTime() + 1000) })
  }
  await sys.update(schema.kbSync).set({ failStreak: 0, notified: false }).where(eq(schema.kbSync.id, sid))
  expect((await run('needs_reauth')).notify).toBe('reauth')
  expect((await run('needs_reauth')).notify).toBeNull()
  expect(await run('ok')).toEqual({ ok: true, notify: null })
  expect(await syncRow()).toMatchObject({ notified: false, failStreak: 0 })
  expect((await run('error')).notify).toBeNull()
  expect((await run('error')).notify).toBeNull()
  expect((await run('error')).notify).toBe('streak')
  expect(await syncRow()).toMatchObject({ notified: true, failStreak: 3 })
  expect((await run('error')).notify).toBeNull()
})

test('partial không tăng cũng không đặt lại chuỗi lỗi', async () => {
  let n = 100
  const run = async (status: 'ok' | 'error' | 'partial') => {
    const start = new Date(Date.UTC(2027, 0, 1) + (n++) * 3_600_000)
    await request(start)
    const s = (await claimSync(sys, { leaseMs: 900_000, now: start }))!
    return finishSyncRun(sys, s, { status, stats, error: status === 'ok' ? null : 'lỗi', items: [], now: new Date(start.getTime() + 1000) })
  }
  await sys.update(schema.kbSync).set({ failStreak: 0, notified: false }).where(eq(schema.kbSync.id, sid))
  await run('error'); await run('error')
  await run('partial')
  expect(await syncRow()).toMatchObject({ failStreak: 2, notified: false })
  expect((await run('error')).notify).toBe('streak')
  await run('partial')
  expect(await syncRow()).toMatchObject({ failStreak: 3, notified: true })
  await run('ok')
  expect(await syncRow()).toMatchObject({ failStreak: 0, notified: false })
})

test('đổi cấu hình giữa lúc chạy: yêu cầu chạy mới còn nguyên, lịch lấy từ hàng hiện tại', async () => {
  await request(t0)
  const s = (await claimSync(sys, { leaseMs: 900_000, now: t0 }))!
  const mid = new Date(t0.getTime() + 60_000)
  const newSched = { every: 'hour' as const }
  await withTenant(app, u1, (tx) => updateSync(tx, sid, { config: { ...web, maxPages: 77 }, schedule: newSched, now: mid }))
  const fin = new Date(t0.getTime() + 120_000)
  await finishSyncRun(sys, s, { status: 'ok', stats, items: [], now: fin })
  const row = await syncRow()
  expect(row.runRequestedAt?.toISOString()).toBe(mid.toISOString())
  expect(row.nextRunAt?.toISOString()).toBe(nextRun(kbSyncTrigger(newSched), 'Asia/Ho_Chi_Minh', fin)!.toISOString())
  // yêu cầu đặt trước lúc bắt đầu thì được xoá
  const s2 = (await claimSync(sys, { leaseMs: 900_000, now: fin }))!
  await finishSyncRun(sys, s2, { status: 'ok', stats, items: [], now: new Date(fin.getTime() + 1000) })
  expect((await syncRow()).runRequestedAt).toBeNull()
  await sys.update(schema.kbSync).set({ config: web, schedule: sched }).where(eq(schema.kbSync.id, sid))
})

test('không nhận đồng bộ tạm dừng hoặc bộ đã lưu trữ', async () => {
  await request(t0)
  await sys.update(schema.kbSync).set({ paused: true }).where(eq(schema.kbSync.id, sid))
  expect(await claimSync(sys, { leaseMs: 900_000, now: t0 })).toBeNull()
  await sys.update(schema.kbSync).set({ paused: false }).where(eq(schema.kbSync.id, sid))
  await sys.update(schema.kbCollection).set({ archivedAt: t0 }).where(eq(schema.kbCollection.id, kid))
  expect(await claimSync(sys, { leaseMs: 900_000, now: t0 })).toBeNull()
  await sys.update(schema.kbCollection).set({ archivedAt: null }).where(eq(schema.kbCollection.id, kid))
  const s = await claimSync(sys, { leaseMs: 900_000, now: t0 })
  expect(s).not.toBeNull()
  await finishSyncRun(sys, s!, { status: 'ok', stats, items: [], now: t0 })
})

test('hàng nạp 6a ưu tiên nguồn tay', async () => {
  await sys.execute(sql`delete from kb_source`)
  await request(t0)
  const s = (await claimSync(sys, { leaseMs: 900_000, now: t0 }))!
  await putSyncedFile(sys, master, s, file, null)
  await new Promise((r) => setTimeout(r, 20))
  const manual = await addFileSource(sys, master, { collectionId: kid, title: 'tay', mime: 'text/plain', data: Buffer.from('x'), addedBy: 'u1' })
  const [c] = await claimSources(sys, { limit: 1, leaseMs: 60_000, now: new Date(Date.now() + 1000) })
  expect(c!.id).toBe(manual.id)
})
