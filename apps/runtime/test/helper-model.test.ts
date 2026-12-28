// Model phụ của công ty (NC2): runtime gửi trường `helper` cho bridge, chỉ khi bot chạy bằng model công ty và model phụ còn dùng được.
import { mkdtempSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string
const sent: Array<Record<string, any>> = []
let seq = 0

const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })

/** Bot của space s1 với model đầu chuỗi là `provider/modelId`; chạy một lượt cho session mở, rồi gọi botUpdated và trả `helper` của tin bot.updated (và kiểm session.ensure cùng giá trị). */
async function helperOf(provider: string, modelId: string): Promise<unknown> {
  const n = ++seq, botId = `b${n}`, threadId = `th${n}`, runId = `r${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot${n}`, instructions: 'x', modelProvider: provider, modelId })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId })
  await rt.supervisor.prompt({ botId: privateSession(botId), runId, text: 'chào', mode: 'followup' })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]?.status === 'completed')
  const ensure = sent.find((m) => m.type === 'session.ensure' && m.botId === botId)!
  expect(ensure).toBeDefined()
  await rt.supervisor.botUpdated(botId)
  const upd = sent.find((m) => m.type === 'bot.updated' && m.botId === botId)!
  expect(upd).toBeDefined()
  expect(upd.helper).toEqual(ensure.helper)
  return upd.helper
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
  // c1: của công ty (spaceId null). c2: riêng của space s1.
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Công ty', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), authKind: 'api_key', models: ['re', 'x'] })
  await db.insert(schema.modelCredential).values({ id: 'c2', orgId: 'o1', ownerId: 'u1', spaceId: 's1', label: 'Riêng', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c2'), authKind: 'api_key', models: ['rieng'] })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'c1/re' })
  dataDir = mkdtempSync(join(tmpdir(), 'aris-helper-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { memoryReview: false } })
  // Hub không nằm trên Runtime: bắt tin qua hub của supervisor.
  const hub = (rt.supervisor as unknown as { o: { hub: { send: (scope: string, m: Record<string, any>) => unknown } } }).o.hub
  const send = hub.send.bind(hub)
  vi.spyOn(hub, 'send').mockImplementation((scope, m) => { sent.push(m); return send(scope, m) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('bot chạy bằng model công ty: helper là model phụ của công ty', async () => {
  expect(await helperOf('c1', 'x')).toBe('c1/re')
}, 120_000)

test('bot chạy bằng model riêng của space: helper là null', async () => {
  expect(await helperOf('c2', 'rieng')).toBeNull()
}, 120_000)

test('model phụ trỏ vào model không còn dùng được: helper là null', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: 'c1/da-het' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  try { expect(await helperOf('c1', 'x')).toBeNull() } finally {
    await db.update(schema.orgPolicy).set({ helperModel: 'c1/re' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  }
}, 120_000)

test('profile của runner có model phụ trong danh sách model', () => {
  const patch = readFileSync(join(dataDir, 'runners', 's1', 'dsh-home', 'profiles', 'aris-runner', 'cordis.patch.yml'), 'utf8')
  expect(patch).toContain('c1/re')
})

test('helperChanged: phiên đang mở nhận bot.updated có Model phụ mới, mỗi bot một lần, runner không bị tắt', async () => {
  expect(await helperOf('c1', 'x')).toBe('c1/re')
  const botId = `b${seq}`
  const pid = rt.supervisor.runnerOf('s1')?.pid
  expect(pid).toBeTypeOf('number')
  await db.update(schema.orgPolicy).set({ helperModel: 'c1/x' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  try {
    const from = sent.length
    await rt.supervisor.helperChanged('o1')
    const mine = sent.slice(from).filter((m) => m.type === 'bot.updated' && m.botId === botId)
    expect(mine).toHaveLength(1)
    expect(mine[0]!.helper).toBe('c1/x')
    expect(rt.supervisor.runnerOf('s1')?.pid).toBe(pid)
    // Tổ chức khác: không đẩy gì.
    const other = sent.length
    await rt.supervisor.helperChanged('o-khac')
    expect(sent.slice(other).filter((m) => m.type === 'bot.updated')).toHaveLength(0)
  } finally {
    await db.update(schema.orgPolicy).set({ helperModel: 'c1/re' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  }
}, 120_000)

/** Mở phiên của một bot mới; `change` chạy đúng lúc phiên đang mở (đã dựng session.ensure, runner chưa nhận). Trả các tin gửi cho phiên đó. */
async function openWhile(change: (botId: string) => Promise<unknown>, status = 'completed') {
  const n = ++seq, botId = `b${n}`, threadId = `th${n}`, runId = `r${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot${n}`, instructions: 'x', modelProvider: 'c1', modelId: 'x' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId, botId })
  const hub = (rt.supervisor as unknown as { o: { hub: { send: (scope: string, m: Record<string, any>) => boolean } } }).o.hub
  const pass = hub.send
  let changed: Promise<unknown> = Promise.resolve()
  hub.send = (scope, m) => {
    if (m.type !== 'session.ensure' || m.botId !== botId) return pass.call(hub, scope, m)
    changed = change(botId).finally(() => pass.call(hub, scope, m))
    return true
  }
  const from = sent.length
  try {
    await rt.supervisor.prompt({ botId: privateSession(botId), runId, text: 'chào', mode: 'followup' })
    await changed
  } finally { hub.send = pass }
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]?.status === status)
  if (status === 'failed') return []
  const all = sent.slice(from)
  const prompt = all.findIndex((m) => m.type === 'session.prompt' && m.botId === botId)
  expect(prompt).toBeGreaterThan(-1)
  // Chỉ tính tin tới trước lời nhắn: lượt đầu phải chạy bằng cấu hình mới.
  return all.slice(0, prompt).filter((m) => m.botId === botId)
}

test('đổi Model phụ đúng lúc phiên đang mở: phiên nhận Model phụ mới trước lượt đầu', async () => {
  try {
    const got = await openWhile(async () => {
      await db.update(schema.orgPolicy).set({ helperModel: 'c1/x' }).where(eq(schema.orgPolicy.orgId, 'o1'))
      await rt.supervisor.helperChanged('o1')
    })
    expect(got.find((m) => m.type === 'session.ensure')!.helper).toBe('c1/re')
    expect(got.filter((m) => m.type === 'bot.updated').at(-1)?.helper).toBe('c1/x')
  } finally {
    await db.update(schema.orgPolicy).set({ helperModel: 'c1/re' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  }
}, 120_000)

test.each([['một bot', true], ['cả công ty', false]])('tắt module (%s) đúng lúc phiên đang mở: phiên nhận bộ module mới và làm mới skill trước lượt đầu', async (_name, one) => {
  const got = await openWhile(async (botId) => {
    await db.insert(schema.botModule).values({ botId, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
    rt.modules.invalidate('o1')
    await rt.supervisor.modulesChanged('o1', one ? botId : undefined)
  })
  expect(got.find((m) => m.type === 'session.ensure')!.modules).toContain('tables')
  const modules = got.filter((m) => m.type === 'bot.updated').at(-1)?.modules
  expect(modules).toBeDefined()
  expect(modules).not.toContain('tables')
  expect(got.some((m) => m.type === 'skills.changed')).toBe(true)
}, 120_000)

test('tổ chức khác đổi Model phụ lúc phiên đang mở: không báo lại phiên', async () => {
  const got = await openWhile(() => rt.supervisor.helperChanged('o-khac'))
  expect(got.filter((m) => m.type === 'bot.updated')).toHaveLength(0)
}, 120_000)

type Inner = {
  live: Map<string, { closing?: Promise<void> }>
  retire(scopeId: string, l: unknown, before: () => Promise<boolean>): Promise<void>
  chainFields(...a: unknown[]): Promise<Record<string, unknown>>
  o: { modulesFor(botId: string): Promise<string[]>; hub: { send: (scope: string, m: Record<string, any>) => boolean } }
}
const inner = () => rt.supervisor as unknown as Inner
const setHelper = (ref: string) => db.update(schema.orgPolicy).set({ helperModel: ref }).where(eq(schema.orgPolicy.orgId, 'o1'))
const offTables = async (botId: string) => {
  await db.insert(schema.botModule).values({ botId, orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  rt.modules.invalidate('o1')
}
const updates = (from: number, botId: string) => sent.slice(from).filter((m) => m.type === 'bot.updated' && m.botId === botId)

/** Một lượt nữa ở thread của bot số `n`; trả các tin tới phiên trước lời nhắn của lượt này. */
async function nextTurn(n: number, tag: string) {
  const botId = `b${n}`, runId = `r${n}-${tag}`, from = sent.length
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: `th${n}`, botId })
  await rt.supervisor.prompt({ botId: privateSession(botId), runId, text: 'tiếp', mode: 'followup' })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, runId)))[0]?.status === 'completed')
  const all = sent.slice(from)
  const prompt = all.findIndex((m) => m.type === 'session.prompt' && m.runId === runId)
  expect(prompt).toBeGreaterThan(-1)
  return all.slice(0, prompt).filter((m) => m.botId === botId)
}

/** Runner của s1 mang dấu đang tắt trong lúc `during` chạy, rồi thôi tắt. */
async function whileAlmostClosing(during: () => Promise<unknown>) {
  const l = inner().live.get('space:s1')!
  let stay!: () => void
  const held = new Promise<boolean>((ok) => { stay = () => ok(false) })
  const closing = inner().retire('space:s1', l, () => held)
  const changed = during()
  await new Promise((x) => setTimeout(x, 200))
  stay()
  await closing
  expect(inner().live.get('space:s1')).toBe(l)
  return changed
}

test('runner định tắt rồi thôi: Model phụ đổi trong lúc đó vẫn tới phiên đang mở', async () => {
  await helperOf('c1', 'x')
  const botId = `b${seq}`, from = sent.length
  try {
    await whileAlmostClosing(async () => { await setHelper('c1/x'); await rt.supervisor.helperChanged('o1') })
    expect(updates(from, botId).at(-1)?.helper).toBe('c1/x')
  } finally { await setHelper('c1/re') }
}, 120_000)

test('runner định tắt rồi thôi: module tắt trong lúc đó vẫn tới phiên đang mở, và trả khoá phiên để huỷ thẻ', async () => {
  await helperOf('c1', 'x')
  const botId = `b${seq}`, from = sent.length
  const keys = await whileAlmostClosing(async () => { await offTables(botId); return rt.supervisor.modulesChanged('o1', botId) })
  expect(updates(from, botId).at(-1)?.modules).toBeDefined()
  expect(updates(from, botId).at(-1)!.modules).not.toContain('tables')
  expect(keys).toEqual([botId])
}, 120_000)

test('DB lỗi lúc báo Model phụ mới: lượt sau báo lại, báo được rồi thì thôi', async () => {
  await helperOf('c1', 'x')
  const n = seq, botId = `b${n}`, from = sent.length
  const spy = vi.spyOn(inner(), 'chainFields').mockRejectedValue(new Error('DB chập chờn'))
  try {
    await setHelper('c1/x')
    try { await rt.supervisor.helperChanged('o1') } finally { spy.mockRestore() }
    expect(updates(from, botId)).toHaveLength(0)
    expect((await nextTurn(n, 'a')).filter((m) => m.type === 'bot.updated').at(-1)?.helper).toBe('c1/x')
    expect((await nextTurn(n, 'b')).filter((m) => m.type === 'bot.updated')).toHaveLength(0)
  } finally { await setHelper('c1/re') }
}, 120_000)

test('DB lỗi lúc tra module: tin gửi đi thiếu trường modules thì lượt sau báo lại', async () => {
  await helperOf('c1', 'x')
  const n = seq, botId = `b${n}`
  await offTables(botId)
  const spy = vi.spyOn(inner().o, 'modulesFor').mockRejectedValue(new Error('DB chập chờn'))
  try { await rt.supervisor.modulesChanged('o1', botId) } finally { spy.mockRestore() }
  const got = await nextTurn(n, 'a')
  const modules = got.filter((m) => m.type === 'bot.updated').at(-1)?.modules
  expect(modules).toBeDefined()
  expect(modules).not.toContain('tables')
  expect(got.some((m) => m.type === 'skills.changed')).toBe(true)
}, 120_000)

test('DB lỗi đúng lúc báo lại cho phiên vừa mở: lượt đó hỏng, lượt sau nhận cấu hình mới và ghi chú đang chờ', async () => {
  const n = seq + 1
  let spy: { mockRestore(): void } | undefined
  try {
    await openWhile(async (botId) => {
      await rt.supervisor.inject(privateSession(botId), 'ghi chú chờ')
      await setHelper('c1/x')
      await rt.supervisor.helperChanged('o1')
      spy = vi.spyOn(inner(), 'chainFields').mockRejectedValue(new Error('DB chập chờn'))
    }, 'failed')
    spy!.mockRestore()
    const got = await nextTurn(n, 'a')
    expect(got.filter((m) => m.type === 'bot.updated').at(-1)?.helper).toBe('c1/x')
    // Phiên bridge còn giữ thì supervisor không được quên: không mở lại, và vẫn đóng được.
    expect(got.some((m) => m.type === 'session.ensure')).toBe(false)
    expect(got.map((m) => m.type).lastIndexOf('bot.updated')).toBeLessThan(got.findIndex((m) => m.type === 'session.inject' && m.text === 'ghi chú chờ'))
  } finally { spy?.mockRestore(); await setHelper('c1/re') }
}, 120_000)

test('hai lần báo chồng nhau: lần đọc cấu hình cũ gửi sau thì không đè lần mới', async () => {
  await helperOf('c1', 'x')
  const botId = `b${seq}`, real = inner().chainFields.bind(rt.supervisor)
  let go!: () => void, read!: () => void
  const held = new Promise<void>((ok) => { go = ok }), stale = new Promise<void>((ok) => { read = ok })
  const spy = vi.spyOn(inner(), 'chainFields').mockImplementationOnce(async (...a) => { const old = await real(...a); read(); await held; return old })
  try {
    const from = sent.length
    const first = rt.supervisor.botUpdated(botId)
    await stale
    await setHelper('c1/x')
    await rt.supervisor.botUpdated(botId)
    go()
    await first
    expect(updates(from, botId).map((m) => m.helper)).toEqual(['c1/x'])
  } finally { go(); spy.mockRestore(); await setHelper('c1/re') }
}, 120_000)

test('lượt tới lúc vòng báo Model phụ còn chưa tới bot của nó: lượt đó vẫn chạy cấu hình mới', async () => {
  await helperOf('c1', 'x')
  const n = seq, l = inner().live.get('space:s1')!
  let stay!: () => void
  const held = new Promise<boolean>((ok) => { stay = () => ok(false) })
  const closing = inner().retire('space:s1', l, () => held)
  try {
    await setHelper('c1/x')
    const spy = vi.spyOn(rt.supervisor, 'botUpdated')
    const loop = rt.supervisor.helperChanged('o1')
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    const turn = nextTurn(n, 'a')
    stay()
    await closing
    const got = await turn
    await loop
    expect(got.filter((m) => m.type === 'bot.updated').at(-1)?.helper).toBe('c1/x')
  } finally { stay(); await setHelper('c1/re') }
}, 120_000)

test('runner tắt thật lúc đổi Model phụ và module: hai lời gọi vẫn trả về, runtime không treo', async () => {
  await helperOf('c1', 'x')
  const botId = `b${seq}`, from = sent.length
  const closing = inner().retire('space:s1', inner().live.get('space:s1')!, async () => true)
  const changed = Promise.all([rt.supervisor.helperChanged('o1'), rt.supervisor.modulesChanged('o1', botId)])
  await closing
  expect((await changed)[1]).toEqual([])
  expect(updates(from, botId)).toHaveLength(0)
  expect(inner().live.has('space:s1')).toBe(false)
}, 60_000)
