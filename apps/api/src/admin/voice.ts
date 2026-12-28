// Thẻ "Giọng" ở Tổng quan (GĐ 6B): giọng mặc định của bot, khoá nhận giọng mặc định, công tắc khoá giọng riêng. Chỉ khoá công ty; ghi bằng systemDb, nhật ký cùng giao dịch.
import { ORPCError } from '@orpc/server'
import { and, eq, isNull } from 'drizzle-orm'
import { isAdminRole, recordAudit, schema, voicePolicyOf, type Db } from '@aris/db'
import type { VoiceKind } from '@aris/contracts/voice'
import { freshVoices } from '../voice/service.ts'
import { ADMIN_ONLY, needAdmin, type AdminCtx } from './guard.ts'

const orgKeys = (db: Db, orgId: string) => db.select().from(schema.voiceCredential).where(and(eq(schema.voiceCredential.orgId, orgId), isNull(schema.voiceCredential.spaceId)))

async function view(ctx: AdminCtx) {
  const sys = ctx.deps.systemDb
  const p = await voicePolicyOf(sys, ctx.orgId)
  const keys = await orgKeys(sys, ctx.orgId)
  const speakKeys = await Promise.all(keys.filter((k) => k.canSpeak).map(async (k) => ({ credentialId: k.id, label: k.label, kind: k.kind as VoiceKind, voices: await freshVoices(ctx.deps, k) })))
  return { ...p, speakKeys, listenKeys: keys.filter((k) => k.canListen).map((k) => ({ credentialId: k.id, label: k.label })) }
}

export async function adminVoiceGet(ctx: AdminCtx) {
  needAdmin(ctx)
  return view(ctx)
}

export async function adminVoiceSet(ctx: AdminCtx, input: { voice?: { credentialId: string; voiceId: string } | null; sttCredentialId?: string | null; memberVoiceKeys?: boolean }) {
  needAdmin(ctx)
  const sys = ctx.deps.systemDb
  const keys = await orgKeys(sys, ctx.orgId)
  if (input.voice) {
    const k = keys.find((x) => x.id === input.voice!.credentialId && x.canSpeak)
    if (!k || !(await freshVoices(ctx.deps, k)).some((v) => v.id === input.voice!.voiceId)) throw new ORPCError('BAD_REQUEST', { message: 'Giọng này không dùng được' })
  }
  if (input.sttCredentialId && !keys.some((x) => x.id === input.sttCredentialId && x.canListen)) throw new ORPCError('BAD_REQUEST', { message: 'Khoá này không nhận giọng được' })
  await sys.transaction(async (tx) => {
    // Khoá vừa bị xoá giữa lúc kiểm và lúc ghi: FK báo lỗi, đổi thành câu dễ hiểu (catch bên dưới).
    const [m] = await tx.select({ role: schema.member.role }).from(schema.member).where(and(eq(schema.member.organizationId, ctx.orgId), eq(schema.member.userId, ctx.user.id))).for('share')
    if (!m || !isAdminRole(m.role as AdminCtx['role'])) throw new ORPCError('FORBIDDEN', { message: ADMIN_ONLY })
    await tx.insert(schema.orgPolicy).values({ orgId: ctx.orgId }).onConflictDoNothing()
    const [row] = await tx.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, ctx.orgId)).for('update')
    const cur = { voiceCredentialId: row!.voiceCredentialId, voiceId: row!.voiceId, sttCredentialId: row!.sttCredentialId, memberVoiceKeys: row!.memberVoiceKeys }
    const next = {
      voiceCredentialId: input.voice === undefined ? cur.voiceCredentialId : input.voice?.credentialId ?? null,
      voiceId: input.voice === undefined ? cur.voiceId : input.voice?.voiceId ?? null,
      sttCredentialId: input.sttCredentialId === undefined ? cur.sttCredentialId : input.sttCredentialId,
      memberVoiceKeys: input.memberVoiceKeys ?? cur.memberVoiceKeys,
    }
    if (JSON.stringify(next) === JSON.stringify(cur)) return
    await tx.update(schema.orgPolicy).set({ ...next, updatedBy: ctx.user.id, updatedAt: new Date() }).where(eq(schema.orgPolicy.orgId, ctx.orgId))
    const audit = (action: 'org.voice_default' | 'org.stt_default' | 'org.member_voice_keys', detail: Record<string, unknown>) =>
      recordAudit(tx, { orgId: ctx.orgId, actorUserId: ctx.user.id, action, targetKind: 'org', targetId: ctx.orgId, detail })
    if (next.voiceCredentialId !== cur.voiceCredentialId || next.voiceId !== cur.voiceId) {
      await audit('org.voice_default', { before: cur.voiceId ? { credentialId: cur.voiceCredentialId, voiceId: cur.voiceId } : null, after: next.voiceId ? { credentialId: next.voiceCredentialId, voiceId: next.voiceId } : null })
    }
    if (next.sttCredentialId !== cur.sttCredentialId) await audit('org.stt_default', { before: cur.sttCredentialId, after: next.sttCredentialId })
    if (next.memberVoiceKeys !== cur.memberVoiceKeys) await audit('org.member_voice_keys', { before: cur.memberVoiceKeys, after: next.memberVoiceKeys })
  }).catch((e: unknown) => {
    const code = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code
    if (code === '23503') throw new ORPCError('BAD_REQUEST', { message: 'Khoá giọng vừa bị xoá' })
    throw e
  })
  return view(ctx)
}
