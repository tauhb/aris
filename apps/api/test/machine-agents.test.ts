import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, admin: ReturnType<typeof rpcClient>, member: ReturnType<typeof rpcClient>
let orgId: string, adminId: string, memberId: string, adminSpace: string, memberSpace: string, teamSpace: string

const seedMachine = async (id: string, o: { spaceId: string; owner: string | null; target?: 'device' | 'remote'; name?: string; found?: boolean; models?: string[]; planType?: string | null; version?: string | null; policyBlocks?: boolean }) => {
  const sys = api.deps.systemDb
  await sys.insert(schema.computer).values({ id, orgId, spaceId: o.spaceId, kind: 'team', target: o.target ?? 'device', provider: 'external', state: 'running' })
  await sys.insert(schema.computerDevice).values({ computerId: id, orgId, spaceId: o.spaceId, ownerUserId: o.owner, name: o.name ?? id, os: 'darwin', arch: 'arm64', hostname: 'h' })
  await sys.insert(schema.machineAgent).values({
    computerId: id, agent: 'codex', orgId, found: o.found ?? true, version: o.version === undefined ? '0.160.0' : o.version, accountType: 'chatgpt', planType: o.planType === undefined ? 'plus' : o.planType,
    models: o.models ?? ['gpt-6.1-sol', 'gpt-6-luna'], rateLimits: { shortPercent: 2, shortResetAt: 1, weekPercent: 87, weekResetAt: 2 }, policyBlocks: o.policyBlocks ?? false,
  })
}

beforeAll(async () => {
  api = await startTestApi()
  admin = rpcClient(api, await api.signUp('minhanh@anphat.vn', 'Trần Minh Anh'))
  await admin.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  member = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
  const me = await admin.me.get(); orgId = me.org.id; adminId = me.user.id
  memberId = (await member.me.get()).user.id
  adminSpace = (await admin.spaces.list()).find((s) => s.isPersonal)!.id
  memberSpace = (await member.spaces.list()).find((s) => s.isPersonal)!.id
  teamSpace = 'space-chung'
  await api.deps.systemDb.insert(schema.space).values({ id: teamSpace, orgId, name: 'Chung', ownerId: adminId })
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: teamSpace, orgId, userId: adminId, role: 'owner' })
})
afterAll(async () => { await api?.close() })
beforeEach(async () => {
  const sys = api.deps.systemDb
  await sys.update(schema.bot).set({ engine: 'dsh', agent: null, agentComputerId: null, agentModel: null })
  await sys.delete(schema.computerDevice); await sys.delete(schema.computer)
  await admin.models.setPersonalPolicy({ allow: true })
})

test('chủ máy thấy thẻ của máy mình, người khác không thấy, kể cả admin', async () => {
  await seedMachine('may-ha', { spaceId: memberSpace, owner: memberId, name: 'MacBook của Hà' })
  const mine = (await member.models.overview()).machineAgents
  expect(mine).toMatchObject([{
    computerId: 'may-ha', machineName: 'MacBook của Hà', found: true, version: '0.160.0', versionTested: true, accountType: 'chatgpt', planType: 'plus', policyBlocks: false, active: true,
    rateLimits: { shortPercent: 2, weekPercent: 87 }, models: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6-luna' }],
  }])
  expect((await admin.models.overview()).machineAgents).toEqual([])
})

test('máy device của chủ ở space chung vẫn hiện cho chủ máy', async () => {
  await seedMachine('may-chung', { spaceId: teamSpace, owner: adminId })
  expect((await admin.models.overview()).machineAgents.map((m) => m.computerId)).toEqual(['may-chung'])
  expect((await member.models.overview()).machineAgents).toEqual([])
})

test('VPS chỉ hiện khi ở space cá nhân của chính người xem', async () => {
  await seedMachine('vps-rieng', { spaceId: adminSpace, owner: null, target: 'remote' })
  await seedMachine('vps-chung', { spaceId: teamSpace, owner: null, target: 'remote' })
  expect((await admin.models.overview()).machineAgents.map((m) => m.computerId)).toEqual(['vps-rieng'])
  expect((await member.models.overview()).machineAgents).toEqual([])
})

test('máy chưa cài Codex vẫn có dòng found false để giao diện biết đã ghép máy', async () => {
  await seedMachine('may-trong', { spaceId: adminSpace, owner: adminId, found: false, models: [], planType: null, version: null })
  expect((await admin.models.overview()).machineAgents).toMatchObject([{ computerId: 'may-trong', found: false, models: [] }])
})

test('máy chưa dò lần nào cũng hiện là chưa thấy', async () => {
  await seedMachine('may-moi', { spaceId: adminSpace, owner: adminId })
  await api.deps.systemDb.delete(schema.machineAgent).where(eq(schema.machineAgent.computerId, 'may-moi'))
  expect((await admin.models.overview()).machineAgents).toMatchObject([{ computerId: 'may-moi', found: false, version: null, models: [] }])
})

test('bản Codex khác bản đã kiểm thì versionTested false', async () => {
  await seedMachine('may-la', { spaceId: adminSpace, owner: adminId, version: '0.171.0' })
  expect((await admin.models.overview()).machineAgents[0]).toMatchObject({ version: '0.171.0', versionTested: false })
})

test('công ty tắt nhà cung cấp riêng thì thẻ hiện đã tắt', async () => {
  await seedMachine('may-ha', { spaceId: memberSpace, owner: memberId })
  await admin.models.setPersonalPolicy({ allow: false })
  expect((await member.models.overview()).machineAgents[0]).toMatchObject({ active: false })
})

test('thu hồi máy thì dòng dò bị xoá và thẻ mất', async () => {
  await seedMachine('may-ha', { spaceId: memberSpace, owner: memberId })
  await member.computer.revoke({ computerId: 'may-ha' })
  expect((await member.models.overview()).machineAgents).toEqual([])
  expect(await api.deps.systemDb.select().from(schema.machineAgent).where(eq(schema.machineAgent.computerId, 'may-ha'))).toEqual([])
})

test('dò lại: chỉ chủ máy gọi được, gọi xuống runtime đúng máy', async () => {
  await seedMachine('may-ha', { spaceId: memberSpace, owner: memberId })
  await expect(admin.models.machineAgentRefresh({ computerId: 'may-ha' })).rejects.toMatchObject({ code: expect.stringMatching(/NOT_FOUND|FORBIDDEN/) })
  await member.models.machineAgentRefresh({ computerId: 'may-ha' })
  expect(runtimeCalls(api).filter(([k]) => k === 'computer.agent-refresh')).toEqual([['computer.agent-refresh', { computerId: 'may-ha' }]])
})

test('không trường nào có email hay chữ token', async () => {
  await seedMachine('may-ha', { spaceId: memberSpace, owner: memberId })
  const s = JSON.stringify((await member.models.overview()).machineAgents)
  expect(s).not.toContain('@')
  expect(s.toLowerCase()).not.toContain('token"')
})

test('màn Máy tính: máy của mình có dòng Codex, máy người khác thì không', async () => {
  await seedMachine('may-a', { spaceId: teamSpace, owner: adminId, name: 'Máy của Anh' })
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId: teamSpace, orgId, userId: memberId, role: 'member' }).onConflictDoNothing()
  await seedMachine('may-h', { spaceId: teamSpace, owner: memberId, name: 'Máy của Hà' })
  const { devices } = await admin.computer.devices({ spaceId: teamSpace })
  expect(devices.find((d) => d.id === 'may-a')?.agents).toEqual([{ agent: 'codex', found: true, version: '0.160.0', accountType: 'chatgpt', planType: 'plus' }])
  expect(devices.find((d) => d.id === 'may-h')?.agents).toEqual([])
})

describe('cho bot chạy bằng Codex', () => {
  const myBot = async (who = admin, spaceId = adminSpace) => (await who.bots.list({ spaceId }))[0]!
  const rowOf = async (id: string) => (await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, id)))[0]!

  test('bot của mình trên máy của mình: bot chuyển sang Codex, bỏ model và chuỗi cũ', async () => {
    await seedMachine('may-a', { spaceId: adminSpace, owner: adminId })
    const bot = await myBot()
    await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c1', modelId: 'm' }).where(eq(schema.bot.id, bot.id))
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model: 'gpt-6-luna' })
    expect(await rowOf(bot.id)).toMatchObject({ engine: 'agent', agent: 'codex', agentComputerId: 'may-a', agentModel: 'gpt-6-luna', modelProvider: null, modelId: null })
    expect(runtimeCalls(api)).toContainEqual(['botUpdated', bot.id])
    expect((await admin.models.overview()).machineAgents[0]!.models.find((m) => m.id === 'gpt-6-luna')!.bots.map((b) => b.id)).toEqual([bot.id])
    expect((await admin.bots.list({ spaceId: adminSpace }))[0]).toMatchObject({ engine: 'agent', agent: 'codex', agentModel: 'gpt-6-luna', modelUsable: true })
  })

  test('từ chối bot của người khác, máy của người khác, space không cá nhân', async () => {
    await seedMachine('may-a', { spaceId: adminSpace, owner: adminId })
    await seedMachine('may-h', { spaceId: memberSpace, owner: memberId })
    const bot = await myBot()
    await expect(member.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-h', model: 'gpt-6-luna' })).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|NOT_FOUND/) })
    await expect(admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-h', model: 'gpt-6-luna' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await api.deps.systemDb.insert(schema.bot).values({ id: 'bot-chung', orgId, spaceId: teamSpace, ownerId: adminId, name: 'Chung' })
    await expect(admin.bots.setAgentModel({ id: 'bot-chung', agent: 'codex', computerId: 'may-a', model: 'gpt-6-luna' })).rejects.toThrow(/space Cá nhân/)
    await api.deps.systemDb.delete(schema.bot).where(eq(schema.bot.id, 'bot-chung'))
    expect((await rowOf(bot.id)).engine).toBe('dsh')
  })

  test('từ chối model máy không có, máy chặn, máy chưa đăng nhập, công ty đã tắt', async () => {
    await seedMachine('may-a', { spaceId: adminSpace, owner: adminId })
    const bot = await myBot()
    const go = (model = 'gpt-6-luna') => admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model })
    await expect(go('khong-co')).rejects.toThrow(/không dùng được/)
    const set = (v: Partial<typeof schema.machineAgent.$inferInsert>) => api.deps.systemDb.update(schema.machineAgent).set(v).where(eq(schema.machineAgent.computerId, 'may-a'))
    await set({ policyBlocks: true })
    await expect(go()).rejects.toThrow(/không dùng được/)
    await set({ policyBlocks: false, accountType: null })
    await expect(go()).rejects.toThrow(/không dùng được/)
    await set({ accountType: 'chatgpt' })
    await admin.models.setPersonalPolicy({ allow: false })
    await expect(go()).rejects.toThrow(/đã tắt/)
  })

  test('setModels không nhận model trên máy; chọn model thường thì bot về runner', async () => {
    await seedMachine('may-a', { spaceId: adminSpace, owner: adminId })
    const bot = await myBot()
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model: 'gpt-6-luna' })
    await expect(admin.bots.setModels({ id: bot.id, chain: [{ credentialId: 'may-a', modelId: 'gpt-6-luna' }] })).rejects.toThrow(/không dùng được/)
    await seedCredential(api, { id: 'cty', orgId, ownerId: adminId, models: ['m1'] })
    await admin.bots.setModels({ id: bot.id, chain: [{ credentialId: 'cty', modelId: 'm1' }] })
    expect(await rowOf(bot.id)).toMatchObject({ engine: 'dsh', agent: null, agentComputerId: null, agentModel: null, modelProvider: 'cty', modelId: 'm1' })
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model: 'gpt-6-luna' })
    await admin.bots.update({ id: bot.id, patch: { modelProvider: 'cty', modelId: 'm1' } })
    expect(await rowOf(bot.id)).toMatchObject({ engine: 'dsh', agentModel: null, modelProvider: 'cty' })
  })

  test('đổi sang máy khác thì bỏ phiên đã lưu; thu hồi máy thì bot về chưa có model', async () => {
    await seedMachine('may-a', { spaceId: adminSpace, owner: adminId })
    await seedMachine('may-b', { spaceId: adminSpace, owner: adminId })
    const bot = await myBot()
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model: 'gpt-6-luna' })
    await api.deps.systemDb.insert(schema.botAgentSession).values({ botId: bot.id, orgId, threadId: 't' })
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-a', model: 'gpt-6.1-sol' })
    expect(await api.deps.systemDb.select().from(schema.botAgentSession).where(eq(schema.botAgentSession.botId, bot.id))).toHaveLength(1)
    await admin.bots.setAgentModel({ id: bot.id, agent: 'codex', computerId: 'may-b', model: 'gpt-6-luna' })
    expect(await api.deps.systemDb.select().from(schema.botAgentSession).where(eq(schema.botAgentSession.botId, bot.id))).toEqual([])
    await admin.computer.revoke({ computerId: 'may-b' })
    expect(await rowOf(bot.id)).toMatchObject({ engine: 'dsh', agentComputerId: null, modelProvider: null })
  })

  test('đăng nhập: chỉ chủ máy, gọi xuống runtime và trả mã', async () => {
    await seedMachine('may-h', { spaceId: memberSpace, owner: memberId })
    await expect(admin.models.machineAgentLogin({ computerId: 'may-h', agent: 'codex' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const rt = api.deps.runtime as unknown as { computer: (op: string, b: unknown) => Promise<unknown> }
    const orig = rt.computer
    rt.computer = async (op, b) => (op === 'agent-login' ? { verificationUrl: 'https://auth.openai.com/x', userCode: 'AB12' } : orig(op, b))
    try {
      expect(await member.models.machineAgentLogin({ computerId: 'may-h', agent: 'codex' })).toEqual({ verificationUrl: 'https://auth.openai.com/x', userCode: 'AB12' })
    } finally { rt.computer = orig }
    await member.models.machineAgentLoginCancel({ computerId: 'may-h', agent: 'codex' })
    expect(runtimeCalls(api)).toContainEqual(['computer.agent-login-cancel', { computerId: 'may-h', agent: 'codex' }])
  })
})
