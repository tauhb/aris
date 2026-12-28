import { randomBytes } from 'node:crypto'
import { eq, and } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startFakeEmbeddings, type TestDatabase } from '@aris/testkit'
import { createDb, runMigrations, schema, seal, type Db } from '@aris/db'
import { embedBatched, kbEmbedder, probeCompanyEmbedding, probeEmbedding } from '../src/kb/embed.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, fake: Awaited<ReturnType<typeof startFakeEmbeddings>>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  fake = await startFakeEmbeddings()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.modelCredential).values({ id: 'cred1', orgId: 'o1', ownerId: 'u1', label: 'OpenAI', baseUrl: fake.url, apiKey: seal(master, 'sk-test', 'model_credential:cred1'), models: ['gpt'], embeddingModel: 'emb-1' } as never)
})
afterAll(async () => { await fake.close(); await end(); await t?.drop() })

test('chưa chọn model embedding thì null', async () => {
  expect(await kbEmbedder(db, master, 'o1', { fetch })).toBeNull()
})

test('chọn rồi thì nhúng theo lô 64, gửi dimensions 1024, ghi usage embedding với userId', async () => {
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', kbEmbedding: 'cred1/emb-1' })
  const e = (await kbEmbedder(db, master, 'o1', { fetch }))!
  expect(e.model).toBe('emb-1')
  const texts = Array.from({ length: 70 }, (_, i) => `đoạn số ${i}`)
  const v = await embedBatched(e, texts, { usage: { db, orgId: 'o1', spaceId: 's1', botId: 'kb:k1', userId: 'u1' } })
  expect(v!.length).toBe(70)
  expect(v![0]!.length).toBe(1024)
  expect(fake.calls.map((c) => c.inputs.length)).toEqual([64, 6])
  expect(fake.calls[0]!.dimensions).toBe(1024)
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'embedding')).orderBy(schema.usageRecord.createdAt, schema.usageRecord.inputTokens)
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({ botId: 'kb:k1', userId: 'u1', model: 'cred1/emb-1', outputTokens: 0 })
})

test('429 thử lại; lỗi mãi thì trả null', async () => {
  const e = (await kbEmbedder(db, master, 'o1', { fetch }))!
  fake.fail(429, 1)
  expect((await embedBatched(e, ['a b'], { usage: { db, orgId: 'o1', spaceId: 's1', botId: 'kb:k1' } }))!.length).toBe(1)
  fake.fail(500)
  expect(await embedBatched(e, ['a b'], { usage: { db, orgId: 'o1', spaceId: 's1', botId: 'kb:k1' }, tries: 2 })).toBeNull()
  fake.fail(null)
})

test('probeEmbedding báo số chiều; model trả khác 1024 là lỗi', async () => {
  expect(await probeEmbedding({ baseUrl: fake.url, apiKey: 'k' }, 'emb-1', { fetch })).toMatchObject({ ok: true, dims: 1024 })
  const bad = await startFakeEmbeddings({ dims: 768 })
  expect(await probeEmbedding({ baseUrl: bad.url, apiKey: 'k' }, 'x', { fetch })).toEqual({ ok: false, message: 'Model trả 768 chiều, Kho cần 1.024 chiều.' })
  await bad.close()
})

const usage = () => ({ db, orgId: 'o1', spaceId: 's1', botId: 'kb:k1' })
const addCred = async (id: string, v: Record<string, unknown> = {}) => db.insert(schema.modelCredential).values({ id, orgId: 'o1', ownerId: 'u1', label: id, baseUrl: fake.url, apiKey: seal(master, 'sk', `model_credential:${id}`), models: ['gpt'], embeddingModel: 'emb-1', ...v } as never)
const withRef = async (ref: string) => { await db.update(schema.orgPolicy).set({ kbEmbedding: ref }).where(eq(schema.orgPolicy.orgId, 'o1')); return kbEmbedder(db, master, 'o1', { fetch }) }

test('kbEmbedder từ chối khoá không hợp lệ', async () => {
  await addCred('c-chatgpt', { authKind: 'chatgpt' })
  expect(await withRef('c-chatgpt/emb-1')).toBeNull()
  await addCred('c-ok')
  expect(await withRef('c-ok/other-model')).toBeNull()
  expect(await withRef('c-ok/emb-1')).not.toBeNull()
  await db.insert(schema.space).values({ id: 'sp1', orgId: 'o1', name: 'S', isPersonal: true, ownerId: 'u1' } as never)
  await addCred('c-space', { spaceId: 'sp1' })
  expect(await withRef('c-space/emb-1')).toBeNull()
  await db.insert(schema.organization).values({ id: 'o2', name: 'O2', slug: 'o2' })
  await db.insert(schema.modelCredential).values({ id: 'c-other', orgId: 'o2', ownerId: 'u1', label: 'x', baseUrl: fake.url, apiKey: seal(master, 'sk', 'model_credential:c-other'), models: ['gpt'], embeddingModel: 'emb-1' } as never)
  expect(await withRef('c-other/emb-1')).toBeNull()
  expect(await withRef('c-gone/emb-1')).toBeNull()
  for (const bad of ['khong-co-gach', '/emb-1', 'c-ok/']) expect(await withRef(bad)).toBeNull()
  await addCred('c-badkey', { apiKey: 'không-phải-bản-mã' })
  expect(await withRef('c-badkey/emb-1')).toBeNull()
})

test('signal đã huỷ thì không gọi mạng, trả null', async () => {
  const e = (await withRef('c-ok/emb-1'))!
  const n = fake.calls.length
  const ac = new AbortController(); ac.abort()
  expect(await embedBatched(e, ['a b'], { usage: usage(), signal: ac.signal })).toBeNull()
  expect(fake.calls.length).toBe(n)
})

test('400/401 không thử lại; 429 một lần thì đúng 2 lần gọi; 500 mãi với tries 2 thì đúng 2 lần gọi', async () => {
  const e = (await withRef('c-ok/emb-1'))!
  for (const st of [400, 401]) {
    fake.calls.length = 0; fake.fail(st)
    expect(await embedBatched(e, ['a b'], { usage: usage() })).toBeNull()
    expect(fake.calls.length).toBe(1)
  }
  fake.calls.length = 0; fake.fail(429, 1)
  expect(await embedBatched(e, ['a b'], { usage: usage() })).not.toBeNull()
  expect(fake.calls.length).toBe(2)
  fake.calls.length = 0; fake.fail(500)
  expect(await embedBatched(e, ['a b'], { usage: usage(), tries: 2 })).toBeNull()
  expect(fake.calls.length).toBe(2)
  fake.fail(null)
})

test('lỗi mạng (cắt kết nối) được thử lại', async () => {
  const e = (await withRef('c-ok/emb-1'))!
  fake.calls.length = 0; fake.dropConnections(1)
  expect(await embedBatched(e, ['a b'], { usage: usage() })).not.toBeNull()
  expect(fake.calls.length).toBe(2)
})

test('server trả 768 chiều thì embedBatched trả null, vẫn ghi usage (nhà cung cấp đã tính tiền, model ghi theo ref khoá/model như các lời gọi khác) và báo số chiều', async () => {
  const bad = await startFakeEmbeddings({ dims: 768 })
  const e = { ref: 'x/y', model: 'y-768', embed: (texts: string[]) => fetch(`${bad.url}/embeddings`, { method: 'POST', body: JSON.stringify({ model: 'y', input: texts }) }).then((r) => r.json()).then((j: any) => ({ vectors: j.data.map((d: any) => d.embedding), tokens: 7 })) }
  const dims: number[] = []
  expect(await embedBatched(e, ['a b'], { usage: usage(), onBadDims: (d) => dims.push(d) })).toBeNull()
  expect(dims).toEqual([768])
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.model, 'x/y'))
  expect(rows).toMatchObject([{ kind: 'embedding', inputTokens: 7, botId: 'kb:k1' }])
  await bad.close()
})

test('recordUsage: bỏ userId thì lấy chủ bot, userId null thì lưu null', async () => {
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' } as never)
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B1' } as never)
  const e = (await withRef('c-ok/emb-1'))!
  await embedBatched(e, ['x1 y1'], { usage: { db, orgId: 'o1', spaceId: 's1', botId: 'b1' } })
  await embedBatched(e, ['x2 y2'], { usage: { db, orgId: 'o1', spaceId: 's1', botId: 'b1', userId: null } })
  const rows = await db.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.botId, 'b1'), eq(schema.usageRecord.kind, 'embedding'))).orderBy(schema.usageRecord.createdAt)
  expect(rows.map((r) => r.userId)).toEqual(['u1', null])
})

test('probeCompanyEmbedding: chỉ khoá API của công ty; khoá space, khoá gói, công ty khác đều từ chối, không lộ khoá', async () => {
  const before = fake.calls.length
  expect(await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-ok', model: 'emb-1' }, fetch)).toMatchObject({ ok: true, dims: 1024 })
  expect(fake.calls.length).toBe(before + 1)
  const no = { ok: false, message: 'Chỉ dùng được khoá API của công ty cho embedding.' }
  expect(await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-space', model: 'emb-1' }, fetch)).toEqual(no)
  expect(await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-chatgpt', model: 'emb-1' }, fetch)).toEqual(no)
  expect(await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-other', model: 'emb-1' }, fetch)).toEqual(no)
  expect(await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-gone', model: 'emb-1' }, fetch)).toEqual(no)
  const bad = await probeCompanyEmbedding(db, master, { orgId: 'o1', credentialId: 'c-badkey', model: 'emb-1' }, fetch)
  expect(bad).toEqual({ ok: false, message: 'Không mở được khoá của nhà cung cấp này.' })
  expect(fake.calls.length).toBe(before + 1)
})
