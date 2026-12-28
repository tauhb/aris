import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, newWrappedSpaceKey, runMigrations, schema, seal, unwrapSpaceKey, type Db } from '@aris/db'
import { PROACTIVE_SYSTEM_FIRST, VERIFY_SYSTEM_FIRST, HIGHLIGHT_SYSTEM_FIRST } from '../src/proactive/prompt.ts'
import { ProactiveNightly, type ProactiveDeps } from '../src/proactive/nightly.ts'

const master = randomBytes(32)
// 03:40 ngày 27/11 giờ Việt Nam; "hôm qua" là 26/11.
const NOW = new Date('2026-11-26T20:40:00Z')
let t: TestDatabase, db: Db, end: () => Promise<void>
let thId = '', runY = ''

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat', proactiveEnabled: true })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.userProfile).values([{ userId: 'u1', orgId: 'o1', timezone: 'Asia/Ho_Chi_Minh' }, { userId: 'u2', orgId: 'o1', timezone: 'Asia/Ho_Chi_Minh' }])
  await db.insert(schema.space).values([
    { id: 's1', orgId: 'o1', name: 'Cá nhân 1', ownerId: 'u1', isPersonal: true }, { id: 's2', orgId: 'o1', name: 'Cá nhân 2', ownerId: 'u2', isPersonal: true },
  ])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }, { spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's2') }])
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' },
    { id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u2', name: 'Bảo', modelProvider: 'cr1', modelId: 'ds-chat' },
  ])
  const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' }).returning()
  thId = th!.id
  const say = async (role: 'user' | 'bot', text: string, runId: string | null, at: Date) => {
    const m = await appendMessage(db as never, master, { threadId: thId, role, blocks: [{ type: 'text', text }], ...(runId ? { runId } : {}) } as never)
    await db.update(schema.message).set({ createdAt: at }).where(eq(schema.message.id, m.id))
    return m.id
  }
  mT = await say('user', 'anh Tuấn bên Thành Đạt hẹn cuối tháng này ký bản bảo trì, nhớ nhắc anh ấy', null, new Date('2026-11-25T03:00:00Z'))
  const [r] = await db.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', threadId: thId, botId: 'b1', userId: 'u1', status: 'done', createdAt: new Date('2026-11-26T05:00:00Z') }).returning()
  runY = r!.id
  await say('bot', 'Đã trả lời khách hàng xong', runY, new Date('2026-11-26T05:01:00Z'))
})
afterAll(async () => { await end(); await t?.drop() })

let mT = ''
const sent: Array<{ sys: string; all: string }> = []
let verdictPass = true, writeBroken = false, wrongBot = false
const reply = (body: any) => {
  const sys = String(body.messages[0].content)
  sent.push({ sys, all: JSON.stringify(body.messages) })
  if (sys.startsWith(PROACTIVE_SYSTEM_FIRST)) return writeBroken ? 'không phải json' : JSON.stringify({ suggestions: [
    { botId: 'b1', title: 'Nhắc khách Thành Đạt ký hợp đồng bảo trì', draft: 'Soạn tin nhắc anh Tuấn', evidence: [{ kind: 'message', sourceId: mT, quote: 'hẹn cuối tháng này ký bản bảo trì' }] },
    { botId: 'b1', title: 'Gửi báo giá giảm 20%', draft: 'x', evidence: [{ kind: 'message', sourceId: mT, quote: 'khách đồng ý giảm 20%' }] },
  ] })
  if (sys.startsWith(VERIFY_SYSTEM_FIRST)) return JSON.stringify({ verdicts: [{ index: 0, pass: verdictPass, reason: 'có căn cứ' }] })
  if (sys.startsWith(HIGHLIGHT_SYSTEM_FIRST)) return JSON.stringify({ highlights: [
    { text: 'Trả lời khách', botId: wrongBot ? 'b2' : 'b1', threadId: thId, runId: runY, minutesSaved: 30, why: 'tự trả lời mất 30 phút' },
    { text: 'bịa', botId: 'b1', threadId: 'khong-co', runId: 'khong-co', minutesSaved: 60, why: 'x' },
  ] })
  return '{}'
}
const fakeFetch = (async (_url: string, init: RequestInit) => {
  const text = reply(JSON.parse(String(init.body)))
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 300, completion_tokens: 20 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const deps = (over: Partial<ProactiveDeps> = {}): ProactiveDeps => ({ db, master, fetch: fakeFetch, redactModel: async () => (x) => x, log: () => {}, ...over })
const only = async (userId: string) => {
  await db.delete(schema.proactivePref)
  await db.insert(schema.proactivePref).values({ userId: userId === 'u1' ? 'u2' : 'u1', orgId: 'o1', enabled: false })
}
const night = (u = 'u1') => db.select().from(schema.proactiveNight).where(eq(schema.proactiveNight.userId, u)).then((r) => r[0])
const report = (u = 'u1') => db.select().from(schema.dailyReport).where(eq(schema.dailyReport.userId, u)).then((r) => r[0])

beforeEach(async () => {
  sent.length = 0; verdictPass = true; writeBroken = false; wrongBot = false
  for (const tb of [schema.proactiveNight, schema.dailyReport, schema.assistantSuggestion, schema.notification, schema.usageRecord, schema.budget, schema.spendMonth, schema.proactivePref]) await db.delete(tb)
  await db.update(schema.orgPolicy).set({ helperModel: 'cr1/ds-chat' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  await only('u1')
})

test('đêm đủ ba lượt: lưu một đề xuất có căn cứ, báo cáo ngày, usage proactive của người nhận, bản tin sáng; chạy lại không gọi model', async () => {
  await new ProactiveNightly(deps()).run({ now: NOW })
  const sug = await db.select().from(schema.assistantSuggestion)
  expect(sug.map((s) => s.title)).toEqual(['Nhắc khách Thành Đạt ký hợp đồng bảo trì'])
  // Đề xuất bịa bị code loại: model kiểm chỉ nhận một đề xuất.
  expect(sent.map((s) => s.sys.slice(0, 20))).toHaveLength(3)
  const rep = await report()
  expect(rep!.day).toBe('2026-11-26')
  const body = rep!.body as { runs: Array<{ runs: number }>; highlights: Array<{ text: string }> }
  expect(body.runs[0]!.runs).toBe(1)
  expect(body.highlights.map((h) => h.text)).toEqual(['Trả lời khách'])
  expect(await night()).toMatchObject({ state: 'done', turns: 3 })
  const usage = await db.select().from(schema.usageRecord)
  expect(usage.length).toBe(3)
  for (const u of usage) expect([u.kind, u.userId]).toEqual(['proactive', 'u1'])
  const n = (await db.select().from(schema.notification)).filter((x) => x.type === 'today.briefing')
  expect(n).toHaveLength(1)
  expect(n[0]).toMatchObject({ type: 'today.briefing', link: '/app/today', dedupeKey: 'today:u1:2026-11-27', userId: 'u1' })
  const calls = sent.length
  await new ProactiveNightly(deps()).run({ now: NOW })
  expect(sent.length).toBe(calls)
})

test('model kiểm cho pass false: không lưu đề xuất, báo cáo vẫn lưu', async () => {
  verdictPass = false
  await new ProactiveNightly(deps()).run({ now: NOW })
  expect(await db.select().from(schema.assistantSuggestion)).toHaveLength(0)
  expect(await report()).toBeTruthy()
  expect(await night()).toMatchObject({ state: 'done' })
})

test('người đã chạm trần: skipped_budget, không gọi model, không thông báo, báo cáo số liệu vẫn lưu và không có highlights', async () => {
  await db.insert(schema.budget).values({ orgId: 'o1', scope: 'user', scopeId: 'u1', monthlyUsd: '1.000000' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope: 'user', scopeId: 'u1', usd: '5.000000' })
  await new ProactiveNightly(deps()).run({ now: NOW })
  expect(await night()).toMatchObject({ state: 'skipped_budget' })
  expect(sent).toHaveLength(0)
  expect((await db.select().from(schema.notification)).filter((x) => x.type === 'today.briefing')).toHaveLength(0)
  const body = (await report())!.body as { runs: Array<{ runs: number }>; highlights?: unknown }
  expect(body.runs[0]!.runs).toBe(1)
  expect(body.highlights).toBeUndefined()
})

test('lượt viết trả JSON hỏng: failed có lý do, báo cáo số liệu vẫn lưu', async () => {
  writeBroken = true
  await new ProactiveNightly(deps()).run({ now: NOW })
  const n = await night()
  expect(n!.state).toBe('failed')
  expect(n!.note).toMatch(/^viết: /)
  expect(await report()).toBeTruthy()
})

test('chưa có model phụ: không gọi model, failed với ghi chú', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  await new ProactiveNightly(deps()).run({ now: NOW })
  expect(sent).toHaveLength(0)
  expect(await night()).toMatchObject({ state: 'failed', note: 'chưa có model phụ' })
})

test('không có nguồn và không có lượt hôm qua: bỏ lượt viết và lượt tóm tắt, không gửi thông báo', async () => {
  await only('u2')
  await new ProactiveNightly(deps()).run({ now: NOW })
  expect(sent).toHaveLength(0)
  expect(await night('u2')).toMatchObject({ state: 'done', turns: 0 })
  expect((await db.select().from(schema.notification)).filter((x) => x.type === 'today.briefing')).toHaveLength(0)
  expect(await report('u2')).toBeTruthy()
})

test('chỉ có 2 mục Theo dõi, không có gì khác: vẫn gửi bản tin, thân có "2 mục theo dõi"', async () => {
  await only('u2')
  await db.insert(schema.routine).values({ id: 'rw1', orgId: 'o1', spaceId: 's2', botId: 'b2', name: 'w', instruction: seal(unwrapSpaceKey(master, (await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's2')))[0]!.wrappedKey, 's2'), 'x', 'routine:rw1:s2'), trigger: { kind: 'schedule', every: 'hour' }, timezone: 'Asia/Ho_Chi_Minh', createdBy: 'user:u2', userId: 'u2', kind: 'watch_account' })
  try {
    await db.insert(schema.watchItem).values([
      { orgId: 'o1', spaceId: 's2', userId: 'u2', routineId: 'rw1', botId: 'b2', title: 'Thư A', summary: 'a', dedupeKey: 'a' },
      { orgId: 'o1', spaceId: 's2', userId: 'u2', routineId: 'rw1', botId: 'b2', title: 'Thư B', summary: 'b', dedupeKey: 'b' },
      { orgId: 'o1', spaceId: 's2', userId: 'u2', routineId: 'rw1', botId: 'b2', title: 'Thư C đã xong', summary: 'c', state: 'done', dedupeKey: 'c' },
    ])
    await new ProactiveNightly(deps()).run({ now: NOW })
    const b = (await db.select().from(schema.notification)).filter((x) => x.type === 'today.briefing')
    expect(b).toHaveLength(1)
    expect(b[0]!.body).toContain('2 mục theo dõi')
    expect(b[0]!.body).not.toContain('3 mục')
  } finally { await db.delete(schema.watchItem); await db.delete(schema.routine).where(eq(schema.routine.id, 'rw1')) }
})

test('nhận lại đêm running cũ giữ nguyên turns: job chỉ thêm được một lượt, trần 3 không bị vượt', async () => {
  await db.insert(schema.proactiveNight).values({ orgId: 'o1', userId: 'u1', night: '2026-11-27', state: 'running', turns: 2, note: 'cũ', updatedAt: new Date(NOW.getTime() - 2 * 3_600_000) })
  await new ProactiveNightly(deps()).run({ now: NOW })
  // Lượt viết là lượt thứ 3; lượt kiểm (4) và tóm tắt (5) vượt trần nên bị bỏ.
  expect(sent).toHaveLength(1)
  expect(await night()).toMatchObject({ state: 'done', turns: 3 })
  expect(await db.select().from(schema.assistantSuggestion)).toHaveLength(0)
})

test('bản tin sáng lỗi chỉ ghi nhật ký: đêm đã xong vẫn là done với đủ số lượt', async () => {
  await db.execute(sql`ALTER TABLE notification RENAME TO notification_tam`)
  const logs: string[] = []
  try {
    await new ProactiveNightly(deps({ log: (l) => logs.push(l) })).run({ now: NOW })
  } finally { await db.execute(sql`ALTER TABLE notification_tam RENAME TO notification`) }
  expect(await night()).toMatchObject({ state: 'done', turns: 3 })
  expect(await report()).toBeTruthy()
  expect(logs.some((l) => l.includes('bản tin sáng lỗi'))).toBe(true)
})

test('điểm nổi bật: botId lấy từ lượt thật theo runId, không tin botId model trả', async () => {
  wrongBot = true
  await new ProactiveNightly(deps()).run({ now: NOW })
  const body = (await report())!.body as { highlights: Array<{ text: string; botId: string }> }
  expect(body.highlights).toEqual([expect.objectContaining({ text: 'Trả lời khách', botId: 'b1' })])
})

test('GĐ 3 đợt 4: lượt mật không vào số liệu và không gửi chữ cho model phụ, kể cả khi trong ngày chỉ có lượt mật', async () => {
  const at = new Date('2026-11-26T05:00:00Z')
  const seed = async (userId: string, spaceId: string, botId: string, runId: string) => {
    const [th] = await db.insert(schema.thread).values({ orgId: 'o1', spaceId, botId, userId, kind: 'sealed' }).returning()
    await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId, threadId: th!.id, botId, userId, status: 'done', createdAt: at })
    await appendMessage(db as never, master, { threadId: th!.id, role: 'bot', runId, blocks: [{ type: 'text', text: `DẤU-MẬT của ${userId}` }] } as never)
    return th!.id
  }
  const ids = [await seed('u1', 's1', 'b1', 'run-mat-u1'), await seed('u2', 's2', 'b2', 'run-mat-u2')]
  try {
    await new ProactiveNightly(deps()).run({ now: NOW })
    expect(((await report())!.body as { runs: Array<{ runs: number }> }).runs.map((x) => x.runs)).toEqual([1])
    expect(sent.map((x) => x.all).join()).not.toContain('DẤU-MẬT')
    expect(sent.map((x) => x.all).join()).not.toContain('run-mat')
    sent.length = 0
    await only('u2')
    await db.delete(schema.proactiveNight)
    await db.delete(schema.dailyReport)
    await new ProactiveNightly(deps()).run({ now: NOW })
    expect(sent).toHaveLength(0)
    expect(((await report('u2'))!.body as { runs: unknown[] }).runs).toEqual([])
  } finally { for (const id of ids) await db.delete(schema.thread).where(eq(schema.thread.id, id)) }
})
