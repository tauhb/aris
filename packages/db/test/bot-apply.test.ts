import { eq, inArray } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  applyBotSpec, createDb, previewApply, getBotVersion, latestVersion, newWrappedSpaceKey, readBotSpec, readSkill, recordBotVersion, recordSkillVersions, runMigrations, saveSkill, schema, withTenant, type Db,
} from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'A', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.connector).values({ id: 'k1', orgId: 'o1', kind: 'mcp', label: 'Wiki', url: 'https://w.vn/mcp', createdBy: 'user:u1' } as never)
  await sys.insert(schema.connection).values([
    { id: 'n1', orgId: 'o1', connectorId: 'k1', userId: 'u1', accountLabel: 'Của U1' },
    { id: 'n2', orgId: 'o1', connectorId: 'k1', userId: 'u2', accountLabel: 'Của U2' },
  ] as never)
  await sys.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'DeepSeek', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['deepseek/chat'] })
})
beforeEach(async () => {
  await sys.delete(schema.botVersion).where(inArray(schema.botVersion.botId, ['b1', 'b2']))
  await sys.delete(schema.botVersionSkill).where(inArray(schema.botVersionSkill.botId, ['b1', 'b2']))
  await sys.delete(schema.botConnection)
  await sys.delete(schema.skill)
  await sys.delete(schema.bot).where(inArray(schema.bot.id, ['b1', 'b2']))
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'Hướng dẫn gốc', modelProvider: 'c1', modelId: 'deepseek/chat' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('quay về bản cũ: ra bản restore, đúng trường', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  await sys.update(schema.bot).set({ instructions: 'mới', approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  const r = await sys.transaction((tx) => applyBotSpec(tx, master, { botId: 'b1', target: v1.spec, targetBodies: v1.bodies, actorUserId: 'u1', expectLive: 2, restoreSkills: [], acceptWiden: false, by: 'user:u1', source: 'restore', restoredFrom: 1 }))
  expect(r).toEqual({ version: 3, skipped: [] })
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect([b!.instructions, b!.approvalMode]).toEqual(['Hướng dẫn gốc', 'ask'])
})

test('nới quyền mà chưa chấp nhận thì từ chối', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const { spec, bodies } = await readBotSpec(sys, master, 'b1')
  await expect(sys.transaction((tx) => applyBotSpec(tx, master, { botId: 'b1', target: { ...spec, approvalMode: 'never' }, targetBodies: bodies, actorUserId: 'u1', expectLive: 1, restoreSkills: [], acceptWiden: false, by: 'user:u1', source: 'draft' }))).rejects.toMatchObject({ code: 'WIDEN_NOT_ACCEPTED' })
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.approvalMode).toBe('ask')
})

test('bản đang dùng đã đổi thì CONFLICT', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const { spec, bodies } = await readBotSpec(sys, master, 'b1')
  await sys.update(schema.bot).set({ description: 'ai đó vừa sửa' }).where(eq(schema.bot.id, 'b1'))
  await expect(sys.transaction((tx) => applyBotSpec(tx, master, { botId: 'b1', target: spec, targetBodies: bodies, actorUserId: 'u1', expectLive: 1, restoreSkills: [], acceptWiden: false, by: 'user:u1', source: 'restore' }))).rejects.toMatchObject({ code: 'CONFLICT' })
})

test('bỏ qua model, kết nối, tên không còn hợp lệ', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const { spec, bodies } = await readBotSpec(sys, master, 'b1')
  await sys.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  const target = { ...spec, name: 'Lan', models: [{ credentialId: 'c-da-xoa', modelId: 'x' }, ...spec.models], connections: [{ connectorId: 'k9', connectionId: 'n9', label: 'Notion' }] }
  const r = await sys.transaction((tx) => applyBotSpec(tx, master, { botId: 'b1', target, targetBodies: bodies, actorUserId: 'u1', expectLive: 1, restoreSkills: [], acceptWiden: true, by: 'user:u1', source: 'restore' }))
  expect(r.skipped.map((s) => s.kind).sort()).toEqual(['connection', 'model', 'name'])
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect([b!.name, b!.modelProvider]).toEqual(['Aris', 'c1'])
})

test('trả nội dung skill chỉ khi được chọn', async () => {
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'k', description: 'd', body: 'cũ', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  await withTenant(app, u1, (tx) => saveSkill(tx, master, { id: s.id, spaceId: 's1', ownerUserId: 'u1', name: 'k', description: 'd', body: 'mới', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: s.id, by: 'user:u1' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  await sys.transaction(async (tx) => applyBotSpec(tx, master, { botId: 'b1', target: v1.spec, targetBodies: v1.bodies, actorUserId: 'u1', expectLive: await latestVersion(tx, 'b1'), restoreSkills: [], acceptWiden: false, by: 'user:u1', source: 'restore', restoredFrom: 1 }))
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: s.id })))!.body).toBe('mới')
  await sys.transaction(async (tx) => applyBotSpec(tx, master, { botId: 'b1', target: v1.spec, targetBodies: v1.bodies, actorUserId: 'u1', expectLive: await latestVersion(tx, 'b1'), restoreSkills: [s.id], acceptWiden: false, by: 'user:u1', source: 'restore', restoredFrom: 1 }))
  expect((await withTenant(app, u1, (tx) => readSkill(tx, master, { id: s.id })))!.body).toBe('cũ')
})

test('previewApply liệt kê mọi skill; skill chỉ bot này dùng có otherBots rỗng và differs khi nội dung đổi', async () => {
  const s = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'k', description: 'd', body: 'cũ', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  await withTenant(app, u1, (tx) => saveSkill(tx, master, { id: s.id, spaceId: 's1', ownerUserId: 'u1', name: 'k', description: 'd', body: 'mới', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: s.id, by: 'user:u1' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  const r = await sys.transaction((tx) => previewApply(tx, master, { botId: 'b1', target: v1.spec, targetBodies: v1.bodies, actorUserId: 'u1' }))
  expect(r.sharedSkills).toEqual([{ skillId: s.id, name: 'k', otherBots: [], differs: true }])
})

test('skill công ty được chọn trả nội dung thì bị bỏ qua, nội dung giữ nguyên', async () => {
  const s = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: null, ownerKind: 'org', orgId: 'o1', ownerUserId: 'u1', name: 'cty', description: 'd', body: 'cũ', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  await sys.transaction((tx) => saveSkill(tx, master, { id: s.id, spaceId: null, ownerKind: 'org', orgId: 'o1', ownerUserId: 'u1', name: 'cty', description: 'd', body: 'mới', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: s.id, by: 'user:u1' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  const r = await sys.transaction(async (tx) => applyBotSpec(tx, master, { botId: 'b1', target: v1.spec, targetBodies: v1.bodies, actorUserId: 'u1', expectLive: await latestVersion(tx, 'b1'), restoreSkills: [s.id], acceptWiden: false, by: 'user:u1', source: 'restore', restoredFrom: 1 }))
  expect(r.skipped).toEqual([{ kind: 'skill', label: 'cty', reason: 'Skill của công ty, chỉ quản trị sửa được' }])
  expect((await sys.transaction((tx) => readSkill(tx, master, { id: s.id })))!.body).toBe('mới')
})

const apply = (target: Awaited<ReturnType<typeof readBotSpec>>, over: Partial<Parameters<typeof applyBotSpec>[2]> = {}) =>
  sys.transaction(async (tx) => applyBotSpec(tx, master, { botId: 'b1', target: target.spec, targetBodies: target.bodies, expectLive: await latestVersion(tx, 'b1'), actorUserId: 'u1', restoreSkills: [], acceptWiden: true, by: 'user:u1', source: 'restore', ...over }))
const connsOf = async () => (await sys.select().from(schema.botConnection).where(eq(schema.botConnection.botId, 'b1'))).map((c) => c.connectionId)

test('thêm rồi gỡ kết nối thật qua giao dịch systemDb', async () => {
  const base = await readBotSpec(sys, master, 'b1')
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  await apply({ spec: { ...base.spec, connections: [{ connectorId: 'k1', connectionId: 'n1', label: 'Của U1' }] }, bodies: base.bodies })
  expect(await connsOf()).toEqual(['n1'])
  await apply({ spec: { ...base.spec, connections: [] }, bodies: base.bodies })
  expect(await connsOf()).toEqual([])
})

test('skill công ty không thấy với u1 và kết nối của u2 vẫn giữ sau khi quay về cùng bản', async () => {
  const s = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: null, ownerKind: 'org', orgId: 'o1', ownerUserId: 'u1', name: 'cty', description: 'd', body: 'x', source: 'manual' }))
  await sys.insert(schema.skillBot).values({ skillId: s.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })
  await sys.insert(schema.botConnection).values({ botId: 'b1', connectorId: 'k1', connectionId: 'n2', setBy: 'u2' })
  expect(await withTenant(app, u1, (tx) => readSkill(tx, master, { id: s.id }))).toBeNull()
  const cur = await readBotSpec(sys, master, 'b1')
  expect(cur.spec.skills.map((k) => k.skillId)).toEqual([s.id])
  expect(cur.spec.connections.map((c) => c.connectionId)).toEqual(['n2'])
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  const r = await apply(v1, { restoredFrom: 1 })
  expect(r.skipped).toEqual([])
  expect((await sys.select().from(schema.skillBot).where(eq(schema.skillBot.botId, 'b1'))).map((x) => x.skillId)).toEqual([s.id])
  expect(await connsOf()).toEqual(['n2'])
})

test('ghi nội dung skill: chủ skill được, người khác bị bỏ qua, id lạ có lý do', async () => {
  const mine = await withTenant(app, u1, (tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'cua-toi', description: 'd', body: 'cũ', source: 'manual' }))
  const theirs = await sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u2', name: 'cua-ho', description: 'd', body: 'cũ', source: 'manual' }))
  await sys.insert(schema.skillBot).values([mine, theirs].map((k) => ({ skillId: k.id, botId: 'b1', orgId: 'o1', assignedBy: 'u1' })))
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const v1 = (await getBotVersion(sys, master, { botId: 'b1', version: 1 }))!
  for (const k of [mine, theirs]) await sys.transaction((tx) => saveSkill(tx, master, { id: k.id, spaceId: 's1', ownerUserId: k.id === mine.id ? 'u1' : 'u2', name: k.name, description: 'd', body: 'mới', source: 'manual' }))
  await recordSkillVersions(sys, master, { skillId: mine.id, by: 'user:u1' })
  const r = await apply(v1, { restoreSkills: [mine.id, theirs.id, 'khong-co'], restoredFrom: 1 })
  expect(r.skipped).toEqual([
    { kind: 'skill', label: 'cua-ho', reason: 'Skill của người khác, chỉ chủ skill sửa được' },
    { kind: 'skill', label: 'khong-co', reason: 'Không còn nội dung của skill này trong phiên bản' },
  ])
  const body = (id: string) => sys.transaction(async (tx) => (await readSkill(tx, master, { id }))!.body)
  expect([await body(mine.id), await body(theirs.id)]).toEqual(['cũ', 'mới'])
})

test('engine/agent/tự nhớ chỉ chủ bot áp được; người khác giữ giá trị hiện tại kèm skipped', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const v1 = await readBotSpec(sys, master, 'b1')
  const target = { ...v1, spec: { ...v1.spec, engine: 'agent' as const, agent: 'claude', agentModel: 'm', memoryReview: !v1.spec.memoryReview } }
  const r = await apply(target, { actorUserId: 'u2' })
  expect(r.skipped).toEqual([{ kind: 'agent', label: 'Cách chạy CLI / tự nhớ', reason: 'Chỉ chủ bot đổi được cách chạy CLI / tự nhớ' }])
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect([b!.engine, b!.agent, b!.memoryReview]).toEqual([v1.spec.engine, v1.spec.agent, v1.spec.memoryReview])
  expect(b!.modelId).toBe('deepseek/chat')
  const o = await apply(target, { actorUserId: 'u1' })
  expect(o.skipped).toEqual([])
  const [c] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect([c!.engine, c!.agent]).toEqual(['agent', 'claude'])
})

test('chế độ duyệt dưới mức tối thiểu của space thì nâng lên mức tối thiểu', async () => {
  await sys.insert(schema.spaceApprovalPolicy).values({ spaceId: 's1', orgId: 'o1', minMode: 'auto' } as never).onConflictDoUpdate({ target: schema.spaceApprovalPolicy.spaceId, set: { minMode: 'auto' } })
  try {
    await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
    const v = await readBotSpec(sys, master, 'b1')
    const r = await apply({ ...v, spec: { ...v.spec, approvalMode: 'never' } })
    expect(r.skipped.map((k) => k.kind)).toEqual(['approval'])
    const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
    expect(b!.approvalMode).toBe('auto')
  } finally { await sys.delete(schema.spaceApprovalPolicy).where(eq(schema.spaceApprovalPolicy.spaceId, 's1')) }
})

test('kiểm bí mật: chữ bị từ chối thì giữ chỉ dẫn hiện tại', async () => {
  await recordBotVersion(sys, master, { botId: 'b1', by: 'user:u1', source: 'panel' })
  const v = await readBotSpec(sys, master, 'b1')
  const target = { ...v, spec: { ...v.spec, instructions: 'dùng khoá sk-123' } }
  const r = await apply(target, { secretOk: async () => false })
  expect(r.skipped).toEqual([{ kind: 'text', label: 'Chỉ dẫn / mô tả', reason: 'Có giá trị bí mật, giữ nội dung hiện tại' }])
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.instructions).toBe(v.spec.instructions)
})
