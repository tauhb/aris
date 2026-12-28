// NC1: trạng thái nghỉ của model (bảng model_rest) và hạn 7 ngày của kết quả thử công cụ.
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, dropCredentialRests, dropRest, freshTools, putRest, readRests, runMigrations, schema, sweepRests, TOOLS_TTL_MS, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.user).values({ id: 'u', name: 'u', email: 'u@x.vn' })
  await sys.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u', spaceId: null, label: 'c1', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['m1'] })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('freshTools bỏ kết quả quá 7 ngày', () => {
  const now = 1_800_000_000_000
  expect(freshTools({ a: { ok: true, at: now - 1000 }, b: { ok: false, at: now - TOOLS_TTL_MS - 1 }, c: { ok: false, at: now } }, now)).toEqual({ a: true, c: false })
})

test('putRest ghi đè theo khoá, readRests chỉ trả dòng còn hạn, xoá theo khoá và theo credential', async () => {
  const now = Date.now()
  await putRest(sys, { orgId: 'o1', key: 'c1', credentialId: 'c1', until: now + 60_000, kind: 'limit' })
  await putRest(sys, { orgId: 'o1', key: 'c1', credentialId: 'c1', until: now + 120_000, kind: 'limit' })
  await putRest(sys, { orgId: 'o1', key: 'c1/m1', credentialId: 'c1', until: now - 1, kind: 'limit' })
  expect(await readRests(sys, 'o1', now)).toEqual([{ key: 'c1', credentialId: 'c1', until: now + 120_000, kind: 'limit' }])
  await sweepRests(sys, now)
  expect((await sys.select().from(schema.modelRest)).map((r) => r.key)).toEqual(['c1'])
  await dropRest(sys, 'o1', 'c1')
  expect(await readRests(sys, 'o1', now)).toEqual([])
  await putRest(sys, { orgId: 'o1', key: 'c1/m1', credentialId: 'c1', until: now + 60_000, kind: 'auth' })
  await dropCredentialRests(sys, 'c1')
  expect(await readRests(sys, 'o1', now)).toEqual([])
})

test('aris_app không đọc được model_rest', async () => {
  const e = await app.select().from(schema.modelRest).then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(/permission denied/)
})

test('migration chuyển tools_ok dạng cũ sang { ok, at } lùi 6 ngày', async () => {
  // Dữ liệu cũ đi qua cùng câu UPDATE của 0067 để chắc câu chuyển đúng với cả bảng rỗng lẫn có dữ liệu.
  await sys.execute(sql`UPDATE model_credential SET tools_ok = '{"m1": true}'::jsonb WHERE id = 'c1'`)
  await sys.execute(sql`UPDATE "model_credential" SET "tools_ok" = coalesce((
    SELECT jsonb_object_agg(e.k, jsonb_build_object('ok', e.v, 'at', (extract(epoch from now()) * 1000)::bigint - 6 * 86400000))
    FROM jsonb_each("tools_ok") AS e(k, v)
  ), '{}'::jsonb) WHERE id = 'c1'`)
  const [c] = await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, 'c1'))
  expect(c.toolsOk.m1.ok).toBe(true)
  expect(Date.now() - c.toolsOk.m1.at).toBeGreaterThan(6 * 86400_000 - 60_000)
  expect(freshTools(c.toolsOk)).toEqual({ m1: true })
})
