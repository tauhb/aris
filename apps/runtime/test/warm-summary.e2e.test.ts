// Tóm tắt sẵn lúc rảnh (NC2 mục B): bot rảnh đủ lâu và ngữ cảnh từ 70% ngưỡng nén thì nén bằng Model phụ, nối lại đoạn chat cuối, huỷ ngay khi có tin mới.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let seq = 0, runSeq = 0
/** Model phụ đang treo (không trả chunk), đang trả 500, hay đang trả 400 (dsh xếp INVALID_REQUEST, loại dừng). */
let hang = false, fail500 = false, fail400 = false

/** Cửa sổ ngữ cảnh nhỏ: phần cố định (system + schema tool ≈ 11.000 token sau NC8b) cộng ba tin dài phải nằm giữa ngưỡng tóm tắt sẵn và ngưỡng nén giữa lượt. */
const CW = 48_000
const WARM_IDLE_MS = 1500
const TAIL = 'Đoạn hội thoại ngay trước bản tóm tắt (nguyên văn):'
const COMPACT = 'You are now acting as a compaction engine'
/** Mỗi tin dài ≈ 6.000 token (mock và dsh tính ≈ 4 ký tự/token), dưới 32.000 ký tự để đuôi còn giữ được. */
const LONG = 24_000

const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
const isCompact = (r: RecordedRequest) => r.lastUserText.startsWith(COMPACT)

async function mkBot(provider = 'c1', modelId = 'mock-a') {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, name = `Bot${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions: 'x', modelProvider: provider, modelId })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  return { botId, threadId, name }
}
type TBot = Awaited<ReturnType<typeof mkBot>>
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
async function send(b: TBot, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  return id
}
async function turn(b: TBot, text: string, timeout = 60_000) {
  const id = await send(b, text)
  await until(async () => (await statusOf(id)) === 'completed', timeout)
}
const reqsOf = (b: TBot) => mock.requests.filter((r) => systemOf(r).includes(`Bạn là ${b.name},`))
const compactsOf = (b: TBot) => reqsOf(b).filter(isCompact)
const compactRows = (b: TBot) => db.select().from(schema.usageRecord).where(and(eq(schema.usageRecord.botId, b.botId), eq(schema.usageRecord.kind, 'compaction')))
/** Ba tin dài đưa ngữ cảnh tới ≥ 70% ngưỡng nén (dưới ngưỡng nén giữa lượt), rồi một câu ngắn làm câu người dùng gần nhất. */
async function fill(b: TBot, last: string) {
  for (let i = 0; i < 3; i++) await turn(b, `DAI ${i} ${'x'.repeat(LONG)}`)
  await turn(b, last)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  // Thứ tự: rule thêm sau đứng trước.
  mock.script({ when: (r) => isCompact(r), reply: { text: 'Tóm tắt ngắn.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('DAI '), reply: { text: 'Đã nhận.' } })
  mock.script({ when: (r) => isCompact(r) && r.model.endsWith('mock-re') && hang, reply: { text: 'muộn' }, delayMs: 30_000 })
  mock.script({ when: (r) => isCompact(r) && r.model.endsWith('mock-re') && fail500, reply: { status: 500 } })
  mock.script({ when: (r) => isCompact(r) && r.model.endsWith('mock-re') && fail400, reply: { status: 400 } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  // c1: của công ty, có model của bot và Model phụ. c2: riêng của space s1.
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Công ty', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), authKind: 'api_key', models: ['mock-a', 'mock-re'] })
  await db.insert(schema.modelCredential).values({ id: 'c2', orgId: 'o1', ownerId: 'u1', spaceId: 's1', label: 'Riêng', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c2'), authKind: 'api_key', models: ['rieng'] })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/mock-re' })
  const small = { route: 'aris-gateway', contextWindow: CW }
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-warm-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { memoryReview: false },
    compaction: { thresholdRatio: 0.7, headroomTokens: 512, maxTokens: 256, retainTokens: 256 },
    routeOverrides: { 'c1/mock-a': small, 'c1/mock-re': small, 'c2/rieng': small },
    warmIdleMs: WARM_IDLE_MS,
  })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('rảnh đủ lâu và ngữ cảnh từ 70% ngưỡng nén: nén bằng Model phụ, ghi sổ đúng model, lượt sau có đoạn chat cuối', async () => {
  const b = await mkBot()
  await fill(b, 'câu gần nhất CAU-CUOI-1')
  // Chưa nén giữa lượt: ngưỡng tóm tắt sẵn thấp hơn ngưỡng nén.
  expect(reqsOf(b).filter((r) => r.messages.some((m) => textOf(m).includes('compacted-summary'))).length).toBe(0)
  await until(() => compactsOf(b).some((r) => r.model.endsWith('mock-re')), 30_000)
  await until(async () => (await compactRows(b)).some((u) => u.model === 'c1/mock-re'), 30_000)
  expect(compactsOf(b).every((r) => r.model.endsWith('mock-re'))).toBe(true)
  await turn(b, 'lượt sau khi tóm tắt')
  const last = reqsOf(b).filter((r) => !isCompact(r)).at(-1)!
  const tail = last.messages.map(textOf).find((x) => x.includes(TAIL))
  expect(tail).toBeDefined()
  expect(tail).toContain('CAU-CUOI-1')
  expect(last.messages.some((m) => textOf(m).includes('compacted-summary'))).toBe(true)
}, 300_000)

test('lời nén treo, người dùng nhắn: lượt mới chạy ngay, không chờ lời nén', async () => {
  const b = await mkBot()
  hang = true
  try {
    await fill(b, 'câu gần nhất CAU-CUOI-2')
    await until(() => compactsOf(b).some((r) => r.model.endsWith('mock-re')), 30_000)
    const before = compactsOf(b).length
    const started = Date.now()
    await turn(b, 'tin mới lúc đang nén', 10_000)
    expect(Date.now() - started).toBeLessThan(5_000)
    const last = reqsOf(b).filter((r) => !isCompact(r)).at(-1)!
    expect(last.lastUserText).toBe('tin mới lúc đang nén')
    // Việc nén bị huỷ: không có bản tóm tắt, không có đuôi, không chuyển sang model của bot.
    expect(last.messages.some((m) => textOf(m).includes('compacted-summary'))).toBe(false)
    expect(last.messages.some((m) => textOf(m).includes(TAIL))).toBe(false)
    expect(compactsOf(b).slice(0, before).every((r) => r.model.endsWith('mock-re'))).toBe(true)
    expect(compactsOf(b).some((r) => r.model.endsWith('mock-a'))).toBe(false)
  } finally { hang = false }
}, 300_000)

test('bot riêng (khoá của space đứng đầu chuỗi): tóm tắt sẵn bằng model của bot, không đi Model phụ', async () => {
  const b = await mkBot('c2', 'rieng')
  await fill(b, 'câu gần nhất CAU-CUOI-3')
  await until(async () => (await compactRows(b)).some((u) => u.model === 'c2/rieng'), 30_000)
  expect(compactsOf(b).length).toBeGreaterThan(0)
  expect(compactsOf(b).every((r) => r.model.endsWith('rieng'))).toBe(true)
  expect(mock.requests.filter((r) => isCompact(r) && r.model.endsWith('mock-re') && systemOf(r).includes(`Bạn là ${b.name},`))).toHaveLength(0)
}, 300_000)

test('Model phụ trả 500: lời nén chuyển sang model của bot và vẫn thành công', async () => {
  const b = await mkBot()
  fail500 = true
  try {
    await fill(b, 'câu gần nhất CAU-CUOI-4')
    await until(async () => (await compactRows(b)).some((u) => u.model === 'c1/mock-a'), 30_000)
    expect(compactsOf(b).some((r) => r.model.endsWith('mock-re'))).toBe(true)
  } finally { fail500 = false }
  await turn(b, 'lượt sau khi tóm tắt')
  const last = reqsOf(b).filter((r) => !isCompact(r)).at(-1)!
  expect(last.messages.some((m) => textOf(m).includes(TAIL) && textOf(m).includes('CAU-CUOI-4'))).toBe(true)
}, 300_000)

test('Model phụ trả 400 (lỗi loại dừng của chuỗi model): lời nén vẫn chuyển sang model của bot và thành công', async () => {
  const b = await mkBot()
  fail400 = true
  try {
    await fill(b, 'câu gần nhất CAU-CUOI-5')
    await until(async () => (await compactRows(b)).some((u) => u.model === 'c1/mock-a'), 30_000)
    expect(compactsOf(b).some((r) => r.model.endsWith('mock-re'))).toBe(true)
  } finally { fail400 = false }
  await turn(b, 'lượt sau khi tóm tắt')
  const last = reqsOf(b).filter((r) => !isCompact(r)).at(-1)!
  expect(last.messages.some((m) => textOf(m).includes('compacted-summary'))).toBe(true)
  expect(last.messages.some((m) => textOf(m).includes(TAIL) && textOf(m).includes('CAU-CUOI-5'))).toBe(true)
}, 300_000)
