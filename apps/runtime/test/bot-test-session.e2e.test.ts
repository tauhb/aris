import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import type { BotSpec } from '@aris/contracts'
import { createDb, createTestThread, newWrappedSpaceKey, putConnection, readBotSpec, runMigrations, saveSkill, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { TestSessions } from '../src/bot-test/spec-source.ts'
import { handleSkillCall } from '../src/skills.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []

const until = async (f: () => boolean | Promise<boolean>, ms = 30_000) => {
  const t0 = Date.now()
  while (!(await f())) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const waitRun = (id: string, status = 'completed', ms = 60_000) => until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === status, ms)
/** Mọi kết quả tool mô hình đã nhận (tin `role: 'tool'`) từ yêu cầu thứ `from` trở đi. */
const toolTexts = (from = 0) => JSON.stringify(mock.requests.slice(from).flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text

/** Thread thử của bot b1: spec hiện tại của bot, ghi đè bằng `spec`. db hệ thống (R5). */
async function testThread(spec: Partial<BotSpec>, autoDeny = false) {
  const { spec: base } = await readBotSpec(db, master, 'b1')
  return createTestThread(db, master, { botId: 'b1', userId: 'u1', purpose: 'draft', spec: { ...base, ...spec }, skillOverrides: {}, autoDeny })
}
async function promptTest(threadId: string, text: string, o: { floor?: boolean } = {}) {
  const runId = crypto.randomUUID()
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId: 'b1', userId: 'u1', status: 'queued', trigger: 'test', ...(o.floor === false ? {} : { approvalFloor: 'ask' }) })
  await rt.supervisor.prompt({ botId: `b1+${threadId}` as never, runId, text, mode: 'followup' })
  return runId
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-bottest-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    testing: { memoryReview: false },
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { const messageId = await post(b, r, card); cards.push(card); return messageId })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('backfill lúc khởi động tạo bản 1', async () => {
  await rt.started
  await until(async () => (await db.select().from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))).length === 1)
  expect(await db.select().from(schema.botVersion).where(eq(schema.botVersion.botId, 'b1'))).toHaveLength(1)
})

test('phiên thử dùng chỉ dẫn của nháp, bot thật không đổi', async () => {
  const th = await testThread({ instructions: 'CHI-DAN-NHAP' })
  mock.script({ when: said('xin chào'), reply: { text: 'dạ' } })
  const from = mock.requests.length
  await waitRun(await promptTest(th, 'xin chào'))
  expect(JSON.stringify(mock.requests.slice(from).at(-1)!.body)).toContain('CHI-DAN-NHAP')
  expect((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!.instructions).not.toContain('CHI-DAN-NHAP')
})

test('ghi trí nhớ bị từ chối, đọc vẫn được', async () => {
  const th = await testThread({})
  mock.script({ when: said('nhớ giúp'), reply: { toolCall: { name: 'remember', args: { text: 'x' } } } })
  mock.script({ when: said('đọc nhớ'), reply: { toolCall: { name: 'recall_memory', args: {} } } })
  const from = mock.requests.length
  await waitRun(await promptTest(th, 'nhớ giúp'))
  expect(toolTexts(from)).toContain('Đang chạy thử, không ghi trí nhớ')
  const from2 = mock.requests.length
  await waitRun(await promptTest(th, 'đọc nhớ'))
  // Lịch sử cùng thread còn lời từ chối cũ: đọc được là thấy khối ghi chú trả về.
  expect(toolTexts(from2)).toContain('Ghi chú của Aris')
})

test('ép hỏi duyệt dù bot ở Không hỏi; autoDeny tự từ chối', async () => {
  const th = await testThread({})
  mock.script({ when: said('chạy lệnh'), reply: { toolCall: { name: 'shell', args: { command: 'echo hi' } } } })
  const from = cards.length
  const run = await promptTest(th, 'chạy lệnh')
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  await rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
  await waitRun(run)
  // Chế độ của spec nháp được dùng: nháp để Không hỏi nhưng lượt thử vẫn hỏi (sàn Hỏi).
  const th2 = await testThread({}, true)
  const cardsBefore = cards.length
  const from2 = mock.requests.length
  await waitRun(await promptTest(th2, 'chạy lệnh'))
  expect(toolTexts(from2)).toMatch(/từ chối|DENIED/i)
  expect(toolTexts(from2)).toContain('Bộ câu thử tự từ chối')
  expect(cards.slice(cardsBefore).some((c) => c.kind === 'tool-approval' && c.state === 'waiting')).toBe(false)
})

test('thẻ duyệt của phiên thử không mời "Luôn cho phép"; chọn luôn chỉ tính một lần, không tạo luật', async () => {
  const th = await testThread({})
  mock.script({ when: said('chạy lệnh luôn'), reply: { toolCall: { name: 'shell', args: { command: 'echo luon' } } } })
  const from = cards.length
  const run = await promptTest(th, 'chạy lệnh luôn')
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  expect(card.noAlways).toBe(true)
  await rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'always', pattern: 'echo luon' })
  await waitRun(run)
  expect(await db.select().from(schema.approvalRule).where(eq(schema.approvalRule.botId, 'b1'))).toEqual([])
})

test('ép Hỏi nằm trong phiên thử, không cần approvalFloor của lượt', async () => {
  const th = await testThread({ approvalMode: 'never' })
  mock.script({ when: said('chạy lệnh không sàn'), reply: { toolCall: { name: 'shell', args: { command: 'echo hi' } } } })
  const from = cards.length
  const run = await promptTest(th, 'chạy lệnh không sàn', { floor: false })
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.state === 'waiting'))
  const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
  await rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
  await waitRun(run)
  const th2 = await testThread({ approvalMode: 'never' }, true)
  const from2 = mock.requests.length
  await waitRun(await promptTest(th2, 'chạy lệnh không sàn', { floor: false }))
  expect(toolTexts(from2)).toContain('Bộ câu thử tự từ chối')
})

test('lịch, nhắc hẹn, trang App bị từ chối trong phiên thử', async () => {
  const th = await testThread({})
  mock.script({ when: said('đặt lịch'), reply: { toolCall: { name: 'schedule_create', args: { name: 'x', instructions: 'y', when: 'daily 09:00' } } } })
  const from = mock.requests.length
  await waitRun(await promptTest(th, 'đặt lịch'))
  expect(toolTexts(from)).toMatch(/chạy thử/i)
})

test('message_bot, update_bot_settings và tool quản lý bot con bị từ chối trong phiên thử', async () => {
  const th = await testThread({})
  mock.script({ when: said('nhờ bot khác'), reply: { toolCall: { name: 'message_bot', args: { bot: 'Lan', text: 'x' } } } })
  mock.script({ when: said('đổi tên'), reply: { toolCall: { name: 'update_bot_settings', args: { name: 'Lan' } } } })
  mock.script({ when: said('liệt kê con'), reply: { toolCall: { name: 'list_fleet', args: {} } } })
  for (const text of ['nhờ bot khác', 'đổi tên', 'liệt kê con']) {
    const from = mock.requests.length
    await waitRun(await promptTest(th, text))
    expect(toolTexts(from)).toMatch(/chạy thử/i)
  }
  expect((await db.select().from(schema.bot).where(eq(schema.bot.id, 'b1')))[0]!.name).toBe('Aris')
})

test('route close-thread đóng phiên thử và nhận thread lạ', async () => {
  const th = await testThread({})
  mock.script({ when: said('chào lần nữa'), reply: { text: 'dạ' } })
  await waitRun(await promptTest(th, 'chào lần nữa'))
  const post = (body: unknown) => fetch(`${rt.internalUrl}/internal/bot-tests/close-thread`, { method: 'POST', headers: { 'x-aris-internal': 'bi-mat', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const r = await post({ botId: 'b1', threadId: th })
  expect(r.status).toBe(200)
  expect(await r.json()).toMatchObject({ ok: true, closed: true })
  expect((await post({ threadId: 'khong-co' })).status).toBe(200)
  // Thread thử đã bị xoá (bỏ nháp xoá thread trước khi gọi runtime): có botId thì vẫn đóng phiên.
  const th2 = await testThread({})
  mock.script({ when: said('chào thread xoá'), reply: { text: 'dạ' } })
  const run2 = await promptTest(th2, 'chào thread xoá')
  await waitRun(run2)
  await db.delete(schema.run).where(eq(schema.run.id, run2))
  await db.delete(schema.thread).where(eq(schema.thread.id, th2))
  expect(await (await post({ botId: 'b1', threadId: th2 })).json()).toMatchObject({ ok: true, closed: true })
  expect(await (await post({ botId: 'b1', threadId: th2 })).json()).toMatchObject({ ok: true })
  // Chỉ có threadId và thread còn: lấy bot từ thread.
  const th3 = await testThread({})
  mock.script({ when: said('chào thread còn'), reply: { text: 'dạ' } })
  await waitRun(await promptTest(th3, 'chào thread còn'))
  expect(await (await post({ threadId: th3 })).json()).toMatchObject({ ok: true, closed: true })
  expect((await post({})).status).toBe(400)
})

/** Phiên thử của bot b1 dưới dạng khoá phiên. */
const keyOf = (threadId: string) => `b1+${threadId}` as never

test('kết nối trong phiên thử theo spec nháp: bỏ kết nối thì không dùng được, thêm kết nối thì dùng được', async () => {
  await db.insert(schema.member).values({ id: 'm-u1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.connector).values([
    { id: 'cn-x', orgId: 'o1', kind: 'composio_app', composioApp: 'notion', label: 'Notion', createdBy: 'u1', oauth: { composio: { authConfigId: 'ac', mcpServerId: 'mcp' } } },
    { id: 'cn-y', orgId: 'o1', kind: 'composio_app', composioApp: 'asana', label: 'Asana', createdBy: 'u1', oauth: { composio: { authConfigId: 'ac2', mcpServerId: 'mcp2' } } },
  ])
  const put = (connectorId: string) => db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: `${connectorId}@x`, access: null, refresh: null, expiresAt: null, scopes: [] })).then((r) => r.id)
  const connX = await put('cn-x'), connY = await put('cn-y')
  await db.update(schema.connection).set({ shared: true, connectionAll: true }).where(eq(schema.connection.id, connX))
  await db.update(schema.connection).set({ shared: true, connectionAll: true }).where(eq(schema.connection.id, connY))
  await db.insert(schema.botConnection).values({ botId: 'b1', connectorId: 'cn-x', connectionId: connX, setBy: 'u1' })
  await db.update(schema.bot).set({ connectorsOnlyAssigned: true }).where(eq(schema.bot.id, 'b1'))
  const ids = async (th: string | null) => (await rt.connectors.usable('b1', 'u1', th ? keyOf(th) : undefined)).map((u) => `${u.connectorId}:${u.connectionId}`).sort()
  try {
    const same = await testThread({})
    expect(await ids(null)).toEqual([`cn-x:${connX}`])
    expect(await ids(same)).toEqual([`cn-x:${connX}`])
    // Bỏ kết nối khỏi nháp (công tắc vẫn bật): bot thật còn dùng, phiên thử không.
    const without = await testThread({ connections: [] })
    expect(await ids(without)).toEqual([])
    expect(await ids(null)).toEqual([`cn-x:${connX}`])
    // Công tắc tắt trong nháp: rơi về kết nối dùng chung như cờ của bot.
    expect(await ids(await testThread({ connections: [], connectorsOnlyAssigned: false }))).toEqual([`cn-x:${connX}`, `cn-y:${connY}`])
    // Nháp gán thêm một kết nối mà bot thật chưa gán.
    const added = await testThread({ connections: [{ connectorId: 'cn-y', connectionId: connY, label: 'Asana' }] })
    expect(await ids(added)).toEqual([`cn-y:${connY}`])
    // Công cụ thật: use_tool trên nguồn đã bỏ khỏi nháp không gọi được (kết nối không tồn tại với phiên này).
    mock.script({ when: said('dùng notion'), reply: { toolCall: { name: 'use_tool', args: { name: 'notion.search', args: {} } } } })
    const from = mock.requests.length
    await waitRun(await promptTest(without, 'dùng notion'))
    expect(toolTexts(from)).not.toContain('cn-x@x')
    expect(toolTexts(from)).toMatch(/chưa|không/i)
  } finally {
    await db.update(schema.bot).set({ connectorsOnlyAssigned: false }).where(eq(schema.bot.id, 'b1'))
    await db.delete(schema.botConnection).where(eq(schema.botConnection.botId, 'b1'))
  }
})

test('skill trong phiên thử: công tắc và skill gán theo spec, skills.read trả nội dung đè', async () => {
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }).onConflictDoNothing()
  const mk = (name: string, body: string) => db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name, description: `mô tả ${name}`, body, source: 'manual' })).then((r) => r.id)
  const a = await mk('xem-cong-no', 'BODY-THAT'), b = await mk('bao-cao-thang', 'BODY-B')
  await db.insert(schema.skillBot).values({ skillId: a, botId: 'b1', orgId: 'o1' })
  await db.update(schema.bot).set({ skillsOnlyAssigned: true }).where(eq(schema.bot.id, 'b1'))
  const tests = new TestSessions({ db, master })
  const call = async (th: string | null, tool: 'skills.list' | 'skills.read', args?: Record<string, unknown>) => {
    const r = await handleSkillCall({ db, master, tests }, 'space:s1', { type: 'computer.call', callId: 'c', botId: 'b1', ...(th ? { session: keyOf(th) } : {}), tool, args: args ?? {} } as never) as { ok: boolean; text: string }
    return r
  }
  const names = async (th: string | null) => (JSON.parse((await call(th, 'skills.list')).text) as Array<{ name: string }>).map((x) => x.name).filter((n) => n === 'xem-cong-no' || n === 'bao-cao-thang').sort()
  try {
    // Bot thật bật "chỉ skill được gán": chỉ thấy skill gán.
    expect(await names(null)).toEqual(['xem-cong-no'])
    // Nháp tắt công tắc: thấy cả skill chung của chủ (công tắc của spec thay công tắc của bot).
    const open = await testThread({ skillsOnlyAssigned: false })
    expect(await names(open)).toEqual(['bao-cao-thang', 'xem-cong-no'])
    // Nháp bỏ skill gán và giữ công tắc bật: không còn skill gán nên công tắc không có tác dụng (như bot thật không gán gì).
    const { spec: base } = await readBotSpec(db, master, 'b1')
    expect(await names(await testThread({ skills: [] }))).toEqual(['bao-cao-thang', 'xem-cong-no'])
    // Nháp gán skill b thay a, bật công tắc: chỉ thấy b.
    const swapped = await createTestThread(db, master, { botId: 'b1', userId: 'u1', purpose: 'draft', skillOverrides: { [b]: { name: 'bao-cao-thang', description: 'mô tả nháp', body: 'BODY-NHAP' } },
      spec: { ...base, skills: [{ skillId: b, name: 'bao-cao-thang', description: 'mô tả bao-cao-thang', contentHash: 'h' }] }, autoDeny: false })
    expect(await names(swapped)).toEqual(['bao-cao-thang'])
    expect((await call(swapped, 'skills.list')).text).toContain('mô tả nháp')
    const read = await call(swapped, 'skills.read', { name: 'bao-cao-thang' })
    expect(JSON.parse(read.text)).toMatchObject({ body: 'BODY-NHAP', description: 'mô tả nháp' })
    // Ngoài phiên thử vẫn đọc nội dung thật.
    expect(JSON.parse((await call(null, 'skills.read', { name: 'xem-cong-no' })).text).body).toBe('BODY-THAT')
  } finally {
    await db.update(schema.bot).set({ skillsOnlyAssigned: false }).where(eq(schema.bot.id, 'b1'))
    await db.delete(schema.skillBot).where(eq(schema.skillBot.botId, 'b1'))
  }
})
