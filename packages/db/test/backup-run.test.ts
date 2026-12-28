import { Client } from 'pg'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { backupHealth, createDb, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
const created = new Date('2026-12-01T00:00:00Z')
const hours = (n: number, from = created) => new Date(from.getTime() + n * 3600_000)
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl, 2); db = s.db; end = () => s.pool.end()
})
afterAll(async () => { await end?.(); await t?.drop() })
beforeEach(async () => {
  await db.delete(schema.backupRun); await db.delete(schema.organization)
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1', createdAt: created })
})
const run = (at: Date, o: { status?: 'running' | 'ok' | 'failed'; errorCode?: string } = {}) =>
  db.insert(schema.backupRun).values({ id: crypto.randomUUID(), startedAt: at, finishedAt: o.status === 'running' ? null : at, status: o.status ?? 'ok', errorCode: o.errorCode ?? null })

test('aris_app không đọc được', async () => {
  const c = new Client({ connectionString: t.appUrl }); await c.connect()
  await expect(c.query('select * from backup_run')).rejects.toThrow(/permission denied/)
  await c.end()
})

test('chưa có bản nào: tính 36 giờ từ lúc công ty được tạo; chưa có công ty thì không báo', async () => {
  expect((await backupHealth(db, hours(35))).stale).toBe(false)
  expect((await backupHealth(db, hours(37))).stale).toBe(true)
  await db.delete(schema.organization)
  expect((await backupHealth(db, hours(37))).stale).toBe(false)
})

test('36 giờ tính từ bản tốt cuối; dòng treo hay hỏng không làm mới mốc', async () => {
  await run(hours(100))
  expect((await backupHealth(db, new Date(hours(136).getTime() - 60_000))).stale).toBe(false)
  await run(hours(130), { status: 'running' })
  await run(hours(131), { status: 'failed', errorCode: 'DUMP_FAILED' })
  const h = await backupHealth(db, new Date(hours(136).getTime() + 60_000))
  expect(h.stale).toBe(true)
  expect(h.failed).toBe(true)
  expect(h.lastOk?.startedAt).toEqual(hours(100))
  expect(h.lastRun?.errorCode).toBe('DUMP_FAILED')
})

test('gửi ra ngoài lỗi vẫn là bản tốt, kèm offsiteFailed', async () => {
  await run(hours(1), { status: 'failed', errorCode: 'DUMP_FAILED' })
  await run(hours(2), { errorCode: 'OFFSITE_FAILED' })
  expect(await backupHealth(db, hours(3))).toMatchObject({ stale: false, failed: false, offsiteFailed: true })
})
