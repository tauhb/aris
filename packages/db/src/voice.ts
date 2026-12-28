import { createHash } from 'node:crypto'
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { open, openBytes, seal, sealBytes } from './crypto.ts'
import { usableBySpace } from './credential-scope.ts'
import { bot, orgPolicy, userVoicePref, voiceCache, voiceCredential } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type Q = Db | Tx
export type VoiceCredentialRow = typeof voiceCredential.$inferSelect
export type VoiceKindDb = 'openai' | 'elevenlabs' | 'openai_compat' | 'fpt'

/** Cài đặt giọng của công ty (GĐ 6B); chưa có dòng thì không có giọng mặc định và cho thành viên thêm khoá riêng. */
export interface VoicePolicy { voiceCredentialId: string | null; voiceId: string | null; sttCredentialId: string | null; memberVoiceKeys: boolean }

export async function voicePolicyOf(db: Q, orgId: string): Promise<VoicePolicy> {
  const [p] = await db.select({
    voiceCredentialId: orgPolicy.voiceCredentialId, voiceId: orgPolicy.voiceId, sttCredentialId: orgPolicy.sttCredentialId, memberVoiceKeys: orgPolicy.memberVoiceKeys,
  }).from(orgPolicy).where(eq(orgPolicy.orgId, orgId))
  return { voiceCredentialId: p?.voiceCredentialId ?? null, voiceId: p?.voiceId ?? null, sttCredentialId: p?.sttCredentialId ?? null, memberVoiceKeys: p?.memberVoiceKeys ?? true }
}

export const voiceKeyAad = (id: string) => `voice_credential:${id}`
export const sealVoiceKey = (master: Buffer, id: string, apiKey: string) => seal(master, apiKey, voiceKeyAad(id))
export const openVoiceKey = (master: Buffer, c: Pick<VoiceCredentialRow, 'id' | 'apiKey'>) => open(master, c.apiKey, voiceKeyAad(c.id))

/**
 * Khoá giọng bot dùng được: khoá công ty, hoặc khoá riêng khi bot ở space cá nhân của chủ khoá.
 * Khác model: công ty tắt `member_voice_keys` chỉ chặn thêm khoá mới, khoá riêng cũ vẫn chạy.
 */
export function voiceKeyUsableBySpace(cred: Pick<VoiceCredentialRow, 'spaceId'>, spaceId: string): boolean {
  return usableBySpace(cred, spaceId, true)
}

/** Mọi khoá giọng bot dùng được (đọc bằng systemDb). */
export async function voiceKeysForBot(sys: Q, botId: string): Promise<VoiceCredentialRow[]> {
  const [b] = await sys.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, botId))
  if (!b) return []
  return (await sys.select().from(voiceCredential).where(eq(voiceCredential.orgId, b.orgId))).filter((c) => voiceKeyUsableBySpace(c, b.spaceId))
}

export async function voiceKeyUsableByBot(sys: Q, botId: string, credentialId: string): Promise<VoiceCredentialRow | null> {
  return (await voiceKeysForBot(sys, botId)).find((c) => c.id === credentialId) ?? null
}

export interface BotVoice { cred: VoiceCredentialRow; voiceId: string; source: 'bot' | 'personal' | 'org' }

/** Giọng đọc của bot: giọng riêng của bot nếu khoá còn dùng được và đọc được; không thì giọng mặc định của khoá riêng (bot ở space cá nhân); không thì giọng mặc định công ty; không thì null. */
export async function resolveBotVoice(sys: Q, botId: string): Promise<BotVoice | null> {
  const [b] = await sys.select({ orgId: bot.orgId, voiceCredentialId: bot.voiceCredentialId, voiceId: bot.voiceId }).from(bot).where(eq(bot.id, botId))
  if (!b) return null
  const keys = await voiceKeysForBot(sys, botId)
  const own = b.voiceCredentialId && b.voiceId ? keys.find((c) => c.id === b.voiceCredentialId && c.canSpeak) : undefined
  if (own && b.voiceId) return { cred: own, voiceId: b.voiceId, source: 'bot' }
  // Bot ở space cá nhân: giọng mặc định của khoá riêng của chủ space (khoá riêng chỉ dùng được ở đúng space đó).
  // Thường chỉ một khoá có mặc định (API bỏ ở khoá khác khi đặt); dữ liệu lệch thì lấy khoá mới nhất cho ổn định.
  const personal = keys.filter((c) => c.spaceId !== null && c.canSpeak && c.defaultVoiceId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0]
  if (personal?.defaultVoiceId) return { cred: personal, voiceId: personal.defaultVoiceId, source: 'personal' }
  const p = await voicePolicyOf(sys, b.orgId)
  const org = p.voiceCredentialId && p.voiceId ? keys.find((c) => c.id === p.voiceCredentialId && c.spaceId === null && c.canSpeak) : undefined
  if (org && p.voiceId) return { cred: org, voiceId: p.voiceId, source: 'org' }
  return null
}

export type ReadWith = 'bot' | 'browser'
export interface VoicePrefRow { readWith: ReadWith; sttWith: string; sttLang: 'vi-VN' | 'en-US' }

export async function voicePrefOf(db: Q, userId: string): Promise<VoicePrefRow> {
  const [p] = await db.select().from(userVoicePref).where(eq(userVoicePref.userId, userId))
  return {
    readWith: p?.readWith === 'browser' ? 'browser' : 'bot',
    sttWith: p?.sttWith ?? 'org',
    sttLang: p?.sttLang === 'en-US' ? 'en-US' : 'vi-VN',
  }
}

export async function putVoicePref(db: Q, actor: { userId: string; orgId: string }, patch: Partial<VoicePrefRow>): Promise<VoicePrefRow> {
  const cur = await voicePrefOf(db, actor.userId)
  const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as VoicePrefRow
  await db.insert(userVoicePref).values({ userId: actor.userId, orgId: actor.orgId, ...next })
    .onConflictDoUpdate({ target: userVoicePref.userId, set: { ...next, updatedAt: new Date() } })
  return next
}

/** Khoá nhận giọng của người dùng: 'browser' → null; 'org' → khoá mặc định của công ty; còn lại là id khoá (phải còn và nghe được). */
export async function resolveSttKey(sys: Q, actor: { userId: string; orgId: string }, sttWith: string): Promise<VoiceCredentialRow | null> {
  if (sttWith === 'browser') return null
  const id = sttWith === 'org' ? (await voicePolicyOf(sys, actor.orgId)).sttCredentialId : sttWith
  if (!id) return null
  const [c] = await sys.select().from(voiceCredential).where(and(eq(voiceCredential.id, id), eq(voiceCredential.orgId, actor.orgId)))
  if (!c || !c.canListen) return null
  if (c.spaceId !== null && c.ownerId !== actor.userId) return null
  return c
}

export const VOICE_CACHE_DAYS = 30
const cacheAad = (key: string) => `voice_cache:${key}`

/** Khoá lưu tạm: sha256 của hãng, khoá, giọng, văn bản đoạn. Bot đổi giọng thì ra khoá mới. */
export function voiceCacheKey(p: { kind: string; credentialId: string; voiceId: string; text: string }): string {
  return createHash('sha256').update(JSON.stringify([p.kind, p.credentialId, p.voiceId, p.text])).digest('hex')
}

export async function voiceCacheGet(sys: Q, master: Buffer, key: string, now = new Date()): Promise<{ audio: Buffer; mime: string } | null> {
  const [r] = await sys.select().from(voiceCache).where(eq(voiceCache.key, key))
  if (!r) return null
  if (now.getTime() - r.createdAt.getTime() > VOICE_CACHE_DAYS * 86_400_000) return null
  return { audio: openBytes(master, r.data, cacheAad(key)), mime: r.mime }
}

/** Ghi lưu tạm; mỗi lần ghi dọn tối đa 100 dòng quá hạn. */
export async function voiceCachePut(sys: Q, master: Buffer, p: { key: string; orgId: string; audio: Buffer; mime: string }, now = new Date()): Promise<void> {
  await sys.insert(voiceCache).values({ key: p.key, orgId: p.orgId, data: sealBytes(master, p.audio, cacheAad(p.key)), mime: p.mime, createdAt: now })
    .onConflictDoUpdate({ target: voiceCache.key, set: { data: sql`excluded.data`, mime: sql`excluded.mime`, createdAt: sql`excluded.created_at` } })
  const cutoff = new Date(now.getTime() - VOICE_CACHE_DAYS * 86_400_000)
  const old = await sys.select({ key: voiceCache.key }).from(voiceCache).where(lt(voiceCache.createdAt, cutoff)).limit(100)
  if (old.length) await sys.delete(voiceCache).where(inArray(voiceCache.key, old.map((o) => o.key)))
}
