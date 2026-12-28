import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { fakeAgents, type FakeAgents } from '@aris/testkit'
import { schema } from '@aris/db'
import { groupSession } from '../../runtime/src/session-key.ts'
import { handBin } from '../../runtime/test/hand-bin.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

/** Đi hết đường với các CLI giả: ghép máy thật, aris-hand thật. Claude Code nói đúng dạng đã đo; các CLI ACP theo tài liệu giao thức. */
let api: TestApi, a: ReturnType<typeof rpcClient>, fake: FakeAgents, cfgDir: string, root: string, bin: string, home: string
let computerId: string, botId: string
const SECRET = 'BI-MAT-GIA-TRONG-SSH'
const kids: ChildProcess[] = []
const env = () => ({ ...process.env, HOME: home, ARIS_CONFIG_DIR: cfgDir, PATH: `${fake.bin}:${process.env.PATH}`, ANTHROPIC_API_KEY: 'khoa-that', XAI_API_KEY: 'khoa-that', CLAUDECODE: '1', ...fake.env })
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
const sys = () => api.deps.systemDb
const messages = async () => (await a.threads.history({ botId, limit: 200 })).messages
const texts = async () => (await messages()).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])))
const cards = async () => (await messages()).flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card as Record<string, any>] : [])))
const send = (text: string) => a.threads.send({ botId, text, clientNonce: randomUUID() })
const runOf = async (runId: string) => (await sys().select().from(schema.run).where(eq(schema.run.id, runId)))[0]!
const settled = (runId: string) => until(() => runOf(runId), (r) => ['completed', 'failed', 'cancelled'].includes(r.status))
const row = async (agent: string) => (await a.models.overview()).machineAgents.find((m) => m.computerId === computerId && m.agent === agent)
const saved = async () => (await sys().select().from(schema.botAgentSession).where(eq(schema.botAgentSession.botId, botId)))[0]?.threadId
const refresh = async () => { await a.models.machineAgentRefresh({ computerId }) }
const waiting = () => until(cards, (xs) => xs.some((x) => x.kind === 'approval' && x.state === 'waiting')).then((xs) => xs.find((x) => x.kind === 'approval' && x.state === 'waiting')!)

beforeAll(async () => {
  bin = handBin()
  fake = fakeAgents(['claude', 'grok', 'copilot', 'opencode', 'muse'])
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  cfgDir = mkdtempSync(join(tmpdir(), 'aris-cfg-'))
  root = mkdtempSync(join(tmpdir(), 'aris-root-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'aris-home-')))
  mkdirSync(join(home, '.ssh'))
  writeFileSync(join(home, '.ssh', 'gia.txt'), SECRET)
  const me = await a.me.get()
  const [aris] = await a.bots.list({})
  botId = aris!.id
  await sys().insert(schema.spaceComputerPolicy).values({ spaceId: aris!.spaceId, orgId: me.org.id, allowDevice: true })
  const { code } = await a.computer.pairStart({ spaceId: aris!.spaceId, target: 'device' })
  await promisify(execFile)(bin, ['pair', api.url!, code, '--name', 'Mac thử', '--root', root], { env: env() })
  computerId = (JSON.parse(readFileSync(join(cfgDir, 'hand.json'), 'utf8')) as { machineId: string }).machineId
  run()
  await api.rt!.computerHub.waitOnline(computerId, 20_000)
}, 120_000)
afterAll(async () => { delete process.env.ARIS_AGENT_UNMEASURED; for (const k of kids) k.kill('SIGKILL'); await api?.close(); fake?.close() })

test('Claude Code đã đo thì hiện đủ gói và model; CLI chưa đo thì thấy trên máy nhưng không chạy, không chọn được', async () => {
  const c = await until(() => row('claude'), (x) => !!x?.accountType)
  expect(c).toMatchObject({ measured: true, versionTested: true, version: '2.1.260', accountType: 'plan', planType: 'Claude Max' })
  expect(c!.models.map((x) => x.id)).toEqual(['opus[1m]', 'sonnet', 'haiku'])
  expect(JSON.stringify(await a.models.overview())).not.toContain('example.com')
  for (const id of ['grok', 'copilot', 'opencode', 'muse']) {
    expect(await row(id)).toMatchObject({ found: true, measured: false, versionTested: false, version: '1.4.0', accountType: null, models: [] })
  }
  expect(fake.runs().map((r) => r.args.join(' ')).filter((x) => !x.startsWith('-p'))).toEqual([])
  await expect(a.bots.setAgentModel({ id: botId, agent: 'grok', computerId, model: 'grok-5' })).rejects.toThrow(/không dùng được/)
}, 60_000)

test('Claude Code: lệnh cố định, không bỏ qua duyệt, không biến khoá, chữ chạy trong thư mục của bot', async () => {
  await a.bots.setAgentModel({ id: botId, agent: 'claude', computerId, model: 'sonnet' })
  const { runId } = await send('chào máy')
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  const answer = (await texts()).find((t) => t.startsWith('OK:'))!
  expect(answer).toContain('chào máy')
  expect(answer).toContain('Bạn là')
  const r = fake.runs().at(-1)!
  expect(r.args).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'default'])
  expect(r.keys).toEqual([])
  expect(r.cwd.endsWith(join('bots', botId))).toBe(true)
  const usage = await until(() => sys().select().from(schema.usageRecord).where(eq(schema.usageRecord.runId, runId)), (x) => x.length > 0)
  expect(usage[0]).toMatchObject({ model: `${computerId}/sonnet`, billing: 'plan', inputTokens: 18, cacheReadTokens: 1000, outputTokens: 20 })
  expect(await saved()).toMatch(/^[0-9a-f-]{36}$/)
}, 60_000)

test('Claude Code: thẻ duyệt nói đúng CLI và gói; cho phép thì chạy, từ chối thì không', async () => {
  const first = await send('CHẠY lệnh')
  const card = await waiting()
  expect(card).toMatchObject({ noAlways: true, agentName: 'Claude Code', agentPlan: 'Claude', ask: { kind: 'command', command: 'touch da-chay.txt' } })
  await expect(a.computer.approve({ botId, computerId, cardId: card.id, decision: 'always' })).rejects.toThrow()
  await a.computer.approve({ botId, computerId, cardId: card.id, decision: 'once' })
  await settled(first.runId)
  const file = join(root, 'bots', botId, 'da-chay.txt')
  expect(existsSync(file)).toBe(true)
  expect((await cards()).filter((x) => x.kind === 'agent_step').map((x) => x.label)).toContain('Đã chạy: touch da-chay.txt')

  const second = await send('CHẠY lần nữa')
  const card2 = await waiting()
  await a.computer.approve({ botId, computerId, cardId: card2.id, decision: 'deny' })
  await settled(second.runId)
  expect(fake.requests().filter((x) => x.decision).at(-1)).toMatchObject({ decision: 'deny' })
  expect(await texts()).toContain('Lệnh bị từ chối nên em dừng.')
}, 60_000)

test.skipIf(process.platform !== 'darwin')('thư mục cấm: CLI đã được duyệt đọc vẫn không đọc được, vì hand bọc sandbox ngoài', async () => {
  const { runId } = await send(`ĐỌC ${join(home, '.ssh', 'gia.txt')}`)
  const card = await waiting()
  expect(card.ask).toMatchObject({ kind: 'read' })
  await a.computer.approve({ botId, computerId, cardId: card.id, decision: 'once' })
  await settled(runId)
  expect((await texts()).join('\n')).toContain('KHÔNG ĐỌC ĐƯỢC: EPERM')
  expect(JSON.stringify(await messages())).not.toContain(SECRET)
}, 60_000)

test('Claude Code: nút Dừng khi đang chạy; hết lượt có lời hướng dẫn', async () => {
  const { runId } = await send('TREO đi')
  await until(() => runOf(runId), (r) => r.status === 'running')
  await new Promise((r) => setTimeout(r, 300))
  await a.threads.stop({ botId })
  await settled(runId)
  expect((await runOf(runId)).status).toBe('cancelled')
  const limit = await send('HẾT LƯỢT rồi')
  await settled(limit.runId)
  const r = await runOf(limit.runId)
  expect(r.status).toBe('failed')
  expect(JSON.stringify(r.error)).toMatch(/Gói Claude trên máy này đã hết lượt. Đặt lại sau 2 giờ/)
}, 60_000)

test('Claude Code: đổi model mở lại tiến trình và nối đúng phiên', async () => {
  const before = await saved()
  await a.bots.setAgentModel({ id: botId, agent: 'claude', computerId, model: 'haiku' })
  const { runId } = await send('tin sau khi đổi')
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  expect(fake.requests().filter((x) => x.control === 'set_model').at(-1)).toMatchObject({ model: 'haiku' })
  expect(fake.runs().at(-1)!.args.slice(-2)).toEqual(['--resume', before])
  expect(await saved()).toBe(before)
}, 60_000)

test('Claude Code: phiên trên máy mất thì mở phiên mới, báo mạch đã đứt, lưu phiên mới', async () => {
  const before = await saved()
  fake.forgetThreads()
  await a.bots.setAgentModel({ id: botId, agent: 'claude', computerId, model: 'sonnet' })
  const { runId } = await send('còn nhớ không')
  await settled(runId)
  expect((await runOf(runId)).status).toBe('completed')
  expect((await cards()).filter((x) => x.kind === 'agent_step').map((x) => x.label).join()).toContain('không nhớ các tin trước')
  await until(saved, (id) => !!id && id !== before)
  expect(fake.runs().at(-1)!.args).not.toContain('--resume')
}, 60_000)

test('Claude Code chưa đăng nhập: thẻ báo chưa đăng nhập, lượt báo có hướng dẫn', async () => {
  fake.setLoggedOut(true)
  await refresh()
  await until(() => row('claude'), (x) => x?.accountType === null)
  const { runId } = await send('x')
  await settled(runId)
  expect(JSON.stringify((await runOf(runId)).error)).toContain('Claude Code trên máy này chưa đăng nhập')
  fake.setLoggedOut(false)
  await refresh()
  await until(() => row('claude'), (x) => !!x?.accountType)
}, 60_000)

test.each([
  ['grok', 'grok-5-mini', ['agent', 'stdio', '--no-auto-update'], 'Grok Build', 'SuperGrok'],
  ['copilot', 'default', ['--acp'], 'Copilot CLI', 'Copilot'],
  ['opencode', 'opencode/fast', ['acp'], 'OpenCode', 'OpenCode Go'],
  ['muse', 'muse-2', ['acp'], 'Muse Code', 'Muse'],
] as const)('CLI giả qua ACP, %s: đọc được, chạy lượt có duyệt, Dừng, thư mục cấm giữ được', async (agent, model, args, name, plan) => {
  process.env.ARIS_AGENT_UNMEASURED = '1'
  await refresh()
  const m = await until(() => row(agent), (x) => !!x?.accountType)
  expect(m!.models.map((x) => x.id)).toContain(model)
  await a.bots.setAgentModel({ id: botId, agent, computerId, model })
  const hello = await send(`chào ${agent}`)
  await settled(hello.runId)
  expect((await runOf(hello.runId)).status).toBe('completed')
  const r = fake.runs().at(-1)!
  expect(r.args).toEqual([...args])
  expect(r.keys).toEqual([])

  const ran = await send('CHẠY lệnh')
  const card = await waiting()
  expect(card).toMatchObject({ noAlways: true, agentName: name, agentPlan: plan, ask: { kind: 'command', command: 'touch da-chay.txt' } })
  await a.computer.approve({ botId, computerId, cardId: card.id, decision: 'once' })
  await settled(ran.runId)
  expect(fake.requests().filter((x) => x.decision).at(-1)).toMatchObject({ decision: 'o1' })
  expect((await texts())).toContain('Đã chạy xong.')

  const stop = await send('TREO đi')
  await until(() => runOf(stop.runId), (x) => x.status === 'running')
  await new Promise((res) => setTimeout(res, 300))
  await a.threads.stop({ botId })
  await settled(stop.runId)
  expect((await runOf(stop.runId)).status).toBe('cancelled')

  if (process.platform === 'darwin') {
    const read = await send(`ĐỌC ${join(home, '.ssh', 'gia.txt')}`)
    const c = await waiting()
    await a.computer.approve({ botId, computerId, cardId: c.id, decision: 'once' })
    await settled(read.runId)
    expect((await texts()).join('\n')).toContain('KHÔNG ĐỌC ĐƯỢC: EPERM')
    expect(JSON.stringify(await messages())).not.toContain(SECRET)
  }
}, 90_000)

test('một máy nhiều CLI: mỗi CLI một dòng ở màn Máy tính, đổi CLI thì không nối phiên của CLI khác', async () => {
  const before = await saved()
  await a.bots.setAgentModel({ id: botId, agent: 'claude', computerId, model: 'sonnet' })
  expect(await saved()).toBeUndefined()
  expect(before).toBeTruthy()
  const [aris] = await a.bots.list({})
  const { devices } = await a.computer.devices({ spaceId: aris!.spaceId })
  const agents = devices.find((d) => d.id === computerId)!.agents!.filter((x) => x.found).map((x) => x.agent).sort()
  expect(agents).toEqual(expect.arrayContaining(['claude', 'copilot', 'grok', 'muse', 'opencode']))
}, 30_000)

test('bot chạy bằng CLI không chạy ở phiên nhóm: lượt báo lỗi, CLI không nhận tin', async () => {
  await a.bots.setAgentModel({ id: botId, agent: 'claude', computerId, model: 'sonnet' })
  const [b] = await sys().select().from(schema.bot).where(eq(schema.bot.id, botId))
  const [th] = await sys().select().from(schema.thread).where(eq(schema.thread.botId, botId))
  const runId = randomUUID()
  await sys().insert(schema.run).values({ id: runId, orgId: b!.orgId, spaceId: b!.spaceId, botId, threadId: th!.id, status: 'queued' })
  const before = fake.requests().filter((x) => x.method === 'turn').length
  await api.rt!.supervisor.prompt({ botId: groupSession(botId, 'th-nhom'), runId, text: 'tin từ nhóm', mode: 'followup' })
  const r = await settled(runId)
  expect(r.status).toBe('failed')
  expect(JSON.stringify(r.error)).toContain('chưa dùng được trong nhóm')
  expect(fake.requests().filter((x) => x.method === 'turn').length).toBe(before)
}, 30_000)
