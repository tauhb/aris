import { eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  backfillBotVersions, createDb, ensureBotVersion, getBotVersion, listBotVersions, newWrappedSpaceKey, readBotSpec, recordBotVersion, recordSkillVersions, runMigrations, saveSkill, schema, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' }, { id: 's3', orgId: 'o1', name: 'B', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.spaceKey).values(['s1', 's3'].map((id) => ({ spaceId: id, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, id) })))
})
beforeEach(async () => {
  await sys.delete(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  await sys.delete(schema.botVersionSkill).where(eq(schema.botVersionSkill.botId, 'b1'))
  await sys.delete(schema.skill)
  await sys.delete(schema.bot).where(inArray(schema.bot.id, ['b1', 'b9']))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })


test('RLS: space khác không thấy bot_version', async () => {
  await sys.insert(schema.botVersion).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', version: 1, spec: 'x', specHash: 'h', source: 'initial', by: 'system' })
  expect(await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => tx.select().from(schema.botVersion))).toEqual([])
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.botVersion))).toHaveLength(1)
})

const rec = (source: 'panel' | 'chat' = 'panel') => recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source })

test('ghi bản khi đổi, không ghi khi không đổi', async () => {
  expect(await rec()).toEqual({ version: 1 })
  expect(await rec()).toBeNull()
  await sys.update(schema.bot).set({ instructions: 'mới' }).where(eq(schema.bot.id, 'b1'))
  expect(await rec('chat')).toEqual({ version: 2 })
  const list = await withTenant(app, u1, (tx) => listBotVersions(tx, master, { botId: 'b1', limit: 10 }))
  expect(list.map((v) => [v.version, v.source, v.changes])).toEqual([[2, 'chat', ['chỉ dẫn']], [1, 'panel', []]])
})

test('listBotVersions trả widens: nhóm quyền bản này nới so với bản trước', async () => {
  await rec()
  await sys.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await rec('chat')
  await sys.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  await rec('chat')
  const list = await withTenant(app, u1, (tx) => listBotVersions(tx, master, { botId: 'b1', limit: 10 }))
  expect(list.map((v) => [v.version, v.widens])).toEqual([[3, []], [2, ['approvalMode']], [1, []]])
})

test('ensureBotVersion ghi drift khi cấu hình lệch', async () => {
  await rec()
  await sys.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  expect(await ensureBotVersion(sys, master, 'b1')).toBe(2)
  const [v] = await withTenant(app, u1, (tx) => listBotVersions(tx, master, { botId: 'b1', limit: 1 }))
  expect(v).toMatchObject({ source: 'drift', by: 'system' })
  expect(await ensureBotVersion(sys, master, 'b1')).toBe(2)
})

test('skill: nội dung lưu một lần theo hash, sửa skill ra bản skill', async () => {
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'v1', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await rec()
  await withTenant(app, u1, (tx) => saveSkill(tx, master, { id: s.id, spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'v2', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: s.id, by: 'user:u1' })
  const v1 = await getBotVersion(sys, master, { botId: 'b1', version: 1 })
  const v2 = await getBotVersion(sys, master, { botId: 'b1', version: 2 })
  expect(v1!.bodies[s.id]!.body).toBe('v1')
  expect(v2!.bodies[s.id]!.body).toBe('v2')
  expect((await sys.select().from(schema.botVersionSkill)).length).toBe(2)
})

test('cắt còn 100 bản và dọn nội dung skill không còn dùng', async () => {
  const sk = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'cũ', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: sk.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await rec() // bản 1 dùng nội dung "cũ"
  await withTenant(app, u1, (tx) => saveSkill(tx, master, { id: sk.id, spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'mới', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: sk.id, by: 'user:u1' }) // bản 2 dùng "mới"
  expect((await sys.select().from(schema.botVersionSkill)).length).toBe(2)
  for (let i = 0; i < 100; i++) { await sys.update(schema.bot).set({ instructions: `bản ${i}` }).where(eq(schema.bot.id, 'b1')); await rec() }
  const rows = await sys.select({ v: schema.botVersion.version }).from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  expect(rows.length).toBe(100)
  expect(Math.min(...rows.map((r) => r.v))).toBe(3)
  const kept = await sys.select().from(schema.botVersionSkill)
  expect(kept.length).toBe(1)
  const v = await getBotVersion(sys, master, { botId: 'b1', version: 102 })
  expect(v!.bodies[sk.id]!.body).toBe('mới')
})

test('hai lần ghi song song: đúng một bản mới, không lỗi', async () => {
  await rec()
  await sys.update(schema.bot).set({ instructions: 'song song' }).where(eq(schema.bot.id, 'b1'))
  const out = await Promise.all([rec('chat'), rec('panel')])
  expect(out.filter((r) => r !== null)).toEqual([{ version: 2 }])
  expect(await ensureBotVersion(sys, master, 'b1')).toBe(2)
})

test('backfill: bot hỏng (space không có khoá) không chặn bot khác', async () => {
  await sys.insert(schema.space).values({ id: 's9', orgId: 'o1', name: 'C', ownerId: 'u1' }).onConflictDoNothing()
  await sys.insert(schema.bot).values({ id: 'b9', orgId: 'o1', spaceId: 's9', ownerId: 'u1', name: 'Hỏng' })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(await backfillBotVersions(sys, master, { batch: 1 })).toBeGreaterThanOrEqual(1)
    expect(warn).toHaveBeenCalled()
    expect(await sys.select().from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))).toHaveLength(1)
    expect(await sys.select().from(schema.botVersion).where(eq(schema.botVersion.botId, 'b9'))).toHaveLength(0)
  } finally {
    warn.mockRestore()
    await sys.delete(schema.bot).where(eq(schema.bot.id, 'b9'))
  }
})

test('backfill tạo bản 1 cho bot chưa có, chạy lại không ghi thêm', async () => {
  expect(await backfillBotVersions(sys, master)).toBeGreaterThanOrEqual(1)
  expect(await backfillBotVersions(sys, master)).toBe(0)
  const [v] = await sys.select().from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  expect(v).toMatchObject({ version: 1, source: 'initial' })
})

test('readBotSpec: chuỗi model, kết nối, quyền', async () => {
  const { spec } = await readBotSpec(sys, master, 'b1')
  expect(spec.models[0]).toEqual({ credentialId: 'c1', modelId: 'deepseek/chat' })
  expect(spec.approvalMode).toBe('ask')
})
