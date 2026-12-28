import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { archivePluginInstall, createDb, freeCloneName, newWrappedSpaceKey, runMigrations, saveSkill, schema, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'lan', isPersonal: true })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'tin', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín' })
})
afterAll(async () => { await end(); await t?.drop() })

test('archivePluginInstall: lưu trữ bản cài, skill, nguồn; gỡ skill_bot và bot_connection; tên cũ dùng lại được', async () => {
  await sys.insert(schema.pluginInstall).values({ id: 'p1', orgId: 'o1', ownerUserId: 'lan', repoUrl: 'https://github.com/a/b', ref: 'main', commitSha: SHA, name: 'ban-hang-b2b', manifest: { description: '', taken: [], skipped: [] }, createdBy: 'lan' })
  const sk = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'lap-bao-gia-b2b', description: '', body: 'thân', source: 'plugin', scope: { allSpaces: true, spaceIds: [] } }))
  await sys.update(schema.skill).set({ installId: 'p1' }).where(eq(schema.skill.id, sk.id))
  await sys.insert(schema.skillBot).values({ skillId: sk.id, botId: 'tin', orgId: 'o1' })
  await sys.insert(schema.connector).values({ id: 'cn-crm', orgId: 'o1', kind: 'mcp', label: 'crm-banhang', url: 'https://crm.test/mcp', createdBy: 'lan', ownerUserId: 'lan', installId: 'p1' })
  await sys.insert(schema.connection).values({ id: 'c1', orgId: 'o1', connectorId: 'cn-crm', userId: 'lan', accountLabel: 'crm.test' })
  await sys.insert(schema.botConnection).values({ botId: 'tin', connectorId: 'cn-crm', connectionId: 'c1', setBy: 'lan' })
  const r = await sys.transaction((tx) => archivePluginInstall(tx, { installId: 'p1' }))
  expect(r).toEqual({ skillIds: [sk.id], connectorIds: ['cn-crm'], botIds: ['tin'] })
  expect((await sys.select().from(schema.pluginInstall).where(eq(schema.pluginInstall.id, 'p1')))[0]!.archivedAt).not.toBeNull()
  expect((await sys.select().from(schema.skill).where(eq(schema.skill.id, sk.id)))[0]!.archivedAt).not.toBeNull()
  expect(await sys.select().from(schema.skillBot)).toEqual([])
  expect(await sys.select().from(schema.botConnection)).toEqual([])
  expect(await sys.select().from(schema.connection).where(eq(schema.connection.connectorId, 'cn-crm'))).toEqual([]) // không để lại token
  await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'lap-bao-gia-b2b', description: '', body: 'mới', source: 'plugin', scope: { allSpaces: true, spaceIds: [] } }))
})

test('freeCloneName: <tên>-copy, trùng thì -copy-2', async () => {
  expect(await sys.transaction((tx) => freeCloneName(tx, { ownerUserId: 'lan', base: 'tom-tat' }))).toBe('tom-tat-copy')
  await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'lan', name: 'tom-tat-copy', description: '', body: 'x', source: 'manual' }))
  expect(await sys.transaction((tx) => freeCloneName(tx, { ownerUserId: 'lan', base: 'tom-tat' }))).toBe('tom-tat-copy-2')
})
