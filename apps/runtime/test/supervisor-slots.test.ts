// Trần runner, trần lượt trong space, đỗ thẻ để nhường chỗ (GĐ 1, spec §6). Runner và hub giả: chỉ kiểm quyết định của supervisor.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { privateSession } from '../src/session-key.ts'

const stopped: number[] = []
/** Báo tiến trình runner tự thoát. */
const exits = new Map<number, () => void>()
let pid = 0
vi.mock('../src/runner-process.ts', () => ({
  spawnRunner: () => { const me = ++pid; return { pid: me, stop: async () => { stopped.push(me) }, logs: () => '', onExit: (cb: () => void) => { exits.set(me, cb) } } },
}))
const { Supervisor } = await import('../src/supervisor.ts')

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  for (const n of ['1', '2']) {
    await db.insert(schema.space).values({ id: `s${n}`, orgId: 'o1', name: `S${n}`, ownerId: 'u1' })
    await db.insert(schema.spaceKey).values({ spaceId: `s${n}`, orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, `s${n}`) })
    await db.insert(schema.bot).values({ id: `b${n}`, orgId: 'o1', spaceId: `s${n}`, ownerId: 'u1', name: `Bot ${n}`, modelProvider: 'c1', modelId: 'mock-a' })
    await db.insert(schema.thread).values({ id: `th${n}`, orgId: 'o1', spaceId: `s${n}`, botId: `b${n}` })
  }
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.approvalDecision); await db.delete(schema.run); stopped.length = 0 })

const newRun = (id: string, n: '1' | '2', o: Partial<typeof schema.run.$inferInsert> = {}) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: `s${n}`, threadId: `th${n}`, botId: `b${n}`, ...o })
const setStatus = (id: string, status: string) => db.update(schema.run).set({ status }).where(eq(schema.run.id, id))
const statusOf = async (id: string) => (await db.select({ s: schema.run.status }).from(schema.run).where(eq(schema.run.id, id)))[0]!.s
const WAIT = { timeout: 20_000 }
const settle = () => new Promise((r) => setTimeout(r, 300))

function setup(o: { maxRunners?: number; helloMs?: number; hasSideAsk?(): boolean; cancelCards?(): Promise<void>; cutTo?: 'failed' | 'parked'; parkAll?(p?: { only?: ReadonlySet<string> }): Promise<string[]> } = {}) {
  const prompts: string[] = []
  const hub = {
    url: 'ws://fake', connected: () => true,
    send: (_s: string, m: { type: string; runId?: string }) => { if (m.type === 'session.prompt') prompts.push(m.runId!); return true },
    waitFor: (_s: string, pred: (m: { type: string; botId: string }) => boolean) => {
      for (const botId of ['b1', 'b2']) if (pred({ type: 'ensured', botId })) return Promise.resolve({ type: 'ensured', botId })
      return new Promise((r) => { setTimeout(() => r({ type: 'hello' }), o.helloMs ?? 0) })
    },
  }
  const failed: string[] = []
  const projector = {
    marked: async () => {},
    failRunningOfSpace: async (_s: string, _e: string, _a: unknown, only: ReadonlySet<string>) => { for (const id of only) { failed.push(id); await setStatus(id, o.cutTo ?? 'failed') } },
    failRun: async (id: string) => { failed.push(id); await setStatus(id, 'failed') }, failSubagentsOfSpace: async () => {}, isCancelRequested: () => false, hasLiveSubagentsInSpace: () => false, hasRunningGoalInSpace: () => false, activeRunIds: async () => new Set((await db.select({ id: schema.run.id }).from(schema.run).where(inArray(schema.run.status, ['queued', 'running']))).map((r) => r.id)), runningLongerThan: async () => [], overdueSubagents: () => [],
  }
  const sup = new Supervisor({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-slots-')), gatewayUrl: 'http://gw', idleMs: 60 * 60_000, turnTimeoutMs: 60_000, hub: hub as never, projector: projector as never, ...o })
  const send = (runId: string, n: '1' | '2', mode: 'followup' | 'queue' = 'followup') => sup.prompt({ botId: privateSession(`b${n}`), runId, text: 'x', mode })
  /** Runner báo lượt xong. */
  const finish = async (runId: string, n: '1' | '2') => { await setStatus(runId, 'completed'); sup.observe({ type: 'event.durable', eventType: 'turn/end', botId: `b${n}`, runId }, `space:s${n}`); await sup.settled(privateSession(`b${n}`)) }
  return { sup, prompts, failed, send, finish }
}
type Fixture = ReturnType<typeof setup>

test('hết chỗ: tắt runner rảnh để space khác chạy', async () => {
  const f = setup({ maxRunners: 1 })
  await newRun('a', '1'); await f.send('a', '1'); await f.finish('a', '1')
  const first = f.sup.runnerOf('s1')!.pid
  await newRun('b', '2'); await f.send('b', '2')
  expect(f.prompts).toEqual(['a', 'b'])
  expect(stopped).toEqual([first])
  expect(f.sup.runnerOf('s1')).toBeUndefined()
  await f.sup.stopAll()
})

test('runner đang bận thì space sau xếp hàng, lượt xong là được chỗ', async () => {
  const f = setup({ maxRunners: 1 })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await newRun('b', '2')
  const waiting = f.send('b', '2')
  await settle()
  expect(f.prompts).toEqual(['a'])
  expect(stopped).toEqual([])
  await f.finish('a', '1'); await waiting
  expect(f.prompts).toEqual(['a', 'b'])
  await f.sup.stopAll()
})

test('mọi lượt của runner chỉ chờ thẻ đỗ được: dưới 10 phút giữ nguyên, đủ 10 phút thì đỗ rồi nhường chỗ', async () => {
  const parked: string[][] = []
  const f = setup({ maxRunners: 1, parkAll: async (p) => { const ids = [...p!.only!]; parked.push(ids); await db.update(schema.run).set({ status: 'parked' }).where(inArray(schema.run.id, ids)); return ids } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  const card = (minutesAgo: number) => ({ createdAt: new Date(Date.now() - minutesAgo * 60_000) })
  await db.insert(schema.approvalDecision).values({ id: 'd1', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'a', toolCallId: 'c', tool: 'shell', summary: 's', verdict: 'ask', source: 'mode', resumable: true, cardMessageId: 'm', ...card(9) })
  await newRun('b', '2')
  const waiting = f.send('b', '2')
  await settle()
  await f.sup.sweep()
  expect(parked).toEqual([])
  expect(f.prompts).toEqual(['a'])
  await db.update(schema.approvalDecision).set(card(11)).where(eq(schema.approvalDecision.id, 'd1'))
  await f.sup.sweep(); await waiting
  expect(parked).toEqual([['a']])
  expect(f.prompts).toEqual(['a', 'b'])
  await f.sup.stopAll()
})

test('space chạm 48 lượt: lượt sau xếp hàng, một lượt xong thì chạy', async () => {
  const f = setup()
  for (let i = 0; i < 48; i++) { await newRun(`r${i}`, '1', { status: 'running' }); await f.send(`r${i}`, '1') }
  await newRun('them', '1')
  await f.send('them', '1')
  expect(f.prompts).toHaveLength(48)
  expect(await statusOf('them')).toBe('waiting')
  // Hàng lượt của phiên chỉ gửi khi phiên không còn lượt khác: kết thúc cả 48 ở DB, runner mới báo một lượt.
  await db.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.status, 'running'))
  await f.finish('r0', '1')
  await vi.waitFor(() => expect(f.prompts.at(-1)).toBe('them'), WAIT)
  await f.sup.stopAll()
}, 60_000)

test('routine chờ sau thẻ đỗ được: 9 phút chưa đỗ, 11 phút đỗ thẻ và routine chạy', async () => {
  const parked: string[][] = []
  const f = setup({ parkAll: async (p) => { const ids = [...p!.only!]; parked.push(ids); await db.update(schema.run).set({ status: 'parked' }).where(inArray(schema.run.id, ids)); return ids } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await db.insert(schema.approvalDecision).values({ id: 'd1', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'a', toolCallId: 'c', tool: 'shell', summary: 's', verdict: 'ask', source: 'mode', resumable: true, cardMessageId: 'm' })
  await newRun('rt', '1', { trigger: 'routine', status: 'waiting' })
  await f.send('rt', '1', 'queue')
  await f.sup.sweep(Date.now() + 9 * 60_000)
  expect(parked).toEqual([])
  await f.sup.sweep(Date.now() + 11 * 60_000)
  expect(parked).toEqual([['a']])
  expect(f.prompts).toEqual(['a', 'rt'])
  await f.sup.stopAll()
})

test('routine bị thẻ chặn nhưng space còn lượt khác đang chạy: không đỗ, kẻo dừng runner làm mất lượt kia', async () => {
  const parked: string[][] = []
  const f = setup({ parkAll: async (p) => { parked.push([...p!.only!]); return [] } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await db.insert(schema.thread).values({ id: 'th1b', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u2' }).onConflictDoNothing()
  await newRun('khac', '1', { threadId: 'th1b', status: 'running' })
  await db.insert(schema.approvalDecision).values({ id: 'd1', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'a', toolCallId: 'c', tool: 'shell', summary: 's', verdict: 'ask', source: 'mode', resumable: true, cardMessageId: 'm' })
  await newRun('rt', '1', { trigger: 'routine', status: 'waiting' })
  await f.send('rt', '1', 'queue')
  await f.sup.sweep(Date.now() + 11 * 60_000)
  expect(parked).toEqual([])
  expect(f.sup.runnerOf('s1')).toBeDefined()
  await f.sup.stopAll()
})


/** Cho câu tra "phiên có đang bận" của hàng đợi chậm lại, để việc khác chen vào giữa lúc hàng đang xét. */
function slowBusyCheck(sup: InstanceType<typeof Supervisor>) {
  const s = sup as unknown as { runScope(k: string): Promise<unknown> }
  const real = s.runScope.bind(sup)
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  s.runScope = async (k) => { const x = await real(k); await gate; return x }
  return () => { s.runScope = real; open() }
}

test('khởi động xong đúng lúc hàng đang xét một lượt mới: lượt gửi lại không mất, chạy trước lượt mới, mỗi lượt một lần', async () => {
  const f = setup()
  await newRun('moi', '1', { status: 'waiting' }); await newRun('cu', '1', { status: 'waiting' })
  const go = slowBusyCheck(f.sup)
  const sent = f.send('moi', '1', 'queue')
  await settle()
  f.sup.requeue([{ botId: privateSession('b1'), runId: 'cu', text: 'x', mode: 'queue' }])
  go(); await sent
  await vi.waitFor(() => expect(f.prompts).toEqual(['cu']), WAIT)
  await f.finish('cu', '1')
  await vi.waitFor(() => expect(f.prompts).toEqual(['cu', 'moi']), WAIT)
  await f.finish('moi', '1'); await settle()
  expect(f.prompts).toEqual(['cu', 'moi'])
  await f.sup.stopAll()
}, 40_000)

test('tin tới lúc đang khởi động, phiên còn lượt cũ chờ gửi lại: lượt cũ chạy trước', async () => {
  const f = setup()
  await newRun('cu', '1', { status: 'waiting' }); await newRun('moi', '1')
  void f.sup.promptFromApi({ botId: privateSession('b1'), runId: 'moi', text: 'x', mode: 'followup' })
  await settle()
  f.sup.requeue([{ botId: privateSession('b1'), runId: 'cu', text: 'x', mode: 'queue' }])
  await vi.waitFor(() => expect(f.prompts).toEqual(['cu']), WAIT)
  await f.finish('cu', '1')
  await vi.waitFor(() => expect(f.prompts).toEqual(['cu', 'moi']), WAIT)
  await f.sup.stopAll()
}, 40_000)

test('lượt trong hàng chờ chỗ runner không giữ người gọi, vẫn là waiting, có chỗ thì chạy', async () => {
  const f = setup({ maxRunners: 1 })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await newRun('b', '2', { status: 'waiting' })
  const r = await Promise.race([f.send('b', '2', 'queue').then(() => 'xong'), new Promise((ok) => setTimeout(() => ok('kẹt'), 2_000))])
  expect(r).toBe('xong')
  expect(await statusOf('b')).toBe('waiting')
  await f.finish('a', '1')
  await vi.waitFor(() => expect(f.prompts).toEqual(['a', 'b']), { timeout: 20_000 })
  await f.sup.stopAll()
}, 40_000)

test('lượt trong hàng bị Dừng lúc chờ chỗ: chỗ được trả lại, không giữ mãi', async () => {
  const f = setup({ maxRunners: 1 })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await newRun('b', '2', { status: 'waiting' })
  void f.send('b', '2', 'queue'); await settle()
  await setStatus('b', 'cancelled')
  await f.finish('a', '1')
  await vi.waitFor(() => expect(f.sup.runnerOf('s1')).toBeUndefined(), { timeout: 20_000 })
  await newRun('a2', '1')
  await Promise.race([f.send('a2', '1'), new Promise((_, no) => setTimeout(() => no(new Error('kẹt chỗ')), 20_000))])
  expect(f.prompts).toEqual(['a', 'a2'])
  await f.sup.stopAll()
}, 60_000)

test('đang hỏi ngang thì runner không bị tắt để nhường chỗ', async () => {
  let asking = true
  const f = setup({ maxRunners: 1, hasSideAsk: () => asking })
  await newRun('a', '1'); await f.send('a', '1'); await f.finish('a', '1')
  await newRun('b', '2'); const waiting = f.send('b', '2')
  await new Promise((r) => setTimeout(r, 4_000))
  expect(stopped).toEqual([])
  asking = false
  await f.sup.sweep(); await waiting
  expect(f.prompts).toEqual(['a', 'b'])
  await f.sup.stopAll()
}, 40_000)

test('con vừa xong, bot chưa mở lại lượt: runner không bị tắt ngay', async () => {
  const f = setup({ maxRunners: 1 })
  await newRun('a', '1'); await f.send('a', '1'); await f.finish('a', '1')
  f.sup.observe({ type: 'subagent', botId: 'b1' }, 'space:s1')
  await newRun('b', '2'); void f.send('b', '2')
  await new Promise((r) => setTimeout(r, 4_000))
  expect(stopped).toEqual([])
  await f.sup.stopAll()
}, 40_000)

test('runner mở sẵn đang giữ chỗ cuối: người ở space khác gửi tin thì được nhường ngay', async () => {
  const f = setup({ maxRunners: 1, helloMs: 200 })
  const pre = f.sup.prewarm(privateSession('b1')).catch(() => {})
  await newRun('b', '2')
  await Promise.race([f.send('b', '2'), new Promise((_, no) => setTimeout(() => no(new Error('chờ quá lâu')), 15_000))])
  await pre
  expect(f.prompts).toEqual(['b'])
  await f.sup.stopAll()
}, 40_000)

test('thẻ được duyệt đúng lúc sắp đỗ để nhường chỗ: không đỗ được thì runner sống tiếp, lượt chạy nốt', async () => {
  // Người bấm duyệt sau khi supervisor đã chọn runner này và trước khi đỗ: parkAll không đỗ được gì.
  const f = setup({ maxRunners: 1, parkAll: async () => { await db.update(schema.approvalDecision).set({ verdict: 'allow' }); return [] } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await db.insert(schema.approvalDecision).values({ id: 'd1', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'a', toolCallId: 'c', tool: 'shell', summary: 's', verdict: 'ask', source: 'mode', resumable: true, cardMessageId: 'm', createdAt: new Date(Date.now() - 11 * 60_000) })
  await newRun('b', '2'); const waiting = f.send('b', '2')
  await settle()
  expect(stopped).toEqual([])
  expect(await statusOf('a')).toBe('running')
  await f.finish('a', '1'); await waiting
  expect(f.prompts).toEqual(['a', 'b'])
  await f.sup.stopAll()
}, 40_000)

test('runner bị tắt vì đổi model khi lượt đang chạy: lượt được báo lỗi ngay, không nằm running tới khi quá giờ', async () => {
  const f = setup()
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await f.sup.restartRunners('o1', 's1')
  expect(f.failed).toEqual(['a'])
  await f.sup.stopAll()
})

test.each([
  ['tắt để đổi model, lượt bị đánh lỗi', 'failed', (f: Fixture) => f.sup.restartRunners('o1', 's1')],
  ['chết bất ngờ, lượt bị đánh lỗi', 'failed', async () => { exits.get(pid)!() }],
  ['tắt để đổi model, lượt được đỗ', 'parked', (f: Fixture) => f.sup.restartRunners('o1', 's1')],
] as const)('runner %s: lượt kế trong hàng của phiên chạy ngay, một lần, không đợi vòng quét', async (_name, to, cut) => {
  const f = setup({ cutTo: to })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await newRun('b', '1', { status: 'waiting' })
  await f.send('b', '1', 'queue')
  expect(f.prompts).toEqual(['a'])
  await cut(f)
  await vi.waitFor(() => expect(f.prompts).toEqual(['a', 'b']), { timeout: 3_000 })
  expect(await statusOf('a')).toBe(to)
  await settle()
  expect(f.prompts).toEqual(['a', 'b'])
  await f.sup.stopAll()
})

test('tắt runtime khi có space đang chờ chỗ: không mở runner mới', async () => {
  let turnEnd = async () => {}
  // Tắt runtime đỗ lượt trước khi dọn: lượt đỗ xong báo hết lượt, đúng lúc runner của nó thành rảnh.
  const f = setup({ maxRunners: 1, parkAll: async () => { await turnEnd(); return ['a'] } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  await newRun('b', '2'); const waiting = f.send('b', '2'); await settle()
  const before = pid
  turnEnd = async () => { await f.finish('a', '1'); await new Promise((r) => setTimeout(r, 4_000)) }
  await f.sup.stopAll(); await settle()
  expect(pid).toBe(before)
  // Người đang chờ được trả về (không giữ việc tắt), lượt còn nguyên cho lần khởi động sau.
  expect(await Promise.race([waiting.then(() => 'xong'), new Promise((r) => setTimeout(() => r('kẹt'), 2_000))])).toBe('xong')
  expect(await statusOf('b')).toBe('queued')
  // Việc tới sau khi đã tắt cũng không được kẹt hay mở runner.
  await newRun('c', '2')
  expect(await Promise.race([f.send('c', '2').then(() => 'xong'), new Promise((r) => setTimeout(() => r('kẹt'), 2_000))])).toBe('xong')
  expect(pid).toBe(before)
}, 40_000)

test('runner chết trước khi kết nối trong lúc có tin mới cùng space: không rò chỗ', async () => {
  const f = setup({ maxRunners: 1, helloMs: 1_500 })
  await newRun('a', '1'); const first = f.send('a', '1'); await settle()
  await newRun('b', '2'); const second = f.send('b', '2'); await settle()
  // Runner của a chết, b lấy chỗ; tin thứ hai của space a nhập vào lần mở đang hỏng.
  exits.get(f.sup.runnerOf('s1')!.pid)!()
  void f.send('a', '1')
  await settle()
  expect((f.sup as unknown as { slots: { line: unknown[] } }).slots.line).toEqual([])
  await Promise.all([first, second])
  await f.sup.stopAll()
}, 40_000)

test('runner chết đúng lúc đang đỗ lượt mà đỗ không được: vẫn dọn trọn, lượt không kẹt running, chỗ được nhả', async () => {
  let die = () => {}
  const f = setup({ maxRunners: 1, parkAll: async () => { die(); return [] } })
  await newRun('a', '1'); await f.send('a', '1'); await setStatus('a', 'running')
  const first = f.sup.runnerOf('s1')!.pid
  die = () => exits.get(first)!()
  await db.insert(schema.approvalDecision).values({ id: 'd1', orgId: 'o1', spaceId: 's1', botId: 'b1', runId: 'a', toolCallId: 'c', tool: 'shell', summary: 's', verdict: 'ask', source: 'mode', resumable: true, cardMessageId: 'm', createdAt: new Date(Date.now() - 11 * 60_000) })
  await newRun('b', '2'); void f.send('b', '2')
  await vi.waitFor(() => expect(f.prompts).toEqual(['a', 'b']), { timeout: 10_000 })
  expect(f.sup.runnerOf('s1')).toBeUndefined()
  expect(await statusOf('a')).toBe('failed')
  await f.sup.stopAll()
}, 40_000)

test('runner cũ dọn xong muộn: không xoá hàng runner mà runner mới vừa ghi', async () => {
  const f = setup()
  const row = async () => (await db.select().from(schema.runner).where(eq(schema.runner.scopeId, 'space:s1')))[0]
  await newRun('a', '1'); await f.send('a', '1'); await f.finish('a', '1')
  let go!: () => void
  const gate = new Promise<void>((r) => { go = r })
  ;(f.sup as unknown as { o: { projector: { activeRunIds(): Promise<Set<string>> } } }).o.projector.activeRunIds = async () => { await gate; return new Set() }
  const cleaned = (exits.get(f.sup.runnerOf('s1')!.pid)! as () => unknown)()
  await newRun('b', '1'); await f.send('b', '1')
  const token = (await row())!.tokenHash
  go(); await cleaned
  expect((await row())?.tokenHash).toBe(token)
  await f.sup.stopAll()
}, 40_000)

test('hai hàng lượt cùng lỗi lúc gửi và giao việc sang nhau: không chờ vòng tròn, cả hai việc nối vẫn được xử lý', async () => {
  const f = setup()
  const o = (f.sup as unknown as { o: { hub: { waitFor(): Promise<unknown> }; projector: { failRun(id: string): Promise<void> } } }).o
  o.hub.waitFor = () => Promise.reject(new Error('runner không lên'))
  let entered = 0, both!: () => void
  const met = new Promise<void>((r) => { both = r })
  const next: Record<string, ['1' | '2', string]> = { a: ['2', 'a2'], b: ['1', 'b2'] }
  // Như lượt giao việc bị lỗi: nghe lượt kết thúc rồi xếp một lượt vào hàng của bot kia.
  o.projector.failRun = async (id) => {
    await setStatus(id, 'failed')
    const to = next[id]
    if (!to) return
    if (++entered === 2) both()
    await met
    await f.sup.prompt({ botId: privateSession(`b${to[0]}`), runId: to[1], text: 'x', mode: 'queue' }, { wait: false })
  }
  await newRun('a', '1', { status: 'waiting' }); await newRun('b', '2', { status: 'waiting' })
  await newRun('a2', '2', { status: 'waiting' }); await newRun('b2', '1', { status: 'waiting' })
  void f.send('a', '1', 'queue'); void f.send('b', '2', 'queue')
  await vi.waitFor(async () => expect([await statusOf('a2'), await statusOf('b2')]).toEqual(['failed', 'failed']), { timeout: 10_000 })
  await f.sup.stopAll()
}, 40_000)

test('runner chết và runner mới mở trong lúc sweep còn tra: không tắt nhầm, lượt mới và hàng runner còn nguyên', async () => {
  const f = setup()
  await newRun('a', '1'); await f.send('a', '1'); await f.finish('a', '1')
  const first = f.sup.runnerOf('s1')!.pid
  const o = (f.sup as unknown as { o: { hasWaitingCards?(spaceId: string): Promise<boolean> } }).o
  let swapped = false
  o.hasWaitingCards = async () => {
    if (swapped) return false
    swapped = true
    await (exits.get(first)! as () => unknown)()
    await newRun('b', '1'); await f.send('b', '1')
    return false
  }
  await f.sup.sweep(Date.now() + 2 * 60 * 60_000)
  expect(swapped).toBe(true)
  expect(await statusOf('b')).not.toBe('failed')
  expect(f.failed).toEqual([])
  expect(await db.select().from(schema.runner).where(eq(schema.runner.scopeId, 'space:s1'))).toHaveLength(1)
  expect(f.sup.runnerOf('s1')!.pid).not.toBe(first)
  await f.sup.stopAll()
}, 40_000)
