import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import {
  createDb, openVoiceKey, putVoicePref, resolveBotVoice, resolveSttKey, runMigrations, schema, sealVoiceKey, voiceCacheGet, voiceCacheKey, voiceCachePut,
  voiceKeysForBot, voiceKeyUsableByBot, voicePolicyOf, voicePrefOf, withTenant, type Db,
} from '../src/index.ts'

const failsWith = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (v: unknown) => v as { cause?: { message?: string } })
  expect(e, 'phải lỗi').not.toBeNull()
  expect(String(e?.cause?.message ?? e)).toMatch(re)
}
const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const minh = { userId: 'minh', orgId: 'o1' }, lan = { userId: 'lan', orgId: 'o1' }

const key = (id: string, o: Partial<typeof schema.voiceCredential.$inferInsert> = {}) => ({
  id, orgId: 'o1', ownerId: 'minh', label: id, kind: 'openai', apiKey: sealVoiceKey(master, id, `sk-${id}`), keyHint: id.slice(-4), ...o,
})

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'lan', name: 'Lan', email: 'lan@anphat.vn' }, { id: 'minh', name: 'Minh', email: 'minh@anphat.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'An Phát', slug: 'an-phat' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'lan', role: 'member' }, { id: 'm2', organizationId: 'o1', userId: 'minh', role: 'owner' }])
  await sys.insert(schema.space).values([
    { id: 's1', orgId: 'o1', name: 'Kế toán', ownerId: 'minh' },
    { id: 'pl', orgId: 'o1', name: 'Lan', ownerId: 'lan', isPersonal: true },
  ])
  await sys.insert(schema.spaceMember).values([{ spaceId: 'pl', userId: 'lan', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }])
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Tín' },
    { id: 'b2', orgId: 'o1', spaceId: 'pl', ownerId: 'lan', name: 'Riêng' },
  ])
  await sys.insert(schema.voiceCredential).values([
    key('co1'), key('co2', { kind: 'fpt', canListen: false }),
    key('lan1', { ownerId: 'lan', spaceId: 'pl', kind: 'elevenlabs', canListen: true }),
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('khoá mã hoá theo id; mở lại đúng khoá, AAD khác thì hỏng', async () => {
  const [c] = await sys.select().from(schema.voiceCredential).where(eq(schema.voiceCredential.id, 'co1'))
  expect(c!.apiKey).not.toContain('sk-co1')
  expect(openVoiceKey(master, c!)).toBe('sk-co1')
  expect(() => openVoiceKey(master, { ...c!, id: 'co2' })).toThrow()
})

test('RLS: khoá riêng của Lan chỉ Lan thấy; người khác (kể cả quản trị) chỉ thấy khoá công ty', async () => {
  const ids = async (who: typeof lan) => (await withTenant(app, who, (tx) => tx.select({ id: schema.voiceCredential.id }).from(schema.voiceCredential))).map((r) => r.id).sort()
  expect(await ids(lan)).toEqual(['co1', 'co2', 'lan1'])
  expect(await ids(minh)).toEqual(['co1', 'co2'])
})

test('khoá riêng chỉ dùng cho bot ở space cá nhân của chủ khoá', async () => {
  expect((await voiceKeysForBot(sys, 'b1')).map((c) => c.id).sort()).toEqual(['co1', 'co2'])
  expect((await voiceKeysForBot(sys, 'b2')).map((c) => c.id).sort()).toEqual(['co1', 'co2', 'lan1'])
  expect(await voiceKeyUsableByBot(sys, 'b1', 'lan1')).toBeNull()
  expect((await voiceKeyUsableByBot(sys, 'b2', 'lan1'))?.id).toBe('lan1')
  // Công ty tắt khoá riêng: khoá cũ vẫn chạy.
  await sys.insert(schema.orgPolicy).values({ orgId: 'o1', memberVoiceKeys: false })
  expect((await voiceKeyUsableByBot(sys, 'b2', 'lan1'))?.id).toBe('lan1')
  expect((await voicePolicyOf(sys, 'o1')).memberVoiceKeys).toBe(false)
})

test('resolveBotVoice: không có gì → null; công ty → org; bot → bot; khoá bot bị xoá → công ty', async () => {
  expect(await resolveBotVoice(sys, 'b1')).toBeNull()
  await sys.update(schema.orgPolicy).set({ voiceCredentialId: 'co2', voiceId: 'banmai' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  expect(await resolveBotVoice(sys, 'b1')).toMatchObject({ cred: { id: 'co2' }, voiceId: 'banmai', source: 'org' })
  await sys.insert(schema.voiceCredential).values(key('co3'))
  await sys.update(schema.bot).set({ voiceCredentialId: 'co3', voiceId: 'alloy' }).where(eq(schema.bot.id, 'b1'))
  expect(await resolveBotVoice(sys, 'b1')).toMatchObject({ cred: { id: 'co3' }, voiceId: 'alloy', source: 'bot' })
  await sys.delete(schema.voiceCredential).where(eq(schema.voiceCredential.id, 'co3'))
  const [b] = await sys.select().from(schema.bot).where(eq(schema.bot.id, 'b1'))
  expect(b!.voiceCredentialId).toBeNull()
  expect(await resolveBotVoice(sys, 'b1')).toMatchObject({ cred: { id: 'co2' }, source: 'org' })
  // Bot ở space thường chọn khoá riêng của người khác (dữ liệu lệch) thì không dùng.
  await sys.update(schema.bot).set({ voiceCredentialId: 'lan1', voiceId: 'x' }).where(eq(schema.bot.id, 'b1'))
  expect(await resolveBotVoice(sys, 'b1')).toMatchObject({ source: 'org' })
  // Khoá không đọc được thì bỏ qua.
  await sys.update(schema.voiceCredential).set({ canSpeak: false }).where(eq(schema.voiceCredential.id, 'co2'))
  expect(await resolveBotVoice(sys, 'b1')).toBeNull()
  await sys.update(schema.voiceCredential).set({ canSpeak: true }).where(eq(schema.voiceCredential.id, 'co2'))
})

test('pref: mặc định; mỗi người chỉ thấy dòng của mình', async () => {
  expect(await voicePrefOf(sys, 'lan')).toEqual({ readWith: 'bot', sttWith: 'org', sttLang: 'vi-VN' })
  await withTenant(app, lan, (tx) => putVoicePref(tx, lan, { readWith: 'browser', sttLang: 'en-US' }))
  expect(await withTenant(app, lan, (tx) => voicePrefOf(tx, 'lan'))).toEqual({ readWith: 'browser', sttWith: 'org', sttLang: 'en-US' })
  expect(await withTenant(app, minh, (tx) => tx.select().from(schema.userVoicePref))).toEqual([])
  await failsWith(withTenant(app, minh, (tx) => tx.insert(schema.userVoicePref).values({ userId: 'lan', orgId: 'o1' })), /row-level security|duplicate/)
})

test('resolveSttKey: browser, org, khoá riêng của mình, khoá riêng người khác, khoá không nghe được', async () => {
  expect(await resolveSttKey(sys, lan, 'browser')).toBeNull()
  expect(await resolveSttKey(sys, lan, 'org')).toBeNull()
  await sys.update(schema.voiceCredential).set({ canListen: true }).where(eq(schema.voiceCredential.id, 'co1'))
  await sys.update(schema.orgPolicy).set({ sttCredentialId: 'co1' }).where(eq(schema.orgPolicy.orgId, 'o1'))
  expect((await resolveSttKey(sys, lan, 'org'))?.id).toBe('co1')
  expect((await resolveSttKey(sys, lan, 'lan1'))?.id).toBe('lan1')
  expect(await resolveSttKey(sys, minh, 'lan1')).toBeNull()
  expect(await resolveSttKey(sys, lan, 'co2')).toBeNull()
})

test('voice_cache: mã hoá, aris_app không đọc được, hết hạn 30 ngày, dọn dòng cũ', async () => {
  const k = voiceCacheKey({ kind: 'openai', credentialId: 'co1', voiceId: 'alloy', text: 'Xin chào' })
  expect(k).not.toBe(voiceCacheKey({ kind: 'openai', credentialId: 'co1', voiceId: 'nova', text: 'Xin chào' }))
  const old = new Date(Date.now() - 31 * 86_400_000)
  await voiceCachePut(sys, master, { key: 'cu', orgId: 'o1', audio: Buffer.from('old'), mime: 'audio/mpeg' }, old)
  expect(await voiceCacheGet(sys, master, 'cu')).toBeNull()
  await voiceCachePut(sys, master, { key: k, orgId: 'o1', audio: Buffer.from('mp3!'), mime: 'audio/mpeg' })
  expect((await voiceCacheGet(sys, master, k))?.audio.toString()).toBe('mp3!')
  expect(await sys.select().from(schema.voiceCache).where(eq(schema.voiceCache.key, 'cu'))).toEqual([])
  const [row] = await sys.select().from(schema.voiceCache).where(eq(schema.voiceCache.key, k))
  expect(row!.data).not.toContain('mp3!')
  await failsWith(withTenant(app, minh, (tx) => tx.select().from(schema.voiceCache)), /permission denied/)
})

test('usage_record có cột units, unit', async () => {
  await sys.insert(schema.usageRecord).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'tts_read', model: 'openai', inputTokens: 0, outputTokens: 0, units: 120, unit: 'char', userId: 'lan' })
  const [u] = await sys.select().from(schema.usageRecord).where(eq(schema.usageRecord.kind, 'tts_read'))
  expect(u).toMatchObject({ units: 120, unit: 'char' })
})

test('resolveBotVoice: bot ở space cá nhân dùng giọng mặc định của khoá riêng trước giọng công ty; bot nơi khác không dùng', async () => {
  await sys.update(schema.voiceCredential).set({ defaultVoiceId: 'mai' }).where(eq(schema.voiceCredential.id, 'lan1'))
  expect(await resolveBotVoice(sys, 'b2')).toMatchObject({ cred: { id: 'lan1' }, voiceId: 'mai', source: 'personal' })
  // b1 ở space thường: không thấy khoá riêng của Lan.
  expect((await resolveBotVoice(sys, 'b1'))?.source).not.toBe('personal')
  // Bot tự chọn giọng thì giọng của bot thắng.
  await sys.update(schema.bot).set({ voiceCredentialId: 'co1', voiceId: 'alloy' }).where(eq(schema.bot.id, 'b2'))
  expect(await resolveBotVoice(sys, 'b2')).toMatchObject({ source: 'bot', voiceId: 'alloy' })
  await sys.update(schema.bot).set({ voiceCredentialId: null, voiceId: null }).where(eq(schema.bot.id, 'b2'))
  await sys.update(schema.voiceCredential).set({ defaultVoiceId: null }).where(eq(schema.voiceCredential.id, 'lan1'))
})
