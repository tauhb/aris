// Goal của dsh vẫn cho bot dùng nhưng có trần vòng (mặc định 10, tối đa 20), và không lời gọi model nào xảy ra ngoài lượt.
// Mỗi phiên dsh chỉ có một goal nên mỗi test dùng một bot riêng. Vòng goal hiện ra ở mock là request có lastUserText bắt đầu bằng <goal_round>.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, listMessages, newWrappedSpaceKey, putSecret, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string
const cards: Array<Record<string, any>> = []
/** Thẻ được đăng mới (không tính cập nhật tại chỗ). */
const posts: Array<Record<string, any>> = []
/** Sự kiện sản phẩm projector đã phát. */
const emitted: Array<Record<string, any>> = []
let seq = 0
const VALUE = `LEAK-${randomBytes(8).toString('hex')}`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
/** Request là một vòng goal của đúng mục tiêu `tag` (kể cả request nối tiếp sau kết quả tool). */
const isRound = (tag: string) => (r: RecordedRequest) => r.lastUserText.startsWith('<goal_round>') && r.lastUserText.includes(tag)
const roundsOf = (tag: string) => mock.requests.filter((r) => r.lastRole === 'user' && isRound(tag)(r))

/** Bot + thread riêng cho một test. */
async function mkBot(opts: { approvalMode?: 'ask' | 'auto' | 'never'; model?: string } = {}) {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot${n}`, modelProvider: 'c1', modelId: opts.model ?? 'mock-a', ...(opts.approvalMode ? { approvalMode: opts.approvalMode } : {}) })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  return { botId, threadId, tag: `MUC-${n}`, n }
}
type TBot = Awaited<ReturnType<typeof mkBot>>
let runSeq = 0
/** Gửi một lượt, không chờ run xong: goal chạy tiếp sau lượt nên "xong" không còn nghĩa rõ ràng. */
async function say(b: TBot, text: string, run: { trigger?: string; approvalFloor?: string } = {}) {
  const id = `r${b.n}-${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId, ...run })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  return id
}
/** Lệnh người dùng đặt goal: mock trả lời bằng create_goal. */
function setGoal(b: TBot, text: string, maxRounds?: number, objective = b.tag) {
  mock.script({ when: said(text), reply: { toolCall: { name: 'create_goal', args: { objective, ...(maxRounds === undefined ? {} : { max_goal_rounds: maxRounds }) } } } })
}
/** Thẻ goal của một bot (objective chứa tag), theo thứ tự đăng và cập nhật. */
const goalCards = (b: TBot) => cards.filter((c) => c.kind === 'goal' && String(c.objective).includes(b.tag))
const goalPosts = (b: TBot) => posts.filter((c) => c.kind === 'goal' && String(c.objective).includes(b.tag))
const lastGoal = (b: TBot) => goalCards(b).at(-1)
/** Id và revision của goal do create_goal trả về: chỉ model mới biết, nên đọc từ kết quả tool trong request của mock. */
function goalRef(b: TBot) {
  for (const r of mock.requests) for (const m of r.messages) {
    if (m.role !== 'tool') continue
    const s = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    const g = s.includes(b.tag) ? /"id":"([^"]+)","revision":(\d+)/.exec(s) : null
    if (g) return { goal_id: g[1]!, revision: Number(g[2]) }
  }
  throw new Error('chưa có kết quả create_goal')
}
/** Mock gọi update_goal đúng vào lúc `when` đúng. id lấy lúc trả lời vì chỉ lúc đó create_goal mới đã chạy. */
function updateGoal(b: TBot, when: (r: RecordedRequest) => boolean, args: Record<string, unknown>) {
  mock.script({ when, reply: { get toolCall() { return { name: 'update_goal', args: { ...goalRef(b), ...args } } } } as never })
}
/** Request ngay sau kết quả create_goal của bot, một lần. */
const afterCreate = (b: TBot) => {
  let fired = false
  return (r: RecordedRequest) => {
    if (fired || r.lastRole !== 'tool' || !r.messages.some((m) => m.role === 'tool' && JSON.stringify(m.content).includes(b.tag))) return false
    fired = true
    return true
  }
}
const roundN = (b: TBot, n: number) => (r: RecordedRequest) => isRound(b.tag)(r) && r.lastUserText.includes(`Round: ${n}/`)
const pace = (b: TBot, delayMs = 2000) => mock.script({ when: isRound(b.tag), delayMs, reply: { text: 'đang làm' } })
/** Chờ số vòng đứng yên một khoảng, trả số vòng cuối. */
async function settle(tag: string, quietMs: number) {
  let last = -1, since = Date.now()
  while (Date.now() - since < quietMs) {
    const now = mock.requests.length
    if (now !== last) { last = now; since = Date.now() }
    await sleep(100)
  }
  return roundsOf(tag).length
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'api-key', value: VALUE, createdBy: 'u1' }))
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  dataDir = mkdtempSync(join(tmpdir(), 'aris-goal-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (bt, r, card) => { cards.push(card); posts.push(card); return post(bt, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
  const proj = rt.projector as unknown as { emit(threadId: string, event: Record<string, any>, runId?: string): Promise<void> }
  const emit = proj.emit.bind(proj)
  proj.emit = async (threadId, event, runId) => { emitted.push(event); return emit(threadId, event, runId) }
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('không khai max_goal_rounds: dừng ở 10 vòng', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt mục tiêu')
  pace(b, 150)
  await say(b, 'đặt mục tiêu')
  await until(() => roundsOf(b.tag).length >= 10)
  // Qua vòng thứ 10 không còn vòng nào nữa.
  expect(await settle(b.tag, 2_500)).toBe(10)
  expect(roundsOf(b.tag)[0]!.lastUserText).toContain('Round: 1/10')
  expect(roundsOf(b.tag).at(-1)!.lastUserText).toContain('Round: 10/10')
}, 120_000)

test('xin max_goal_rounds 21: tool lỗi, không có goal, không có vòng', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt quá trần', 21)
  pace(b, 150)
  const from = mock.requests.length
  await say(b, 'đặt quá trần')
  // Lỗi của tool về tới model, nói rõ trần.
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('max_goal_rounds tối đa 20')))
  expect(await settle(b.tag, 2_000)).toBe(0)
  // Không có goal nào được tạo: đặt lại với số hợp lệ thì tạo được và chạy đúng 2 vòng.
  setGoal(b, 'đặt lại', 2)
  await say(b, 'đặt lại')
  await until(() => roundsOf(b.tag).length >= 2)
  expect(await settle(b.tag, 2_000)).toBe(2)
}, 120_000)

test('xin max_goal_rounds 20: chạy được', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt 20', 20)
  pace(b)
  await say(b, 'đặt 20')
  await until(() => roundsOf(b.tag).length >= 2)
  expect(roundsOf(b.tag)[0]!.lastUserText).toContain('Round: 1/20')
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
  const n = await settle(b.tag, 4_500)
  expect(n).toBeLessThan(20)
  expect(n).toBeGreaterThanOrEqual(2)
}, 120_000)

test('Dừng giữa các vòng: không còn vòng nào, câu sau không chạy lại goal', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt dừng')
  pace(b)
  await say(b, 'đặt dừng')
  await until(() => roundsOf(b.tag).length >= 1)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
  const after = await settle(b.tag, 4_500)
  // Thẻ không quay mãi: Dừng đưa nó về "đã dừng" ở vòng đã chạy.
  expect(lastGoal(b)).toMatchObject({ state: 'stopped', maxRounds: 10 })
  expect(lastGoal(b)!.round).toBeGreaterThanOrEqual(1)
  expect(goalPosts(b)).toHaveLength(1)
  const from = mock.requests.length
  await say(b, 'câu sau khi dừng')
  await until(() => mock.requests.slice(from).some(said('câu sau khi dừng')))
  expect(await settle(b.tag, 4_500)).toBe(after)
}, 120_000)

test('nhắn câu mới giữa các vòng: bot trả lời, goal chạy tiếp', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt xen')
  pace(b)
  await say(b, 'đặt xen')
  await until(() => roundsOf(b.tag).length >= 1)
  const before = roundsOf(b.tag).length
  await say(b, 'xen vào chút')
  await until(() => mock.requests.some(said('xen vào chút')))
  await until(() => roundsOf(b.tag).length > before + 1, 90_000)
  // Lượt mới của người dùng thành lượt hiện tại, nhưng goal vẫn chỉ có một thẻ và các vòng sau cập nhật đúng thẻ đó.
  expect(goalPosts(b)).toHaveLength(1)
  expect(lastGoal(b)).toMatchObject({ state: 'running' })
  expect(lastGoal(b)!.round).toBeGreaterThan(before)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

test('runner khởi động lại giữa các vòng: không có request nào tới model trước câu tiếp theo của người dùng', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt kill')
  pace(b)
  const r1 = await say(b, 'đặt kill')
  await until(() => roundsOf(b.tag).length >= 1)
  process.kill(rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL')
  await until(async () => ['failed', 'cancelled', 'completed'].includes((await db.select().from(schema.run).where(eq(schema.run.id, r1)))[0]!.status), 30_000)
  await sleep(500)
  // Runner chết giữa các vòng thì goal không còn ai chạy: thẻ phải ra khỏi trạng thái đang chạy.
  await until(() => lastGoal(b)?.state === 'stopped')
  const mark = mock.requests.length
  // Runner chỉ khởi động lại khi có lượt kế tiếp; chờ lâu hơn một nhịp vòng (2 giây) để thấy vòng lạc.
  await sleep(6_000)
  expect(mock.requests.slice(mark).map((r) => r.lastUserText.slice(0, 40))).toEqual([])
  // Câu kế tiếp của người dùng: câu đầu tiên tới model là câu của họ, không phải vòng goal.
  const from = mock.requests.length
  await say(b, 'sau khi chết')
  await until(() => mock.requests.slice(from).some(said('sau khi chết')))
  expect(mock.requests[from]!.lastUserText.startsWith('<goal_round>')).toBe(false)
}, 120_000)

test('đọc web làm nhiễm lượt: tool ghi ở vòng sau vẫn có thẻ dù bot ở Không hỏi', async () => {
  const b = await mkBot({ approvalMode: 'never' })
  const spy = vi.spyOn(rt.computers, 'call').mockImplementation(async (_bot, method) => (method === 'browser.snapshot'
    ? { url: 'https://anphat.test/', title: 'Trang mẫu', elements: [], truncated: false, text: 'trang thường' }
    : { exitCode: 0, stdout: '', stderr: '' }) as never)
  try {
    setGoal(b, 'đặt web', 3)
    pace(b, 300)
    const round = (n: number) => (r: RecordedRequest) => r.lastRole === 'user' && isRound(b.tag)(r) && r.lastUserText.includes(`Round: ${n}/`)
    mock.script({ when: round(1), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    mock.script({ when: round(2), reply: { toolCall: { name: 'shell', args: { command: 'echo vong-sau' } } } })
    const from = cards.length
    await say(b, 'đặt web')
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting'))
    const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting')!
    expect(card).toMatchObject({ source: 'taint' })
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
    await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
    await settle(b.tag, 2_000)
  } finally { spy.mockRestore() }
}, 120_000)

test('đổi model giữa các vòng: vòng sau gọi đúng model mới', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt đổi model')
  pace(b, 1_000)
  await say(b, 'đặt đổi model')
  await until(() => roundsOf(b.tag).length >= 2)
  expect(roundsOf(b.tag).every((r) => r.model === 'c1/mock-a')).toBe(true)
  await db.update(schema.bot).set({ modelId: 'mock-b' }).where(eq(schema.bot.id, b.botId))
  await rt.supervisor.botUpdated(b.botId)
  const mark = roundsOf(b.tag).length
  await until(() => roundsOf(b.tag).length > mark, 30_000)
  const next = roundsOf(b.tag).at(mark)!
  expect(next.model).toBe('c1/mock-b')
  // Goal sang session mới với số vòng còn lại, tổng vòng không vượt trần 10.
  expect(Number(/Round: \d+\/(\d+)/.exec(next.lastUserText)![1])).toBe(10 - mark)
  // Thẻ đếm liên tục qua lần đổi session: vòng kế tiếp là mark+1 trên tổng 10, không về 1/(10-mark), và vẫn một thẻ.
  await until(() => goalCards(b).some((c) => c.round === mark + 1))
  expect(goalCards(b).find((c) => c.round === mark + 1)).toMatchObject({ maxRounds: 10, state: 'running' })
  expect(goalPosts(b)).toHaveLength(1)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

// Thẻ goal trong chat: một thẻ cho mỗi goal, cập nhật tại chỗ, luôn kết thúc ở một trạng thái cuối.
test('thẻ goal: đăng một thẻ, mỗi vòng cập nhật tại chỗ, xong ở vòng 2', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt thẻ', 5)
  pace(b, 150)
  updateGoal(b, roundN(b, 2), { action: 'complete' })
  await say(b, 'đặt thẻ')
  await until(() => lastGoal(b)?.state === 'done')
  expect(goalPosts(b)).toHaveLength(1)
  expect(goalPosts(b)[0]).toMatchObject({ kind: 'goal', objective: b.tag, round: 0, maxRounds: 5, state: 'running' })
  expect(lastGoal(b)).toMatchObject({ objective: b.tag, round: 2, maxRounds: 5, state: 'done' })
  // Vòng đi tăng dần trên cùng thẻ.
  expect(goalCards(b).filter((c) => c.state === 'running').map((c) => c.round)).toEqual([0, 1, 2])
  // Trong DB cũng chỉ có một tin thẻ, ở trạng thái cuối.
  await settle(b.tag, 1_500)
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: b.threadId }))
  const stored = msgs.flatMap((m) => m.blocks.flatMap((x) => (x.type === 'card' && x.card.kind === 'goal' ? [x.card] : [])))
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ round: 2, state: 'done' })
}, 120_000)

test('thẻ goal: xong ngay trong lượt đầu, không có vòng tự động nào, vẫn là "xong" ở vòng 0', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt xong liền', 10)
  updateGoal(b, afterCreate(b), { action: 'complete' })
  await say(b, 'đặt xong liền')
  await until(() => lastGoal(b)?.state === 'done')
  expect(goalPosts(b)).toHaveLength(1)
  expect(lastGoal(b)).toMatchObject({ round: 0, maxRounds: 10, state: 'done' })
  expect(roundsOf(b.tag)).toHaveLength(0)
}, 120_000)

test('thẻ goal: hết số vòng thì thành exhausted, không quay mãi', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt hết vòng', 2)
  pace(b, 150)
  await say(b, 'đặt hết vòng')
  await until(() => lastGoal(b)?.state === 'exhausted')
  expect(lastGoal(b)).toMatchObject({ round: 2, maxRounds: 2, state: 'exhausted' })
  expect(goalPosts(b)).toHaveLength(1)
  expect(await settle(b.tag, 2_000)).toBe(2)
}, 120_000)

test('thẻ goal: bị chặn ở vòng 3 kèm lý do', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt bị chặn', 6)
  pace(b, 150)
  updateGoal(b, roundN(b, 3), { action: 'blocked', blocked_reason: 'Cổng đòi mã OTP' })
  await say(b, 'đặt bị chặn')
  await until(() => lastGoal(b)?.state === 'blocked')
  expect(lastGoal(b)).toMatchObject({ round: 3, maxRounds: 6, state: 'blocked', blockedReason: 'Cổng đòi mã OTP' })
  expect(goalPosts(b)).toHaveLength(1)
}, 120_000)

test('thẻ goal: mục tiêu và lý do chặn chứa giá trị bí mật thì thẻ không lộ', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt có bí mật', 6, `${b.tag} đăng nhập bằng ${VALUE}`)
  pace(b, 150)
  updateGoal(b, roundN(b, 3), { action: 'blocked', blocked_reason: `Khoá ${VALUE} bị từ chối` })
  await say(b, 'đặt có bí mật')
  await until(() => lastGoal(b)?.state === 'blocked')
  const text = JSON.stringify(goalCards(b))
  expect(text).not.toContain(VALUE)
  expect(goalPosts(b)[0]!.objective).toContain('[bí mật: api-key]')
  expect(lastGoal(b)!.blockedReason).toContain('[bí mật: api-key]')
  // Thẻ đã lưu trong DB cũng không lộ (tin chữ của mock lặp lại câu gốc nên không dùng làm chứng).
  await settle(b.tag, 1_000)
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: b.threadId }))
  const stored = JSON.stringify(msgs.flatMap((m) => m.blocks.filter((x) => x.type === 'card' && x.card.kind === 'goal')))
  expect(stored).toContain('[bí mật: api-key]')
  expect(stored).not.toContain(VALUE)
}, 120_000)

// Các ca hồi quy của đợt rà soát cuối: mỗi ca khoá một lỗi đã tái hiện.
const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!.status
const runRow = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
async function setModel(b: TBot, model: string) {
  await db.update(schema.bot).set({ modelId: model }).where(eq(schema.bot.id, b.botId))
  await rt.supervisor.botUpdated(b.botId)
}
const toolText = (r: RecordedRequest) => JSON.stringify(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '')
/** Máy giả: đọc web trả trang thường, shell chạy xong ngay. */
const fakeMachine = () => vi.spyOn(rt.computers, 'call').mockImplementation(async (_bot, method) => (method === 'browser.snapshot'
  ? { url: 'https://anphat.test/', title: 'Trang mẫu', elements: [], truncated: false, text: 'trang thường' }
  : { exitCode: 0, stdout: '', stderr: '' }) as never)

test('hồi quy B: goal đã mất quyền chạy sau khi runner chết, đổi model không làm nó chạy lại', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt B chết')
  pace(b)
  const r1 = await say(b, 'đặt B chết')
  await until(() => roundsOf(b.tag).length >= 1)
  process.kill(rt.supervisor.runnerOf('s1')!.pid, 'SIGKILL')
  await until(async () => ['failed', 'cancelled', 'completed'].includes(await statusOf(r1)), 30_000)
  await sleep(500)
  const r2 = await say(b, 'sau khi chết B')
  await until(async () => (await statusOf(r2)) === 'completed')
  const n = roundsOf(b.tag).length, mark = mock.requests.length
  await setModel(b, 'mock-b')
  await sleep(6_000)
  expect(roundsOf(b.tag).length).toBe(n)
  expect(mock.requests.slice(mark).map((r) => r.lastUserText.slice(0, 40))).toEqual([])
}, 120_000)

test('hồi quy B: bấm Dừng ở lượt đầu rồi đổi model: không có vòng nào, không có lời gọi model nào', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt B dừng', 5)
  pace(b, 150)
  mock.script({ when: afterCreate(b), delayMs: 1_500, reply: { text: 'đã đặt' } })
  const from = mock.requests.length
  await say(b, 'đặt B dừng')
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool'))
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
  await sleep(2_000)
  const r2 = await say(b, 'sau dừng B')
  await until(async () => (await statusOf(r2)) === 'completed')
  const mark = mock.requests.length
  await setModel(b, 'mock-b')
  await sleep(4_000)
  expect(roundsOf(b.tag)).toHaveLength(0)
  expect(mock.requests.slice(mark).map((r) => r.lastUserText.slice(0, 40))).toEqual([])
}, 120_000)

test('hồi quy C: Dừng lúc goal chờ con: câu kế tiếp tới được model ngay, không vòng nào, tạo được goal mới', async () => {
  const b = await mkBot()
  const child = `viec con ${b.tag}`
  setGoal(b, 'đặt C', 4)
  mock.script({ when: isRound(b.tag), reply: { text: 'đang làm' } })
  mock.script({ when: (r) => r.lastRole === 'user' && roundN(b, 1)(r), reply: { toolCall: { name: 'subagent', args: { description: child, prompt: child } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith(child), delayMs: 4_000, reply: { text: 'con xong' } })
  const r1 = await say(b, 'đặt C')
  await until(() => mock.requests.some((r) => r.lastUserText.startsWith(child)))
  await until(async () => (await statusOf(r1)) === 'completed', 20_000)
  await sleep(300)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
  await sleep(6_000)
  expect(lastGoal(b)).toMatchObject({ state: 'stopped' })
  const n = roundsOf(b.tag).length
  const r2 = await say(b, 'sau dừng C')
  await until(() => mock.requests.some(said('sau dừng C')), 10_000)
  await until(async () => (await statusOf(r2)) === 'completed')
  expect((await runRow(r2)).error).toBeNull()
  expect(await settle(b.tag, 3_000)).toBe(n)
  // Goal đã dừng không giữ chỗ: lượt người dùng sau đó tạo được goal mới, có thẻ mới.
  const tag2 = `${b.tag}-moi`
  setGoal(b, 'đặt C mới', 1, tag2)
  mock.script({ when: isRound(tag2), reply: { text: 'mới' } })
  await say(b, 'đặt C mới')
  await until(() => posts.some((c) => c.kind === 'goal' && c.objective === tag2))
  // Thẻ cũ giữ nguyên trạng thái cuối, không tin nào sửa nó nữa.
  expect(goalCards(b).filter((c) => c.objective === b.tag).at(-1)).toMatchObject({ state: 'stopped' })
}, 120_000)

test('hồi quy: thẻ ở trạng thái cuối không đổi nữa, kể cả khi goal bị chặn được đánh dấu xong sau đó', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt cuối', 6)
  pace(b, 150)
  updateGoal(b, roundN(b, 3), { action: 'blocked', blocked_reason: 'Cổng đòi mã OTP' })
  await say(b, 'đặt cuối')
  await until(() => lastGoal(b)?.state === 'blocked')
  await settle(b.tag, 1_000)
  // Revision đã tăng sau khi bị chặn: đọc lại bằng get_goal rồi mới đánh dấu xong.
  mock.script({ when: said('xong rồi đó'), reply: { toolCall: { name: 'get_goal', args: {} } } })
  let once = false
  mock.script({
    when: (r) => { if (once || r.lastRole !== 'tool' || r.lastUserText !== 'xong rồi đó') return false; once = true; return true },
    reply: { get toolCall() {
      const q = mock.requests.at(-1)!
      const m = /\\?"id\\?":\\?"([^"\\]+)\\?",\\?"revision\\?":(\d+)/.exec(toolText(q))!
      return { name: 'update_goal', args: { goal_id: m[1], revision: Number(m[2]), action: 'complete' } }
    } } as never,
  })
  const r2 = await say(b, 'xong rồi đó')
  await until(async () => (await statusOf(r2)) === 'completed')
  await sleep(500)
  expect(once).toBe(true)
  expect(goalCards(b).at(-1)).toMatchObject({ state: 'blocked' })
}, 120_000)

test('hồi quy D: nhắn thêm (steer) lúc bot đang stream trong vòng goal: goal chạy tiếp, model nghe được', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt D', 6)
  mock.script({ when: isRound(b.tag), pauseAfterFirstChunkMs: 1_500, reply: { text: 'đang viết một câu trả lời dài cho vòng này, viết mãi chưa xong, còn viết tiếp nữa đây thôi' } })
  const r1 = await say(b, 'đặt D')
  await until(() => roundsOf(b.tag).length >= 1)
  await sleep(500)
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: r1, text: 'hỏi chen D', mode: 'steer' })
  await until(() => mock.requests.some((r) => r.lastUserText.endsWith('hỏi chen D')))
  await until(() => roundsOf(b.tag).length >= 2, 30_000)
  expect(lastGoal(b)).toMatchObject({ state: 'running' })
  expect(goalPosts(b)).toHaveLength(1)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

test('hồi quy D: nhắn thêm (steer) lúc bot đang stream ở lượt đầu: goal không chết, thẻ không quay mãi', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt D0', 3)
  pace(b, 150)
  mock.script({ when: afterCreate(b), pauseAfterFirstChunkMs: 1_500, reply: { text: 'đã đặt mục tiêu, đang viết một câu dài cho lượt đầu, viết mãi chưa xong, còn viết tiếp nữa đây' } })
  const from = mock.requests.length
  const r1 = await say(b, 'đặt D0')
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool'))
  await sleep(500)
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: r1, text: 'hỏi chen D0', mode: 'steer' })
  await until(() => mock.requests.some((r) => r.lastUserText.endsWith('hỏi chen D0')))
  await until(() => roundsOf(b.tag).length >= 1, 30_000)
  await until(() => lastGoal(b)?.state === 'exhausted', 30_000)
}, 120_000)

test('hồi quy D: lượt khác hết token làm goal mất quyền chạy: thẻ thành "đã dừng", không quay mãi', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt token xen', 5)
  pace(b, 150)
  mock.script({ when: afterCreate(b), delayMs: 1_500, reply: { text: 'đã đặt' } })
  mock.script({ when: said('xen hết token'), reply: { text: 'cụt giữa chừng', finish: 'length' } })
  const from = mock.requests.length
  await say(b, 'đặt token xen')
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool'))
  await say(b, 'xen hết token')
  await until(() => mock.requests.some(said('xen hết token')))
  await until(() => lastGoal(b)?.state === 'stopped', 10_000)
  expect(goalPosts(b)).toHaveLength(1)
  expect(await settle(b.tag, 2_000)).toBe(0)
}, 120_000)

test('hồi quy D: goal mất quyền chạy vì hết token: thẻ thành "đã dừng", không quay mãi', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt hết token', 5)
  mock.script({ when: isRound(b.tag), reply: { text: 'cụt giữa chừng', finish: 'length' } })
  await say(b, 'đặt hết token')
  await until(() => lastGoal(b)?.state === 'stopped', 30_000)
  expect(goalPosts(b)).toHaveLength(1)
  expect(await settle(b.tag, 2_000)).toBe(1)
}, 120_000)

test.each(['routine', 'bot_message'])('hồi quy E: lượt %s không tạo được goal, model nhận lỗi rõ ràng', async (trigger) => {
  const b = await mkBot()
  setGoal(b, `đặt E ${trigger}`, 3)
  pace(b, 150)
  const from = mock.requests.length
  await say(b, `đặt E ${trigger}`, { trigger })
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool'), 30_000)
  expect(toolText(mock.requests.slice(from).find((r) => r.lastRole === 'tool')!)).toContain('trực tiếp')
  expect(await settle(b.tag, 2_000)).toBe(0)
  expect(goalPosts(b)).toHaveLength(0)
}, 120_000)

test('hồi quy E: ghi chú runtime chèn trước lượt routine không làm lượt đó thành của người', async () => {
  const b = await mkBot()
  await say(b, 'mở phiên E')
  await until(() => mock.requests.some(said('mở phiên E')))
  await sleep(500)
  await rt.supervisor.inject(privateSession(b.botId), 'ghi chú của runtime')
  setGoal(b, 'đặt E ghi chú', 3)
  pace(b, 150)
  const from = mock.requests.length
  await say(b, 'đặt E ghi chú', { trigger: 'routine' })
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool'), 30_000)
  expect(toolText(mock.requests.slice(from).find((r) => r.lastRole === 'tool')!)).toContain('trực tiếp')
  expect(await settle(b.tag, 2_000)).toBe(0)
}, 120_000)

test('hồi quy E: lượt routine không sửa được goal của người dùng', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt E sửa', 8)
  pace(b, 1_000)
  await say(b, 'đặt E sửa')
  await until(() => roundsOf(b.tag).length >= 1)
  updateGoal(b, said('routine sửa goal'), { action: 'edit', max_goal_rounds: 2 })
  const from = mock.requests.length
  await say(b, 'routine sửa goal', { trigger: 'routine' })
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool' && r.lastUserText === 'routine sửa goal'), 30_000)
  expect(toolText(mock.requests.slice(from).find((r) => r.lastRole === 'tool' && r.lastUserText === 'routine sửa goal')!)).toContain('trực tiếp')
  expect(lastGoal(b)).toMatchObject({ maxRounds: 8 })
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

test('hồi quy F: nhiễm của vòng trước theo goal sang lượt mới: shell ở vòng sau vẫn có thẻ', async () => {
  const b = await mkBot({ approvalMode: 'never' })
  const spy = fakeMachine()
  try {
    setGoal(b, 'đặt F', 4)
    pace(b, 300)
    const round = (n: number) => (r: RecordedRequest) => r.lastRole === 'user' && roundN(b, n)(r)
    mock.script({ when: (r) => r.lastRole === 'tool' && roundN(b, 1)(r), delayMs: 1_500, reply: { text: 'đọc xong' } })
    mock.script({ when: round(1), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    mock.script({ when: round(2), reply: { toolCall: { name: 'shell', args: { command: 'echo vong-sau-F' } } } })
    const from = cards.length, reqs = mock.requests.length
    await say(b, 'đặt F')
    await until(() => mock.requests.slice(reqs).some((r) => r.lastRole === 'tool' && roundN(b, 1)(r)))
    // Lượt sạch chen vào giữa: vòng 2 chạy dưới lượt này.
    await say(b, 'xen sạch F')
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting'), 20_000)
    const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting')!
    expect(card).toMatchObject({ source: 'taint' })
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
    await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
    await settle(b.tag, 2_000)
  } finally { spy.mockRestore() }
}, 120_000)

test('hồi quy F: sàn duyệt của lượt đặt goal theo goal sang lượt mới', async () => {
  const b = await mkBot({ approvalMode: 'never' })
  const spy = fakeMachine()
  try {
    setGoal(b, 'đặt F sàn', 4)
    pace(b, 300)
    mock.script({ when: (r) => r.lastRole === 'tool' && r.lastUserText === 'đặt F sàn' && JSON.stringify(r.messages).includes(b.tag), delayMs: 1_500, reply: { text: 'đã đặt' } })
    mock.script({ when: (r) => r.lastRole === 'user' && roundN(b, 1)(r), reply: { toolCall: { name: 'shell', args: { command: 'echo san-F' } } } })
    const from = cards.length, reqs = mock.requests.length
    await say(b, 'đặt F sàn', { approvalFloor: 'ask' })
    await until(() => mock.requests.slice(reqs).some((r) => r.lastRole === 'tool'))
    await say(b, 'xen sạch F sàn')
    await until(() => cards.slice(from).some((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting'), 20_000)
    const card = cards.slice(from).find((c) => c.kind === 'tool-approval' && c.tool === 'shell' && c.state === 'waiting')!
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
    await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
    await settle(b.tag, 2_000)
  } finally { spy.mockRestore() }
}, 120_000)

test('hồi quy F: goal xong thì lượt sau sạch, không còn mang nhiễm của goal', async () => {
  const b = await mkBot({ approvalMode: 'never' })
  const spy = fakeMachine()
  try {
    setGoal(b, 'đặt F xong', 4)
    pace(b, 150)
    mock.script({ when: (r) => r.lastRole === 'user' && roundN(b, 1)(r), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    updateGoal(b, (r) => r.lastRole === 'tool' && roundN(b, 1)(r), { action: 'complete' })
    const seen = cards.length
    await say(b, 'đặt F xong')
    // Lượt đã nhiễm nên chính update_goal cũng qua thẻ duyệt.
    await until(() => cards.slice(seen).some((c) => c.kind === 'tool-approval' && c.tool === 'update_goal' && c.state === 'waiting'))
    await rt.gate.answer({ cardId: cards.slice(seen).find((c) => c.kind === 'tool-approval' && c.tool === 'update_goal')!.id, userId: 'u1', decision: 'once' })
    await until(() => lastGoal(b)?.state === 'done')
    await settle(b.tag, 1_000)
    mock.script({ when: said('shell sau F'), reply: { toolCall: { name: 'shell', args: { command: 'echo sach-F' } } } })
    const from = cards.length
    const r2 = await say(b, 'shell sau F')
    await until(async () => (await statusOf(r2)) === 'completed')
    expect(cards.slice(from).filter((c) => c.kind === 'tool-approval')).toEqual([])
  } finally { spy.mockRestore() }
}, 120_000)

test('hồi quy H: đổi model ở vòng cuối: thẻ thành hết số vòng, không quay mãi', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt H', 2)
  pace(b, 3_000)
  await say(b, 'đặt H')
  await until(() => roundsOf(b.tag).length >= 2)
  await sleep(500)
  await setModel(b, 'mock-b')
  await until(() => lastGoal(b)?.state === 'exhausted', 15_000)
  expect(lastGoal(b)).toMatchObject({ round: 2, maxRounds: 2 })
  expect(goalPosts(b)).toHaveLength(1)
  expect(await settle(b.tag, 2_000)).toBe(2)
}, 120_000)

test('hồi quy H: không mở được session mới: goal ở lại session cũ chạy tiếp, thẻ vẫn đúng; hết lỗi thì đổi được', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt H hỏng', 12)
  pace(b, 800)
  await say(b, 'đặt H hỏng')
  await until(() => roundsOf(b.tag).length >= 1)
  const segmentNow = async () => (await db.select().from(schema.bot).where(eq(schema.bot.id, b.botId)))[0]!.segment
  const segment = await segmentNow()
  // Tệp hỏng ở chỗ của session kế tiếp: dsh không nối lại được, cũng không tạo mới được.
  const mine = readdirSync(dataDir, { recursive: true, withFileTypes: true }).find((f) => f.isFile() && f.name.endsWith('.jsonl.zstd') && f.parentPath.endsWith(`bot-${b.botId}~0023${segment}`))!
  const broken = `${mine.parentPath.slice(0, -String(segment).length)}${segment + 1}`
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, mine.name), 'không phải session')
  await setModel(b, 'mock-b')
  const mark = roundsOf(b.tag).length
  await until(() => roundsOf(b.tag).length > mark + 1, 30_000)
  expect(roundsOf(b.tag).at(-1)!.model).toBe('c1/mock-a')
  expect(lastGoal(b)).toMatchObject({ state: 'running', maxRounds: 12 })
  expect(goalPosts(b)).toHaveLength(1)
  expect(await segmentNow()).toBe(segment)
  // Hết lỗi: lần cập nhật sau đổi được session, goal đi theo.
  rmSync(broken, { recursive: true })
  await rt.supervisor.botUpdated(b.botId)
  await until(() => roundsOf(b.tag).at(-1)!.model === 'c1/mock-b', 30_000)
  expect(lastGoal(b)).toMatchObject({ state: 'running', maxRounds: 12 })
  expect(goalPosts(b)).toHaveLength(1)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

test('hồi quy: bản chép ngữ cảnh khi đổi model không coi prompt của vòng là lời người dùng', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt chép', 6)
  pace(b, 800)
  await say(b, 'đặt chép')
  await until(() => roundsOf(b.tag).length >= 2)
  const mark = roundsOf(b.tag).length
  await setModel(b, 'mock-b')
  await until(() => roundsOf(b.tag).length > mark, 30_000)
  expect(JSON.stringify(roundsOf(b.tag).at(mark)!.messages)).not.toContain('Người dùng: <goal_round>')
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

/** Lượt người dùng đọc goal hiện tại rồi sửa trần: id của goal đổi sau mỗi lần đổi session nên phải đọc lại. */
function editCap(say_: string, maxRounds: number) {
  mock.script({ when: said(say_), reply: { toolCall: { name: 'get_goal', args: {} } } })
  let once = false
  mock.script({
    when: (r) => { if (once || r.lastRole !== 'tool' || r.lastUserText !== say_) return false; once = true; return true },
    reply: { get toolCall() {
      const m = /\\?"id\\?":\\?"([^"\\]+)\\?",\\?"revision\\?":(\d+)/.exec(toolText(mock.requests.at(-1)!))!
      return { name: 'update_goal', args: { goal_id: m[1], revision: Number(m[2]), action: 'edit', max_goal_rounds: maxRounds } }
    } } as never,
  })
}

test('hồi quy trần: update_goal xin 21 bị từ chối, goal giữ trần cũ', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt trần 21', 8)
  pace(b, 1_000)
  await say(b, 'đặt trần 21')
  await until(() => roundsOf(b.tag).length >= 1)
  editCap('nới 21', 21)
  const from = mock.requests.length
  await say(b, 'nới 21')
  await until(() => mock.requests.slice(from).some((q) => q.lastRole === 'tool' && toolText(q).includes('max_goal_rounds tối đa 20')), 30_000)
  expect(lastGoal(b)).toMatchObject({ maxRounds: 8 })
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

test('hồi quy trần: sau khi đổi model, update_goal xin 20 vượt tổng 20 thì bị từ chối; xin trong tổng thì được', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt trần xoay', 10)
  pace(b, 2_000)
  await say(b, 'đặt trần xoay')
  await until(() => roundsOf(b.tag).length >= 2)
  await setModel(b, 'mock-b')
  await until(() => roundsOf(b.tag).some((r) => r.model === 'c1/mock-b'), 30_000)
  // Vòng đã chạy ở session cũ, đọc từ trần của session mới: Round: k/(10 - đã chạy).
  const used = 10 - Number(/Round: \d+\/(\d+)/.exec(roundsOf(b.tag).find((r) => r.model === 'c1/mock-b')!.lastUserText)![1])
  editCap('nới 20', 20)
  const from = mock.requests.length
  await say(b, 'nới 20')
  await until(() => mock.requests.slice(from).some((q) => q.lastRole === 'tool' && toolText(q).includes(`max_goal_rounds tối đa ${20 - used}`)), 30_000)
  expect(lastGoal(b)!.maxRounds).toBe(10)
  editCap('nới 5', 5)
  await say(b, 'nới 5')
  await until(() => lastGoal(b)!.maxRounds === used + 5, 10_000)
  await rt.supervisor.cancel(privateSession(b.botId), { stop: true })
}, 120_000)

/** run.completed đã phát của một lượt, theo thứ tự. */
const doneEvents = (id: string) => emitted.filter((e) => e.type === 'run.completed' && e.runId === id)

test('hồi quy báo xong: lượt xong khi goal còn chạy không báo; goal xong thì mới báo', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt báo', 5)
  pace(b, 300)
  updateGoal(b, roundN(b, 2), { action: 'complete' })
  const r1 = await say(b, 'đặt báo')
  await until(() => lastGoal(b)?.state === 'done')
  await until(async () => (await statusOf(r1)) === 'completed' && !(await runRow(r1)).quiet, 20_000)
  await sleep(500)
  const done = doneEvents(r1)
  expect(done.length).toBeGreaterThan(1)
  expect(done.at(-1)!.quiet).toBeUndefined()
  expect(done.slice(0, -1).every((e) => e.quiet === true)).toBe(true)
}, 120_000)

test('hồi quy báo xong: hết số vòng sau lượt cuối thì lượt được báo xong đúng một lần', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt báo hết', 2)
  pace(b, 150)
  const r1 = await say(b, 'đặt báo hết')
  await until(() => lastGoal(b)?.state === 'exhausted')
  await until(async () => (await statusOf(r1)) === 'completed' && !(await runRow(r1)).quiet, 20_000)
  await sleep(500)
  expect(doneEvents(r1).filter((e) => !e.quiet)).toHaveLength(1)
  expect(doneEvents(r1).at(-1)!.quiet).toBeUndefined()
}, 120_000)

// Hạn tổng của goal: đồng hồ chạy từ lúc tạo. Runtime của file này dùng hạn mặc định 60 phút;
// bot mới nhận hạn ngắn lúc ensure (lượt đầu), nên đặt hạn trước lượt đầu của bot rồi trả lại.
async function sayLimited(b: TBot, limitMs: number, text: string) {
  const o = (rt.supervisor as unknown as { o: { goalLimitMs?: number } }).o
  const was = o.goalLimitMs
  o.goalLimitMs = limitMs
  try { return await say(b, text) } finally { o.goalLimitMs = was }
}

test('hạn goal: hết giờ thì không còn vòng mới, thẻ ở trạng thái cuối; câu sau không làm goal sống lại, create_goal mới chạy được', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt hạn')
  pace(b, 1_500)
  await sayLimited(b, 4_000, 'đặt hạn')
  await until(() => lastGoal(b)?.state === 'timeout', 20_000)
  const card = lastGoal(b)!
  expect(card.round).toBeGreaterThanOrEqual(1)
  expect(card.round).toBeLessThan(10)
  // Vòng đang chạy được làm nốt bước của nó; sau đó không request nào tới model nữa.
  const n = await settle(b.tag, 4_500)
  expect(n).toBeLessThan(10)
  expect(goalPosts(b)).toHaveLength(1)
  expect(lastGoal(b)).toMatchObject({ state: 'timeout', round: card.round, maxRounds: 10 })
  // Câu kế tiếp của người dùng được trả lời nhưng goal không sống lại.
  const from = mock.requests.length
  await say(b, 'câu sau hết giờ')
  await until(() => mock.requests.slice(from).some(said('câu sau hết giờ')))
  expect(await settle(b.tag, 4_000)).toBe(n)
  expect(lastGoal(b)).toMatchObject({ state: 'timeout' })
  // Goal hết giờ không giữ chỗ: create_goal mới có thẻ mới và chạy vòng của nó.
  const tag2 = `${b.tag}-moi`
  setGoal(b, 'đặt hạn mới', 1, tag2)
  mock.script({ when: isRound(tag2), reply: { text: 'mới' } })
  await say(b, 'đặt hạn mới')
  await until(() => posts.some((c) => c.kind === 'goal' && c.objective === tag2))
  await until(() => roundsOf(tag2).length >= 1)
  expect(goalCards(b).filter((c) => c.objective === b.tag).at(-1)).toMatchObject({ state: 'timeout' })
}, 120_000)

test('hạn goal: goal xong trước hạn không bị đổi thành hết giờ', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt xong sớm', 2)
  pace(b, 150)
  await sayLimited(b, 5_000, 'đặt xong sớm')
  await until(() => lastGoal(b)?.state === 'exhausted')
  await sleep(6_000)
  expect(lastGoal(b)).toMatchObject({ state: 'exhausted', round: 2 })
  expect(goalCards(b).some((c) => c.state === 'timeout')).toBe(false)
  expect(await settle(b.tag, 1_500)).toBe(2)
}, 120_000)

test('hạn goal: đổi model (rotate) không đặt lại đồng hồ', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt xoay')
  pace(b, 1_000)
  const t0 = Date.now()
  await sayLimited(b, 8_000, 'đặt xoay')
  await until(() => roundsOf(b.tag).length >= 2)
  await sleep(3_000)
  await setModel(b, 'mock-b')
  await until(() => roundsOf(b.tag).some((r) => r.model === 'c1/mock-b'), 30_000)
  await until(() => lastGoal(b)?.state === 'timeout', 20_000)
  // Hết giờ tính từ lúc tạo (8s), không phải từ lúc xoay (>= 5s sau đó): xoay mà đặt lại thì sẽ không dưới 13s.
  expect(Date.now() - t0).toBeLessThan(11_500)
  const n = await settle(b.tag, 3_500)
  expect(lastGoal(b)).toMatchObject({ state: 'timeout' })
  expect(goalPosts(b)).toHaveLength(1)
  expect(await settle(b.tag, 1_500)).toBe(n)
}, 120_000)

test('rẽ nhánh (session.renew fork) lúc goal đang chạy: goal dừng, không sang phiên mới; phiên mới chỉ mang ghi chú và câu trả lời, rotated có forkMessageId', async () => {
  const b = await mkBot()
  setGoal(b, 'đặt rẽ nhánh')
  pace(b, 1_000)
  await say(b, 'đặt rẽ nhánh')
  await until(() => roundsOf(b.tag).length >= 1)
  const hub = (rt.supervisor as unknown as { o: { hub: { send(scope: string, m: unknown): boolean } } }).o.hub
  expect(hub.send('space:s1', { type: 'session.renew', botId: privateSession(b.botId), reason: 'fork', handoff: ['GHI_CHU_NHANH'], fallback: '', forkAnswer: 'CAU_TRA_LOI_NHANH', forkMessageId: 'm-nhanh', forkAt: new Date().toISOString() })).toBe(true)
  await until(async () => (await db.select().from(schema.chatSession).where(eq(schema.chatSession.threadId, b.threadId))).some((r) => r.reason === 'fork' && r.forkMessageId === 'm-nhanh'))
  const after = await settle(b.tag, 3_500)
  expect(lastGoal(b)).toMatchObject({ state: 'stopped' })
  expect(await settle(b.tag, 2_500)).toBe(after)
  const from = mock.requests.length
  await say(b, 'câu trong nhánh mới')
  await until(() => mock.requests.slice(from).some(said('câu trong nhánh mới')))
  const req = mock.requests.slice(from).find(said('câu trong nhánh mới'))!
  const hist = JSON.stringify(req.messages)
  expect(hist).toContain('Câu trả lời rẽ nhánh')
  expect(hist).toContain('CAU_TRA_LOI_NHANH')
  expect(hist).toContain('GHI_CHU_NHANH')
  expect(hist).not.toContain('<goal_round>')
  expect(hist).not.toContain('đặt rẽ nhánh')
}, 120_000)
