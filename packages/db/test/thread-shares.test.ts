import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { countActiveShares, createDb, createShare, listShares, openShare, revokeShare, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-12-06T10:00:00Z')
const base = { orgId: 'o1', spaceId: 's1', threadId: 'th1', userId: 'u1', scope: 'session' as const, fromSeq: 1, toSeq: 9, expiresAt: null as Date | null }
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S1', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }])
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Minh' })
  await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const mk = (over: Partial<typeof base> = {}) => withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => createShare(tx, { ...base, ...over }))

describe('thread_share', () => {
  it('tạo và liệt kê: chỉ link còn hiệu lực, mới nhất trước; đếm khớp', async () => {
    const a = await mk(), b = await mk({ expiresAt: new Date('2026-12-07T00:00:00Z') })
    await mk({ expiresAt: new Date('2026-12-01T00:00:00Z') })
    expect(a.key).not.toBe(b.key)
    expect(a.key.length).toBeGreaterThanOrEqual(30)
    const list = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => listShares(tx, { threadId: 'th1', userId: 'u1', now }))
    expect(list.map((r) => r.id)).toEqual([b.id, a.id])
    expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => countActiveShares(tx, 'th1', now))).toBe(2)
  })
  it('RLS: người khác cùng space không thấy link, không thu hồi được', async () => {
    const seen = await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => tx.select().from(schema.threadShare))
    expect(seen).toEqual([])
    const [one] = await sys.select().from(schema.threadShare).limit(1)
    expect(await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => revokeShare(tx, { id: one!.id, userId: 'u2', now }))).toBe(false)
    const ins = await withTenant(app, { userId: 'u2', orgId: 'o1' }, (tx) => createShare(tx, { ...base, userId: 'u1' })).then(() => 'ok', (e) => String(e?.cause?.message ?? e))
    expect(ins).toMatch(/row-level security/)
  })
  it('RLS tạo: chủ bot kiêm chủ space cũng không tạo link cho thread của người khác hay thread nhóm', async () => {
    await sys.insert(schema.thread).values([{ id: 'thu2', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' }, { id: 'thgr', orgId: 'o1', spaceId: 's1', kind: 'group' }])
    const tryMk = (threadId: string) => mk({ threadId }).then(() => 'ok', (e) => String(e?.cause?.message ?? e))
    expect(await tryMk('thu2')).toMatch(/row-level security/)
    expect(await tryMk('thgr')).toMatch(/row-level security/)
    expect(await tryMk('th1')).toBe('ok')
  })
  it('role app chỉ sửa được revoked_at; from_seq phải ≤ to_seq', async () => {
    const x = await mk()
    const bad = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.update(schema.threadShare).set({ viewCount: 99 }).where(eq(schema.threadShare.id, x.id))).then(() => 'ok', (e) => String(e?.cause?.message ?? e))
    expect(bad).toMatch(/permission denied/)
    expect(await mk({ fromSeq: 5, toSeq: 4 }).then(() => 'ok', (e) => String(e?.cause?.message ?? e))).toMatch(/thread_share_seq_chk/)
  })
  it('thu hồi: chỉ người tạo, một lần', async () => {
    const x = await mk()
    expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => revokeShare(tx, { id: x.id, userId: 'u1', now }))).toBe(true)
    expect(await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => revokeShare(tx, { id: x.id, userId: 'u1', now }))).toBe(false)
    expect(await openShare(sys, x.key, now)).toBeNull()
  })
  it('openShare: mở link hợp lệ và tăng view_count; từ chối hết hạn, key lạ', async () => {
    const x = await mk()
    const r1 = await openShare(sys, x.key, now)
    expect(r1!.share).toMatchObject({ id: x.id, viewCount: 1, fromSeq: 1, toSeq: 9 })
    expect(r1!.thread.id).toBe('th1')
    expect((await openShare(sys, x.key, now))!.share.viewCount).toBe(2)
    const old = await mk({ expiresAt: new Date('2026-12-01T00:00:00Z') })
    expect(await openShare(sys, old.key, now)).toBeNull()
    expect(await openShare(sys, 'khong-co-key', now)).toBeNull()
  })
  it('openShare: từ chối khi công ty tắt chat_share, mở lại được khi bật', async () => {
    const x = await mk()
    await sys.insert(schema.orgPolicy).values({ orgId: 'o1', chatShare: false })
    expect(await openShare(sys, x.key, now)).toBeNull()
    await sys.update(schema.orgPolicy).set({ chatShare: true }).where(eq(schema.orgPolicy.orgId, 'o1'))
    expect(await openShare(sys, x.key, now)).not.toBeNull()
  })
  it('xoá thread thì xoá link', async () => {
    await sys.insert(schema.thread).values({ id: 'th9', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2', kind: 'api' })
    await sys.insert(schema.threadShare).values({ orgId: 'o1', spaceId: 's1', threadId: 'th9', key: 'k9', createdBy: 'u2', scope: 'all', fromSeq: 1, toSeq: 1 })
    await sys.delete(schema.thread).where(eq(schema.thread.id, 'th9'))
    expect(await sys.select().from(schema.threadShare).where(eq(schema.threadShare.key, 'k9'))).toEqual([])
  })
})

describe('thread_share và người tạo rời space (I1)', () => {
  it('openShare coi link của người không còn trong space như đã thu hồi; thêm lại thì mở lại', async () => {
    await sys.insert(schema.bot).values({ id: 'bx', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Hai' })
    await sys.insert(schema.thread).values({ id: 'thx', orgId: 'o1', spaceId: 's1', botId: 'bx', userId: 'u2' })
    await sys.insert(schema.threadShare).values({ orgId: 'o1', spaceId: 's1', threadId: 'thx', key: 'kx-ex-member', createdBy: 'u2', scope: 'all', fromSeq: 1, toSeq: 1 })
    expect(await openShare(sys, 'kx-ex-member', now)).not.toBeNull()
    await sys.delete(schema.spaceMember).where(eq(schema.spaceMember.userId, 'u2'))
    expect(await openShare(sys, 'kx-ex-member', now)).toBeNull()
    await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' })
    expect(await openShare(sys, 'kx-ex-member', now)).not.toBeNull()
  })
})

// ---------- migration từ 0099 bản main (Email NC4) ----------
const FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url))
describe('migration 0100, 0101 chạy từ 0099 bản main với dữ liệu sẵn có', () => {
  it('chính sách cũ đọc được (cột mới có mặc định); thread_share, side_chat, side_entry dùng được sau khi lên bản mới', async () => {
    const mt = await createTestDatabase()
    const { db, pool } = createDb(mt.ownerUrl, 1)
    try {
      const old = mkdtempSync(join(tmpdir(), 'aris-migrate-'))
      cpSync(FOLDER, old, { recursive: true })
      const journal = JSON.parse(readFileSync(join(old, 'meta/_journal.json'), 'utf8'))
      const at = journal.entries.findIndex((e: { tag: string }) => e.tag.startsWith('0100'))
      expect(at).toBeGreaterThan(0)
      expect(journal.entries[at - 1].tag).toBe('0099_nc4_email')
      journal.entries = journal.entries.slice(0, at)
      writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
      await migrate(db, { migrationsFolder: old })
      await db.execute(sql`insert into "user" (id, name, email) values ('u1', 'Lan', 'l@x.vn')`)
      await db.execute(sql`insert into organization (id, name, slug) values ('o1', 'O', 'o1')`)
      await db.execute(sql`insert into space (id, org_id, name, owner_id) values ('s1', 'o1', 'A', 'u1')`)
      await db.execute(sql`insert into org_policy (org_id) values ('o1')`)
      await migrate(db, { migrationsFolder: FOLDER })
      const pol = (await db.execute(sql`select chat_suggest, chat_share from org_policy where org_id = 'o1'`)).rows[0]
      expect(pol).toEqual({ chat_suggest: true, chat_share: true })
      for (const tb of ['thread_share', 'side_chat', 'side_entry']) {
        expect((await db.execute(sql`select count(*)::int as n from ${sql.raw(tb)}`)).rows[0]).toEqual({ n: 0 })
      }
    } finally { await pool.end(); await mt.drop() }
  })
})
