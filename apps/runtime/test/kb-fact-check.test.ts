import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { addFacts, createDb, listFacts, newWrappedSpaceKey, queueFacts, runMigrations, schema, seal, updateFact, type Db, type KbHit } from '@aris/db'
import { KbFactChecker, keywordVerdict } from '../src/kb/fact-check.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, end: () => Promise<void>

const hit = (text: string, i = 1): KbHit => ({ chunkId: `ch${i}`, sourceId: 'src1', collectionId: 'K', title: 'Sổ tay', sourceKind: 'file', loc: { kind: 'page', page: i } as never, text, score: 1, via: 'lexical', similarity: null })

type Reply = { content?: string }
let replies: Reply[] = []
const sent: Array<{ body: any }> = []
const fakeFetch = (async (_u: string, init: RequestInit) => {
  sent.push({ body: JSON.parse(String(init.body)) })
  const r = replies.shift() ?? { content: 'không phải json' }
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: r.content } }], usage: { prompt_tokens: 300, completion_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch

let hits: KbHit[] = []
let beforeSearch: (() => Promise<void>) | null = null
const calls = { searchForCheck: async () => { await beforeSearch?.(); return hits } }
const mk = (now?: () => Date) => new KbFactChecker({ db: sys, master, fetch: fakeFetch, deepseekHosts: ['ds.test'], calls, now })
const verdict = (id: string, v: string, reason: string, used: number[] = []): Reply => ({ content: JSON.stringify({ verdict: v, reason, used }) })
const only = async () => (await listFacts(sys, master, 'K'))[0]!
const setHelper = (h: string | null) => sys.update(schema.orgPolicy).set({ helperModel: h }).where(eq(schema.orgPolicy.orgId, 'o1'))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; end = () => s.pool.end()
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'u1', label: 'DS', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k', 'model_credential:cr1'), models: ['ds-chat'] })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat', timezone: 'Asia/Ho_Chi_Minh' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr1/ds-chat', timezone: 'Asia/Ho_Chi_Minh' } })
  await sys.insert(schema.orgPolicy).values({ orgId: 'o2', timezone: 'Asia/Ho_Chi_Minh' }).onConflictDoNothing()
  await sys.insert(schema.kbCollection).values([
    { id: 'K', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Sổ tay', createdBy: 'u1' },
    { id: 'K2', orgId: 'o1', scope: 'space', spaceId: 's1', name: 'Quy trình', createdBy: 'u1' },
  ])
})
beforeEach(async () => {
  sent.length = 0; replies = []; hits = [hit('Thử việc 2 tháng với nhân viên văn phòng')]; beforeSearch = null
  await sys.delete(schema.kbFact); await sys.delete(schema.usageRecord)
  await setHelper('cr1/ds-chat')
})
afterAll(async () => { await end?.(); await t?.drop() })

const addQueued = async (cid = 'K', item = { question: 'Thử việc bao lâu?', expected: '2 tháng', keywords: ['thử việc'] }) => {
  const [id] = await addFacts(sys, master, { collectionId: cid, items: [item], by: 'u1' })
  await queueFacts(sys, { collectionId: cid, by: 'u1' })
  return id!
}

test('keywordVerdict ba mức và chấm thô', () => {
  const hs = [hit('Thử việc 2 tháng với nhân viên văn phòng')]
  expect(keywordVerdict(hs, '2 tháng', ['thử việc', '2 tháng']).status).toBe('covered')
  expect(keywordVerdict(hs, '', ['thử việc', 'lương thử việc 85%'])).toMatchObject({ status: 'partial', reason: expect.stringMatching(/Thiếu từ khoá/) })
  expect(keywordVerdict(hs, '', ['bảo hiểm']).status).toBe('missing')
  expect(keywordVerdict([], '', []).status).toBe('missing')
  expect(keywordVerdict(hs, '', []).reason).toMatch(/Chấm thô/)
  // không từ khoá: lấy từ của đáp án (>= 3 ký tự)
  expect(keywordVerdict(hs, 'thử việc', []).status).toBe('covered')
})

test('có Model phụ: verdict và evidence theo used, verdictBy model', async () => {
  hits = [hit('A', 1), hit('B', 2), hit('Thử việc 2 tháng', 3)]
  const id = await addQueued()
  replies.push(verdict(id, 'covered', 'Đoạn 3 nêu đủ.', [3, 9, 3, 1]))
  expect(await mk().tick()).toBe(1)
  const f = await only()
  expect(f).toMatchObject({ status: 'covered', verdictBy: 'model', reason: 'Đoạn 3 nêu đủ.' })
  expect(f.evidence.map((e) => e.chunkId)).toEqual(['ch3', 'ch1'])
  expect(JSON.stringify(sent[0]!.body)).toContain('<kb_results>')
  const u = await sys.select().from(schema.usageRecord)
  expect(u.some((r) => r.kind === 'kb_fact' && r.botId === 'kb:fact')).toBe(true)
})

test('Model phụ lỗi thì rơi về từ khoá', async () => {
  await addQueued()
  // 2 lần gọi, mỗi lần JSON hỏng (askModel tự thử lại một lần)
  expect(await mk().tick()).toBe(1)
  const f = await only()
  expect(f).toMatchObject({ status: 'covered', verdictBy: 'keywords' })
  expect(f.evidence).toHaveLength(1)
})

test('không có Model phụ: chấm theo từ khoá, không gọi model', async () => {
  await setHelper(null)
  await addQueued()
  await mk().tick()
  expect(sent).toHaveLength(0)
  expect(await only()).toMatchObject({ status: 'covered', verdictBy: 'keywords' })
})

test('mất chỗ giữ: không ghi đè kết quả', async () => {
  const id = await addQueued()
  replies.push(verdict(id, 'covered', 'ok', [1]))
  beforeSearch = async () => { await updateFact(sys, master, { id, question: 'Thử việc mấy tháng?' }) }
  await mk().tick()
  expect(await only()).toMatchObject({ status: 'unchecked', verdictBy: null, reason: null })
})

test('nightly: chỉ bộ có nguồn đổi sau lần kiểm cũ nhất, đúng 2 giờ địa phương, mỗi ngày một lần', async () => {
  const a = await addQueued('K'); const b = await addQueued('K2', { question: 'Q2', expected: '', keywords: [] })
  // chấm xong cả hai, rồi cho K có nguồn đổi sau đó
  await mk().tick()
  await sys.execute(sql`update kb_fact set checked_at = now() - interval '2 days'`)
  await sys.execute(sql`update kb_collection set sources_changed_at = now() - interval '1 day' where id = 'K'`)
  await sys.execute(sql`update kb_collection set sources_changed_at = now() - interval '5 days' where id = 'K2'`)
  const day = (h: number) => new Date(`2026-11-30T${String(h).padStart(2, '0')}:30:00+07:00`)
  const c = mk()
  expect(await c.nightly(day(1))).toBe(0)           // chưa tới giờ
  expect(await c.nightly(day(2))).toBe(1)           // chỉ K
  const status = async (cid: string) => (await listFacts(sys, master, cid))[0]!.status
  expect(await status('K')).toBe('queued'); expect(await status('K2')).not.toBe('queued')
  await sys.execute(sql`update kb_fact set status = 'covered' where id = ${a}`)
  expect(await c.nightly(day(2))).toBe(0)           // đã chạy hôm nay
  void b
})
