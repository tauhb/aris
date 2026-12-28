import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, a: ReturnType<typeof rpcClient>
beforeAll(async () => { mock = await startMockGateway(); api = await startTestApi(); a = rpcClient(api, await api.signUp('a@anphat.vn', 'Trần Minh Anh')) })
afterAll(async () => { await api?.close(); await mock?.close() })

test('tài khoản mới chưa xong onboarding', async () => {
  expect(await a.onboarding.get()).toMatchObject({ surveyDone: false, hasModel: false, done: false })
})

test('khảo sát → kết nối model → finish: gán model cho Aris, đăng thẻ lựa chọn một lần', async () => {
  await a.onboarding.survey({ use: 'work', teamSize: '2-10', focus: 'Chăm sóc khách hàng' })
  const cred = await a.models.connect({ label: 'DeepSeek', baseUrl: mock.url, apiKey: 'sk', models: ['mock-a'] })
  const { botId } = await a.onboarding.finish({ credentialId: cred.id, model: 'mock-a' })
  await a.onboarding.finish({ credentialId: cred.id, model: 'mock-a' })
  const bots = await a.bots.list({})
  expect(bots.find((b) => b.id === botId)).toMatchObject({ name: 'Aris', modelProvider: cred.id, modelId: 'mock-a' })
  const h = await a.threads.history({ botId })
  expect(h.messages).toHaveLength(1)
  expect(h.messages[0]).toMatchObject({ role: 'bot', blocks: [{ type: 'card', card: { kind: 'choice', options: ['Hộp thư và email', 'Nghiên cứu và viết', 'Việc hằng ngày', 'Mỗi thứ một chút'] } }] })
  expect(JSON.stringify(h.messages[0].blocks)).toContain('Chào Trần Minh Anh, em là Aris.')
  expect(await a.onboarding.get()).toMatchObject({ surveyDone: true, hasModel: true, done: true, arisBotId: botId })
})

test('me.update đổi tên hiển thị', async () => {
  expect((await a.me.update({ name: 'Minh Anh' })).user.name).toBe('Minh Anh')
})

test('finish với credential không thuộc tổ chức → NOT_FOUND', async () => {
  await expect(a.onboarding.finish({ credentialId: 'khong-co', model: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('finish với CLI trên máy của mình: Aris chạy bằng CLI đó; máy của người khác → NOT_FOUND', async () => {
  const sys = api.deps.systemDb
  await a.models.setPersonalPolicy({ allow: true })
  const me = await a.me.get()
  const space = (await a.spaces.list()).find((s) => s.isPersonal)!.id
  const seed = async (id: string, owner: string, spaceId: string) => {
    await sys.insert(schema.computer).values({ id, orgId: me.org.id, spaceId, kind: 'team', target: 'device', provider: 'external', state: 'running' })
    await sys.insert(schema.computerDevice).values({ computerId: id, orgId: me.org.id, spaceId, ownerUserId: owner, name: id, os: 'darwin', arch: 'arm64', hostname: 'h' })
    await sys.insert(schema.machineAgent).values({ computerId: id, agent: 'codex', orgId: me.org.id, found: true, version: '0.160.0', accountType: 'chatgpt', planType: 'plus', models: ['gpt-5.6-codex'], rateLimits: null, policyBlocks: false })
  }
  await seed('may-cua-a', me.user.id, space)
  const b = rpcClient(api, await api.signUp('b@anphat.vn', 'Lê Thu Hà'))
  const meB = await b.me.get()
  await seed('may-cua-b', meB.user.id, (await b.spaces.list()).find((s) => s.isPersonal)!.id)
  await expect(a.onboarding.finish({ agent: 'codex', computerId: 'may-cua-b', model: 'gpt-5.6-codex' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const { botId } = await a.onboarding.finish({ agent: 'codex', computerId: 'may-cua-a', model: 'gpt-5.6-codex' })
  const [bot] = await sys.select().from(schema.bot).where(eq(schema.bot.id, botId))
  expect(bot).toMatchObject({ name: 'Aris', engine: 'agent', agent: 'codex', agentComputerId: 'may-cua-a', agentModel: 'gpt-5.6-codex' })
  expect(await a.onboarding.get()).toMatchObject({ done: true })
})
