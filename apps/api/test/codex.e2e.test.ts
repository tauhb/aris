import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { fakeCodex, type FakeCodex } from '@aris/testkit'
import { schema } from '@aris/db'
import { privateSession } from '../../runtime/src/session-key.ts'
import { handBin } from '../../runtime/test/hand-bin.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

/** Đi hết đường: ghép máy thật, aris-hand thật, `codex` giả nói đúng giao thức. */
let api: TestApi, a: ReturnType<typeof rpcClient>, fake: FakeCodex, cfgDir: string, root: string, bin: string
let computerId: string, botId: string
const kids: ChildProcess[] = []
const env = () => ({ ...process.env, ARIS_CONFIG_DIR: cfgDir, PATH: `${fake.bin}:${process.env.PATH}`, ...fake.env })
const run = () => { const k = spawn(bin, ['run'], { env: env(), stdio: 'ignore' }); kids.push(k); return k }
const until = async <T>(f: () => Promise<T> | T, ok: (v: T) => boolean, ms = 30_000): Promise<T> => {
  const t0 = Date.now()
  for (;;) {
    const v = await f()
    if (ok(v)) return v
    if (Date.now() - t0 > ms) throw new Error(`hết giờ, giá trị cuối: ${JSON.stringify(v)?.slice(0, 500)}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
const card = () => api.deps.systemDb
const messages = async () => (await a.threads.history({ botId, limit: 100 })).messages
const texts = async () => (await messages()).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
const cards = async () => (await messages()).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card as Record<string, any>] : [])))
const send = (text: string) => a.threads.send({ botId, text, clientNonce: randomUUID() })
const runOf = async (runId: string) => (await card().select().from(schema.run).where(eq(schema.run.id, runId)))[0]!
const settled = (runId: string) => until(() => runOf(runId), (r) => ['completed', 'failed', 'cancelled'].includes(r.status))
// Máy thử có thể có sẵn CLI thật khác: chỉ xem dòng Codex.
const agent = async () => (await a.models.overview()).machineAgents.find((m) => m.computerId === computerId && m.agent === 'codex')

beforeAll(async () => {
  bin = handBin()
  fake = fakeCodex()
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  cfgDir = mkdtempSync(join(tmpdir(), 'aris-cfg-'))
  root = mkdtempSync(join(tmpdir(), 'aris-root-'))
  const me = await a.me.get()
  const [aris] = await a.bots.list({})
  botId = aris!.id
  await api.deps.systemDb.insert(schema.spaceComputerPolicy).values({ spaceId: aris!.spaceId, orgId: me.org.id, allowDevice: true })
  const { code } = await a.computer.pairStart({ spaceId: aris!.spaceId, target: 'device' })
  await promisify(execFile)(bin, ['pair', api.url!, code, '--name', 'Mac thử', '--root', root], { env: env() })
  computerId = (JSON.parse(readFileSync(join(cfgDir, 'hand.json'), 'utf8')) as { machineId: string }).machineId
  run()
  await api.rt!.computerHub.waitOnline(computerId, 20_000)
}, 120_000)
afterAll(async () => { for (const k of kids) k.kill('SIGKILL'); await api?.close(); fake?.close() })

test('máy lên mạng thì tự thấy Codex: gói, model, hạn mức; không có email ở đâu cả', async () => {
  const m = await until(agent, (x) => !!x?.found && !!x.accountType)
  expect(m).toMatchObject({ machineName: 'Mac thử', online: true, version: '0.160.0', versionTested: true, accountType: 'chatgpt', planType: 'plus', policyBlocks: false, rateLimits: { shortPercent: 2, weekPercent: 87 } })
  expect(m!.models.map((x) => x.id)).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
  const rows = await api.deps.systemDb.select().from(schema.machineAgent)
  expect(JSON.stringify(rows)).not.toContain('bi-mat.vn')
  expect(JSON.stringify(m)).not.toContain('bi-mat.vn')
}, 60_000)

test('hand dựng lệnh cố định: hồ sơ quyền của aris, không biến khoá, thư mục riêng của từng phiên', async () => {
  const r = fake.runs().at(-1)!
  expect(r.args.join(' ')).toContain('default_permissions="aris"')
  expect(r.args.join(' ')).toContain('app-server --listen stdio://')
  expect(r.args.join(' ')).toContain('.ssh')
  expect(r.args.join(' ')).not.toMatch(/danger-full-access|dangerously/)
  expect(r.keys).toEqual([])
})

test('chọn model trên máy rồi nhắn: bot trả lời qua Codex, không khởi động runner, ghi usage trong gói', async () => {
  await a.bots.setAgentModel({ id: botId, agent: 'codex', computerId, model: 'gpt-6-luna' })
  const { runId } = await send('chào máy')
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  expect(await texts()).toContain('OK: chào máy')
  expect(api.rt!.supervisor.runnerOf((await a.bots.list({}))[0]!.spaceId)).toBeUndefined()
  const start = fake.requests().find((x) => x.method === 'thread/start')!
  expect(start.params).toMatchObject({ model: 'gpt-6-luna', approvalPolicy: 'untrusted' })
  expect(start.params.sandbox).toBeUndefined()
  expect(fake.runs().at(-1)!.cwd.endsWith(join('bots', botId))).toBe(true)
  const usage = await until(() => api.deps.systemDb.select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, runId)), (r) => r.length > 0)
  expect(usage[0]).toMatchObject({ model: `${computerId}/gpt-6-luna`, billing: 'plan', inputTokens: 100, cacheReadTokens: 1000, outputTokens: 20 })
  expect((await agent())!.models.find((x) => x.id === 'gpt-6-luna')).toMatchObject({ tokensThisMonth: expect.any(Number), bots: [{ id: botId }] })
}, 60_000)

test('lệnh có thẻ duyệt: cho phép thì chạy, lời giữa lượt là dòng hoạt động', async () => {
  const { runId } = await send('CHẠY lệnh giúp em')
  const c = await until(cards, (xs) => xs.some((x) => x.kind === 'approval' && x.state === 'waiting'))
  const apv = c.find((x) => x.kind === 'approval' && x.state === 'waiting')!
  expect(apv).toMatchObject({ noAlways: true, computerName: 'Mac thử', ask: { kind: 'command', command: 'touch da-chay.txt' } })
  await expect(a.computer.approve({ botId, computerId, cardId: apv.id, decision: 'always' })).rejects.toThrow()
  await a.computer.approve({ botId, computerId, cardId: apv.id, decision: 'once' })
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  expect(await texts()).toContain('Đã chạy xong.')
  expect(await texts()).not.toContain('Em chạy lệnh trong thư mục làm việc.')
  const steps = (await cards()).filter((x) => x.kind === 'agent_step').map((x) => x.label)
  expect(steps).toEqual(expect.arrayContaining(['Em chạy lệnh trong thư mục làm việc.', 'Đã chạy: touch da-chay.txt']))
  expect(existsSync(join(root, 'bots', botId, 'da-chay.txt'))).toBe(true)
}, 60_000)

test('từ chối thì lệnh không chạy', async () => {
  const before = fake.requests().filter((x) => x.decision).length
  const { runId } = await send('CHẠY lần nữa')
  const c = await until(cards, (xs) => xs.some((x) => x.kind === 'approval' && x.state === 'waiting'))
  await a.computer.approve({ botId, computerId, cardId: c.find((x) => x.state === 'waiting')!.id, decision: 'deny' })
  await settled(runId)
  expect(fake.requests().filter((x) => x.decision).slice(before)).toEqual([{ decision: 'decline' }])
  expect(await texts()).toContain('Lệnh bị từ chối nên em dừng.')
}, 60_000)

test('nút Dừng ngắt lượt đang chạy', async () => {
  const { runId } = await send('TREO đi')
  await until(() => runOf(runId), (r) => r.status === 'running')
  await a.threads.stop({ botId })
  await settled(runId)
  expect((await runOf(runId)).status).toBe('cancelled')
}, 60_000)

test('hết lượt: lượt lỗi, lời báo có hướng dẫn', async () => {
  const { runId } = await send('HẾT LƯỢT rồi')
  await settled(runId)
  const r = await runOf(runId)
  expect(r.status).toBe('failed')
  expect(JSON.stringify(r.error)).toContain('đã hết lượt')
  expect(JSON.stringify(r.error)).toContain('Đặt lại sau 2 giờ')
}, 60_000)

test('tắt hand: lượt báo máy đang tắt; bật lại thì nối lại đúng phiên', async () => {
  const threadBefore = (await api.deps.systemDb.select().from(schema.botAgentSession).where(eq(schema.botAgentSession.botId, botId)))[0]!.threadId
  for (const k of kids) k.kill('SIGKILL')
  await until(() => api.rt!.computerHub.online(computerId), (on) => !on)
  await until(agent, (x) => x?.online === false)
  const { runId } = await send('máy tắt rồi')
  await settled(runId)
  expect(JSON.stringify((await runOf(runId)).error)).toContain('đang tắt')
  run()
  await api.rt!.computerHub.waitOnline(computerId, 20_000)
  const next = await send('bật lại rồi')
  await settled(next.runId)
  expect((await runOf(next.runId)).status).toBe('completed')
  expect(fake.requests().filter((x) => x.method === 'thread/resume').at(-1)!.params.threadId).toBe(threadBefore)
  expect(await texts()).toContain('OK: bật lại rồi')
}, 90_000)

test('phiên trên máy mất: mở phiên mới và báo mạch đã đứt', async () => {
  fake.forgetThreads()
  await a.bots.setAgentModel({ id: botId, agent: 'codex', computerId, model: 'gpt-6.1-sol' })
  const { runId } = await send('còn nhớ không')
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  expect((await cards()).filter((x) => x.kind === 'agent_step').map((x) => x.label).join()).toContain('không nhớ các tin trước')
  expect(fake.requests().at(-1)).toMatchObject({ model: 'gpt-6.1-sol' })
}, 60_000)

test('lịch việc và việc giao tự động không chạy với bot Codex', async () => {
  const [b] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId))
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  const runId = randomUUID()
  await api.deps.systemDb.insert(schema.run).values({ id: runId, orgId: b!.orgId, spaceId: b!.spaceId, botId, threadId: th!.id, status: 'waiting' })
  const before = fake.requests().filter((x) => x.method === 'turn/start').length
  await api.rt!.supervisor.prompt({ botId: privateSession(botId), runId, text: 'việc tự động', mode: 'queue' })
  const r = await settled(runId)
  expect(r.status).toBe('failed')
  expect(JSON.stringify(r.error)).toContain('chưa nhận việc tự động')
  expect(fake.requests().filter((x) => x.method === 'turn/start').length).toBe(before)
}, 30_000)

test('công ty tắt nhà cung cấp riêng thì lượt báo lỗi', async () => {
  await a.models.setPersonalPolicy({ allow: false })
  const { runId } = await send('công ty tắt')
  await settled(runId)
  expect(JSON.stringify((await runOf(runId)).error)).toContain('đã tắt nhà cung cấp riêng')
  await a.models.setPersonalPolicy({ allow: true })
}, 60_000)

test('chưa đăng nhập: thẻ báo, đăng nhập qua máy, xong thì thẻ tự cập nhật; token không qua aris', async () => {
  fake.setLoggedOut(true)
  await a.models.machineAgentRefresh({ computerId })
  await until(agent, (x) => x?.found === true && x.accountType === null)
  const { runId } = await send('chưa đăng nhập')
  await settled(runId).catch(() => {})
  const code = await a.models.machineAgentLogin({ computerId, agent: 'codex' })
  expect(code).toEqual({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'FAKE-CODE1' })
  const m = await until(agent, (x) => x?.accountType === 'chatgpt')
  expect(m!.planType).toBe('plus')
}, 60_000)

test('máy không còn gì trong thư mục dò ngoài chỗ của aris; thu hồi máy thì thẻ mất, bot về chưa có model', async () => {
  expect(readdirSync(join(root, 'bots')).sort()).toEqual(expect.arrayContaining(['_detect', botId]))
  await a.computer.revoke({ computerId })
  expect((await a.models.overview()).machineAgents).toEqual([])
  expect((await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId)))[0]).toMatchObject({ engine: 'dsh', agentComputerId: null })
}, 60_000)
