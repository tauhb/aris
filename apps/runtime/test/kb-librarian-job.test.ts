// apps/runtime/test/kb-librarian-job.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addNoteSource, createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { KbLibrarian } from '../src/kb/librarian/job.ts'
import { KbIngest } from '../src/kb/ingest.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const sent: unknown[] = []
const replies: string[] = []
const fakeFetch = (async (_u: string, init: RequestInit) => {
  sent.push(JSON.parse(String(init.body)))
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: replies.shift() ?? '{}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const links: string[] = []
const lib = () => new KbLibrarian({ db, master, fetch: fakeFetch, redact: async () => (x) => x, checkLink: async (u) => { links.push(u); return { ok: true, status: 200 } }, log: () => {} })
const row = () => db.select().from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, 'k1')).then((r) => r[0]!)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'Hà', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' })
  await db.insert(schema.kbCollection).values({ id: 'k1', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' })
  await addNoteSource(db, master, { collectionId: 'k1', title: 'FAQ', body: '## Giao hàng\nNội thành 1–2 ngày. Xem https://anphat.vn/giao-hang', addedBy: 'u1' })
  const k = new KbIngest({ db, master, fetchPage: async () => { throw new Error('không') } }); while ((await k.tick()) > 0) { /* hết */ }
})
afterAll(async () => { await end(); await t?.drop() })

test('đêm: bộ chưa bật Thủ thư chỉ lint (không gọi model); đặt linted_at, nhả giữ chỗ', async () => {
  // 2026-11-24T19:30Z = 02:30 thứ Tư giờ Việt Nam.
  expect(await lib().tick({ now: new Date('2026-11-24T19:30:00Z') })).toBe(1)
  expect(sent).toEqual([])
  expect(links).toEqual(['https://anphat.vn/giao-hang'])
  const r = await row()
  expect(r.lintedAt).toEqual(new Date('2026-11-24T19:30:00Z'))
  expect(r.lockedUntil).toBeNull()
})

test('"Chưng cất ngay" khi đã bật: chỉ chưng cất, ghi last_run và history', async () => {
  await db.update(schema.kbLibrarian).set({ enabled: true, runRequestedAt: new Date('2026-11-25T03:00:00Z') }).where(eq(schema.kbLibrarian.collectionId, 'k1'))
  replies.push(JSON.stringify({ topics: [{ title: 'Giao hàng', summary: 'Thời gian giao', sources: ['s1'] }] }), JSON.stringify({ title: 'Giao hàng', summary: 'x', body: 'Nội thành 1–2 ngày [1].', conflicts: [] }))
  links.length = 0
  expect(await lib().tick({ now: new Date('2026-11-25T03:05:00Z') })).toBe(1)
  expect(links).toEqual([])
  const r = await row()
  expect(r.lastRun).toMatchObject({ pagesCreated: 1 })
  expect(r.history.length).toBe(1)
  expect(r.distilledAt).toEqual(new Date('2026-11-25T03:05:00Z'))
  expect((await db.select().from(schema.kbPage)).length).toBe(1)
})

test('lỗi một bộ không chặn: vẫn nhả giữ chỗ', async () => {
  await db.update(schema.kbLibrarian).set({ runRequestedAt: new Date('2026-11-25T05:00:00Z') }).where(eq(schema.kbLibrarian.collectionId, 'k1'))
  const broken = new KbLibrarian({ db, master, fetch: (async () => { throw new Error('mạng') }) as unknown as typeof fetch, redact: async () => { throw new Error('hỏng') }, checkLink: async () => ({ ok: true, status: 200 }), log: () => {} })
  await broken.tick({ now: new Date('2026-11-25T05:01:00Z') })
  expect((await row()).lockedUntil).toBeNull()
})

test('huỷ giữa bước chưng cất: không đặt mốc, không review, nhả chỗ; bộ đã nhận chưa làm cũng được nhả', async () => {
  await db.insert(schema.kbCollection).values({ id: 'k2', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay 2', createdBy: 'u1' })
  await db.update(schema.kbLibrarian).set({ runRequestedAt: new Date('2026-11-26T03:00:00Z') }).where(eq(schema.kbLibrarian.collectionId, 'k1'))
  const before = await row()
  const ac = new AbortController()
  const reviewed: string[] = []
  const j = new KbLibrarian({ db, master, fetch: fakeFetch, signal: ac.signal, redact: async () => { ac.abort(); return (x) => x }, checkLink: async (u) => { reviewed.push(u); return { ok: true, status: 200 } }, log: () => {} })
  await j.tick({ now: new Date('2026-11-26T03:05:00Z') })
  const after = await row()
  expect(after.distilledAt).toEqual(before.distilledAt)
  expect(after.lintedAt).toEqual(before.lintedAt)
  expect(after.history.length).toBe(before.history.length)
  expect(after.lockedUntil).toBeNull()
  const k2 = (await db.select().from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, 'k2')))[0]
  expect(k2?.lockedUntil ?? null).toBeNull()
})

test('đã huỷ trước khi làm: mọi bộ đã nhận được nhả, không đổi mốc', async () => {
  await db.insert(schema.kbCollection).values({ id: 'k3', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay 3', createdBy: 'u1' })
  const ac = new AbortController(); ac.abort()
  const j = new KbLibrarian({ db, master, fetch: fakeFetch, signal: ac.signal, redact: async () => (x) => x, checkLink: async () => ({ ok: true, status: 200 }), log: () => {} })
  expect(await j.tick({ now: new Date('2026-11-27T19:30:00Z') })).toBeGreaterThan(0)
  const k3 = (await db.select().from(schema.kbLibrarian).where(eq(schema.kbLibrarian.collectionId, 'k3')))[0]
  expect(k3?.lockedUntil ?? null).toBeNull()
  expect(k3?.lintedAt ?? null).toBeNull()
})
