// Chốt phần đầu request: cache của model chỉ trúng khi phần đầu giống từng byte giữa các lượt.
// Phần đầu là system prompt, danh sách tool và lịch sử đã gửi; thứ mới chỉ được nối vào đuôi. Mỗi test dùng một bot riêng, nhận ra request của nó qua tên trong system prompt.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createTable, createDb, newWrappedSpaceKey, putConnection, runMigrations, saveSkill, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { personSession, privateSession } from '../src/session-key.ts'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { SIDE_PROMPT, SIDE_RETRY } from '../bridge/side.js'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []
let seq = 0, runSeq = 0

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })

async function mkBot(instructions = 'CHI-DAN-GOC') {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, name = `Bot${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions, modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId, userId: 'u1' })
  return { botId, threadId, name }
}
type TBot = Awaited<ReturnType<typeof mkBot>>

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
/** Gửi một lượt, không chờ xong. */
async function send(b: TBot, text: string, userId?: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId, ...(userId ? { userId } : {}) })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  return id
}
/** Gửi một lượt rồi chờ run xong. */
async function turn(b: TBot, text: string, userId?: string) {
  const id = await send(b, text, userId)
  await until(async () => (await statusOf(id)) === 'completed')
}

const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const toolsOf = (r: RecordedRequest) => JSON.stringify(r.body.tools)
const historyOf = (r: RecordedRequest) => r.messages.filter((m) => m.role !== 'system' && m.role !== 'developer')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
/** Request của một bot, theo thứ tự gửi. */
const reqsOf = (b: TBot) => mock.requests.filter((r) => systemOf(r).includes(`Bạn là ${b.name},`))
/** Mọi trường còn lại của body. max_completion_tokens bỏ ra: dsh tính theo cửa sổ còn lại nên đổi mỗi lượt, và nó không thuộc prompt nên không ảnh hưởng cache. */
const paramsOf = (r: RecordedRequest) => { const { messages: _m, tools: _t, max_completion_tokens: _x, ...rest } = r.body; return rest }

/** Từng request trong `reqs` giữ nguyên phần đầu của request ngay trước nó: system, tool, tham số, và cả lịch sử. */
function expectStableChain(reqs: RecordedRequest[]) {
  expect(reqs.length).toBeGreaterThan(1)
  for (const [i, r] of reqs.entries()) {
    if (i === 0) continue
    const prev = reqs[i - 1]!
    expect(systemOf(r)).toBe(systemOf(prev))
    expect(toolsOf(r)).toBe(toolsOf(prev))
    expect(paramsOf(r)).toEqual(paramsOf(prev))
    expect(r.messages.slice(0, prev.messages.length)).toEqual(prev.messages)
    expect(r.messages.length).toBeGreaterThan(prev.messages.length)
  }
}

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
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-cache-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (bt, r, card) => { cards.push(card); return post(bt, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('hai lượt liên tiếp, có cả lượt gọi tool: system, tool và lịch sử giữ nguyên từng byte', async () => {
  const b = await mkBot()
  mock.script({ when: said('tra ghi chú'), reply: { toolCall: { name: 'recall_memory', args: {} } } })
  await turn(b, 'lượt một')
  await turn(b, 'tra ghi chú')
  await turn(b, 'lượt ba')
  const reqs = reqsOf(b)
  // Lượt một, lượt gọi tool, lượt sau kết quả tool, lượt ba.
  expect(reqs).toHaveLength(4)
  expectStableChain(reqs)
  // Không so hai chuỗi rỗng với nhau: phần đầu có đúng thứ phải có.
  expect(systemOf(reqs[0]!)).toContain('CHI-DAN-GOC')
  expect(reqs[0]!.toolNames).toEqual(expect.arrayContaining(['remember', 'shell', 'create_goal', 'subagent', 'render_plot', 'draft_variants', 'save_skill']))
}, 120_000)

test('system prompt không chứa ngày giờ: để vào đó thì sang ngày là vỡ cache', async () => {
  const b = await mkBot()
  await turn(b, 'hôm nay ngày mấy')
  // Mọi dạng ngày đều có năm. Hai lượt trong một test không thấy được đổi ngày nên phải kiểm trực tiếp.
  expect(systemOf(reqsOf(b)[0]!)).not.toMatch(/\b20\d\d\b/)
}, 120_000)

test('bot ghi memory: khối mới nối vào đuôi, system, tool và lịch sử cũ không đổi', async () => {
  const b = await mkBot()
  mock.script({ when: said('nhớ giao hàng thứ Sáu'), reply: { toolCall: { name: 'remember', args: { text: 'GHI-NHO-GIAO-HANG' } } } })
  await turn(b, 'chào em')
  await turn(b, 'nhớ giao hàng thứ Sáu')
  await turn(b, 'tiếp tục')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  const last = reqs.at(-1)!, before = reqs.at(-2)!
  expect(systemOf(last)).not.toContain('GHI-NHO-GIAO-HANG')
  expect(toolsOf(last)).not.toContain('GHI-NHO-GIAO-HANG')
  // Khối memory mới nằm sau toàn bộ phần đã gửi của lượt trước.
  const added = last.messages.slice(before.messages.length)
  expect(added.some((m) => textOf(m).includes('<durable_memory') && textOf(m).includes('GHI-NHO-GIAO-HANG'))).toBe(true)
}, 120_000)

test('đổi chỉ dẫn: system, tool và lịch sử giữ nguyên, bản mới được nhắc một lần ở đuôi, không mở session mới', async () => {
  const b = await mkBot('CHI-DAN-CU')
  await turn(b, 'trước khi đổi')
  await db.update(schema.bot).set({ instructions: 'CHI-DAN-MOI' }).where(eq(schema.bot.id, b.botId))
  await rt.supervisor.botUpdated(b.botId)
  await turn(b, 'sau khi đổi')
  const [before, after] = reqsOf(b).slice(-2) as [RecordedRequest, RecordedRequest]
  expect(systemOf(before)).toContain('CHI-DAN-CU')
  // Persona ghim ở đầu: phần đầu giữ nguyên từng byte, bản mới đi kèm lượt kế.
  expect(systemOf(after)).toBe(systemOf(before))
  expect(systemOf(after)).not.toContain('CHI-DAN-MOI')
  expect(toolsOf(after)).toBe(toolsOf(before))
  expect(paramsOf(after)).toEqual(paramsOf(before))
  expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages)
  const added = after.messages.slice(before.messages.length).map(textOf).join('\n')
  expect(added).toContain('Hướng dẫn của bạn đã đổi')
  expect(added).toContain('CHI-DAN-MOI')
  // Nhắc một lần: lượt sau nữa không nhắc lại.
  await turn(b, 'lượt nữa')
  const last = reqsOf(b).at(-1)!
  expect(last.messages.slice(after.messages.length).map(textOf).join('\n')).not.toContain('Hướng dẫn của bạn đã đổi')
}, 120_000)

test('thêm kết nối không đổi danh sách công cụ của lượt sau; system giữ nguyên, dòng kết nối mới nằm trong tin nhắc ở đuôi', async () => {
  const b = await mkBot('CHI-DAN-KET-NOI')
  await turn(b, 'trước khi nối')
  const connectorId = `cn-${b.botId}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: 'google_calendar', label: 'Lịch Google', createdBy: 'u1' }).onConflictDoNothing()
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'u1@x.vn', access: 'AT-lich', refresh: null, expiresAt: null, scopes: [] }))
  try {
    await rt.supervisor.botUpdated(b.botId)
    await turn(b, 'sau khi nối')
  } finally {
    // Bot sau dùng chung u1: dọn kết nối để không ảnh hưởng test khác.
    await db.delete(schema.connector).where(eq(schema.connector.id, connectorId))
  }
  const [before, after] = reqsOf(b).slice(-2) as [RecordedRequest, RecordedRequest]
  const toolNamesBefore = before.toolNames, toolNamesAfter = after.toolNames
  expect(toolNamesBefore).toEqual(toolNamesAfter)
  expect(toolNamesBefore).toEqual(expect.arrayContaining(['find_tool', 'use_tool', 'render_plot']))
  expect(toolsOf(after)).toBe(toolsOf(before))
  expect(toolsOf(after)).not.toContain('Lịch Google')
  expect(toolsOf(after)).not.toContain('u1@x.vn')
  expect(systemOf(before)).not.toContain('Kết nối có thể dùng')
  expect(systemOf(after)).toBe(systemOf(before))
  // Phiên của chủ bot nhận cả lượt làm cho người khác (lượt giao, lịch đặt hộ): kết nối theo người chỉ nêu tên nguồn, không nêu tài khoản.
  const added = after.messages.slice(before.messages.length).map(textOf).join('\n')
  expect(added).toContain('Kết nối có thể dùng: Lịch Google. Dùng find_tool để tìm thao tác, use_tool để gọi.')
  expect(paramsOf(after)).toEqual(paramsOf(before))
  expect(after.messages.slice(0, before.messages.length)).toEqual(before.messages)
  expect(JSON.stringify(after)).not.toContain('AT-lich')
}, 120_000)

test('lưu skill mới: catalog đi vào đuôi, system và tool không đổi', async () => {
  const b = await mkBot()
  await turn(b, 'trước khi có skill')
  await db.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: 'u1', name: 'xem-cong-no', description: 'MO-TA-SKILL-CATALOG', body: 'Các bước', source: 'manual' }))
  rt.supervisor.skillsChanged('s1')
  await turn(b, 'sau khi có skill')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  const last = reqs.at(-1)!
  expect(systemOf(last)).not.toContain('MO-TA-SKILL-CATALOG')
  expect(toolsOf(last)).not.toContain('MO-TA-SKILL-CATALOG')
  expect(last.messages.slice(reqs.at(-2)!.messages.length).some((m) => textOf(m).includes('MO-TA-SKILL-CATALOG'))).toBe(true)
}, 120_000)

test('bot tự lưu skill bằng save_skill: catalog đi vào đuôi, system và tool không đổi', async () => {
  const b = await mkBot()
  mock.script({ when: said('lưu skill này'), reply: { toolCall: { name: 'save_skill', args: { name: `bot-tu-luu-${b.botId}`, description: 'MO-TA-BOT-TU-LUU', body: '# Bước\n1. Làm' } } } })
  await turn(b, 'trước khi lưu')
  // save_skill chỉ chạy trong lượt chủ bot nhắn.
  await turn(b, 'lưu skill này', 'u1')
  await turn(b, 'sau khi lưu')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  const last = reqs.at(-1)!
  expect(reqs[0]!.toolNames).toContain('save_skill')
  expect(systemOf(last)).not.toContain('MO-TA-BOT-TU-LUU')
  expect(toolsOf(last)).not.toContain('MO-TA-BOT-TU-LUU')
  // Danh mục mới chỉ nằm trong lịch sử (đuôi), xuất hiện sau lần gọi save_skill (cùng lượt hoặc lượt sau).
  expect(JSON.stringify(reqs[1]!.messages)).not.toContain('MO-TA-BOT-TU-LUU')
  expect(historyOf(last).some((m) => textOf(m).includes('MO-TA-BOT-TU-LUU') && !JSON.stringify(m).includes('save_skill'))).toBe(true)
  expect(cards.some((c) => c.kind === 'skill_saved' && c.name === `bot-tu-luu-${b.botId}`)).toBe(true)
}, 120_000)

test('lời nhắc runtime chèn vào: nối vào đuôi, phần đầu không đổi', async () => {
  const b = await mkBot()
  await turn(b, 'trước lời nhắc')
  await rt.supervisor.inject(privateSession(b.botId), 'LOI-NHAC-RUNTIME')
  await turn(b, 'sau lời nhắc')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  const last = reqs.at(-1)!
  expect(systemOf(last)).not.toContain('LOI-NHAC-RUNTIME')
  expect(last.messages.slice(reqs.at(-2)!.messages.length).some((m) => textOf(m).includes('LOI-NHAC-RUNTIME'))).toBe(true)
}, 120_000)

test('thẻ duyệt: đăng thẻ, chờ, trả lời đều không đổi phần đầu', async () => {
  const b = await mkBot()
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async () => ({ exitCode: 0, stdout: 'KET-QUA-SHELL', stderr: '' }) as never)
  try {
    mock.script({ when: said('chạy lệnh'), reply: { toolCall: { name: 'shell', args: { command: 'echo the-duyet' } } } })
    await turn(b, 'trước thẻ')
    const from = cards.length
    const id = await send(b, 'chạy lệnh')
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting'))
    const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.state === 'waiting')!
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'once' })
    await until(async () => (await statusOf(id)) === 'completed')
    await turn(b, 'sau thẻ')
    const reqs = reqsOf(b)
    expectStableChain(reqs)
    expect(reqs.some((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('KET-QUA-SHELL'))).toBe(true)
    // Thẻ chỉ là giao diện: không có gì của nó đi vào request.
    expect(JSON.stringify(reqs.at(-1)!.messages)).not.toContain(card.id)
  } finally { spy.mockRestore() }
}, 120_000)

test('goal: đặt goal, các vòng goal và thẻ mục tiêu không đổi phần đầu', async () => {
  const b = await mkBot()
  const objective = `MUC-TIEU-${b.name}`
  mock.script({ when: said('đặt mục tiêu'), reply: { toolCall: { name: 'create_goal', args: { objective, max_goal_rounds: 2 } } } })
  mock.script({ when: (r) => r.lastUserText.startsWith('<goal_round>') && r.lastUserText.includes(objective), reply: { text: 'đang làm' } })
  const from = cards.length
  await turn(b, 'trước goal')
  await send(b, 'đặt mục tiêu')
  await until(() => cards.slice(from).some((c) => c.kind === 'goal' && c.objective === objective && c.state === 'exhausted'))
  await turn(b, 'sau goal')
  const reqs = reqsOf(b)
  expect(reqs.filter((r) => r.lastRole === 'user' && r.lastUserText.startsWith('<goal_round>'))).toHaveLength(2)
  expectStableChain(reqs)
  // Mục tiêu chỉ đi trong tin nhắn: để vào system hay mô tả tool thì mỗi goal là một lần vỡ cache.
  expect(systemOf(reqs.at(-1)!)).not.toContain(objective)
  expect(toolsOf(reqs.at(-1)!)).not.toContain(objective)
}, 120_000)

test('runner khởi động lại: session nối lại, phần đầu vẫn giống từng byte', async () => {
  const b = await mkBot()
  await turn(b, 'trước khi runner chết')
  await turn(b, 'lượt nữa')
  const pid = rt.supervisor.runnerOf('s1')!.pid
  process.kill(pid, 'SIGKILL')
  await until(() => rt.supervisor.runnerOf('s1') === undefined, 30_000)
  await turn(b, 'sau khi runner chết')
  expect(rt.supervisor.runnerOf('s1')!.pid).not.toBe(pid)
  expectStableChain(reqsOf(b))
}, 120_000)

test('máy chung: quy ước thư mục nằm trong system, giữ nguyên từng byte qua các lượt, chỉ dẫn vẫn ở cuối', async () => {
  const b = await mkBot('CHI-DAN-QUY-UOC')
  await turn(b, 'lượt một')
  await turn(b, 'lượt hai')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  expect(systemOf(reqs[0]!)).toContain(`bots/${b.name.toLowerCase()}/`)
  expect(systemOf(reqs[0]!).endsWith('CHI-DAN-QUY-UOC')).toBe(true)
}, 120_000)

test('máy riêng: không có quy ước thư mục', async () => {
  const b = await mkBot()
  await db.update(schema.bot).set({ computerKind: 'private' }).where(eq(schema.bot.id, b.botId))
  await turn(b, 'lượt một')
  expect(systemOf(reqsOf(b)[0]!)).not.toContain('bots/')
}, 120_000)

test('phiên riêng của người khác chủ bot: cùng phần đầu với phiên của chủ, chuỗi lượt ổn định', async () => {
  const b = await mkBot()
  await db.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' }).onConflictDoNothing()
  const lanThread = `${b.threadId}-u2`
  await db.insert(schema.thread).values({ id: lanThread, orgId: 'o1', spaceId: 's1', botId: b.botId, userId: 'u2' })
  const as = async (thread: string, key: ReturnType<typeof privateSession>, text: string) => {
    const id = `r${++runSeq}`
    await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId: b.botId })
    await rt.supervisor.prompt({ botId: key, runId: id, text, mode: 'followup' })
    await until(async () => (await statusOf(id)) === 'completed')
  }
  await as(b.threadId, privateSession(b.botId), 'chủ hỏi 1')
  await as(lanThread, personSession(b.botId, lanThread), 'Lan hỏi 1')
  await as(lanThread, personSession(b.botId, lanThread), 'Lan hỏi 2')
  const owner = reqsOf(b).find((r) => r.lastUserText === 'chủ hỏi 1')!
  const lan = reqsOf(b).filter((r) => JSON.stringify(r.messages).includes('Lan hỏi'))
  expect(systemOf(lan[0]!)).toBe(systemOf(owner))
  expect(toolsOf(lan[0]!)).toBe(toolsOf(owner))
  expect(paramsOf(lan[0]!)).toEqual(paramsOf(owner))
  expectStableChain(lan)
}, 120_000)

test('vẽ biểu đồ: lượt gọi render_plot không đổi tool hay system, số liệu không lọt vào phần đầu', async () => {
  const b = await mkBot()
  mock.script({ when: said('vẽ biểu đồ'), reply: { toolCall: { name: 'render_plot', args: { title: 'TIEU-DE-BIEU-DO', kind: 'bar', x: 'k', y: ['v'], rows: [{ k: 'a', v: 1 }, { k: 'b', v: 2 }] } } } })
  await turn(b, 'lượt một')
  await turn(b, 'vẽ biểu đồ')
  await turn(b, 'lượt ba')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  expect(reqs[0]!.toolNames).toContain('render_plot')
  expect(systemOf(reqs.at(-1)!)).not.toContain('TIEU-DE-BIEU-DO')
  expect(toolsOf(reqs.at(-1)!)).not.toContain('TIEU-DE-BIEU-DO')
  expect(cards.some((c) => c.kind === 'plot' && c.title === 'TIEU-DE-BIEU-DO')).toBe(true)
}, 120_000)

test('NC17: nhắc định kỳ chỉ nối đuôi: system, tool, lịch sử cũ giữ nguyên', async () => {
  const b = await mkBot('CHI-DAN-NHAC')
  const tools = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'tool').length
  mock.script({ when: (r) => r.lastUserText === 'Chuỗi dài' && r.lastRole === 'tool' && tools(r) >= 32, reply: { text: 'Xong chuỗi dài.' } })
  // Mỗi bước gọi với tham số khác nhau để bộ chặn lặp không cắt chuỗi.
  for (let i = 0; i < 32; i++) mock.script({ when: (r) => r.lastUserText === 'Chuỗi dài' && tools(r) === i, reply: { toolCall: { name: 'recall_memory', args: { query: `lần${i}` } } } })
  await turn(b, 'Chuỗi dài')
  await turn(b, 'Câu cuối')
  const reqs = reqsOf(b)
  expectStableChain(reqs)
  const all = reqs.at(-1)!.messages.map(textOf).join('\n')
  expect(all).toContain('Nhắc lại hướng dẫn của bạn:\nCHI-DAN-NHAC')
  // Nhắc không nằm ở system prompt, chỉ ở lịch sử.
  expect(systemOf(reqs.at(-1)!)).toBe(systemOf(reqs[0]!))
}, 240_000)

test('NC17: phiên mới giữ đúng phần đầu như phiên đầu của người đó', async () => {
  const b = await mkBot()
  await turn(b, 'Một')
  const first = reqsOf(b).at(-1)!
  await rt.supervisor.newSession(privateSession(b.botId))
  await until(async () => (await db.select().from(schema.bot).where(eq(schema.bot.id, b.botId)))[0]!.segment === 2)
  await turn(b, 'Hai')
  const next = reqsOf(b).at(-1)!
  expect(systemOf(next)).toBe(systemOf(first))
  expect(toolsOf(next)).toBe(toolsOf(first))
}, 120_000)

// NC23b hỏi ngang: bridge gọi model bằng đúng phần đầu của phiên (system, tool, lịch sử), không ghi gì vào session.
type HubLike = { send: (scope: string, m: Record<string, unknown>) => boolean; waitFor: (scope: string, pred: (m: Record<string, any>) => boolean, ms: number) => Promise<Record<string, any>> }
const hubOf = () => (rt.supervisor as unknown as { o: { hub: HubLike } }).o.hub
let entrySeq = 0
/** Gửi side.ask xuống runner rồi chờ side.done hoặc side.failed của entry đó. */
async function sideAsk(b: TBot, question: string, pairs: Array<{ question: string; answer: string }> = []) {
  const hub = hubOf(), entryId = `e${++entrySeq}`
  const end = hub.waitFor('space:s1', (m) => (m.type === 'side.done' || m.type === 'side.failed') && m.entryId === entryId, 60_000)
  expect(hub.send('space:s1', { type: 'side.ask', botId: privateSession(b.botId), entryId, question, pairs })).toBe(true)
  return { entryId, end }
}
const sideReqsOf = (b: TBot) => reqsOf(b).filter((r) => JSON.stringify(r.messages).includes(SIDE_PROMPT))

test('NC23b hỏi ngang giữa hai lượt: yêu cầu side giữ system, tool, tham số và lịch sử lượt một; lượt hai không thấy câu hỏi ngang', async () => {
  const b = await mkBot('CHI-DAN-HOI-NGANG')
  mock.script({ when: (r) => r.lastUserText.includes('CAU-HOI-NGANG-1') && r.lastUserText.includes(SIDE_PROMPT), reply: { text: 'TRA-LOI-NGANG-1' } })
  await turn(b, 'lượt một')
  const t1 = reqsOf(b).at(-1)!
  const chunks: string[] = []
  const hub = hubOf()
  const watch = hub.waitFor('space:s1', (m) => { if (m.type === 'side.chunk') chunks.push(String(m.text)); return false }, 1_000).catch(() => undefined)
  const a = await sideAsk(b, 'CAU-HOI-NGANG-1')
  const done = await a.end
  await watch
  expect(done).toMatchObject({ type: 'side.done', entryId: a.entryId, text: 'TRA-LOI-NGANG-1' })
  expect(String(done.model)).toContain('mock-a')
  const sides = sideReqsOf(b)
  expect(sides).toHaveLength(1)
  const side = sides[0]!
  expect(systemOf(side)).toBe(systemOf(t1))
  expect(toolsOf(side)).toBe(toolsOf(t1))
  expect(side.toolNames).toEqual(t1.toolNames)
  expect(paramsOf(side)).toEqual(paramsOf(t1))
  expect(side.messages.slice(0, t1.messages.length)).toEqual(t1.messages)
  expect(side.messages.length).toBeGreaterThan(t1.messages.length)
  expect(textOf(side.messages.at(-1)!)).toBe(`${SIDE_PROMPT}\n\nCAU-HOI-NGANG-1`)
  await turn(b, 'lượt hai')
  const t2 = reqsOf(b).at(-1)!
  expect(t2.lastUserText).toBe('lượt hai')
  expect(t2.messages.slice(0, t1.messages.length)).toEqual(t1.messages)
  expectStableChain([t1, t2])
  const all = JSON.stringify(t2.messages)
  expect(all).not.toContain('CAU-HOI-NGANG-1')
  expect(all).not.toContain('TRA-LOI-NGANG-1')
  expect(all).not.toContain(SIDE_PROMPT)
}, 120_000)

test('NC23b hỏi ngang: câu thứ hai mang cặp hỏi–đáp trước, nằm giữa lịch sử và câu hỏi; model gọi tool một lần thì thử lại có nhắc', async () => {
  const b = await mkBot()
  await turn(b, 'lượt một')
  mock.script({ when: (r) => r.lastUserText === SIDE_RETRY, reply: { text: 'SAU-KHI-NHAC' } })
  mock.script({ when: (r) => r.lastUserText.includes('CAU-GOI-TOOL') && r.lastRole === 'user', reply: { toolCall: { name: 'recall_memory', args: {} } } })
  const done = await (await sideAsk(b, 'CAU-GOI-TOOL', [{ question: 'CAU-TRUOC', answer: 'DAP-TRUOC' }])).end
  expect(done).toMatchObject({ type: 'side.done', text: 'SAU-KHI-NHAC' })
  const [first, second] = sideReqsOf(b)
  expect(sideReqsOf(b)).toHaveLength(2)
  const texts = first!.messages.map(textOf)
  expect(texts.at(-3)).toContain('CAU-TRUOC'); expect(texts.at(-2)).toContain('DAP-TRUOC')
  expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages)
  expect(second!.lastUserText).toBe(SIDE_RETRY)
  // Không tool nào chạy: phiên không có lượt gọi recall_memory.
  await turn(b, 'lượt hai')
  expect(JSON.stringify(reqsOf(b).at(-1)!.messages)).not.toContain('recall_memory')
}, 120_000)

test('NC23b hỏi ngang khi lượt chính đang chạy: không có x-aris-run-id, lượt chính vẫn có, và huỷ side không đụng lượt chính', async () => {
  const b = await mkBot()
  await turn(b, 'lượt một')
  mock.script({ when: said('lượt dài'), delayMs: 2500, reply: { text: 'XONG-LUOT-DAI' } })
  mock.script({ when: (r) => r.lastUserText.includes('CAU-CHAM'), delayMs: 5000, reply: { text: 'KHONG-BAO-GIO' } })
  const run = await send(b, 'lượt dài')
  await until(() => reqsOf(b).some((r) => r.lastUserText === 'lượt dài'))
  const a = await sideAsk(b, 'CAU-CHAM')
  await until(() => sideReqsOf(b).length === 1)
  hubOf().send('space:s1', { type: 'side.cancel', entryId: a.entryId })
  expect(await a.end).toMatchObject({ type: 'side.failed', entryId: a.entryId, error: 'cancelled' })
  await until(async () => (await statusOf(run)) === 'completed')
  const main = reqsOf(b).find((r) => r.lastUserText === 'lượt dài')!
  expect(main.headers['x-aris-run-id']).toBe(run)
  const side = sideReqsOf(b)[0]!
  expect(side.headers['x-aris-run-id']).toBeUndefined()
}, 120_000)

test('NC23b hỏi ngang với bot chưa có phiên trong runner: side.failed never, không gọi model', async () => {
  const b = await mkBot()
  const before = mock.requests.length
  const a = await sideAsk(b, 'HOI-KHI-CHUA-CO-PHIEN')
  expect(await a.end).toMatchObject({ type: 'side.failed', error: 'never' })
  expect(mock.requests.length).toBe(before)
})

/** Lớp Module: đổi bộ module của bot qua DB rồi báo như admin đổi. */
async function setBotModule(b: TBot, key: string, enabled: boolean) {
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: key, enabled })
    .onConflictDoUpdate({ target: [schema.botModule.botId, schema.botModule.moduleKey], set: { enabled } })
  rt.modules.invalidate('o1')
  await rt.supervisor.modulesChanged('o1', b.botId)
}
const MODULE_TOOLS = ['list_tables', 'describe_table', 'query_table', 'get_row', 'add_rows', 'update_row', 'delete_rows', 'create_table', 'change_table_columns', 'list_workflows', 'get_workflow', 'workflow_guide', 'save_workflow_draft', 'run_workflow', 'workflow_run_status', 'publish_app', 'list_apps', 'read_app', 'request_public_app']

test('module (d, e): bot mặc định có đủ tool module; bot không đổi module thì tool giống từng byte; thứ tự gửi đi theo tên (Ruling R1)', async () => {
  const b = await mkBot()
  await turn(b, 'lượt một'); await turn(b, 'lượt hai')
  const [r1, r2] = reqsOf(b)
  expect(toolsOf(r2!)).toBe(toolsOf(r1!))
  const names = r1!.toolNames
  for (const n of MODULE_TOOLS) expect(names, n).toContain(n)
  // dsh xếp theo tên; nếu một ngày đặt toolOrder thì test này đỏ và Ruling R1 cần xem lại.
  expect(names).toEqual([...names].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)))
}, 120_000)

test('module (b, f): tắt rồi bật một module giữa hai lượt: system không đổi; phần tool còn lại đúng bằng danh sách cũ bỏ tool của module; bật lại giống từng byte', async () => {
  const b = await mkBot()
  await turn(b, 'trước khi tắt')
  await setBotModule(b, 'tables', false)
  await turn(b, 'sau khi tắt')
  await setBotModule(b, 'tables', true)
  await turn(b, 'sau khi bật lại')
  const [r1, r2, r3] = reqsOf(b)
  expect(systemOf(r2!)).toBe(systemOf(r1!))
  expect(systemOf(r3!)).toBe(systemOf(r1!))
  expect(r2!.toolNames).not.toContain('add_rows')
  expect(r2!.toolNames.length).toBe(r1!.toolNames.length - 9)
  // Ẩn module chỉ bỏ tool của module đó: mọi tool còn lại giữ nguyên định nghĩa và thứ tự.
  const TABLE_TOOLS_N = MODULE_TOOLS.slice(0, 9)
  const nameOf = (t: unknown) => { const x = t as { name?: string; function?: { name?: string } }; return x.function?.name ?? x.name ?? '' }
  const without = (r: RecordedRequest) => JSON.stringify((r.body.tools as unknown[]).filter((t) => !TABLE_TOOLS_N.includes(nameOf(t))))
  expect(JSON.stringify(r2!.body.tools)).toBe(without(r1!))
  expect(r2!.toolNames).toContain('list_workflows')
  expect(toolsOf(r3!)).toBe(toolsOf(r1!))
}, 120_000)

test('module: tool issue chỉ hiện khi space có bảng Issues; tạo bảng thì lượt kế thấy, câu hệ thống không đổi; lưu trữ thì lượt kế mất', async () => {
  const issueTools = ['list_issues', 'get_issue', 'create_issue', 'update_issue', 'claim_issue', 'start_issue_work']
  const b = await mkBot()
  await turn(b, 'chưa có bảng Issues')
  const { id } = await db.transaction((tx) => createTable(tx, { orgId: 'o1', spaceId: 's1', name: 'Issues', template: 'issues', actor: 'user:u1' }))
  try {
    await rt.supervisor.modulesChanged('o1', b.botId)
    await turn(b, 'đã có bảng Issues')
    await db.update(schema.dataTable).set({ archivedAt: new Date() }).where(eq(schema.dataTable.id, id))
    await rt.supervisor.modulesChanged('o1', b.botId)
    await turn(b, 'đã lưu trữ')
  } finally { await db.delete(schema.dataTable).where(eq(schema.dataTable.id, id)) }
  const [r1, r2, r3] = reqsOf(b)
  for (const n of issueTools) { expect(r1!.toolNames, n).not.toContain(n); expect(r2!.toolNames, n).toContain(n); expect(r3!.toolNames, n).not.toContain(n) }
  expect(r2!.toolNames.length).toBe(r1!.toolNames.length + issueTools.length)
  expect(systemOf(r2!)).toBe(systemOf(r1!))
  expect(toolsOf(r3!)).toBe(toolsOf(r1!))
}, 120_000)

test('module (a): đổi module giữa vòng tool không đổi tool của các bước còn lại trong lượt; lượt kế mới đổi', async () => {
  const b = await mkBot()
  await turn(b, 'mở phiên')
  let fired = false
  let applied = false
  let appliedAtStep2: boolean | undefined
  mock.script({
    // Chỉ ghi nhận: bản cập nhật module đã tới runtime trước khi bước 2 của lượt gửi đi chưa (không thì test xanh giả).
    when: (r) => {
      if (r.lastRole === 'tool' && r.lastUserText === 'tra ghi chú rồi trả lời' && appliedAtStep2 === undefined) appliedAtStep2 = applied
      return false
    },
    reply: { text: '' },
  })
  mock.script({
    when: (r) => {
      if (r.lastRole === 'user' && r.lastUserText === 'tra ghi chú rồi trả lời' && systemOf(r).includes(`Bạn là ${b.name},`) && !fired) { fired = true; void setBotModule(b, 'tables', false).then(() => { applied = true }) }
      return said('tra ghi chú rồi trả lời')(r)
    },
    reply: { toolCall: { name: 'recall_memory', args: {} } }, delayMs: 3_000,
  })
  await turn(b, 'tra ghi chú rồi trả lời')
  await turn(b, 'lượt kế')
  const reqs = reqsOf(b)
  const step1 = reqs.find((r) => r.lastUserText === 'tra ghi chú rồi trả lời' && r.lastRole === 'user')!
  const step2 = reqs[reqs.indexOf(step1) + 1]!
  expect(appliedAtStep2).toBe(true)
  expect(toolsOf(step2)).toBe(toolsOf(step1))
  expect(step1.toolNames).toContain('add_rows')
  expect(reqs.at(-1)!.toolNames).not.toContain('add_rows')
}, 120_000)

test('module (c): phiên đang mở và phiên mới mở với cùng bộ module có tool giống từng byte', async () => {
  const a = await mkBot(), b = await mkBot()
  await turn(a, 'mở a')
  await setBotModule(a, 'apps', false)
  await turn(a, 'a sau khi tắt')
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: 'apps', enabled: false })
  rt.modules.invalidate('o1')
  await turn(b, 'b mở với apps tắt')
  // Kiểm module thật sự được áp, không thì hai bên cùng có tool apps và bằng nhau vô nghĩa.
  expect(reqsOf(a).at(-1)!.toolNames).not.toContain('publish_app')
  expect(reqsOf(b).at(-1)!.toolNames).not.toContain('publish_app')
  expect(toolsOf(reqsOf(a).at(-1)!)).toBe(toolsOf(reqsOf(b).at(-1)!))
}, 120_000)

test('module: modulesChanged đẩy bot.updated có trường modules tới bridge', async () => {
  const b = await mkBot()
  await turn(b, 'mở phiên')
  const hub = hubOf()
  const seen: Array<Record<string, any>> = []
  const orig = hub.send.bind(hub)
  const spy = vi.spyOn(hub, 'send').mockImplementation((scope, m) => {
    if (m.type === 'bot.updated' && m.botId === privateSession(b.botId)) seen.push(m)
    return orig(scope, m)
  })
  try { await setBotModule(b, 'workflows', false) } finally { spy.mockRestore() }
  expect(seen).toHaveLength(1)
  expect(Array.isArray(seen[0]!.modules)).toBe(true)
  expect(seen[0]!.modules).not.toContain('workflows')
  expect(seen[0]!.modules).toContain('tables')
}, 120_000)

test('module: tắt module khi thẻ duyệt tool của module đang chờ thì thẻ bị huỷ với lý do module-off', async () => {
  const b = await mkBot()
  await turn(b, 'mở phiên')
  mock.script({ when: said('tạo bảng chờ duyệt'), reply: { toolCall: { name: 'create_table', args: { name: 'Khách', columns: [{ name: 'Tên', type: 'text' }] } } } })
  const from = cards.length
  const id = await send(b, 'tạo bảng chờ duyệt')
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'create_table' && c.state === 'waiting'))
  await db.insert(schema.botModule).values({ botId: b.botId, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  const r = await fetch(`${rt.internalUrl}/internal/modules-changed`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-aris-internal': 'bi-mat' }, body: JSON.stringify({ orgId: 'o1', botId: b.botId }) })
  expect(r.status).toBe(200)
  await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'create_table' && c.cancelReason === 'module-off'))
  await until(async () => ['completed', 'failed', 'cancelled'].includes(String(await statusOf(id))), 30_000)
}, 120_000)

test('GĐ 3 đợt 3: mỗi lời gọi mang mã riêng trong header và tin usage; lỗi trước chữ đầu thì báo trả chỗ', async () => {
  const b = await mkBot()
  const got: Array<Record<string, any>> = []
  const handle = rt.projector.handle.bind(rt.projector)
  const spy = vi.spyOn(rt.projector, 'handle').mockImplementation(async (m: any) => { got.push(m); return handle(m) })
  try {
    mock.script({ when: said('tra ghi chú'), reply: { toolCall: { name: 'recall_memory', args: {} } } })
    await turn(b, 'tra ghi chú')
    const reqs = reqsOf(b)
    const ids = reqs.map((r) => r.headers['x-aris-call-id'] as string)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    expect(reqs[0]!.headers['x-aris-max-output']).toBe('none')
    await until(() => got.filter((m) => m.type === 'usage').length === 2)
    expect(got.filter((m) => m.type === 'usage').map((m) => m.callId)).toEqual(ids)
    expect(got.filter((m) => m.type === 'budget.release')).toEqual([])

    mock.script({ when: said('gặp lỗi'), reply: { status: 400 } })
    const run = await send(b, 'gặp lỗi')
    await until(async () => (await statusOf(run)) === 'failed')
    const bad = reqsOf(b).filter((r) => r.lastUserText === 'gặp lỗi').map((r) => r.headers['x-aris-call-id'])
    await until(() => got.filter((m) => m.type === 'budget.release').length === bad.length)
    expect(got.filter((m) => m.type === 'budget.release').map((m) => [m.callId, m.runId])).toEqual(bad.map((id) => [id, run]))
  } finally { spy.mockRestore() }
}, 120_000)
