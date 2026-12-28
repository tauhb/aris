// GĐ 6B: khoá giọng, giọng của bot, lựa chọn của từng người. Khoá chỉ mở ở server, không bao giờ trả về web hay ghi log.
import { ORPCError } from '@orpc/server'
import { and, eq, ne } from 'drizzle-orm'
import { MODEL_EGRESS_DENIED, ModelEgressDenied, modelFetch, validateModelUrl, type ModelEgressPolicy } from '@aris/contracts/model-egress'
import { makeVoiceAdapter, sortVoices, VoiceError, type VoiceAdapter, type VoiceFetch, type VoiceInfo, type VoiceKind } from '@aris/contracts/voice'
import {
  canManageCredential, canRemoveCredential, groupMembers, isAdminRole, openVoiceKey, putVoicePref, recordAudit, recordSpend, resolveBotVoice, schema, sealVoiceKey,
  voiceKeysForBot, voiceKeyUsableByBot, voicePolicyOf, voicePrefOf, withTenant, type CredentialActor, type Db, type Tenant, type Tx, type VoiceCredentialRow, type VoicePolicy,
} from '@aris/db'
import type { AppDeps } from '../app.ts'
import { versioned } from '../bot-versions.ts'

export type VoiceCtx = { deps: AppDeps; tenant: Tenant; user: { id: string }; orgId: string; role: 'owner' | 'admin' | 'member' }

const KIND_LABEL: Record<VoiceKind, string> = { openai: 'OpenAI', elevenlabs: 'ElevenLabs', openai_compat: 'Tương thích OpenAI', fpt: 'FPT.AI' }
const VOICES_TTL_MS = 3600_000
export const PERSONAL_VOICE_OFF = 'Công ty đang tắt khoá giọng riêng.'

export function voiceFetch(egress: ModelEgressPolicy): VoiceFetch {
  return ((url: string, init: RequestInit, search?: string) => modelFetch(url, init as never, egress, search)) as unknown as VoiceFetch
}

export function adapterOf(deps: AppDeps, c: VoiceCredentialRow, extra: { fptWaitMs?: number } = {}): VoiceAdapter {
  return makeVoiceAdapter({
    kind: c.kind as VoiceKind, apiKey: openVoiceKey(deps.env.masterKey, c), baseUrl: c.baseUrl ?? undefined,
    voices: c.voices.map((v) => v.id), fetch: voiceFetch(deps.env.modelEgress), ...extra,
  })
}

/** Câu báo cho người dùng theo mã lỗi; không có gì từ hãng. */
export function voiceErrorText(e: unknown): string {
  if (e instanceof VoiceError) return e.message
  if (e instanceof ModelEgressDenied) return MODEL_EGRESS_DENIED
  return 'Không gọi được hãng giọng'
}
/** Log chỉ mã và id. */
export function logVoiceError(where: string, c: Pick<VoiceCredentialRow, 'id' | 'kind'>, e: unknown): void {
  const code = e instanceof VoiceError ? `${e.code}${e.status ? `/${e.status}` : ''}` : (e as Error)?.name ?? 'unknown'
  console.error(`[voice] ${where}: khoá ${c.id} (${c.kind}) lỗi ${code}`)
}

const actorOf = (ctx: VoiceCtx): CredentialActor => ({ userId: ctx.user.id, role: ctx.role })
const scopeOf = (c: { spaceId: string | null }) => (c.spaceId === null ? 'org' as const : 'personal' as const)

/** Giọng mặc định đang áp cho khoá: khoá công ty là giọng mặc định của công ty nếu trỏ đúng khoá này; khoá riêng là cột default_voice_id. */
function defaultVoiceOf(c: VoiceCredentialRow, policy: Pick<VoicePolicy, 'voiceCredentialId' | 'voiceId'>): { id: string; name: string } | null {
  const id = c.spaceId === null ? (policy.voiceCredentialId === c.id ? policy.voiceId : null) : c.defaultVoiceId
  if (!id || !c.canSpeak) return null
  return { id, name: c.voices.find((v) => v.id === id)?.name ?? id }
}
const canSetDefaultOf = (c: VoiceCredentialRow, actor: CredentialActor) => c.canSpeak && (c.spaceId === null ? isAdminRole(actor.role) : c.ownerId === actor.userId)

export function toVoiceCredential(c: VoiceCredentialRow, actor: CredentialActor, policy: Pick<VoicePolicy, 'voiceCredentialId' | 'voiceId'> = { voiceCredentialId: null, voiceId: null }) {
  const manage = canManageCredential(c, actor)
  return {
    id: c.id, label: c.label, kind: c.kind as VoiceKind, keyHint: c.keyHint, scope: scopeOf(c), canSpeak: c.canSpeak, canListen: c.canListen,
    baseUrl: manage ? c.baseUrl : null, canManage: manage,
    status: c.lastCheckOk === null ? 'unknown' as const : c.lastCheckOk ? 'ok' as const : 'down' as const, voiceCount: c.voices.length,
    defaultVoice: defaultVoiceOf(c, policy), canSetDefault: canSetDefaultOf(c, actor),
  }
}

async function personalSpaceId(ctx: VoiceCtx): Promise<string> {
  const [sp] = await ctx.deps.systemDb.select({ id: schema.space.id }).from(schema.space)
    .where(and(eq(schema.space.ownerId, ctx.user.id), eq(schema.space.isPersonal, true), eq(schema.space.orgId, ctx.orgId)))
  if (!sp) throw new ORPCError('PRECONDITION_FAILED', { message: 'Tài khoản chưa có space cá nhân.' })
  return sp.id
}

export async function voiceList(ctx: VoiceCtx) {
  const sys = ctx.deps.systemDb
  const actor = actorOf(ctx)
  const rows = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select().from(schema.voiceCredential).orderBy(schema.voiceCredential.createdAt))
  const p = await voicePolicyOf(sys, ctx.orgId)
  const pref = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => voicePrefOf(tx, ctx.user.id))
  const orgStt = p.sttCredentialId ? rows.find((r) => r.id === p.sttCredentialId && r.spaceId === null) : undefined
  return {
    keys: rows.map((r) => toVoiceCredential(r, actor, p)), canAddOrg: isAdminRole(ctx.role), canAddPersonal: p.memberVoiceKeys, pref,
    orgStt: orgStt ? { credentialId: orgStt.id, label: orgStt.label } : null,
  }
}

export interface ConnectInput {
  kind: VoiceKind; label?: string; apiKey: string; baseUrl?: string; scope?: 'org' | 'personal'
  canSpeak: boolean; canListen: boolean; voices?: string[]
}

/** Kiểm khoá (gọi rẻ nhất của hãng, lấy danh sách giọng) rồi mới lưu. Khoá công ty chỉ quản trị thêm, ghi nhật ký. */
export async function voiceConnect(ctx: VoiceCtx, input: ConnectInput) {
  const scope = input.scope ?? (isAdminRole(ctx.role) ? 'org' : 'personal')
  if (scope === 'org' && !isAdminRole(ctx.role)) throw new ORPCError('FORBIDDEN', { message: 'Chỉ quản trị thêm được khoá giọng cho công ty.' })
  if (scope === 'personal' && !(await voicePolicyOf(ctx.deps.systemDb, ctx.orgId)).memberVoiceKeys) throw new ORPCError('FORBIDDEN', { message: PERSONAL_VOICE_OFF })
  if (input.kind === 'openai_compat') {
    if (!input.baseUrl) throw new ORPCError('BAD_REQUEST', { message: 'Cần địa chỉ server.' })
    try { validateModelUrl(input.baseUrl.replace(/\/+$/, ''), ctx.deps.env.modelEgress) } catch { throw new ORPCError('BAD_REQUEST', { message: MODEL_EGRESS_DENIED }) }
  }
  const canListen = input.kind === 'fpt' ? false : input.canListen
  if (!input.canSpeak && !canListen) throw new ORPCError('BAD_REQUEST', { message: 'Khoá phải đọc hoặc nhận giọng.' })
  const spaceId = scope === 'personal' ? await personalSpaceId(ctx) : null
  const baseUrl = input.kind === 'openai_compat' ? input.baseUrl!.replace(/\/+$/, '') : null
  const adapter = makeVoiceAdapter({ kind: input.kind, apiKey: input.apiKey, baseUrl: baseUrl ?? undefined, voices: input.voices, fetch: voiceFetch(ctx.deps.env.modelEgress) })
  let voices: VoiceInfo[] = []
  try {
    await adapter.check()
    if (input.canSpeak) voices = await adapter.listVoices()
  } catch (e) {
    throw new ORPCError('BAD_REQUEST', { message: voiceErrorText(e) })
  }
  if (input.canSpeak && !voices.length) throw new ORPCError('BAD_REQUEST', { message: 'Không lấy được giọng nào; nhập tên giọng của server.' })
  const id = crypto.randomUUID()
  const values = {
    id, orgId: ctx.orgId, ownerId: ctx.user.id, spaceId, label: input.label?.trim() || KIND_LABEL[input.kind], kind: input.kind, baseUrl,
    apiKey: sealVoiceKey(ctx.deps.env.masterKey, id, input.apiKey), keyHint: input.apiKey.length >= 8 ? input.apiKey.slice(-4) : '',
    canSpeak: input.canSpeak, canListen, voices, voicesAt: new Date(), lastCheckAt: new Date(), lastCheckOk: true,
  }
  const row = scope === 'org'
    ? await ctx.deps.systemDb.transaction(async (tx) => {
      const [r] = await tx.insert(schema.voiceCredential).values(values).returning()
      await recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action: 'voice_credential.add', targetKind: 'voice_credential', targetId: id, detail: { label: values.label, kind: input.kind } })
      return r!
    })
    : await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => (await tx.insert(schema.voiceCredential).values(values).returning())[0]!)
  return toVoiceCredential(row, actorOf(ctx))
}

async function visibleKey(ctx: VoiceCtx, credentialId: string): Promise<VoiceCredentialRow> {
  const [c] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select().from(schema.voiceCredential).where(eq(schema.voiceCredential.id, credentialId)))
  if (c) return c
  // Quản trị không thấy khoá riêng của người khác qua RLS nhưng được xoá khi có sự cố (như model).
  if (isAdminRole(ctx.role)) {
    const [o] = await ctx.deps.systemDb.select().from(schema.voiceCredential).where(and(eq(schema.voiceCredential.id, credentialId), eq(schema.voiceCredential.orgId, ctx.orgId)))
    if (o) return o
  }
  throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy khoá giọng' })
}

export async function voiceCheck(ctx: VoiceCtx, input: { credentialId: string }) {
  const c = await visibleKey(ctx, input.credentialId)
  if (!canManageCredential(c, actorOf(ctx))) throw new ORPCError('FORBIDDEN')
  const a = adapterOf(ctx.deps, c)
  let message: string | null = null
  let voices = c.voices
  try {
    await a.check()
    if (c.canSpeak) voices = await a.listVoices()
  } catch (e) { message = voiceErrorText(e); logVoiceError('check', c, e) }
  await ctx.deps.systemDb.update(schema.voiceCredential).set({ lastCheckAt: new Date(), lastCheckOk: message === null, ...(message === null ? { voices, voicesAt: new Date() } : {}) })
    .where(eq(schema.voiceCredential.id, c.id))
  return { ok: message === null, message }
}

export async function voiceRemove(ctx: VoiceCtx, input: { credentialId: string }) {
  const c = await visibleKey(ctx, input.credentialId)
  if (!canRemoveCredential(c, actorOf(ctx))) throw new ORPCError('FORBIDDEN')
  await ctx.deps.systemDb.transaction(async (tx) => {
    // Khoá công ty đang là giọng hay khoá nhận giọng mặc định: FK gỡ khỏi org_policy, ghi nhật ký phần bị gỡ.
    const [p] = c.spaceId === null ? await tx.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)).for('update') : []
    await tx.delete(schema.voiceCredential).where(eq(schema.voiceCredential.id, c.id))
    const audit = (action: 'voice_credential.remove' | 'org.voice_default' | 'org.stt_default', targetKind: 'voice_credential' | 'org', targetId: string, detail: Record<string, unknown>) =>
      recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action, targetKind, targetId, detail })
    // Quản trị xoá khoá riêng của người khác (sự cố) cũng ghi nhật ký; chủ tự xoá khoá riêng thì không.
    if (c.spaceId === null || c.ownerId !== ctx.user.id) await audit('voice_credential.remove', 'voice_credential', c.id, { label: c.label, kind: c.kind })
    if (p?.voiceCredentialId === c.id) await audit('org.voice_default', 'org', ctx.orgId, { before: { credentialId: c.id, voiceId: p.voiceId }, after: null })
    if (p?.sttCredentialId === c.id) await audit('org.stt_default', 'org', ctx.orgId, { before: c.id, after: null })
  })
  return { ok: true as const }
}

/** Danh sách giọng đã lưu; cũ quá 1 giờ thì nạp lại (lỗi thì giữ danh sách cũ). */
export async function freshVoices(deps: AppDeps, c: VoiceCredentialRow): Promise<VoiceInfo[]> {
  if (!c.canSpeak) return []
  if (c.voicesAt && Date.now() - c.voicesAt.getTime() < VOICES_TTL_MS && c.voices.length) return c.voices
  try {
    const voices = await adapterOf(deps, c).listVoices()
    if (voices.length) {
      await deps.systemDb.update(schema.voiceCredential).set({ voices, voicesAt: new Date() }).where(eq(schema.voiceCredential.id, c.id))
      return voices
    }
  } catch (e) { logVoiceError('listVoices', c, e) }
  return c.voices
}

/** Bot người gọi thấy được (RLS) và có sửa được cài đặt không: chủ bot hoặc quản trị công ty (như setModels). */
async function botFor(ctx: VoiceCtx, botId: string) {
  const [b] = await withTenant(ctx.deps.appDb, ctx.tenant, (tx) => tx.select().from(schema.bot).where(eq(schema.bot.id, botId)))
  if (!b) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy bot' })
  return { bot: b, canEdit: b.ownerId === ctx.user.id || isAdminRole(ctx.role) }
}

export async function voiceVoices(ctx: VoiceCtx, input: { botId: string }) {
  const { bot, canEdit } = await botFor(ctx, input.botId)
  const sys = ctx.deps.systemDb
  const keys = (await voiceKeysForBot(sys, bot.id)).filter((c) => c.canSpeak)
  const options = await Promise.all(keys.map(async (c) => ({ credentialId: c.id, label: c.label, kind: c.kind as VoiceKind, voices: await freshVoices(ctx.deps, c) })))
  const p = await voicePolicyOf(sys, ctx.orgId)
  const orgKey = p.voiceCredentialId && p.voiceId ? keys.find((k) => k.id === p.voiceCredentialId && k.spaceId === null) : undefined
  const orgVoice = orgKey ? options.find((o) => o.credentialId === orgKey.id)?.voices.find((v) => v.id === p.voiceId) : undefined
  const current = bot.voiceCredentialId && bot.voiceId && keys.some((k) => k.id === bot.voiceCredentialId) ? { credentialId: bot.voiceCredentialId, voiceId: bot.voiceId } : null
  return {
    canEdit, current, options,
    orgDefault: orgKey && p.voiceId ? { credentialId: orgKey.id, voiceId: p.voiceId, name: orgVoice?.name ?? p.voiceId, label: orgKey.label } : null,
  }
}

export async function voiceSetBotVoice(ctx: VoiceCtx, input: { botId: string; credentialId: string | null; voiceId: string | null }) {
  const { bot, canEdit } = await botFor(ctx, input.botId)
  if (!canEdit) throw new ORPCError('FORBIDDEN')
  if ((input.credentialId === null) !== (input.voiceId === null)) throw new ORPCError('BAD_REQUEST', { message: 'Cần cả khoá và giọng.' })
  if (input.credentialId) {
    const c = await voiceKeyUsableByBot(ctx.deps.systemDb, bot.id, input.credentialId)
    if (!c || !c.canSpeak) throw new ORPCError('BAD_REQUEST', { message: 'Khoá giọng này không dùng được cho bot này.' })
    if (!(await freshVoices(ctx.deps, c)).some((v) => v.id === input.voiceId)) throw new ORPCError('BAD_REQUEST', { message: 'Không có giọng này.' })
  }
  await ctx.deps.systemDb.update(schema.bot).set({ voiceCredentialId: input.credentialId, voiceId: input.voiceId }).where(eq(schema.bot.id, bot.id))
  await versioned(ctx, bot.id)
  return { ok: true as const }
}

export async function voiceSetPref(ctx: VoiceCtx, input: { readWith?: 'bot' | 'browser'; sttWith?: string; sttLang?: 'vi-VN' | 'en-US' }) {
  if (input.sttWith && input.sttWith !== 'org' && input.sttWith !== 'browser') {
    const c = await visibleKey(ctx, input.sttWith).catch(() => null)
    if (!c || !c.canListen || (c.spaceId !== null && c.ownerId !== ctx.user.id)) throw new ORPCError('BAD_REQUEST', { message: 'Khoá này không nhận giọng được.' })
  }
  return withTenant(ctx.deps.appDb, ctx.tenant, (tx) => putVoicePref(tx, ctx.tenant, input))
}

/** Một dòng sổ cho lời gọi hãng giọng (không trúng lưu tạm). Lỗi ghi sổ không làm hỏng lời gọi. */
export async function recordVoiceUsage(sys: Db, row: { orgId: string; spaceId: string; botId: string; kind: 'tts_read' | 'tts_create' | 'stt'; credential: Pick<VoiceCredentialRow, 'kind'>; units: number; userId: string }) {
  await recordSpend(sys, {
    orgId: row.orgId, spaceId: row.spaceId, botId: row.botId, kind: row.kind, model: row.credential.kind, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    units: Math.max(0, Math.round(row.units)), unit: row.kind === 'stt' ? 'second' : 'char', userId: row.userId,
  })
}

/** Bot để ghi sổ nhận giọng: bot của khung soạn, hoặc bot đầu của nhóm. Người gọi phải thấy bot/nhóm (RLS). */
export async function sttBotOf(ctx: VoiceCtx, p: { botId?: string; groupId?: string }): Promise<{ id: string; spaceId: string } | null> {
  return withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
    if (p.botId) {
      const [b] = await tx.select({ id: schema.bot.id, spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, p.botId))
      return b ?? null
    }
    if (p.groupId) {
      const [g] = await tx.select({ id: schema.botGroup.id, spaceId: schema.botGroup.spaceId }).from(schema.botGroup).where(eq(schema.botGroup.id, p.groupId))
      if (!g) return null
      const first = (await groupMembers(tx, g.id))[0]
      return first ? { id: first.botId, spaceId: g.spaceId } : null
    }
    return null
  })
}

export { resolveBotVoice, KIND_LABEL }

/** Giọng của một khoá người gọi thấy được, để chọn giọng mặc định. */
export async function voiceKeyVoices(ctx: VoiceCtx, input: { credentialId: string }) {
  const c = await visibleKey(ctx, input.credentialId)
  // Quản trị thấy khoá riêng người khác chỉ để xoá khi có sự cố: không xem giọng, không gọi hãng bằng khoá đó.
  if (c.spaceId !== null && c.ownerId !== ctx.user.id) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy khoá giọng' })
  if (!c.canSpeak) throw new ORPCError('BAD_REQUEST', { message: 'Khoá này không đọc được.' })
  const voices = sortVoices(await freshVoices(ctx.deps, c))
  const p = await voicePolicyOf(ctx.deps.systemDb, ctx.orgId)
  return { voices, current: defaultVoiceOf(c, p)?.id ?? null }
}

/**
 * Đặt giọng mặc định của khoá. Khoá công ty: đổi giọng mặc định của công ty (chỉ quản trị, ghi nhật ký như thẻ Giọng).
 * Khoá riêng: chỉ chủ khoá; áp cho bot trong space cá nhân của chủ. null là bỏ (khoá công ty chỉ bỏ khi đang là khoá mặc định).
 */
export async function voiceSetDefault(ctx: VoiceCtx, input: { credentialId: string; voiceId: string | null }, setOrg: (voice: { credentialId: string; voiceId: string } | null) => Promise<unknown>) {
  const c = await visibleKey(ctx, input.credentialId)
  if (!canSetDefaultOf(c, actorOf(ctx))) throw new ORPCError('FORBIDDEN')
  if (input.voiceId && !(await freshVoices(ctx.deps, c)).some((v) => v.id === input.voiceId)) throw new ORPCError('BAD_REQUEST', { message: 'Không có giọng này.' })
  if (c.spaceId === null) {
    if (input.voiceId) await setOrg({ credentialId: c.id, voiceId: input.voiceId })
    else if ((await voicePolicyOf(ctx.deps.systemDb, ctx.orgId)).voiceCredentialId === c.id) await setOrg(null)
  } else {
    // Mỗi space cá nhân chỉ một giọng mặc định: đặt cho khoá này thì bỏ ở các khoá riêng khác cùng space.
    await withTenant(ctx.deps.appDb, ctx.tenant, async (tx) => {
      if (input.voiceId) await tx.update(schema.voiceCredential).set({ defaultVoiceId: null }).where(and(eq(schema.voiceCredential.spaceId, c.spaceId!), ne(schema.voiceCredential.id, c.id)))
      await tx.update(schema.voiceCredential).set({ defaultVoiceId: input.voiceId }).where(eq(schema.voiceCredential.id, c.id))
    })
  }
  return { ok: true as const }
}
