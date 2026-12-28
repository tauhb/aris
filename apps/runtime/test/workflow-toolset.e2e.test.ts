// NC19: workflow_result chỉ hiện ở lượt toolset 'workflow' (bước Giao việc cho bot); lượt thường và lượt Theo dõi không thấy.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'
import { startGroupHarness } from './helpers/group-harness.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let runSeq = 0
const until = (f: () => boolean | Promise<boolean>) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout: 60_000, interval: 100 })
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'bwf', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'BotWf', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'thwf', orgId: 'o1', spaceId: 's1', botId: 'bwf' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-wft-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

async function turn(text: string, toolset?: 'watch' | 'workflow') {
  const id = `wf${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'thwf', botId: 'bwf' })
  await rt.supervisor.prompt({ botId: privateSession('bwf'), runId: id, text, mode: 'followup', ...(toolset ? { toolset } : {}) })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
}
const reqOf = (text: string) => mock.requests.find((r) => systemOf(r).includes('Bạn là BotWf,') && r.lastRole === 'user' && r.lastUserText === text)!

test('workflow_result: ẩn ở lượt thường và lượt Theo dõi, hiện ở lượt toolset workflow (đủ tool thường), lượt thường sau lại ẩn', async () => {
  await turn('lượt thường một')
  const normal = reqOf('lượt thường một').toolNames
  expect(normal).not.toContain('workflow_result')
  expect(normal).toEqual(expect.arrayContaining(['shell', 'remember', 'find_tool', 'use_tool', 'watch_report']))
  // NC24: tool dựng workflow có ở lượt thường, nhưng bị ẩn ở lượt toolset workflow và lượt Theo dõi.
  const DRAFT = ['list_workflows', 'get_workflow', 'workflow_guide', 'save_workflow_draft']
  expect(normal).toEqual(expect.arrayContaining(DRAFT))
  await turn('lượt workflow một', 'workflow')
  const wf = reqOf('lượt workflow một').toolNames
  expect(wf).toContain('workflow_result')
  for (const n of DRAFT) expect(wf, n).not.toContain(n)
  expect([...wf].filter((n) => n !== 'workflow_result').sort()).toEqual(normal.filter((n: string) => !DRAFT.includes(n)).sort())
  await turn('lượt thường hai')
  expect(reqOf('lượt thường hai').toolNames).toEqual(normal)
  await turn('lượt theo dõi', 'watch')
  expect(reqOf('lượt theo dõi').toolNames).not.toContain('workflow_result')
  for (const n of DRAFT) expect(reqOf('lượt theo dõi').toolNames, n).not.toContain(n)
  await turn('lượt workflow hai', 'workflow')
  expect(reqOf('lượt workflow hai').toolNames).toContain('workflow_result')
  expect(reqOf('lượt workflow hai').toolNames).toContain('shell') // lượt Theo dõi trước đó không để lại hạn chế
}, 240_000)

// NC25a Task 12: bot dựng thêm loại bước mới nhưng mô tả tool dựng workflow không dài thêm (mô tả bước nằm ở workflow_guide và skill workflow.md).
// Đo thật ở lượt phiên nhóm: phiên nhóm vẫn thấy tool dựng workflow (giữ tiền tố cache), mỗi lượt nhóm trả tiền cho mô tả này.
test('phiên nhóm: mô tả tool dựng workflow không dài hơn bản NC24 (233 ký tự mô tả, từng tool không dài thêm)', async () => {
  const h = await startGroupHarness()
  try {
    h.mock.script({ when: (r) => r.lastRole === 'user' && !!r.lastUserText?.includes('đo mô tả nhóm'), reply: { text: 'ok' } })
    const w = await h.wakeUser('đo mô tả nhóm', ['b1'])
    await h.done(w.runIds[0]!)
    const req = h.mock.requests.find((r) => r.lastRole === 'user' && !!r.lastUserText?.includes('đo mô tả nhóm'))!
    expect(JSON.stringify(req.body.messages)).toContain('<group_info') // đúng là lượt phiên nhóm
    const tools = (req.body.tools ?? []) as Array<{ function: { name: string; description: string } }>
    const LIMIT: Record<string, number> = { list_workflows: 39, get_workflow: 32, workflow_guide: 45, save_workflow_draft: 117 }
    const mine = tools.filter((x) => x.function.name in LIMIT)
    expect(mine.map((x) => x.function.name).sort()).toEqual(Object.keys(LIMIT).sort())
    for (const x of mine) expect(x.function.description.length, x.function.name).toBeLessThanOrEqual(LIMIT[x.function.name]!)
    expect(mine.reduce((n, x) => n + x.function.description.length, 0)).toBeLessThanOrEqual(233)
  } finally { await h.close() }
}, 180_000)

// NC25b Task 4: hai tool bot gọi workflow. Lượt thường và lượt workflow thấy (runtime từ chối lượt workflow), lượt Theo dõi không thấy.
// Phiên nhóm thấy đúng định nghĩa như phiên riêng (giữ tiền tố cache), mô tả cả hai ≤ 400 ký tự; giới hạn tool dựng workflow (test trên) vẫn giữ.
const CALL_TOOLS = ['run_workflow', 'workflow_run_status']
test('bot gọi workflow: lượt thường và lượt workflow thấy, lượt Theo dõi không thấy', async () => {
  await turn('lượt gọi một')
  const normal = reqOf('lượt gọi một').toolNames
  expect(normal).toEqual(expect.arrayContaining(CALL_TOOLS))
  await turn('lượt gọi workflow', 'workflow')
  expect(reqOf('lượt gọi workflow').toolNames).toEqual(expect.arrayContaining(CALL_TOOLS))
  await turn('lượt gọi theo dõi', 'watch')
  for (const n of CALL_TOOLS) expect(reqOf('lượt gọi theo dõi').toolNames, n).not.toContain(n)
}, 240_000)

test('phiên nhóm: hai tool gọi workflow có mặt, đúng định nghĩa của bridge, mô tả cả hai ≤ 400 ký tự', async () => {
  // @ts-expect-error bridge là JS thuần chạy trong dsh
  const { WORKFLOW_CALL_TOOLS } = await import('../bridge/index.js')
  const h = await startGroupHarness()
  try {
    h.mock.script({ when: (r) => r.lastRole === 'user' && !!r.lastUserText?.includes('đo tool gọi nhóm'), reply: { text: 'ok' } })
    const w = await h.wakeUser('đo tool gọi nhóm', ['b1'])
    await h.done(w.runIds[0]!)
    const req = h.mock.requests.find((r) => r.lastRole === 'user' && !!r.lastUserText?.includes('đo tool gọi nhóm'))!
    expect(JSON.stringify(req.body.messages)).toContain('<group_info')
    const tools = (req.body.tools ?? []) as Array<{ function: { name: string; description: string; parameters: unknown } }>
    const mine = tools.filter((x) => CALL_TOOLS.includes(x.function.name))
    expect(mine.map((x) => x.function.name)).toEqual(CALL_TOOLS)
    expect(mine.reduce((n, x) => n + x.function.description.length, 0)).toBeLessThanOrEqual(400)
    for (const x of mine) {
      const def = (WORKFLOW_CALL_TOOLS as Array<{ name: string; description: string; parameters: unknown }>).find((d) => d.name === x.function.name)!
      expect(x.function.description).toBe(def.description)
      expect(x.function.parameters).toEqual(def.parameters)
    }
  } finally { await h.close() }
}, 180_000)
