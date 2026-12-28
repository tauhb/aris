// NC15b: chạm trần chi tiêu từ đầu đến cuối: API thật + runtime thật + nhà cung cấp model giả trả usage cố định.
// Giá công ty của model giả là 1.000 USD / 1 triệu token vào; mỗi lời gọi trả đúng 1.000 token vào nên mỗi lượt tốn đúng 1 USD
// (dùng 1.000 token thay vì 1 triệu để không kích hoạt nén ngữ cảnh của dsh).
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, mock: MockGateway, admin: Rpc, owner: Rpc, botId: string

const runRow = async (id: string) => (await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, id)))[0]
const turn = async (text: string) => {
  const sent = await owner.threads.send({ botId, text, clientNonce: `n-${text}` })
  return sent.runId
}
const waitStatus = (runId: string, status: string) => vi.waitFor(async () => expect((await runRow(runId))?.status).toBe(status), { timeout: 60_000, interval: 200 })
const calls = (text: string) => mock.requests.filter((r) => r.lastUserText === text).length
const notes = async (rpc: Rpc, type: string) => (await rpc.notifications.list({})).items.filter((n) => n.type === type)

beforeAll(async () => {
  mock = await startMockGateway()
  // Mọi lời gọi của lượt (tin bắt đầu bằng "lượt") trả đúng 1.000 token vào, 0 token ra.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('lượt'), reply: { text: 'Xong.' }, usage: { prompt: 100_000, completion: 0 } })
  api = await startTestApi({ runtime: 'real', env: { ARIS_DEFAULT_ORG_BUDGET_USD: '' } })
  admin = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  await admin.members.invite({ email: 'm@anphat.vn', role: 'member' })
  owner = rpcClient(api, await api.signUp('m@anphat.vn', 'Lan'))
  const cred = await owner.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })
  botId = (await owner.bots.list({}))[0]!.id
  await owner.bots.update({ id: botId, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
  // Giá công ty cho model giả: 1.000 USD/1M vào, 0 ra. Trần bot 1,2 USD (nhập bằng USD vì công ty dùng USD).
  await admin.admin.prices.set({ model: 'mock-a', input: 10, output: 0 })
  // Số 1.2 dưới đây là USD: công ty mới mặc định đơn vị USD (nếu là VND thì 1.2 là 1,2 đồng).
  expect((await admin.admin.budget.overview({})).money.currency).toBe('USD')
  await admin.bots.setBudget({ id: botId, amount: 1.2 })
})
afterAll(async () => { await api?.close(); await mock?.close() })

test('chạm trần: cảnh báo 80%, báo vượt 100%, đỗ lượt ngay khi bắt đầu, nâng trần thì tự chạy tiếp', async () => {
  // Lượt 1: tốn 1 USD, 1/1,2 = 83% nên cảnh báo 80% tới admin và chủ bot, chưa vượt.
  const r1 = await turn('lượt 1')
  await waitStatus(r1, 'completed')
  await vi.waitFor(async () => {
    expect(await notes(admin, 'budget.warning')).toHaveLength(1)
    expect(await notes(owner, 'budget.warning')).toHaveLength(1)
  }, { timeout: 30_000, interval: 200 })
  expect(await notes(admin, 'budget.exceeded')).toHaveLength(0)

  // run.cost của lượt 1: đúng 1 USD, hiện vì mặc định near_limit và đã qua 80%.
  const th = (await runRow(r1))!.threadId
  await vi.waitFor(async () => {
    const c = (await owner.threads.runCosts({ threadId: th, runIds: [r1] })).costs[0]?.cost
    expect(c).toMatchObject({ usd: 1, unpriced: false, show: true })
  }, { timeout: 30_000, interval: 200 })

  // Lượt 2: lời gọi đầu còn lọt (1 < 1,2), ghi thêm 1 USD thành 2 ≥ 1,2: báo vượt tới admin và chủ bot.
  const r2 = await turn('lượt 2')
  await waitStatus(r2, 'completed')
  await vi.waitFor(async () => {
    expect(await notes(admin, 'budget.exceeded')).toHaveLength(1)
    expect(await notes(owner, 'budget.exceeded')).toHaveLength(1)
  }, { timeout: 30_000, interval: 200 })
  expect((await notes(owner, 'budget.exceeded'))[0]!.resolved).toBe(false)

  // Lượt 3 (GĐ 3): đỗ ngay khi bắt đầu, chờ ngân sách; nhà cung cấp không nhận lời gọi nào của lượt này (kể cả lời gọi nền như nén, đặt tên).
  const before3 = mock.requests.length
  const r3 = await turn('lượt 3')
  await waitStatus(r3, 'parked')
  expect(mock.requests.length).toBe(before3)
  expect(await runRow(r3)).toMatchObject({ parkReason: 'budget' })
  const hist = await owner.threads.history({ botId })
  expect(JSON.stringify(hist.messages)).toContain('budget_stop')
  expect(calls('lượt 3')).toBe(0)
  expect(calls('lượt 1')).toBeGreaterThan(0)
  expect(calls('lượt 2')).toBeGreaterThan(0)

  // Nâng trần lên 10 USD: báo vượt được đóng, lượt 3 tự chạy tiếp, lượt 4 chạy xong.
  await admin.bots.setBudget({ id: botId, amount: 10 })
  await vi.waitFor(async () => {
    expect((await notes(owner, 'budget.exceeded'))[0]?.resolved).toBe(true)
    expect((await notes(admin, 'budget.exceeded'))[0]?.resolved).toBe(true)
  }, { timeout: 30_000, interval: 200 })
  await waitStatus(r3, 'completed')
  expect(calls('lượt 3')).toBeGreaterThan(0)
  const r4 = await turn('lượt 4')
  await waitStatus(r4, 'completed')
  expect(calls('lượt 4')).toBeGreaterThan(0)
}, 240_000)
