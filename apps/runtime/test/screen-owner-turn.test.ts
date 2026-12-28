// Màn hình của bot giữ tới hết lượt, nên MỌI đường kết thúc lượt phải tới onTurnEnd của Supervisor:
// lượt xong, lỗi, Dừng, sweep quá giờ, runner chết, runner bị tắt giữa lượt, gửi prompt lỗi, tắt runtime.
// Phiên giữ màn hình mà không nhả là kẹt cả bot.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { Activity } from '../src/computers/activity.ts'
import { privateSession, type SessionKey } from '../src/session-key.ts'

// Runner giả: chết được (gọi các hàm onExit) và dừng được.
const procs = vi.hoisted(() => ({ list: [] as Array<{ exits: Array<() => unknown>; stops: number }> }))
vi.mock('../src/runner-process.ts', () => ({
  spawnRunner: () => {
    const p = { pid: 4242, exits: [] as Array<() => unknown>, stops: 0, stop: async () => { p.stops++ }, logs: () => '', onExit: (cb: () => unknown) => { p.exits.push(cb) } }
    procs.list.push(p)
    return p
  },
}))
const { Supervisor } = await import('../src/supervisor.ts')

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const A = privateSession('b1'), C = privateSession('b2')

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  for (const [id, th] of [['b1', 'th1'], ['b2', 'th2']] as const) {
    await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: id, modelProvider: 'c1', modelId: 'mock-a' })
    await db.insert(schema.thread).values({ id: th, orgId: 'o1', spaceId: 's1', botId: id })
  }
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(() => { procs.list.length = 0 })

/** Các phiên đã được báo (không đếm số lần): runner chết hay tắt báo cả theo mục lượt lẫn theo phiên đã mở, nơi nhận phải chịu được báo lặp. */
const sessionsOf = (ended: SessionKey[]) => [...new Set(ended)].sort()

interface Over { computerIdOf?: () => Promise<string | null>; failPrompt?: boolean; idle?: (session: SessionKey) => Promise<void>; late?: Array<{ id: string; botId: string; session: SessionKey; spaceId: string }> }

function setup(over: Over = {}) {
  const ended: SessionKey[] = [], sent: Array<{ type: string; stop?: boolean }> = []
  /** Số con đang sống của từng phiên theo projector giả. */
  const live = new Map<SessionKey, number>()
  const hub = {
    url: 'ws://fake', connected: () => true,
    send: (_scope: string, m: { type: string }) => { sent.push(m); return !(over.failPrompt && m.type === 'session.prompt') },
    // hello và ensured tới ngay.
    waitFor: (_scope: string, pred: (m: { type: string; botId: string }) => boolean) => Promise.resolve(pred({ type: 'hello', botId: 'x' }) ? { type: 'hello' } : { type: 'ensured' }),
  }
  const projector = {
    failRun: async () => {}, activeRunIds: async () => new Set<string>(), failSubagentsOfSpace: async () => {}, isCancelRequested: () => false, marked: async () => {}, failRunningOfSpace: async () => {}, closeRunCards: async () => {},
    markCancelRequested: () => {}, stopGoals: async () => {}, liveSubagentsOfBot: (session: SessionKey) => live.get(session) ?? 0, failStaleSubagents: async () => 0,
    runningLongerThan: async () => over.late ?? [], overdueSubagents: () => [], hasLiveSubagentsInSpace: () => false,
    idle: over.idle ?? (async () => {}),
  }
  const activity = new Activity()
  const sup = new Supervisor({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-so-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
    hub: hub as never, projector: projector as never,
    activity, computerIdOf: over.computerIdOf ?? (async () => 'comp1'),
    onTurnEnd: (s) => { ended.push(s) },
  })
  const start = (session: SessionKey, runId: string) => sup.prompt({ botId: session, runId, text: 'xin chào', mode: 'followup' })
  const turnEnd = (session: SessionKey, runId: string, kind = 'completed') => sup.observe({ type: 'event.durable', botId: session, runId, eventType: 'turn/end', data: { reason: { kind } } }, 'space:s1')
  return { sup, ended, sent, start, turnEnd, activity, live }
}

test('lượt xong: báo đúng phiên, một lần', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  expect(ended).toEqual([])
  turnEnd(A, 'r1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('giữ máy cho bộ dọn vẫn như trước: có máy thì giữ tới hết lượt, nhả khi lượt xong', async () => {
  const { sup, activity, start, turnEnd } = setup()
  await start(A, 'r1')
  expect(activity.busy('comp1', 'b1')).toBe(true)
  turnEnd(A, 'r1')
  expect(activity.busy('comp1', 'b1')).toBe(false)
  await sup.stopAll()
})

test('lượt kết thúc trong lúc tra máy thì không giữ máy cho lượt đã hết', async () => {
  let open!: (id: string) => void
  const gate = new Promise<string>((r) => { open = r })
  const { sup, activity, ended, start } = setup({ computerIdOf: () => gate })
  const sending = start(A, 'r1')
  await new Promise((r) => setTimeout(r, 50))
  await sup.stopAll()
  expect(ended).toEqual([A])
  open('comp1')
  await sending
  expect(activity.busy('comp1', 'b1')).toBe(false)
  await sup.stopAll()
})

test('lượt lỗi cũng báo', async () => {
  const { sup, ended, start } = setup()
  await start(A, 'r1')
  sup.observe({ type: 'error', botId: A, runId: 'r1' }, 'space:s1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('bot chưa có máy lúc bắt đầu lượt (máy sandbox tạo lười ở lời gọi đầu tiên): lượt xong vẫn nhả màn hình', async () => {
  const { sup, ended, start, turnEnd } = setup({ computerIdOf: async () => null })
  await start(A, 'r1')
  turnEnd(A, 'r1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('tra máy lỗi lúc bắt đầu lượt cũng không làm mất việc nhả màn hình', async () => {
  const { sup, ended, start, turnEnd } = setup({ computerIdOf: async () => { throw new Error('db lỗi') } })
  await start(A, 'r1')
  turnEnd(A, 'r1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('runner mở lại lượt dưới cùng runId khi mục lượt đã đóng (cha được con đánh thức, vòng goal): lần kết thúc sau vẫn nhả', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  turnEnd(A, 'r1')
  expect(ended).toEqual([A])
  // Lượt mở lại dưới run cũ dùng màn hình rồi kết thúc: không có mục nào của lượt, vẫn phải báo.
  turnEnd(A, 'r1')
  expect(ended).toEqual([A, A])
  await sup.stopAll()
})

test('phiên còn lượt khác đang giữ dở thì lượt kia xong chưa nhả; lượt cuối xong mới nhả; phiên khác độc lập (bot chưa có máy cũng vậy)', async () => {
  const { sup, ended, start, turnEnd } = setup({ computerIdOf: async () => null })
  await start(A, 'r1')
  await start(A, 'r2')
  await start(C, 'r3')
  turnEnd(A, 'r1')
  expect(ended).toEqual([])
  turnEnd(C, 'r3')
  expect(ended).toEqual([C])
  turnEnd(A, 'r2')
  expect(ended).toEqual([C, A])
  await sup.stopAll()
})

test('Dừng: huỷ phiên đúng, màn hình nhả khi runner báo turn/end aborted của lượt', async () => {
  const { sup, ended, sent, start, turnEnd } = setup()
  await start(A, 'r1')
  await sup.cancel(A, { stop: true })
  expect(sent.find((m) => m.type === 'session.cancel')).toMatchObject({ stop: true })
  // Runner còn đang dừng lượt: chưa nhả, lời gọi dở trên Chromium chưa chắc đã xong.
  expect(ended).toEqual([])
  turnEnd(A, 'r1', 'aborted')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('sweep lượt quá giờ nhả màn hình, kể cả khi mục lượt đã đóng từ trước', async () => {
  const late = [{ id: 'r1', botId: 'b1', session: A, spaceId: 's1' }]
  const { sup, ended, start, turnEnd } = setup({ late })
  await start(A, 'r1')
  await sup.sweep()
  expect(ended).toEqual([A])
  // Lượt mở lại dưới cùng run (mục đã đóng) rồi treo: sweep vẫn nhả.
  await start(A, 'r1')
  turnEnd(A, 'r1')
  ended.length = 0
  await sup.sweep()
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('runner chết: nhả màn hình của mọi phiên đã mở trong runner, kể cả phiên không còn mục lượt', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  await start(C, 'r2')
  turnEnd(C, 'r2')
  expect(ended).toEqual([C])
  ended.length = 0
  expect(procs.list).toHaveLength(1)
  await procs.list[0]!.exits[0]!()
  expect(sessionsOf(ended)).toEqual([A, C].sort())
  await sup.stopAll()
})

test('runner bị tắt giữa lượt vì đổi model (retire): nhả màn hình, không đợi tới sweep', async () => {
  const { sup, ended, start } = setup()
  await start(A, 'r1')
  await sup.restartRunners('o1')
  expect(procs.list[0]!.stops).toBe(1)
  expect(sessionsOf(ended)).toEqual([A])
  await sup.stopAll()
})

test('gửi prompt lỗi (runner không còn kết nối): nhả màn hình, kể cả bot chưa có máy', async () => {
  const { sup, ended, start } = setup({ failPrompt: true, computerIdOf: async () => null })
  await start(A, 'r1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('lượt đã bị huỷ trước khi gửi (Dừng lúc runner còn khởi động): nhả màn hình, kể cả bot chưa có máy', async () => {
  await db.insert(schema.run).values({ id: 'rc1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'cancelled' })
  const { sup, ended, start } = setup({ computerIdOf: async () => null })
  await start(A, 'rc1')
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('tắt runtime (stopAll): nhả màn hình của mọi phiên đã mở, kể cả phiên không còn mục lượt', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  await start(C, 'r2')
  turnEnd(C, 'r2')
  ended.length = 0
  await sup.stopAll()
  expect(sessionsOf(ended)).toEqual([A, C].sort())
})

test('onTurnEnd ném lỗi không làm hỏng việc kết thúc lượt của các lượt khác', async () => {
  const calls: SessionKey[] = []
  const sup = new Supervisor({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-so-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
    hub: { url: 'ws://fake', connected: () => true, send: () => true, waitFor: (_s: string, pred: (m: { type: string; botId: string }) => boolean) => Promise.resolve(pred({ type: 'hello', botId: 'x' }) ? { type: 'hello' } : { type: 'ensured' }) } as never,
    projector: { failRun: async () => {}, failSubagentsOfSpace: async () => {}, isCancelRequested: () => false } as never,
    activity: new Activity(), computerIdOf: async () => 'comp1',
    onTurnEnd: (s) => { calls.push(s); throw new Error('nhả hỏng') },
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await sup.prompt({ botId: A, runId: 'r1', text: 'x', mode: 'followup' })
  await sup.prompt({ botId: C, runId: 'r2', text: 'x', mode: 'followup' })
  await sup.stopAll()
  expect(sessionsOf(calls)).toEqual([A, C].sort())
  vi.restoreAllMocks()
})

// ── Dừng khi phiên không còn mục lượt, con kết thúc ─────────────────────────

test('Dừng khi cha đã hết lượt (không còn mục lượt): cancel(stop) nhả ngay màn hình mà con có thể đang giữ', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  turnEnd(A, 'r1')
  ended.length = 0
  await sup.cancel(A, { stop: true })
  expect(ended).toEqual([A])
  await sup.stopAll()
})

test('huỷ không phải Dừng (quá giờ) không tự nhả khi phiên không còn mục lượt', async () => {
  const { sup, ended, start, turnEnd } = setup()
  await start(A, 'r1')
  turnEnd(A, 'r1')
  ended.length = 0
  await sup.cancel(A)
  expect(ended).toEqual([])
  await sup.stopAll()
})

// childEnded chỉ là lưới cho cửa sổ race của Dừng. Lượt do runner mở (cha được con đánh thức, vòng goal) không có mục lượt,
// nên "phiên không còn mục lượt" không có nghĩa là cha đang rảnh: nhả ở đó là nhả giữa lượt.
test('childEnded: phiên không có dấu Dừng, con cuối xong thì không nhả (lượt do runner mở không có mục lượt)', async () => {
  const f = setup()
  await f.start(A, 'r1')
  f.turnEnd(A, 'r1')
  f.ended.length = 0
  f.sup.childEnded(A)
  expect(f.ended).toEqual([])
  await f.sup.stopAll()
})

test('childEnded: phiên đã Dừng, con cuối xong thì nhả; còn mục lượt hoặc còn con khác thì không', async () => {
  const f = setup()
  await f.start(A, 'r1')
  await f.sup.cancel(A, { stop: true })
  // Còn mục lượt: chờ turn/end aborted của runner.
  f.sup.childEnded(A)
  expect(f.ended).toEqual([])
  f.turnEnd(A, 'r1', 'aborted')
  f.ended.length = 0
  f.live.set(A, 1)
  f.sup.childEnded(A)
  expect(f.ended).toEqual([])
  f.live.set(A, 0)
  f.sup.childEnded(A)
  expect(f.ended).toEqual([A])
  await f.sup.stopAll()
})

test('childEnded: sau Dừng có prompt mới thì dấu Dừng mất, con xong trong lượt mới không nhả', async () => {
  const f = setup()
  await f.start(A, 'r1')
  await f.sup.cancel(A, { stop: true })
  f.turnEnd(A, 'r1', 'aborted')
  await f.start(A, 'r2')
  f.turnEnd(A, 'r2')
  f.ended.length = 0
  f.sup.childEnded(A)
  expect(f.ended).toEqual([])
  await f.sup.stopAll()
})

test('childEnded: dấu Dừng mất khi runner chết, không nhả về sau và không phình', async () => {
  const f = setup()
  await f.start(A, 'r1')
  await f.sup.cancel(A, { stop: true })
  f.turnEnd(A, 'r1', 'aborted')
  await procs.list[0]!.exits[0]!()
  f.ended.length = 0
  f.sup.childEnded(A)
  expect(f.ended).toEqual([])
  expect((f.sup as unknown as { stopped: Set<unknown> }).stopped.size).toBe(0)
  await f.sup.stopAll()
})

test('Dừng phiên không có runner chạy không để lại dấu Dừng', async () => {
  const f = setup()
  await f.sup.cancel(C, { stop: true })
  expect((f.sup as unknown as { stopped: Set<unknown> }).stopped.size).toBe(0)
  await f.sup.stopAll()
})

// ── Lượt huỷ hay lỗi đóng mọi mục lượt của phiên ───────────────────────────

test('turn/end bị huỷ đóng mọi mục lượt của phiên, kể cả lượt cũ', async () => {
  const f = setup()
  await f.start(A, 'r-cu')
  await f.start(A, 'r-moi')
  f.turnEnd(A, 'r-moi', 'cancelled')
  expect(f.ended).toEqual([A])
  await f.sup.stopAll()
})

test('tin error đóng mọi mục lượt của phiên', async () => {
  const f = setup()
  await f.start(A, 'r-cu')
  await f.start(A, 'r-moi')
  f.sup.observe({ type: 'error', botId: A, runId: 'r-moi' }, 'space:s1')
  expect(f.ended).toEqual([A])
  await f.sup.stopAll()
})

test('turn/end hoàn thành của một lượt không đóng lượt khác của phiên', async () => {
  const f = setup()
  await f.start(A, 'r-a')
  await f.start(A, 'r-b')
  f.turnEnd(A, 'r-b')
  expect(f.ended).toEqual([])
  await f.sup.stopAll()
})

test('whenNoTurn chờ cả projector ghi xong kết thúc lượt: turn/end đóng mục lượt trước khi projector ghi trạng thái (dòng sổ ước tính đứng trước trong hàng)', async () => {
  let release!: () => void
  const projected = new Promise<void>((r) => { release = r })
  const f = setup({ idle: () => projected })
  await f.start(A, 'r-w')
  f.turnEnd(A, 'r-w', 'aborted')
  let done: boolean | undefined
  const waiting = f.sup.whenNoTurn(A, 5_000).then((v) => { done = v })
  await new Promise((r) => setTimeout(r, 150))
  expect(done).toBeUndefined()
  release()
  await waiting
  expect(done).toBe(true)
  // Projector kẹt quá hạn: báo còn lượt, không treo nơi gọi.
  const g = setup({ idle: () => new Promise(() => {}) })
  await g.start(C, 'r-x')
  g.turnEnd(C, 'r-x', 'aborted')
  expect(await g.sup.whenNoTurn(C, 200)).toBe(false)
  await f.sup.stopAll(); await g.sup.stopAll()
})
