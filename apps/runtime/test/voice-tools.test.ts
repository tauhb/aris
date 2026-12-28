// Tool giọng (GĐ 6B): list_voices, create_speech — chọn giọng, trần ký tự mỗi lượt, tệp mp3 và thẻ tệp, sổ usage, không có khoá.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, readFile, runMigrations, schema, sealVoiceKey, setBudget, type Db } from '@aris/db'
import type { VoiceFetch } from '@aris/contracts/voice'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { CHILD_TOOLS, VOICE_TOOLS } from '../bridge/index.js'
import { classify } from '../src/approvals/classify.ts'
import { NO_VOICE_KEY, speechFileName, VoiceTools } from '../src/voice-tools.ts'

const master = randomBytes(32)
const KEY = 'sk-giong-runtime-4321'
let t: TestDatabase, db: Db, end: () => Promise<void>
const files: Array<{ session: string; runId?: string; f: { fileId: string; name: string; mime: string; size: number } }> = []
const sent: Array<{ url: string; body: string; auth: string | null }> = []
let status = 200
const fetchFake: VoiceFetch = async (url, init) => {
  sent.push({ url, body: String(init.body), auth: new Headers(init.headers).get('authorization') })
  if (status !== 200) return new Response('{}', { status })
  return new Response(new Uint8Array([0x49, 0x44, 0x33, 7, 7, 7]), { headers: { 'content-type': 'audio/mpeg' } })
}
const tools = () => new VoiceTools({ db, master, fetch: fetchFake, projector: { attachFile: async (session, runId, f) => { files.push({ session, runId, f }) } } })
let vt: VoiceTools
const call = (tool: 'voice.list' | 'voice.speak', args: Record<string, unknown> = {}, o: { botId?: string; scope?: string; runId?: string } = {}) =>
  vt.handleCall(`space:${o.scope ?? 's1'}`, { type: 'computer.call', callId: 'c', botId: o.botId ?? 'b1', runId: o.runId ?? 'r1', tool, args })

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values([{ id: 'u1', name: 'Lan', email: 'u1@x.vn' }])
  await db.insert(schema.organization).values([{ id: 'o1', name: 'An Phát', slug: 'o1' }])
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Nhóm', ownerId: 'u1' }])
  await db.insert(schema.spaceKey).values([{ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') }])
  await db.insert(schema.bot).values([{ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' }])
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.run).values([{ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' }, { id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' }])
  vt = tools()
})
afterAll(async () => { await end?.(); await t?.drop() })

test('tool cố định: không vào bot con; list_voices là đọc, create_speech là nội bộ (không duyệt)', () => {
  expect(VOICE_TOOLS.map((x: { name: string }) => x.name)).toEqual(['list_voices', 'create_speech'])
  expect(CHILD_TOOLS.has('create_speech')).toBe(false)
  expect(classify('list_voices')).toBe('read')
  expect(classify('create_speech')).toBe('internal')
})

test('không có khoá giọng: báo nhờ quản trị', async () => {
  expect(await call('voice.list')).toMatchObject({ ok: false, text: `[NO_VOICE] ${NO_VOICE_KEY}` })
  expect(await call('voice.speak', { text: 'Xin chào' })).toMatchObject({ ok: false, text: `[NO_VOICE] ${NO_VOICE_KEY}` })
  expect(await call('voice.list', {}, { scope: 's9' })).toMatchObject({ ok: false, text: expect.stringContaining('DENIED') })
})

test('list_voices: liệt kê giọng của khoá bot dùng được, đánh dấu giọng mặc định; không lộ khoá', async () => {
  await db.insert(schema.voiceCredential).values({
    id: 'k1', orgId: 'o1', ownerId: 'u1', label: 'Server giọng', kind: 'openai_compat', baseUrl: 'https://tts.vd.vn',
    apiKey: sealVoiceKey(master, 'k1', KEY), voices: [{ id: 'lan', name: 'Lan', language: 'vi' }, { id: 'minh', name: 'Minh' }],
  })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', voiceCredentialId: 'k1', voiceId: 'minh' })
  const r = await call('voice.list')
  expect(r.ok).toBe(true)
  expect(r.text).toContain('- Lan (voice: "lan", Server giọng · Tương thích OpenAI, vi)')
  expect(r.text).toContain('- Minh (voice: "minh", Server giọng · Tương thích OpenAI) — giọng mặc định của bạn')
  expect(r.text).not.toContain(KEY)
})

test('create_speech: giọng mặc định; tệp mp3 vào thread; sổ tts_create theo ký tự cho chủ bot', async () => {
  const r = await call('voice.speak', { text: 'Bản tin sáng nay.', filename: 'ban-tin-sang' })
  expect(r).toMatchObject({ ok: true })
  expect(r.text).toContain('"ban-tin-sang.mp3"')
  expect(sent.at(-1)!.url).toBe('https://tts.vd.vn/v1/audio/speech')
  expect(sent.at(-1)!.auth).toBe(`Bearer ${KEY}`)
  expect(JSON.parse(sent.at(-1)!.body)).toMatchObject({ voice: 'minh', input: 'Bản tin sáng nay.' })
  expect(files.at(-1)).toMatchObject({ session: 'b1', runId: 'r1', f: { name: 'ban-tin-sang.mp3', mime: 'audio/mpeg', size: 6 } })
  const f = await db.transaction((tx) => readFile(tx, master, files.at(-1)!.f.fileId))
  expect(f!.data.subarray(0, 3).toString()).toBe('ID3')
  const [u] = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'tts_create'))
  expect(u).toMatchObject({ units: 17, unit: 'char', userId: 'u1', botId: 'b1', runId: 'r1', model: 'openai_compat' })
})

test('create_speech: chọn giọng theo id hoặc tên; giọng lạ báo lỗi; quá 5.000 ký tự báo lỗi', async () => {
  await call('voice.speak', { text: 'Một', voice: 'LAN' })
  expect(JSON.parse(sent.at(-1)!.body).voice).toBe('lan')
  await call('voice.speak', { text: 'Hai', voice: 'Minh' })
  expect(JSON.parse(sent.at(-1)!.body).voice).toBe('minh')
  expect((await call('voice.speak', { text: 'Ba', voice: 'khong-co' })).text).toMatch(/^\[SPEECH_BAD_INPUT\] Không có giọng "khong-co"/)
  expect((await call('voice.speak', { text: 'x'.repeat(5001) })).text).toMatch(/^\[SPEECH_BAD_INPUT\] text tối đa 5\.000/)
  expect((await call('voice.speak', { text: '  ' })).text).toBe('[SPEECH_BAD_INPUT] thiếu text')
})

test('create_speech: trần 20.000 ký tự mỗi lượt, báo số còn lại; lượt khác không bị ảnh hưởng; lỗi hãng hoàn lại ký tự', async () => {
  const n = sent.length
  for (let i = 0; i < 3; i++) expect((await call('voice.speak', { text: 'a'.repeat(5000) }, { runId: 'r2' })).ok).toBe(true)
  status = 429
  const bad = await call('voice.speak', { text: 'a'.repeat(4000) }, { runId: 'r2' })
  expect(bad.text).toMatch(/^\[SPEECH_ERROR\] Khoá giọng đã hết hạn mức/)
  expect(bad.text).not.toContain(KEY)
  status = 200
  expect((await call('voice.speak', { text: 'a'.repeat(4000) }, { runId: 'r2' })).ok).toBe(true)
  const over = await call('voice.speak', { text: 'a'.repeat(1001) }, { runId: 'r2' })
  expect(over).toMatchObject({ ok: false, text: expect.stringContaining('lượt này còn 1.000 ký tự') })
  expect(sent.length).toBe(n + 5)
})

test('tên tệp: bỏ ký tự lạ, đuôi .mp3; trống thì theo giờ', () => {
  expect(speechFileName('../a/b:c.mp3')).toBe('..-a-b-c.mp3')
  expect(speechFileName('Lời chào tổng đài')).toBe('Lời chào tổng đài.mp3')
  expect(speechFileName('', new Date(2026, 10, 10, 8, 5))).toBe('giong-noi-20261110-0805.mp3')
  expect(speechFileName('..')).toMatch(/^giong-noi-\d{8}-\d{4}\.mp3$/)
})

/** NC15b: công ty có trần 1 USD và đã chi 2 USD trong tháng này. */
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)
async function hitCap() {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
}
async function liftCap() {
  await db.delete(schema.spendMonth).where(eq(schema.spendMonth.orgId, 'o1'))
  await db.delete(schema.budget).where(eq(schema.budget.orgId, 'o1'))
}

test('NC15b: chạm trần chi tiêu thì create_speech không gọi hãng giọng nói', async () => {
  await hitCap()
  try {
    const before = sent.length
    const r = await call('voice.speak', { text: 'Bản tin chiều nay.' })
    expect(r).toMatchObject({ ok: false, text: '[BUDGET] Đã chạm trần chi tiêu.' })
    expect(sent.length).toBe(before)
  } finally { await liftCap() }
})
