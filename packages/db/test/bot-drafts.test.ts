import { eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, createDraft, skillContentHash, discardDraft, draftTarget, getDraft, newWrappedSpaceKey, readSkill, readTestThread, recordBotVersion, runMigrations, saveSkill, schema, updateDraft, withTenant, type Db,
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
  await sys.delete(schema.thread)
  await sys.delete(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))
  await sys.delete(schema.botVersionSkill).where(eq(schema.botVersionSkill.botId, 'b1'))
  await sys.delete(schema.skill)
  await sys.delete(schema.bot).where(inArray(schema.bot.id, ['b1', 'b9']))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Trả lời ngắn', modelProvider: 'c1', modelId: 'deepseek/chat' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'system', source: 'initial' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const mk = (extra: Partial<Parameters<typeof createDraft>[2]> = {}) => createDraft(sys, master, { botId: 'b1', userId: 'u1', by: 'user:u1', ...extra })

test('tạo nháp từ bản mới nhất, sửa, stale khi bot đổi tiếp, bỏ nháp', async () => {
  const d = await mk()
  expect(d).toMatchObject({ baseVersion: 1, liveVersion: 1, stale: false, source: 'manual' })
  expect(d.testThreadId).toBeTruthy()
  const u = await updateDraft(sys, master, { botId: 'b1', patch: { instructions: 'nháp' } })
  expect(u.spec.instructions).toBe('nháp')
  const th = await readTestThread(sys, master, d.testThreadId)
  expect(th).toMatchObject({ botId: 'b1', purpose: 'draft', autoDeny: false })
  expect(th!.spec.instructions).toBe('nháp')
  const [row] = await sys.select().from(schema.thread).where(eq(schema.thread.id, d.testThreadId))
  expect(row).toMatchObject({ kind: 'test', botId: 'b1', userId: 'u1', spaceId: 's1' })
  await sys.update(schema.bot).set({ description: 'đổi' }).where(eq(schema.bot.id, 'b1'))
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  expect((await getDraft(sys, master, 'b1'))!.stale).toBe(true)
  expect(await discardDraft(sys, 'b1')).toEqual({ testThreadId: d.testThreadId })
  expect(await getDraft(sys, master, 'b1')).toBeNull()
  expect(await sys.select().from(schema.thread).where(eq(schema.thread.id, d.testThreadId))).toEqual([])
  expect(await sys.select().from(schema.botTestThread)).toEqual([])
  expect(await discardDraft(sys, 'b1')).toEqual({ testThreadId: null })
})

test('đề xuất gặp nháp tay đang dở thì DRAFT_EXISTS; nháp tay gọi lại trả nháp cũ', async () => {
  const d = await mk()
  await expect(mk({ from: 'proposal', changes: { instructions: 'x' }, by: 'bot:b1' })).rejects.toMatchObject({ code: 'DRAFT_EXISTS' })
  expect((await mk()).testThreadId).toBe(d.testThreadId)
})

test('nháp đề xuất mang thay đổi và ghi chú', async () => {
  const d = await mk({ from: 'proposal', changes: { instructions: 'đề xuất' }, note: 'bot gợi ý', by: 'bot:b1' })
  expect(d).toMatchObject({ source: 'proposal', note: 'bot gợi ý' })
  expect(d.spec.instructions).toBe('đề xuất')
})

test('RLS: space khác không thấy nháp và thread thử', async () => {
  await mk()
  expect(await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => tx.select().from(schema.botDraft))).toEqual([])
  expect(await withTenant(app, { userId: 'u3', orgId: 'o1' }, (tx) => tx.select().from(schema.botTestThread))).toEqual([])
  expect(await withTenant(app, u1, (tx) => tx.select().from(schema.botDraft))).toHaveLength(1)
})

test('nội dung skill đè trong nháp không đụng skill thật', async () => {
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'gốc', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'skill' })
  await mk()
  const override = { name: 'soan-bao-gia', description: 'd', body: 'nháp' }
  const u = await updateDraft(sys, master, { botId: 'b1', patch: {}, skillOverrides: { [s.id]: override } })
  expect(u.skillOverrides[s.id]!.body).toBe('nháp')
  expect(u.spec.skills[0]!.contentHash).not.toBe((await getDraftBase()).skills[0]!.contentHash)
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: s.id })))!.body).toBe('gốc')
  const tgt = await draftTarget(sys, master, 'b1')
  expect(tgt.bodies[s.id]!.body).toBe('nháp')
  expect(tgt.forceSkills).toEqual([s.id])
  // Bỏ đè: quay về nội dung thật và hash cũ.
  const back = await updateDraft(sys, master, { botId: 'b1', patch: {}, skillOverrides: { [s.id]: null } })
  expect(back.skillOverrides).toEqual({})
  expect(back.spec.skills[0]!.contentHash).toBe((await getDraftBase()).skills[0]!.contentHash)
  const tgt2 = await draftTarget(sys, master, 'b1')
  expect(tgt2.bodies[s.id]!.body).toBe('gốc')
  expect(tgt2.forceSkills).toEqual([])
})

test('draftTarget lấy cách chạy CLI và cờ tự nhớ từ bot đang chạy, không từ nháp', async () => {
  await mk({ changes: { instructions: 'mới' } })
  // Chủ bot đổi ở ngăn bot trong lúc nháp đang mở.
  await sys.update(schema.bot).set({ memoryReview: false, engine: 'agent', agent: 'claude', agentModel: 'opus' }).where(eq(schema.bot.id, 'b1'))
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const tgt = await draftTarget(sys, master, 'b1')
  expect(tgt.spec).toMatchObject({ instructions: 'mới', memoryReview: false, engine: 'agent', agent: 'claude', agentComputerId: null, agentModel: 'opus' })
})

async function getDraftBase() {
  const { getBotVersion } = await import('../src/index.ts')
  return (await getBotVersion(sys, master, { botId: 'b1', version: 2 }))!.spec
}

test('createDraft đồng bộ mục skill với nội dung đè', async () => {
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'soan-bao-gia', description: 'd', body: 'gốc', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'skill' })
  const override = { name: 'soan-bao-gia', description: 'mới', body: 'đề xuất' }
  const d = await mk({ from: 'proposal', skillOverrides: { [s.id]: override }, by: 'bot:b1' })
  expect(d.spec.skills[0]).toMatchObject({ description: 'mới', contentHash: skillContentHash(override) })
  expect((await draftTarget(sys, master, 'b1')).forceSkills).toEqual([s.id])
})

test('đề xuất mới thay đề xuất cũ; bỏ đè skill đã mất thì loại khỏi nháp', async () => {
  const d1 = await mk({ from: 'proposal', changes: { instructions: 'một' }, by: 'bot:b1' })
  const d2 = await mk({ from: 'proposal', changes: { instructions: 'hai' }, by: 'bot:b1' })
  expect(d2.spec.instructions).toBe('hai')
  expect(d2.testThreadId).not.toBe(d1.testThreadId)
  expect(await sys.select().from(schema.thread).where(eq(schema.thread.id, d1.testThreadId))).toEqual([])
  expect(await sys.select().from(schema.botDraft)).toHaveLength(1)

  // Skill chỉ có trong nháp (không có ở bản nền): bỏ đè khi skill còn thì lấy nội dung thật, khi skill mất thì loại.
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'moi', description: 'd', body: 'thật', source: 'manual' }))
  const o = { name: 'moi', description: 'd', body: 'đè' }
  await updateDraft(sys, master, { botId: 'b1', patch: { skills: [{ skillId: s.id, name: 'moi', description: 'd', contentHash: 'x' }] }, skillOverrides: { [s.id]: o } })
  const kept = await updateDraft(sys, master, { botId: 'b1', patch: {}, skillOverrides: { [s.id]: null } })
  expect(kept.spec.skills[0]).toMatchObject({ skillId: s.id, contentHash: skillContentHash({ name: 'moi', description: 'd', body: 'thật' }) })
  await updateDraft(sys, master, { botId: 'b1', patch: {}, skillOverrides: { [s.id]: o } })
  await sys.delete(schema.skill)
  const gone = await updateDraft(sys, master, { botId: 'b1', patch: {}, skillOverrides: { [s.id]: null } })
  expect(gone.spec.skills).toEqual([])
})
