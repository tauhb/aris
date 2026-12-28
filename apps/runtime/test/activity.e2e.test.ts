import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listActivity, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
const VALUE = `LEAK-${randomBytes(8).toString('hex')}`
const DOTTED = `ab. cd-${randomBytes(6).toString('hex')}`
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, unknown>> = []

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 100))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const prompt = async (id: string, text: string, botId = 'b1', threadId = 'th1') => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId })
  await db.transaction((tx) => appendMessage(tx, master, { threadId, role: 'user', blocks: [{ type: 'text', text }], runId: id, authorId: 'u1' }))
  await rt.supervisor.prompt({ botId: privateSession(botId), runId: id, text, mode: 'followup' })
}
const item = async (id: string, botId = 'b1') => {
  const { items } = await db.transaction((tx) => listActivity(tx, master, { botId, limit: 100 }))
  return items.find((i) => i.runId === id)!
}
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const lastTool = (r: RecordedRequest) => JSON.stringify(r.messages.at(-1)?.content ?? '')
const afterTool = (mark: string) => (r: RecordedRequest) => r.lastRole === 'tool' && lastTool(r).includes(mark)
const MISSING = { toolCall: { name: 'read_file', args: { path: 'khong-co-tep-nay.txt' } } }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  mock.script({ when: said('Chạy hai tool. Rồi báo lại.'), reply: { toolCall: { name: 'shell', args: { command: 'echo MOT-MOT' } } } })
  mock.script({ when: afterTool('MOT-MOT'), reply: { toolCall: { name: 'shell', args: { command: 'echo HAI-HAI' } } } })
  mock.script({ when: said('tool lỗi'), reply: MISSING })
  mock.script({ when: said('lỗi rồi sửa'), reply: MISSING })
  mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText === 'lỗi rồi sửa' && !lastTool(r).includes('SUA-SUA'), reply: { toolCall: { name: 'shell', args: { command: 'echo SUA-SUA' } } } })
  mock.script({ when: said('lệnh máy ngoài'), reply: { toolCall: { name: 'shell', args: { command: 'echo ngoai' } } } })
  mock.script({ when: said('ghi tệp'), reply: { toolCall: { name: 'write_file', args: { path: 'bi-tu-choi.txt', content: 'x' } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Hay hỏi', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'ask' },
    { id: 'b3', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Máy ngoài', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
  ])
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' }, { id: 'th3', orgId: 'o1', spaceId: 's1', botId: 'b3' }])
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'api-key', value: VALUE, createdBy: 'u1' }))
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'co-cham', value: DOTTED, createdBy: 'u1' }))
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-activity-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
  const post = rt.projector.postCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('lượt có 2 tool: toolCount=2, tiêu đề là câu đầu, có endedAt, không cờ lỗi', async () => {
  await prompt('r1', 'Chạy hai tool. Rồi báo lại.')
  const r = await waitRun('r1', 'completed')
  expect(r).toMatchObject({ toolCount: 2, hadToolError: false })
  expect(r.endedAt).toBeInstanceOf(Date)
  expect(r.title).not.toContain('Chạy hai tool')
  expect(await item('r1')).toMatchObject({ title: 'Chạy hai tool.', toolCount: 2, status: 'completed', source: 'user' })
  expect((await item('r1')).durationMs).toBeGreaterThanOrEqual(0)
}, 90_000)

test('tin chứa bí mật: tiêu đề đã che, kể cả bí mật nằm vắt qua mốc 120 ký tự hoặc có dấu chấm', async () => {
  await prompt('r2', `Khoá của anh là ${VALUE} nhé. Câu sau`)
  await waitRun('r2', 'completed')
  expect((await item('r2')).title).toBe('Khoá của anh là [bí mật: api-key] nhé.')

  await prompt('r3', `${'x'.repeat(110)} ${VALUE}`)
  await waitRun('r3', 'completed')
  const cut = (await item('r3')).title!
  expect(Array.from(cut).length).toBeLessThanOrEqual(120)
  expect(cut).not.toContain(VALUE.slice(0, 5))

  await prompt('r4', `Mật khẩu là ${DOTTED} nhé`)
  await waitRun('r4', 'completed')
  expect((await item('r4')).title).toBe('Mật khẩu là [bí mật: co-cham] nhé')
}, 120_000)

test('tool cuối bị lỗi thì hadToolError=true; lỗi rồi sửa được thì false', async () => {
  await prompt('r5', 'tool lỗi')
  expect(await waitRun('r5', 'completed')).toMatchObject({ toolCount: 1, hadToolError: true })
  expect(await item('r5')).toMatchObject({ hadToolError: true, status: 'completed' })

  await prompt('r6', 'lỗi rồi sửa')
  expect(await waitRun('r6', 'completed')).toMatchObject({ toolCount: 2, hadToolError: false })
}, 120_000)

test('người dùng từ chối tool: không tính là lỗi tool', async () => {
  await prompt('r7', 'ghi tệp', 'b2', 'th2')
  const t0 = Date.now()
  while (!cards.length && Date.now() - t0 < 30_000) await new Promise((x) => setTimeout(x, 100))
  await rt.gate.answer({ cardId: String(cards[0]!.id), userId: 'u1', decision: 'deny' })
  expect(await waitRun('r7', 'completed')).toMatchObject({ toolCount: 1, hadToolError: false })
}, 90_000)

test('từ chối hoặc hết giờ trên thẻ duyệt máy ngoài (2E): không tính là lỗi tool', async () => {
  const ext = 'ext1', token = randomBytes(32).toString('base64url')
  await db.insert(schema.spaceComputerPolicy).values({ spaceId: 's1', orgId: 'o1', allowDevice: true }).onConflictDoNothing()
  await db.insert(schema.computer).values({ id: ext, orgId: 'o1', spaceId: 's1', kind: 'team', target: 'device', provider: 'external', tokenHash: createHash('sha256').update(token).digest('hex') })
  await db.insert(schema.computerDevice).values({ computerId: ext, orgId: 'o1', spaceId: 's1', ownerUserId: 'u1', name: 'Mac thử', os: 'darwin', arch: 'arm64', hostname: 'mac' })
  const cfg = mkdtempSync(join(tmpdir(), 'aris-cfg-')), root = realpathSync(mkdtempSync(join(tmpdir(), 'aris-root-')))
  writeFileSync(join(cfg, 'hand.json'), JSON.stringify({ url: 'http://x', machineId: ext, token, hubUrl: rt.computerHub.url, target: 'device', root }), { mode: 0o600 })
  const hand = spawn(handBin(), ['run'], { env: { ...process.env, ARIS_CONFIG_DIR: cfg }, stdio: 'ignore' })
  try {
    await rt.computers.setBotMachine('b3', ext, 'fail')
    await rt.computerHub.waitOnline(ext, 20_000)
    const from = cards.length
    await prompt('r7b', 'lệnh máy ngoài', 'b3', 'th3')
    const t0 = Date.now()
    while (!cards.slice(from).some((c) => c.kind === 'approval') && Date.now() - t0 < 30_000) await new Promise((x) => setTimeout(x, 100))
    await rt.approvals.answer({ cardId: String(cards.slice(from).find((c) => c.kind === 'approval')!.id), userId: 'u1', decision: 'deny' })
    expect(await waitRun('r7b', 'completed')).toMatchObject({ toolCount: 1, hadToolError: false })
  } finally { hand.kill('SIGKILL') }
}, 120_000)

test('tool máy ngoài lỗi thật (không phải từ chối) vẫn tính là lỗi tool', async () => {
  await db.insert(schema.run).values({ id: 'r7c', orgId: 'o1', spaceId: 's1', threadId: 'th3', botId: 'b3', status: 'running' })
  await rt.projector.handle({ type: 'event.durable', botId: 'b3', runId: 'r7c', eventType: 'tool/result', data: { message: { isError: true, toolCallId: 'x', content: [{ type: 'text', text: '[DENIED] đường này ngoài thư mục làm việc' }] } } })
  const [r] = await db.select().from(schema.run).where(eq(schema.run.id, 'r7c'))
  expect(r).toMatchObject({ hadToolError: true })
})

test('lượt routine: tiêu đề là tên routine', async () => {
  await db.insert(schema.routine).values({ id: 'ro1', orgId: 'o1', spaceId: 's1', botId: 'b1', name: 'Tin sáng', instruction: 'x', trigger: { kind: 'webhook' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u1' })
  await db.insert(schema.run).values({ id: 'r8', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', trigger: 'routine', status: 'waiting' })
  await db.insert(schema.routineRun).values({ orgId: 'o1', spaceId: 's1', routineId: 'ro1', runId: 'r8', scheduledFor: new Date(), trigger: 'webhook', status: 'running' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r8', text: 'làm việc routine', mode: 'queue' })
  await waitRun('r8', 'completed')
  expect(await item('r8')).toMatchObject({ title: 'Tin sáng', source: 'webhook', routineId: 'ro1' })
}, 90_000)

test('lượt lỗi trước khi bắt đầu vẫn có tiêu đề và endedAt', async () => {
  await db.insert(schema.run).values({ id: 'r9', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await db.transaction((tx) => appendMessage(tx, master, { threadId: 'th1', role: 'user', blocks: [{ type: 'text', text: 'Không chạy được' }], runId: 'r9', authorId: 'u1' }))
  await rt.projector.failRun('r9', 'runner không lên')
  const x = await item('r9')
  expect(x).toMatchObject({ title: 'Không chạy được', status: 'failed' })
  expect(x.endedAt).toBeInstanceOf(Date)
})
