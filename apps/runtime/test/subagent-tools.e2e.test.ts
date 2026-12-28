// Subagent là cánh tay của bot: có tool làm việc và chỉ dẫn của bot, không có tool nói chuyện, ghi nhớ, bí mật hay quản lý.
// Test này cũng là chốt khi nâng cấp dsh: API `agent/created` và `Agent.ctx` đổi thì đỏ ở đây.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { fileRules } from './helpers/file-rules.ts'
import { startRuntime, type Runtime } from '../src/index.ts'
import { startSubagentHarness } from './helpers/subagent-harness.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []

const CHILD_HAS = ['shell', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'browser_navigate', 'browser_snapshot', 'browser_act', 'computer_observe', 'computer_act', 'open_path', 'launch_app', 'recall_memory', 'read_result']
const CHILD_LACKS = ['remember', 'save_shared_memory', 'forget_memory', 'open_work_update', 'ask_user', 'message_user', 'request_takeover', 'attach_file', 'fill_secret', 'request_secret', 'secret_request', 'schedule_create', 'schedule_list', 'schedule_update', 'schedule_cancel', 'remind_me', 'routine_skip', 'message_bot', 'pass', 'list_bots', 'read_bot_message', 'update_bot_settings', 'search_history', 'read_history']

const until = (f: () => boolean | Promise<boolean>, timeout = 30_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const childAsked = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.startsWith(text)
const tools = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'tool').length
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
const lastTool = (r: RecordedRequest) => textOf(r.messages.filter((m) => m.role === 'tool').at(-1)!)
const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map(textOf).join('\n')
const storeId = (text: string) => /\[Kết quả đầy đủ: id=([a-z0-9]{8})/.exec(text)?.[1]
/** Tệp dài nhiều dòng, dòng giữa có `mark`: bị cắt khỏi bản model thấy, chỉ read_result tìm ra. */
const longFile = (mark: string) => Array.from({ length: 400 }, (_, i) => (i === 200 ? `${mark} dòng giữa` : `dòng ${i} ${'y'.repeat(60)}`)).join('\n')
const giao = (ask: string, task: string) => mock.script({ when: said(ask), reply: { toolCall: { name: 'subagent', args: { description: task, prompt: task } } } })
const prompt = async (id: string, text: string, floor?: 'ask') => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', ...(floor ? { approvalFloor: floor } : {}) })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const waitingCard = (tool: string, from: number) => until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === tool && c.state === 'waiting'))
/** Thẻ subagent của đúng việc đã xong: đừng chờ thẻ done chung chung, thẻ done muộn của việc trước sẽ làm test thoát sớm. */
const childDone = (task: string, from: number) => until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.task === task && c.state === 'done'))
const cardOf = (tool: string, from: number) => cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === tool && c.state === 'waiting')!

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', instructions: 'MAU_CHI_DAN_RIENG', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-subagent-tools-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('subagent có tool làm việc và chỉ dẫn của bot, không có tool ngoài danh sách', async () => {
  giao('xem tool', 'việc xem tool')
  await prompt('r1', 'xem tool')
  await until(() => mock.requests.some((r) => r.lastUserText.startsWith('việc xem tool')))
  const child = mock.requests.find((r) => r.lastUserText.startsWith('việc xem tool'))!
  expect(child.toolNames).toEqual(expect.arrayContaining(CHILD_HAS))
  for (const name of CHILD_LACKS) expect(child.toolNames).not.toContain(name)
  expect(new Set(child.toolNames).size).toBe(child.toolNames.length)
  // Chỉ dẫn của bot đúng một lần: đăng ký trùng section thì model đọc hai lần.
  expect(JSON.stringify(child.messages).split('MAU_CHI_DAN_RIENG').length - 1).toBe(1)
}, 120_000)

test('subagent đọc tệp chạy trên máy của đúng bot, thao tác đọc không có thẻ', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ content: 'NOI_DUNG_TEP' })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc đọc tệp'), reply: { toolCall: { name: 'read_file', args: { path: 'a.txt' } } } })
    giao('đọc tệp', 'việc đọc tệp')
    await prompt('r2', 'đọc tệp')
    await until(() => spy.mock.calls.some((c) => c[0] === 'b1' && c[1] === 'fs.read'))
    await until(() => mock.requests.some((r) => JSON.stringify(r.messages).includes('NOI_DUNG_TEP')))
    // Chờ con xong hẳn: con xong muộn thì thẻ done của nó lọt vào test sau.
    await childDone('việc đọc tệp', from)
    expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
  } finally { spy.mockRestore() }
}, 120_000)

test('chế độ Hỏi: subagent ghi tệp phải qua thẻ, từ chối thì không ghi', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ size: 1 })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc ghi tệp'), reply: { toolCall: { name: 'write_file', args: { path: 'b.txt', content: 'x' } } } })
    giao('ghi tệp', 'việc ghi tệp')
    await prompt('r3', 'ghi tệp')
    await waitingCard('write_file', from)
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    await rt.gate.answer({ cardId: cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    // answer không chờ thẻ được cập nhật: thẻ denied đăng sau đó, chờ cho tới khi có để nó không lọt vào test sau.
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'write_file' && c.state === 'denied'))
    await childDone('việc ghi tệp', from)
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
  } finally { spy.mockRestore() }
}, 120_000)

test('thừa hưởng quyền bot cha: bot ở Không hỏi thì subagent ghi tệp không có thẻ', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ size: 1 })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc không hỏi'), reply: { toolCall: { name: 'write_file', args: { path: 'e.txt', content: 'x' } } } })
    giao('giao không hỏi', 'việc không hỏi')
    await prompt('r3b', 'giao không hỏi')
    await until(() => spy.mock.calls.some((c) => c[0] === 'b1' && c[1] === 'fs.write'))
    await childDone('việc không hỏi', from)
    expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('mức sàn của lượt áp cho subagent: bot ở Không hỏi vẫn có thẻ, tệp không ghi trước khi người duyệt', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ size: 1 })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc có sàn'), reply: { toolCall: { name: 'write_file', args: { path: 'c.txt', content: 'x' } } } })
    giao('giao có sàn', 'việc có sàn')
    await prompt('r4', 'giao có sàn', 'ask')
    await waitingCard('write_file', from)
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    await rt.gate.answer({ cardId: cardOf('write_file', from).id, userId: 'u1', decision: 'once' })
    await until(() => spy.mock.calls.some((c) => c[0] === 'b1' && c[1] === 'fs.write' && (c[2] as { path?: string }).path === 'c.txt'))
    await childDone('việc có sàn', from)
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('shell của subagent chạy qua computers.call đúng bot, đúng lượt của con kể cả khi bot đã sang lượt khác', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ exitCode: 0, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false })) as never)
  try {
    mock.script({ when: childAsked('việc chạy lệnh'), reply: { toolCall: { name: 'shell', args: { command: 'echo con' } } }, delayMs: 1500 })
    giao('giao chạy lệnh', 'việc chạy lệnh')
    await prompt('r4b', 'giao chạy lệnh')
    await until(() => cards.some((c) => c.kind === 'subagent' && c.task === 'việc chạy lệnh'))
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'r4b')))[0]?.status === 'completed')
    await prompt('r4c', 'lượt khác của bot')
    await until(() => spy.mock.calls.some((c) => c[1] === 'shell.exec'))
    const call = spy.mock.calls.find((c) => c[1] === 'shell.exec')!
    expect(call[0]).toBe('b1')
    expect(call[2]).toMatchObject({ command: 'echo con' })
    expect(call[4]).toMatchObject({ runId: 'r4b' })
    await until(() => cards.some((c) => c.kind === 'subagent' && c.task === 'việc chạy lệnh' && c.state === 'done'))
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'r4c')))[0]?.status === 'completed')
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('subagent_fork: con có đúng danh sách tool, không có tool ngoài danh sách, ghi có thẻ', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ size: 1 })) as never)
  try {
    const from = cards.length
    const forked = (r: RecordedRequest) => JSON.stringify(r.messages).includes('việc fork') && r.lastUserText.includes('việc fork') && r.lastRole === 'user' && r.lastUserText !== 'giao fork'
    mock.script({ when: forked, reply: { toolCall: { name: 'write_file', args: { path: 'fork.txt', content: 'x' } } } })
    mock.script({ when: said('giao fork'), reply: { toolCall: { name: 'subagent_fork', args: { description: 'việc fork', prompt: 'việc fork' } } } })
    await prompt('r4d', 'giao fork')
    await waitingCard('write_file', from)
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    const child = mock.requests.find(forked)!
    expect(child.toolNames).toEqual(expect.arrayContaining(CHILD_HAS))
    for (const name of CHILD_LACKS) expect(child.toolNames).not.toContain(name)
    expect(new Set(child.toolNames).size).toBe(child.toolNames.length)
    expect(JSON.stringify(child.messages).split('MAU_CHI_DAN_RIENG').length - 1).toBe(1)
    await rt.gate.answer({ cardId: cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.task === 'việc fork' && c.state !== 'running'))
  } finally { spy.mockRestore() }
}, 120_000)

test('workflow: agent trong script có đúng danh sách tool, ghi có thẻ', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ size: 1 })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc workflow'), reply: { toolCall: { name: 'write_file', args: { path: 'wf.txt', content: 'x' } } } })
    mock.script({ when: said('giao workflow'), reply: { toolCall: { name: 'workflow', args: { script: "const t = await agent('việc workflow'); return t", meta: { name: 'thu-workflow', description: 'thử' } } } } })
    await prompt('r4e', 'giao workflow')
    await waitingCard('write_file', from)
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    const child = mock.requests.find(childAsked('việc workflow'))!
    expect(child.toolNames).toEqual(expect.arrayContaining(CHILD_HAS))
    for (const name of CHILD_LACKS) expect(child.toolNames).not.toContain(name)
    expect(JSON.stringify(child.messages).split('MAU_CHI_DAN_RIENG').length - 1).toBe(1)
    await rt.gate.answer({ cardId: cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'r4e')))[0]?.status === 'completed')
  } finally { spy.mockRestore() }
}, 120_000)

test('subagent đọc web làm nhiễm lượt của bot: ghi sau đó vẫn có thẻ dù Không hỏi', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? (method === 'browser.snapshot'
    ? { url: 'https://anphat.test/', title: 'Trang', elements: [], truncated: false, text: 'nội dung ngoài' }
    : { size: 1 })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc đọc web'), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    mock.script({ when: (r) => r.lastUserText.startsWith('việc đọc web') && r.lastRole === 'tool' && tools(r) === 1, reply: { toolCall: { name: 'write_file', args: { path: 'd.txt', content: 'x' } } } })
    giao('giao đọc web', 'việc đọc web')
    await prompt('r5', 'giao đọc web')
    await waitingCard('write_file', from)
    expect(cardOf('write_file', from)).toMatchObject({ source: 'taint' })
    const [run] = await db.select().from(schema.run).where(eq(schema.run.id, 'r5'))
    expect(run).toMatchObject({ tainted: true, taintSource: 'web' })
    await rt.gate.answer({ cardId: cardOf('write_file', from).id, userId: 'u1', decision: 'deny' })
    // Thẻ denied và thẻ done của con đăng sau answer: chờ cho tới khi có, đừng để chúng lọt vào test sau.
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'write_file' && c.state === 'denied'))
    await childDone('việc đọc web', from)
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('subagent không dùng được bí mật: shell có secrets bị từ chối ngay, không thẻ, không chạy', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ exitCode: 0, stdout: 'ok', stderr: '', truncated: false, durationMs: 1, timedOut: false })) as never)
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc bí mật'), reply: { toolCall: { name: 'shell', args: { command: 'echo $X', secrets: ['api/env'] } } } })
    giao('giao bí mật', 'việc bí mật')
    await prompt('r5b', 'giao bí mật')
    await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.task === 'việc bí mật' && c.state === 'done'))
    expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
    expect(spy.mock.calls.some((c) => c[1] === 'shell.exec')).toBe(false)
    const denied = mock.requests.find((r) => r.lastRole === 'tool' && r.lastUserText.startsWith('việc bí mật'))!
    expect(JSON.stringify(denied.messages.at(-1))).toContain('Subagent không dùng được bí mật')
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('bot chính ở Không hỏi: shell có secrets vẫn phải qua thẻ', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({})) as never)
  try {
    const from = cards.length
    mock.script({ when: said('chạy có bí mật'), reply: { toolCall: { name: 'shell', args: { command: 'echo $X', secrets: ['api/env'] } } } })
    await prompt('r5c', 'chạy có bí mật')
    await waitingCard('shell', from)
    expect(cardOf('shell', from)).toMatchObject({ source: 'mode', summary: 'echo $X · bí mật api/env' })
    expect(spy.mock.calls.some((c) => c[1] === 'shell.exec')).toBe(false)
    await rt.gate.answer({ cardId: cardOf('shell', from).id, userId: 'u1', decision: 'deny' })
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'r5c')))[0]?.status === 'completed')
    expect(spy.mock.calls.some((c) => c[1] === 'shell.exec')).toBe(false)
  } finally { spy.mockRestore(); await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1')) }
}, 120_000)

test('M2: tool ngoài tầm nhìn bị từ chối ngay, không hiện thẻ: con gọi tool chỉ bot chính có, bot chính gọi tool không tồn tại', async () => {
  const from = cards.length
  mock.script({ when: childAsked('việc ngoài danh sách'), reply: { toolCall: { name: 'fill_secret', args: { name: 'web/login' } } } })
  giao('giao ngoài danh sách', 'việc ngoài danh sách')
  await prompt('r5d', 'giao ngoài danh sách')
  await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.task === 'việc ngoài danh sách' && c.state === 'done'))
  const denied = mock.requests.find((r) => r.lastRole === 'tool' && r.lastUserText.startsWith('việc ngoài danh sách'))!
  expect(JSON.stringify(denied.messages.at(-1))).toContain('Không có tool này')
  mock.script({ when: said('gọi tool lạ'), reply: { toolCall: { name: 'tool_khong_co', args: {} } } })
  await prompt('r5e', 'gọi tool lạ')
  await until(() => mock.requests.some((r) => r.lastRole === 'tool' && r.lastUserText === 'gọi tool lạ'))
  expect(JSON.stringify(mock.requests.find((r) => r.lastRole === 'tool' && r.lastUserText === 'gọi tool lạ')!.messages.at(-1))).toContain('Không có tool này')
  expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
  const decisions = await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.tool, 'tool_khong_co'))
  expect(decisions).toEqual([])
}, 120_000)

test('nhắn thêm cho subagent đã xong: lượt nối lại vẫn đủ tool, không đăng ký trùng', async () => {
  mock.script({ when: childAsked('việc nối lại'), reply: { text: 'xong lần một' } })
  giao('giao nối lại', 'việc nối lại')
  await prompt('r6', 'giao nối lại')
  await until(() => cards.some((c) => c.kind === 'subagent' && c.task === 'việc nối lại' && c.state === 'done'))
  const { childId } = cards.find((c) => c.kind === 'subagent' && c.task === 'việc nối lại')!
  mock.script({ when: said('nhắn con'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'làm tiếp phần hai' } } } })
  await prompt('r7', 'nhắn con')
  await until(() => mock.requests.some((r) => r.lastUserText.includes('làm tiếp phần hai')))
  const child = mock.requests.find((r) => r.lastUserText.includes('làm tiếp phần hai'))!
  expect(child.toolNames).toEqual(expect.arrayContaining(CHILD_HAS))
  expect(new Set(child.toolNames).size).toBe(child.toolNames.length)
}, 120_000)

test('dừng lượt: subagent không chạy thêm tool, thẻ thành lỗi', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ content: 'x' })) as never)
  try {
    const from = cards.length
    // Con đang đợi model: câu trả lời đến sau khi đã bấm dừng.
    mock.script({ when: childAsked('việc bị dừng'), reply: { toolCall: { name: 'read_file', args: { path: 'dung.txt' } } }, delayMs: 3000 })
    giao('giao bị dừng', 'việc bị dừng')
    await prompt('r8', 'giao bị dừng')
    await until(() => mock.requests.some((r) => r.lastUserText.startsWith('việc bị dừng')))
    await rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await until(() => cards.slice(from).some((c) => c.kind === 'subagent' && c.state === 'failed'))
    await new Promise((r) => setTimeout(r, 4000))
    expect(spy.mock.calls.some((c) => c[1] === 'fs.read' && (c[2] as { path?: string })?.path === 'dung.txt')).toBe(false)
  } finally { spy.mockRestore() }
}, 120_000)

test('dừng lượt: subagent được nối lại bằng send_message cũng dừng', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ content: 'x' })) as never)
  try {
    mock.script({ when: childAsked('việc nối rồi dừng'), reply: { text: 'xong lần một' } })
    giao('giao nối rồi dừng', 'việc nối rồi dừng')
    await prompt('r9', 'giao nối rồi dừng')
    await until(() => cards.some((c) => c.kind === 'subagent' && c.task === 'việc nối rồi dừng' && c.state === 'done'))
    const { childId } = cards.find((c) => c.kind === 'subagent' && c.task === 'việc nối rồi dừng')!
    // Con đã xong rồi được nhắn tiếp: nó đang đợi model khi bấm dừng.
    mock.script({ when: (r) => r.lastUserText.includes('làm tiếp rồi dừng'), reply: { toolCall: { name: 'read_file', args: { path: 'noi-dung.txt' } } }, delayMs: 3000 })
    mock.script({ when: said('nhắn con rồi dừng'), reply: { toolCall: { name: 'send_message', args: { agent_id: childId, message: 'làm tiếp rồi dừng' } } } })
    await prompt('r10', 'nhắn con rồi dừng')
    await until(() => mock.requests.some((r) => r.lastUserText.includes('làm tiếp rồi dừng')))
    await rt.supervisor.cancel(privateSession('b1'), { stop: true })
    await new Promise((r) => setTimeout(r, 4000))
    expect(spy.mock.calls.some((c) => c[1] === 'fs.read' && (c[2] as { path?: string })?.path === 'noi-dung.txt')).toBe(false)
  } finally { spy.mockRestore() }
}, 120_000)

test('agent con có read_result: đọc được kết quả dài của chính nó, không đọc được kho của bot cha', async () => {
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? (method === 'fs.read'
    ? { content: longFile((params as { path?: string }).path === 'cha.txt' ? 'GIUA-CHA' : 'GIUA-CON') }
    : {})) as never)
  try {
    const from = cards.length
    const isChild = (r: RecordedRequest) => r.lastUserText.startsWith('việc xem kho') && r.lastRole === 'tool'
    let parentId = ''
    // Cha đọc tệp dài trước, được id trong kho của cha, rồi giao cho con kèm id đó.
    mock.script({ when: said('giao xem kho'), reply: { toolCall: { name: 'read_file', args: { path: 'cha.txt' } } } })
    mock.script({
      when: (r) => r.lastRole === 'tool' && r.lastUserText === 'giao xem kho' && !!storeId(lastTool(r)),
      get reply() {
        parentId = storeId(lastTool(mock.requests.at(-1)!))!
        return { toolCall: { name: 'subagent', args: { description: 'việc xem kho', prompt: `việc xem kho ${parentId}` } } }
      },
    })
    mock.script({ when: childAsked('việc xem kho'), reply: { toolCall: { name: 'read_file', args: { path: 'con.txt' } } } })
    mock.script({
      when: (r) => isChild(r) && tools(r) === 1,
      get reply() { return { toolCall: { name: 'read_result', args: { id: storeId(lastTool(mock.requests.at(-1)!))!, search: 'GIUA-CON' } } } },
    })
    mock.script({ when: (r) => isChild(r) && tools(r) === 2, get reply() { return { toolCall: { name: 'read_result', args: { id: parentId, search: 'GIUA-CHA' } } } } })
    mock.script({ when: (r) => isChild(r) && tools(r) === 3, reply: { text: 'xong việc xem kho' } })
    await prompt('rk1', 'giao xem kho')
    await childDone('việc xem kho', from)
    expect(parentId).toMatch(/^[a-z0-9]{8}$/)
    const child = mock.requests.filter((r) => r.lastUserText.startsWith('việc xem kho'))
    expect(child[0]!.toolNames).toContain('read_result')
    // Kết quả dài của con bị cắt, có id, không lộ dòng giữa.
    const cutFirst = lastTool(child.find((r) => isChild(r) && tools(r) === 1)!)
    expect(storeId(cutFirst)).toBeDefined()
    expect(cutFirst).not.toContain('GIUA-CON')
    expect(lastTool(child.find((r) => isChild(r) && tools(r) === 2)!)).toContain('GIUA-CON')
    // id trong kho của cha: con không đọc được.
    const parentRead = lastTool(child.find((r) => isChild(r) && tools(r) === 3)!)
    expect(parentRead).toContain('Không còn kết quả này')
    expect(parentRead).not.toContain('GIUA-CHA')
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'rk1')))[0]?.status === 'completed')
  } finally { spy.mockRestore() }
}, 120_000)

test('đổi chỉ dẫn rồi giao việc: agent con mới nhận chỉ dẫn mới, cha vẫn giữ bản ghim', async () => {
  await db.update(schema.bot).set({ instructions: 'CHI_DAN_SAU_DOI' }).where(eq(schema.bot.id, 'b1'))
  await rt.supervisor.botUpdated('b1')
  try {
    const from = cards.length
    mock.script({ when: childAsked('việc sau đổi'), reply: { text: 'xong việc sau đổi' } })
    giao('giao sau đổi', 'việc sau đổi')
    await prompt('rk2', 'giao sau đổi')
    await childDone('việc sau đổi', from)
    const child = mock.requests.find(childAsked('việc sau đổi'))!
    expect(systemOf(child)).toContain('CHI_DAN_SAU_DOI')
    expect(systemOf(child)).not.toContain('MAU_CHI_DAN_RIENG')
    // Cha: phần đầu giữ bản cũ (ghim), bản mới đi kèm lượt dưới dạng tin nhắc.
    const parent = mock.requests.find(said('giao sau đổi'))!
    expect(systemOf(parent)).toContain('MAU_CHI_DAN_RIENG')
    await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, 'rk2')))[0]?.status === 'completed')
  } finally {
    await db.update(schema.bot).set({ instructions: 'MAU_CHI_DAN_RIENG' }).where(eq(schema.bot.id, 'b1'))
    await rt.supervisor.botUpdated('b1')
  }
}, 120_000)

// Con workflow đi cùng đường với subagent thường: Dừng, runner không ngủ khi con còn chạy, quá giờ bị sweep.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const readOf = (path: string) => ({ toolCall: { name: 'read_file', args: { path } } })
const wfScript = (label: string, task: string) => ({ toolCall: { name: 'workflow', args: { script: `return await agent('${task}', { label: '${label}' })`, meta: { name: 'thu-khoa', description: 'thử' } } } })

// Dừng con workflow đã có test ở subagent-stop.e2e.test.ts ('lỗi 1: con trong workflow: bấm dừng ...').

test('workflow: chạy lâu hơn idleMs, runner không bị tắt, con làm tới xong', async () => {
  const h = await startSubagentHarness({ turnTimeoutMs: 8000, idleMs: 300, sweepMs: 200 })
  const spy = vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ content: 'x', size: 1 })) as never)
  try {
    h.mock.script({ when: h.childAsked('việc wf nền'), reply: readOf('wf-nen.txt'), delayMs: 2000 })
    h.mock.script({ when: h.said('giao wf nền'), reply: wfScript('Nhãn wf nền', 'việc wf nền') })
    await h.prompt('i1', 'giao wf nền')
    const childId = await h.childOf('Nhãn wf nền')
    const state = () => h.cards.filter((c) => c.childId === childId).at(-1)?.state
    const pid = () => h.rt.supervisor.runnerOf('s1')?.pid
    // Workflow không chạy nền được (tool-jobs tắt: 'background jobs unavailable'), nên lượt cha đứng đợi và còn running suốt đời con.
    // Test này chỉ khoá việc runner không bị tắt oan khi workflow chạy lâu hơn idleMs; guard hasLiveSubagentsInSpace không được thử ở đây.
    expect((await h.runOf('i1')).status).toBe('running')
    const before = pid()
    expect(before).toBeTypeOf('number')
    // Chỉ xét lúc con còn sống: con xong rồi thì runner rảnh, idle ngắn tắt được đúng luật.
    let lost = false
    await h.until(() => { const done = state() === 'done'; if (!done && pid() !== before) lost = true; return done })
    expect(lost).toBe(false)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'wf-nen.txt')).toBe(true)
    await h.quiet()
  } finally { spy.mockRestore(); await h.close() }
}, 90_000)

test('workflow: chạy quá giờ của lượt, lượt bị đánh lỗi, con bị huỷ, thẻ lỗi, không chạy tool', async () => {
  const TURN_MS = 4000
  const h = await startSubagentHarness({ turnTimeoutMs: TURN_MS, idleMs: 300, sweepMs: 200 })
  const spy = vi.spyOn(h.rt.computers, 'call').mockImplementation(async (_b, method, params) => (fileRules(method, params) ?? ({ content: 'x', size: 1 })) as never)
  try {
    h.mock.script({ when: h.childAsked('việc wf treo'), reply: readOf('wf-treo.txt'), delayMs: TURN_MS * 3 })
    h.mock.script({ when: h.said('giao wf treo'), reply: wfScript('Nhãn wf treo', 'việc wf treo') })
    await h.prompt('q1', 'giao wf treo')
    const childId = await h.childOf('Nhãn wf treo')
    const state = () => h.cards.filter((c) => c.childId === childId).at(-1)?.state
    // Workflow đứng đợi nên lượt cha cũng quá giờ: nhánh quá giờ của lượt đánh lỗi lượt và huỷ cả con (sweepSubagents không tới lượt).
    await h.until(() => state() === 'failed', TURN_MS * 2)
    expect((await h.runOf('q1')).status).toBe('failed')
    await sleep(TURN_MS * 2)
    expect(spy.mock.calls.some((c) => (c[2] as { path?: string })?.path === 'wf-treo.txt')).toBe(false)
    await h.until(() => h.rt.supervisor.runnerOf('s1')?.pid === undefined)
  } finally { spy.mockRestore(); await h.close() }
}, 90_000)
