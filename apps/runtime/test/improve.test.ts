import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, monthOf, createDb, getImprovement, newWrappedSpaceKey, openImprovement, recordBotVersion, runMigrations, saveImproveAnalysis, saveSkill, schema, spaceKeyOf, improveAad, seal, setRating, type Db } from '@aris/db'
import { BotImprover } from '../src/improve/analyze.ts'
import { improveRoutes } from '../src/improve/routes.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>, improver: BotImprover

type Reply = { content?: string }
let replies: Reply[] = []
const sent: Array<{ url: string; body: any }> = []
const fakeFetch = (async (url: string, init: RequestInit) => {
  sent.push({ url, body: JSON.parse(String(init.body)) })
  const r = replies.shift() ?? { content: 'không phải json' }
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }], usage: { prompt_tokens: 300, completion_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const good = JSON.stringify({
  diagnosis: [{ id: 'd1', title: 'Thiếu chính sách', explain: 'Bot không biết hoàn tiền', cause: 'instructions', evidence: ['rt1', 'lạ'] }],
  changes: [{ id: 'c1', target: { kind: 'instructions' }, after: 'Trả lời ngắn, nêu chính sách hoàn tiền', reason: 'Thêm', fixes: ['d1'] }],
})

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await sys.insert(schema.modelPrice).values({ orgId: 'o1', model: 'ds-chat', input: '1', output: '2' })
})
beforeEach(async () => {
  sent.length = 0; replies = []
  for (const tb of [schema.usageRecord, schema.botImprovement, schema.botRating, schema.thread, schema.botVersion, schema.bot]) await sys.delete(tb as never)
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr1/ds-chat' } })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan', instructions: 'Trả lời ngắn', modelProvider: 'cr1', modelId: 'ds-chat' })
  await recordBotVersion(sys, master, { botId: 'b1', by: 'system', source: 'initial' })
  improver = new BotImprover({ db: sys, master, fetch: fakeFetch, deepseekHosts: ['ds.test'] })
})
afterAll(async () => { await end?.(); await t?.drop() })

const down = async (comment = 'sai chính sách hoàn tiền') => {
  await sys.insert(schema.thread).values({ id: 't1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' }).onConflictDoNothing()
  await sys.insert(schema.run).values({ id: 'run1', orgId: 'o1', spaceId: 's1', threadId: 't1', botId: 'b1', userId: 'u1', status: 'completed' }).onConflictDoNothing()
  const m = (id: string, role: 'user' | 'bot', text: string, runId?: string) => sys.transaction((tx) => appendMessage(tx, master, { id, threadId: 't1', role, blocks: [{ type: 'text', text }], runId }))
  await m('m0', 'user', 'Gói Pro hoàn tiền không?'); await m('m1', 'bot', 'Không hoàn tiền.', 'run1')
  await setRating(sys, master, { target: { messageId: 'm1' }, rater: 'visitor:1', value: -1, comment, surface: 'web' })
  return (await sys.select().from(schema.botRating))[0]!.id
}
const open = async () => (await openImprovement(sys, master, { botId: 'b1', by: 'user:u1' })).id

test('phân tích thành công: lưu result, ghi usage bot_improve với bot_id bot:improve', async () => {
  const rid = await down()
  const id = await open()
  replies.push({ content: good.replace('rt1', rid) })
  await improver.run(id)
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.status).toBe('ready')
  expect(rec.result!.changes).toHaveLength(1)
  expect(rec.result!.diagnosis[0]!.evidence).toEqual([rid])
  expect(rec.inputs!.down).toHaveLength(1)
  // giá 1 / 2 USD mỗi triệu token; fake usage: 300 vào, 40 ra -> (300*1 + 40*2) = 380 micro USD
  expect(rec.costMicros).toBe(380)
  const rows = await sys.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'bot_improve'))
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every((x) => x.botId === 'bot:improve' && x.userId === 'u1')).toBe(true)
  expect(sent[0]!.body.messages[1].content).toContain(`<rating id="${rid}">`)
  expect(sent[0]!.body.messages[0].content).toContain('Bạn là trợ lý cải thiện bot của Aris.')
})

test('chưa có Model phụ → failed với lý do', async () => {
  await down()
  const id = await open()
  await sys.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  await improver.run(id)
  expect(await getImprovement(sys, master, id)).toMatchObject({ status: 'failed', error: 'Công ty chưa chọn Model phụ.' })
  expect(sent.length).toBe(0)
})

test('không có 👎/lỗi/lỗ hổng → ready, không gọi model', async () => {
  const id = await open()
  await improver.run(id)
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.status).toBe('ready'); expect(rec.result).toEqual({ diagnosis: [], changes: [] })
  expect(sent.length).toBe(0)
})

test('JSON hỏng hai lần → failed', async () => {
  await down()
  const id = await open()
  await improver.run(id)
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.status).toBe('failed'); expect(rec.error).toContain('Model phụ không trả lời được')
  expect(sent.length).toBe(2)
})

test('chạm trần ngân sách → failed "Vượt ngân sách", không gọi model', async () => {
  await down()
  const id = await open()
  await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'user', scopeId: 'u1', monthlyUsd: '0.000001' })
  const month = monthOf(new Date(), 'Asia/Ho_Chi_Minh')
  await sys.insert(schema.spendMonth).values({ orgId: 'o1', month, scope: 'user', scopeId: 'u1', usd: '0.01' }).onConflictDoUpdate({ target: [schema.spendMonth.orgId, schema.spendMonth.month, schema.spendMonth.scope, schema.spendMonth.scopeId], set: { usd: '0.01' } })
  await improver.run(id)
  await sys.delete(schema.budget); await sys.delete(schema.spendMonth)
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.status).toBe('failed'); expect(rec.error).toBe('Vượt ngân sách'); expect(sent.length).toBe(0)
})

test('lần thử lại gửi <previous_attempt> có ghi chú', async () => {
  const rid = await down()
  const id = await open()
  replies.push({ content: good.replace('rt1', rid) })
  await improver.run(id)
  // Giả lập vòng thử lại: attempt 2, đã chọn c1 (đã sửa tay), có ghi chú, quay về analyzing.
  await sys.execute(`update bot_improvement set status = 'analyzing', attempt = 2, note = 'giữ giọng thân thiện' where id = '${id}'`)
  const rec0 = (await sys.select().from(schema.botImprovement).where(eq(schema.botImprovement.id, id)))[0]!
  const key = await spaceKeyOf(sys, master, 's1')
  await sys.update(schema.botImprovement).set({ selection: seal(key, JSON.stringify([{ changeId: 'c1', after: 'Bản đã sửa tay' }]), improveAad(id, 'selection', 's1')) }).where(eq(schema.botImprovement.id, rec0.id))
  sent.length = 0
  replies.push({ content: good.replace('rt1', rid) })
  await improver.run(id)
  const user = sent[0]!.body.messages[1].content as string
  expect(user).toContain('<previous_attempt>'); expect(user).toContain('giữ giọng thân thiện'); expect(user).toContain('Bản đã sửa tay')
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.status).toBe('ready'); expect(rec.selection).toBeNull()
})

test('skill của người tạo sửa được, skill của người khác không; model đề xuất skill đó bị đổi thành diagnosis', async () => {
  const rid = await down()
  await sys.insert(schema.user).values({ id: 'u2', name: 'U2', email: 'u2@x.vn' }).onConflictDoNothing()
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'u2', orgId: 'o1', role: 'member' }]).onConflictDoNothing()
  const mk = (owner: string, name: string, body: string) => sys.transaction((tx) => saveSkill(tx, master, { spaceId: 's1', ownerUserId: owner, name, description: `mô tả ${name}`, body, source: 'manual' })).then((r) => r.id)
  const mine = await mk('u1', 'hoan-tien', 'THAN-CUA-TOI'), other = await mk('u2', 'giao-hang', 'THAN-NGUOI-KHAC')
  for (const k of [mine, other]) await sys.insert(schema.skillBot).values({ skillId: k, botId: 'b1', orgId: 'o1' })
  const id = await open()
  const change = (skillId: string) => ({ id: `c-${skillId}`, target: { kind: 'skill', skillId }, after: 'THAN-MOI', reason: 'r', fixes: [] })
  replies.push({ content: JSON.stringify({ diagnosis: [{ id: 'd1', title: 't', explain: 'e', cause: 'skill', evidence: [rid] }], changes: [change(mine), change(other)] }) })
  await improver.run(id)
  const user = sent[0]!.body.messages[1].content as string
  expect(user).toContain(`<skill id="${mine}" editable="true" name="hoan-tien">`); expect(user).toContain(`<skill id="${other}" editable="false" name="giao-hang">`)
  const rec = (await getImprovement(sys, master, id))!
  expect(rec.result!.changes.map((c) => c.target)).toEqual([{ kind: 'skill', skillId: mine }])
  expect(rec.result!.diagnosis.some((d) => d.explain.includes('Không có quyền sửa skill'))).toBe(true)
})

test('route /internal/improve/start trả 202 và chạy nền; id lạ 404', async () => {
  const rid = await down()
  const id = await open()
  replies.push({ content: good.replace('rt1', rid) })
  const app = new Hono().route('/internal/improve', improveRoutes({ db: sys, master, improver }))
  const r = await app.request('/internal/improve/start', { method: 'POST', body: JSON.stringify({ id }), headers: { 'content-type': 'application/json' } })
  expect(r.status).toBe(202); expect(await r.json()).toEqual({ ok: true })
  await improver.idle()
  expect((await getImprovement(sys, master, id))!.status).toBe('ready')
  const bad = await app.request('/internal/improve/start', { method: 'POST', body: JSON.stringify({ id: 'nope' }), headers: { 'content-type': 'application/json' } })
  expect(bad.status).toBe(404); expect(await bad.json()).toMatchObject({ code: 'NOT_FOUND' })
})

test('/start gọi lại khi phiên đang chạy: model chỉ bị gọi một lần', async () => {
  const rid = await down()
  const id = await open()
  replies.push({ content: good.replace('rt1', rid) })
  improver.start(id); improver.start(id)
  await improver.idle()
  expect(sent.length).toBe(1)
})

test('route: lỗi DB khi đọc phiên trả 500, không phải 404', async () => {
  const bad = { select() { throw new Error('db down') } } as never
  const app = new Hono().route('/i', improveRoutes({ db: bad, master, improver }))
  const r = await app.request('/i/start', { method: 'POST', body: JSON.stringify({ id: 'x' }), headers: { 'content-type': 'application/json' } })
  expect(r.status).toBe(500)
})
