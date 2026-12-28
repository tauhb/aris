// packages/db/test/kb-sources-nc6d.test.ts
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  addFileSource, addNoteSource, addUrlSource, claimSources, createCollection, createDb, deleteSource, finishSource, newWrappedSpaceKey, replaceFileSource, retrySource,
  runMigrations, schema, updateNoteSource, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db, kid: string
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }
const changedAt = async () => (await sys.select().from(schema.kbCollection).where(eq(schema.kbCollection.id, kid)))[0]!.sourcesChangedAt
const reset = () => sys.update(schema.kbCollection).set({ sourcesChangedAt: null }).where(eq(schema.kbCollection.id, kid))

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

test('finishSource đặt content_updated_at; thêm nguồn đặt sources_changed_at; gapTopicId được ghi', async () => {
  await sys.insert(schema.kbGapTopic).values({ id: 'topic-1', orgId: 'o1', spaceId: 's1', collectionIds: [kid], title: 'x' })
  const before = new Date()
  const { id } = await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 't', body: 'b', addedBy: 'u1', gapTopicId: 'topic-1' }))
  expect((await changedAt())!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000)
  const [s0] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, id))
  expect(s0!.contentUpdatedAt).toBeNull(); expect(s0!.gapTopicId).toBe('topic-1')
  const [s] = await claimSources(sys, { limit: 1, leaseMs: 60_000 })
  await finishSource(sys, master, { source: s!, contentHash: 'h', chunks: [{ text: 'b', indexText: 'b', loc: {}, embedding: null }], embedModel: null })
  const [row] = await sys.select().from(schema.kbSource).where(eq(schema.kbSource.id, id))
  expect(row!.contentUpdatedAt).not.toBeNull()
})

test('mọi thao tác nguồn đều đặt sources_changed_at', async () => {
  const check = async (name: string, fn: () => Promise<unknown>) => { await reset(); await fn(); expect(await changedAt(), name).not.toBeNull() }
  let fileId = '', noteId = '', urlId = ''
  await check('addFile', async () => { fileId = (await withTenant(app, u1, (tx) => addFileSource(tx, master, { collectionId: kid, title: 'f', mime: 'text/plain', data: Buffer.from('x'), addedBy: 'u1' }))).id })
  await check('addUrl', async () => { urlId = (await withTenant(app, u1, (tx) => addUrlSource(tx, { collectionId: kid, url: 'https://example.com/a', addedBy: 'u1' }))).id })
  await check('addNote', async () => { noteId = (await withTenant(app, u1, (tx) => addNoteSource(tx, master, { collectionId: kid, title: 'n', body: 'x', addedBy: 'u1' }))).id })
  await check('updateNote', () => withTenant(app, u1, (tx) => updateNoteSource(tx, master, { id: noteId, body: 'y' })))
  await check('replaceFile', () => withTenant(app, u1, (tx) => replaceFileSource(tx, master, { id: fileId, mime: 'text/plain', data: Buffer.from('z') })))
  await check('retry', () => withTenant(app, u1, (tx) => retrySource(tx, urlId)))
  await check('delete', () => withTenant(app, u1, (tx) => deleteSource(tx, urlId)))
})
