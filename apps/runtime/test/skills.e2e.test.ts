import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, saveTeachDraft, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

const DRAFT = {
  name: 'xem-cong-no', description: 'Dùng khi cần xem công nợ An Phát theo tháng', whenToUse: 'Khi được hỏi công nợ An Phát',
  inputs: [{ key: 'thang', label: 'Tháng', example: '10' }], secrets: [],
  steps: [{ text: 'Mở trang An Phát', tool: 'browser_navigate' }, { text: 'Chọn tháng {{thang}} rồi đọc dòng Tổng BUOC-DAC-BIET', tool: 'browser_act' }],
  check: 'Thấy dòng Tổng', output: 'Tổng công nợ', approval: 'Không gửi gì', onError: 'Báo lại người dùng',
}

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const all = (from: number) => JSON.stringify(mock.requests.slice(from).map((r) => r.messages))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'xem công nợ An Phát tháng 8', reply: { toolCall: { name: 'skill', args: { name: 'xem-cong-no' } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.computer).values({ id: 'c-1', orgId: 'o1', spaceId: 's1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-skill-')), gatewayUrl: mock.url, internalSecret: 'bi-mat' })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('chạy thử có chỉ dẫn tạm, catalog không có nháp; lưu xong lượt mới thấy skill trong catalog và tool skill trả đúng thân', async () => {
  const [row] = await db.insert(schema.teachSession).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', computerId: 'c-1', userId: 'u1', state: 'drafting' }).returning()
  await db.transaction((tx) => saveTeachDraft(tx, master, { id: row.id, draft: DRAFT, state: 'draft', error: null }))

  const before = mock.requests.length
  const { runId } = await rt.teach.trial({ sessionId: row.id, userId: 'u1', inputs: { thang: '9' } })
  await waitRun(runId, 'completed')
  expect(mock.requests.at(-1)?.lastUserText).toContain('Chạy thử skill nháp xem-cong-no với đầu vào: Tháng = 9')
  expect(mock.requests.at(-1)?.lastUserText).toContain('BUOC-DAC-BIET')
  // Catalog có bảy skill Office có sẵn; bản nháp chưa lưu thì không có trong đó.
  expect(all(before)).toContain('<available_skills>')
  expect(all(before)).not.toContain('- `xem-cong-no`')

  await rt.teach.save({ sessionId: row.id, userId: 'u1', draft: DRAFT })
  const mark = mock.requests.length
  await db.insert(schema.run).values({ id: 'r-dung', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-dung', text: 'xem công nợ An Phát tháng 8', mode: 'followup' })
  await waitRun('r-dung', 'completed')
  const reqs = mock.requests.slice(mark)
  const first = JSON.stringify(reqs[0].messages)
  expect(first).toContain('<available_skills>')
  expect(first).toContain('- `xem-cong-no`')
  expect(first).toContain('- `office-xlsx`')
  expect(reqs[0].toolNames).toContain('skill')
  const tool = JSON.stringify(reqs.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content)
  expect(tool).toContain('<skill_content name=\\"xem-cong-no\\">')
  expect(tool).toContain('BUOC-DAC-BIET')
})
