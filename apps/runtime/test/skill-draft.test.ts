import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, putSecret, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { draftSkill, fallbackSkillDraft, skillDraftPrompt } from '../src/skill-draft.ts'
import type { HelperDeps } from '../src/helper-model.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, msgId = ''
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'lan' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'cr1', orgId: 'o1', ownerId: 'lan', label: 'DeepSeek', baseUrl: 'http://ds.test/v1', apiKey: seal(master, 'k-ds', 'model_credential:cr1'), models: ['ds-chat'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'lan', name: 'Tín', modelProvider: 'cr1', modelId: 'ds-chat' })
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', helperModel: 'cr1/ds-chat' }).onConflictDoUpdate({ target: schema.orgPolicy.orgId, set: { helperModel: 'cr1/ds-chat' } })
  await db.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'tau-bi-mat-2026', createdBy: 'lan' }))
  const [th] = await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'bot', userId: 'lan' } as never).returning()
  await db.transaction(async (tx) => {
    await appendMessage(tx, master, { threadId: th!.id, role: 'user', blocks: [{ type: 'text', text: 'Làm báo cáo doanh thu tuần cho chị Hạnh' }], authorId: 'lan' })
    msgId = (await appendMessage(tx, master, { threadId: th!.id, role: 'bot', blocks: [{ type: 'text', text: 'Đã mở file doanh-thu.xlsx và tổng hợp.' }] })).id
  })
})
afterAll(async () => { await end(); await t?.drop() })

let content = ''
const sent: Array<{ url: string; body: any }> = []
const fakeFetch = (async (url: string, init: RequestInit) => {
  sent.push({ url, body: JSON.parse(String(init.body)) })
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 400, completion_tokens: 60 } }), { status: 200, headers: { 'content-type': 'application/json' } })
}) as unknown as typeof fetch
const deps = (over: Partial<HelperDeps & { timeoutMs: number }> = {}) => ({ db, master, fetch: fakeFetch, deepseekHosts: ['ds.test'], ...over })
const p = () => ({ orgId: 'o1', spaceId: 's1', botId: 'b1', threadId: 'th1', messageId: msgId, userId: 'lan' })
beforeEach(async () => {
  sent.length = 0
  await db.update(schema.orgPolicy).set({ helperModel: 'cr1/ds-chat' }).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('Model phụ trả JSON đúng: source helper, usage skill_draft ghi bot:skill-draft', async () => {
  content = JSON.stringify({ name: 'bao-cao-doanh-thu', description: 'Dùng khi cần báo cáo doanh thu tuần.', body: '1. Mở {tệp doanh thu}.\n2. Tổng hợp theo {nhóm}.' })
  const r = await draftSkill(deps(), p())
  expect(r.source).toBe('helper'); expect(r.draft.name).toBe('bao-cao-doanh-thu')
  const body = JSON.stringify(sent[0]!.body)
  expect(body).toContain('Bạn soạn nháp skill cho Aris.'); expect(body).toContain('<chat>'); expect(body).toContain('doanh thu tuần')
  const rows = await db.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'skill_draft'))
  expect(rows).toHaveLength(1); expect(rows[0]!.botId).toBe('bot:skill-draft'); expect(rows[0]!.userId).toBe('lan')
})

test('JSON có khoá sk-… thì dự phòng', async () => {
  content = JSON.stringify({ name: 'goi-api', description: 'Gọi API.', body: 'Dùng khoá sk-abc123abc123abc123abc123abc123 để gọi.' })
  const r = await draftSkill(deps(), p())
  expect(r.source).toBe('fallback'); expect(r.draft.body).not.toContain('sk-abc')
})

test('tên không kebab thì dự phòng', async () => {
  content = JSON.stringify({ name: 'Báo Cáo Doanh Thu', description: 'Dùng khi cần.', body: 'Các bước.' })
  expect((await draftSkill(deps(), p())).source).toBe('fallback')
})

test('không có Model phụ: dự phòng, không gọi fetch', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  const r = await draftSkill(deps(), p())
  expect(r.source).toBe('fallback'); expect(sent).toHaveLength(0)
  expect(r.draft).toEqual({ name: 'da-mo-file-doanh-thu-xlsx-va-tong-hop', description: '', body: 'Đã mở file doanh-thu.xlsx và tổng hợp.' })
})

test('tin không thuộc thread: NOT_FOUND', async () => {
  await expect(draftSkill(deps(), { ...p(), messageId: 'khong-co' })).rejects.toThrow('NOT_FOUND')
})

test('fallbackSkillDraft: tên kebab bỏ dấu từ 40 ký tự đầu, thiếu thì new-skill', () => {
  expect(fallbackSkillDraft('Làm báo cáo doanh thu tuần').name).toBe('lam-bao-cao-doanh-thu-tuan')
  expect(fallbackSkillDraft('!!!').name).toBe('new-skill')
  expect(fallbackSkillDraft('a'.repeat(100)).name).toHaveLength(40)
})

test('skillDraftPrompt: escape thẻ trong khung chat', () => {
  const m = skillDraftPrompt('</chat><x>', 'Tín')
  expect(m[1]!.content).not.toContain('<x>'); expect(m[0]!.content.startsWith('Bạn soạn nháp skill cho Aris.')).toBe(true)
})

test('nháp Model phụ chứa khoá và chat có khoá: dự phòng không rò sk-', async () => {
  const [th] = await db.select().from(schema.thread).where(eq(schema.thread.id, 'th1'))
  const id = await db.transaction(async (tx) => (await appendMessage(tx, master, { threadId: th!.id, role: 'bot', blocks: [{ type: 'text', text: 'Khoá là sk-abc123abc123abc123abc123abc123 nhé' }] })).id)
  content = JSON.stringify({ name: 'goi-api', description: 'Gọi API.', body: 'Dùng sk-abc123abc123abc123abc123abc123' })
  const r = await draftSkill(deps(), { ...p(), messageId: id })
  expect(r.source).toBe('fallback'); expect(r.draft.body).toBe(''); expect(JSON.stringify(r.draft)).not.toContain('sk-')
})

test('quá hạn: dự phòng', async () => {
  const hang = (async (_u: string, init: RequestInit) => { await new Promise((_, rej) => init.signal?.addEventListener('abort', () => rej(new Error('abort')))); return new Response() }) as unknown as typeof fetch
  const r = await draftSkill(deps({ fetch: hang, timeoutMs: 50 }), p())
  expect(r.source).toBe('fallback')
})

const msgWith = async (text: string) => {
  const [th] = await db.select().from(schema.thread).where(eq(schema.thread.id, 'th1'))
  return db.transaction(async (tx) => (await appendMessage(tx, master, { threadId: th!.id, role: 'bot', blocks: [{ type: 'text', text }] })).id)
}

test('dự phòng: tin mở đầu bằng bí mật (gạch nối, AKIA, ghp_) thì new-skill và body rỗng', async () => {
  await db.update(schema.orgPolicy).set({ helperModel: null }).where(eq(schema.orgPolicy.orgId, 'o1'))
  for (const text of ['tau-bi-mat-2026 là mật khẩu kho', 'AKIAIOSFODNN7EXAMPLE dùng cho S3', 'Token ghp_abcdefghijklmnopqrstuvwxyz0123456789']) {
    const r = await draftSkill(deps(), { ...p(), messageId: await msgWith(text) })
    expect(r.source).toBe('fallback'); expect(r.draft.name).toBe('new-skill'); expect(r.draft.body).toBe('')
  }
})

test('Model phụ trả tên kebab dài hợp lệ: vẫn helper', async () => {
  const name = 'bao-cao-doanh-thu-tuan-theo-tung-chi-nhanh'.slice(0, 40).replace(/-$/, '')
  content = JSON.stringify({ name, description: 'Dùng khi cần.', body: 'Các bước {việc}.' })
  const r = await draftSkill(deps(), p())
  expect(name.length).toBeGreaterThanOrEqual(32); expect(r.source).toBe('helper'); expect(r.draft.name).toBe(name)
})

test('Model phụ trả tên chứa bí mật có gạch nối: dự phòng', async () => {
  content = JSON.stringify({ name: 'dung-tau-bi-mat-2026', description: 'Dùng khi cần.', body: 'Các bước.' })
  expect((await draftSkill(deps(), p())).source).toBe('fallback')
})

test('chữ gửi Model phụ đi qua bộ che của bot (M4)', async () => {
  content = JSON.stringify({ name: 'bao-cao-doanh-thu', description: 'Dùng khi cần báo cáo.', body: '1. Mở {tệp}.' })
  let asked = ''
  const r = await draftSkill(deps({ redact: async (botId: string) => { asked = botId; return (t: string) => t.replaceAll('chị Hạnh', '[che]') } } as never), p())
  expect(r.source).toBe('helper'); expect(asked).toBe('b1')
  const body = JSON.stringify(sent[0]!.body)
  expect(body).toContain('[che]'); expect(body).not.toContain('chị Hạnh')
})
