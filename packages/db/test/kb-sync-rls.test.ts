// packages/db/test/kb-sync-rls.test.ts — NC6c: RLS và cột bí mật của kb_sync, kb_sync_run, migration 0090
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, createCollection, newWrappedSpaceKey, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
let t: TestDatabase, sys: Db, app: Db, kid: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const u2 = { userId: 'u2', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'Hà', email: 'u1@x.vn' }, { id: 'u2', name: 'Bình', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(Buffer.alloc(32, 1), 's1') })
  kid = (await withTenant(app, u1, (tx) => createCollection(tx, { orgId: 'o1', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' }))).id
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('thành viên space tạo, đọc kb_sync; người ngoài không thấy', async () => {
  const id = randomUUID()
  await withTenant(app, u1, (tx) => tx.insert(schema.kbSync).values({ id, orgId: 'o1', collectionId: kid, spaceId: 's1', kind: 'website', title: 'anphat.vn',
    config: { startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix', prefix: 'https://anphat.vn/ho-tro', maxPages: 100 }, schedule: { every: 'day', at: '07:00' }, createdBy: 'u1' }))
  const mine = await withTenant(app, u1, (tx) => tx.select({ id: schema.kbSync.id, has: schema.kbSync.hasSecret }).from(schema.kbSync))
  expect(mine).toEqual([{ id, has: false }])
  expect(await withTenant(app, u2, (tx) => tx.select({ id: schema.kbSync.id }).from(schema.kbSync))).toEqual([])
})
test('aris_app không đọc được cột secret', async () => {
  await failsWith(withTenant(app, u1, (tx) => tx.execute(sql`select secret from kb_sync`)), /permission denied/)
})
test('aris_app không ghi được cột secret', async () => {
  await failsWith(withTenant(app, u1, (tx) => tx.execute(sql`update kb_sync set secret = 'x'`)), /permission denied/)
})
test('aris_app không ghi được kb_sync_run', async () => {
  await failsWith(withTenant(app, u1, (tx) => tx.execute(sql`insert into kb_sync_run (id, org_id, sync_id, collection_id, trigger, status, stats, started_at, finished_at)
    values ('r', 'o1', 'x', ${kid}, 'manual', 'ok', '{}'::jsonb, now(), now())`)), /permission denied/)
})
test('người ngoài space không tạo được kb_sync', async () => {
  await expect(withTenant(app, u2, (tx) => tx.insert(schema.kbSync).values({ orgId: 'o1', collectionId: kid, spaceId: 's1', kind: 'website', title: 'lén',
    config: { startUrl: 'https://a.vn', mode: 'prefix', prefix: 'https://a.vn', maxPages: 10 }, schedule: { every: 'hour' }, createdBy: 'u2' }))).rejects.toThrow()
})
test('connector google_drive hợp lệ; ràng buộc kind của kb_sync', async () => {
  await sys.insert(schema.connector).values({ orgId: 'o1', kind: 'google_drive', label: 'Google Drive', createdBy: 'u1' })
  await failsWith(sys.execute(sql`insert into kb_sync (id, org_id, collection_id, kind, title, config, schedule, created_by) values ('z','o1',${kid},'ftp','x','{}','{}','u1')`), /kb_sync_kind_chk/)
})
test('migration thêm connector Drive cho công ty đã có Gmail (chạy lại đúng câu INSERT…SELECT)', async () => {
  const file = readFileSync(new URL('../drizzle/0090_nc6c_dong_bo.sql', import.meta.url), 'utf8')
  const stmt = file.split('--> statement-breakpoint').map((x) => x.trim()).find((x) => x.includes('INSERT INTO connector'))
  expect(stmt).toBeTruthy()
  await sys.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' })
  await sys.insert(schema.connector).values({ orgId: 'o2', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
  await sys.execute(sql.raw(stmt!))
  await sys.execute(sql.raw(stmt!)) // lặp lại không nhân đôi
  const rows = await sys.select({ k: schema.connector.kind }).from(schema.connector).where(sql`org_id = 'o2'`)
  expect(rows.map((r) => r.k).sort()).toEqual(['google_drive', 'google_gmail'])
})
