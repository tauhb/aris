import pg from 'pg'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { runMigrations } from '../src/index.ts'

let t: TestDatabase
beforeAll(async () => { t = await createTestDatabase(); await runMigrations(t.ownerUrl) })
afterAll(async () => { await t?.drop() })

test('migration tạo đủ bảng', async () => {
  const c = new pg.Client({ connectionString: t.ownerUrl }); await c.connect()
  const { rows } = await c.query(`select table_name from information_schema.tables where table_schema = 'public' order by 1`)
  await c.end()
  const names = rows.map((r) => r.table_name)
  for (const n of ['user', 'session', 'account', 'verification', 'organization', 'member', 'invitation', 'space', 'space_member', 'space_key', 'bot', 'thread', 'message', 'event', 'run']) {
    expect(names).toContain(n)
  }
})

test('computer: mỗi space một máy Team; máy Private gắn bot', async () => {
  const { createDb, schema } = await import('../src/index.ts')
  const { db: sys, pool } = createDb(t.ownerUrl)
  await sys.insert(schema.user).values({ id: 'cu1', name: 'U', email: 'cu1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'co1', name: 'O', slug: 'co1' })
  await sys.insert(schema.space).values({ id: 'cs1', orgId: 'co1', name: 'Cá nhân', ownerId: 'cu1' })
  await sys.insert(schema.bot).values({ id: 'cb1', orgId: 'co1', spaceId: 'cs1', ownerId: 'cu1', name: 'Aris' })
  await sys.insert(schema.computer).values({ orgId: 'co1', spaceId: 'cs1', kind: 'team' })
  await expect(sys.insert(schema.computer).values({ orgId: 'co1', spaceId: 'cs1', kind: 'team' })).rejects.toThrow()
  const [p] = await sys.insert(schema.computer).values({ orgId: 'co1', spaceId: 'cs1', kind: 'private', botId: 'cb1' }).returning()
  expect(p).toMatchObject({ target: 'sandbox', provider: 'docker', state: 'stopped', stoppedReason: null, ramMb: null, imageId: null })
  await expect(sys.insert(schema.computer).values({ orgId: 'co1', spaceId: 'cs1', kind: 'private', botId: 'cb1' })).rejects.toThrow()
  const [b] = await sys.select({ k: schema.bot.computerKind }).from(schema.bot)
  expect(b?.k).toBe('team')
  await pool.end()
})

test('máy ngoài: bốn bảng mới, giá trị mặc định, luật unique, index Team/Private chỉ cho sandbox', async () => {
  const { createDb, schema } = await import('../src/index.ts')
  const { db: sys, pool } = createDb(t.ownerUrl)
  await sys.insert(schema.user).values({ id: 'eu1', name: 'U', email: 'eu1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'eo1', name: 'O', slug: 'eo1' })
  await sys.insert(schema.space).values({ id: 'es1', orgId: 'eo1', name: 'S', ownerId: 'eu1' })
  const [b] = await sys.insert(schema.bot).values({ id: 'eb1', orgId: 'eo1', spaceId: 'es1', ownerId: 'eu1', name: 'Aris' }).returning()
  expect(b).toMatchObject({ computerId: null, offlineMode: 'wait' })
  await sys.insert(schema.computer).values({ orgId: 'eo1', spaceId: 'es1', kind: 'team' })
  await sys.insert(schema.computer).values({ orgId: 'eo1', spaceId: 'es1', kind: 'private', botId: 'eb1' })
  // Máy ngoài không vướng index một máy Team/Private.
  const [m] = await sys.insert(schema.computer).values({ orgId: 'eo1', spaceId: 'es1', kind: 'team', target: 'remote', provider: 'external' }).returning()
  await sys.insert(schema.computer).values({ orgId: 'eo1', spaceId: 'es1', kind: 'private', botId: 'eb1', target: 'device', provider: 'external' })
  const [code] = await sys.insert(schema.computerPairCode).values({ orgId: 'eo1', spaceId: 'es1', userId: 'eu1', target: 'remote', codeHash: 'h', expiresAt: new Date(Date.now() + 600_000) }).returning()
  expect(code).toMatchObject({ usedAt: null, computerId: null })
  const [d] = await sys.insert(schema.computerDevice).values({ computerId: m!.id, orgId: 'eo1', spaceId: 'es1', name: 'vps', os: 'linux', arch: 'amd64', hostname: 'h' }).returning()
  expect(d).toMatchObject({ ownerUserId: null, pausedAt: null, revokedAt: null, sharedBotIds: [] })
  expect(d!.pairedAt).toBeInstanceOf(Date)
  const rule = { orgId: 'eo1', spaceId: 'es1', computerId: m!.id, botId: 'eb1', kind: 'command', pattern: 'ls', createdBy: 'eu1' }
  await sys.insert(schema.computerRule).values(rule)
  await expect(sys.insert(schema.computerRule).values(rule)).rejects.toThrow()
  const [p] = await sys.insert(schema.spaceComputerPolicy).values({ spaceId: 'es1', orgId: 'eo1' }).returning()
  expect(p).toMatchObject({ allowDevice: false, allowRemote: false })
  await pool.end()
})

test('skill, skill_bot, teach_session: chèn được; tên skill duy nhất theo người dùng, lưu trữ rồi thì trùng lại được', async () => {
  const { createDb, schema } = await import('../src/index.ts')
  const { eq } = await import('drizzle-orm')
  const { db: sys, pool } = createDb(t.ownerUrl)
  await sys.insert(schema.user).values({ id: 'ku1', name: 'U', email: 'ku1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'ko1', name: 'O', slug: 'ko1' })
  await sys.insert(schema.space).values({ id: 'ks1', orgId: 'ko1', name: 'S', ownerId: 'ku1' })
  await sys.insert(schema.bot).values({ id: 'kb1', orgId: 'ko1', spaceId: 'ks1', ownerId: 'ku1', name: 'Aris' })
  const [c] = await sys.insert(schema.computer).values({ orgId: 'ko1', spaceId: 'ks1', kind: 'team' }).returning()
  const [ts] = await sys.insert(schema.teachSession).values({ orgId: 'ko1', spaceId: 'ks1', botId: 'kb1', computerId: c!.id, userId: 'ku1' }).returning()
  expect(ts).toMatchObject({ state: 'recording', steps: 0, endedAt: null, draft: null, trialRunId: null, skillId: null, error: null })
  const base = { orgId: 'ko1', spaceId: 'ks1', ownerUserId: 'ku1', name: 'tra-cuu-hoa-don', description: 'd', body: 'v1.x.y' }
  const [s] = await sys.insert(schema.skill).values({ ...base, source: 'taught', teachSessionId: ts!.id }).returning()
  expect(s).toMatchObject({ archivedAt: null, source: 'taught' })
  await sys.insert(schema.skillBot).values({ skillId: s!.id, botId: 'kb1', orgId: 'ko1' })
  await expect(sys.insert(schema.skillBot).values({ skillId: s!.id, botId: 'kb1', orgId: 'ko1' })).rejects.toThrow()
  await expect(sys.insert(schema.skill).values({ ...base, source: 'manual' })).rejects.toThrow()
  await sys.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, s!.id))
  const [again] = await sys.insert(schema.skill).values({ ...base, source: 'manual' }).returning()
  expect(again!.id).not.toBe(s!.id)
  await pool.end()
})

test('memory: mỗi (bot, người) một tài liệu, mỗi space một tài liệu shared; open work mặc định open', async () => {
  const { createDb, schema } = await import('../src/index.ts')
  const { db: sys, pool } = createDb(t.ownerUrl)
  await sys.insert(schema.user).values({ id: 'mu1', name: 'U', email: 'mu1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'mo1', name: 'O', slug: 'mo1' })
  await sys.insert(schema.space).values({ id: 'ms1', orgId: 'mo1', name: 'S', ownerId: 'mu1' })
  await sys.insert(schema.bot).values([{ id: 'mb1', orgId: 'mo1', spaceId: 'ms1', ownerId: 'mu1', name: 'A' }, { id: 'mb2', orgId: 'mo1', spaceId: 'ms1', ownerId: 'mu1', name: 'B' }])
  const doc = (scope: string, botId: string | null) => ({ orgId: 'mo1', spaceId: 'ms1', scope, botId, userId: botId ? 'mu1' : null, body: 'x', updatedBy: 'user:mu1' })
  const [d] = await sys.insert(schema.memoryDocument).values(doc('shared', null)).returning()
  expect(d).toMatchObject({ revision: 0 })
  await expect(sys.insert(schema.memoryDocument).values(doc('shared', null))).rejects.toThrow()
  await sys.insert(schema.memoryDocument).values(doc('bot', 'mb1'))
  await sys.insert(schema.memoryDocument).values(doc('bot', 'mb2'))
  await expect(sys.insert(schema.memoryDocument).values(doc('bot', 'mb1'))).rejects.toThrow()
  await sys.insert(schema.memoryRevision).values({ documentId: d!.id, orgId: 'mo1', spaceId: 'ms1', revision: 1, body: 'x', createdBy: 'user:mu1' })
  await expect(sys.insert(schema.memoryRevision).values({ documentId: d!.id, orgId: 'mo1', spaceId: 'ms1', revision: 1, body: 'y', createdBy: 'user:mu1' })).rejects.toThrow()
  const [w] = await sys.insert(schema.openWork).values({ orgId: 'mo1', spaceId: 'ms1', botId: 'mb1', title: 't' }).returning()
  expect(w).toMatchObject({ state: 'open', doneAt: null, note: null })
  await pool.end()
})
