// RPC `bots.draft.*` (NC16): bản nháp cài đặt bot, chạy thử trong thread riêng, áp dụng thành một phiên bản.
import { ORPCError } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import {
  applyBotSpec, attachTestRun, botNameTaken, createDraft, createTestThread, credentialsForSpace, markImproveApplied, discardDraft, draftTarget, getDraft, isReservedBotName, openImprovementOf, staleIfChanged, readBotSpec, MODE_ORDER, readSkill, schema, SKILL_LIMITS, SKILL_NAME, skillContentHash, updateDraft,
  type Tx,
} from '@aris/db'
import { INSTRUCTIONS_MAX, MASCOT_IDS, type BotSpec } from '@aris/contracts'
import { botConnChoices, botSkillChoices } from './bot-caps.ts'
import { minOf } from './approvals.ts'
import { botFor, log, rpcFail, secretOk, type VCtx } from './bot-version-common.ts'

type Patch = Partial<Omit<BotSpec, 'specVersion'>>
type Body = { name: string; description: string; body: string }
const bad = (message: string): never => { throw new ORPCError('BAD_REQUEST', { message }) }

const NAME_MAX = 40, DESCRIPTION_MAX = 200

/** Chữ tự do vào system prompt không được mang giá trị bí mật: hỏi runtime (nơi có bộ che bí mật của space). */
async function noSecret(context: VCtx, botId: string, values: string[]): Promise<void> {
  if (!await secretOk(context, botId, values)) bad('Nội dung chứa giá trị bí mật nên không lưu được; dùng tên bí mật thay cho giá trị')
}

/** Cách chạy CLI và tự nhớ đổi ở ngăn bot (có kiểm riêng), không đổi qua nháp. */
const PANEL_ONLY = ['engine', 'agent', 'agentComputerId', 'agentModel', 'memoryReview'] as const

/** Kiểm patch của nháp như `bots.update` và các ngăn cài đặt: trả patch đã chuẩn hoá (mục skill, kết nối dựng lại từ dữ liệu thật, không tin chữ của client). */
async function cleanPatch(context: VCtx, bot: { id: string; orgId: string; spaceId: string }, cur: BotSpec, patch: Patch, overrides: Record<string, Body | null> | undefined): Promise<Patch> {
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  for (const k of PANEL_ONLY) if (k in patch) bad('Đổi cách chạy CLI hoặc tự nhớ làm ở ngăn bot')
  const out: Patch = { ...patch }
  if (patch.approvalMode !== undefined) {
    const min = await minOf(context, bot.spaceId)
    if (MODE_ORDER[patch.approvalMode] < MODE_ORDER[min]) bad('Space đặt mức tối thiểu chặt hơn chế độ này')
  }
  if (patch.name !== undefined) {
    const name = patch.name.replace(/\s+/g, ' ').trim()
    if (!name) bad('Tên không được rỗng')
    if (name.length > NAME_MAX) bad(`Tên tối đa ${NAME_MAX} ký tự`)
    if (isReservedBotName(name)) bad('Không đặt được tên "everyone" vì trong nhóm từ này gọi tất cả các bot.')
    if (name !== cur.name && await botNameTaken(sys, { spaceId: bot.spaceId, name, exceptId: bot.id })) bad(`Tên "${name}" trùng một bot trong space, hãy chọn tên khác.`)
    out.name = name
  }
  if (patch.mascot !== undefined && !(MASCOT_IDS as readonly string[]).includes(patch.mascot)) bad(`Linh vật "${patch.mascot}" không có`)
  if (patch.description !== undefined && patch.description.length > DESCRIPTION_MAX) bad(`Mô tả tối đa ${DESCRIPTION_MAX} ký tự`)
  if (patch.instructions !== undefined && patch.instructions.length > INSTRUCTIONS_MAX) bad(`Chỉ dẫn tối đa ${INSTRUCTIONS_MAX} ký tự`)
  if (patch.models !== undefined) {
    const creds = await credentialsForSpace(sys, bot.orgId, bot.spaceId)
    for (const m of patch.models) if (!creds.some((c) => c.id === m.credentialId && c.models.includes(m.modelId))) bad(`Model "${m.modelId}" không dùng được ở space của bot`)
  }
  if (patch.computerId) {
    const [c] = await sys.select({ id: schema.computer.id }).from(schema.computer).where(and(eq(schema.computer.id, patch.computerId), eq(schema.computer.spaceId, bot.spaceId)))
    if (!c) bad('Máy không thuộc space của bot')
  }
  if (patch.voiceCredentialId) {
    const [v] = await sys.select({ id: schema.voiceCredential.id }).from(schema.voiceCredential).where(and(eq(schema.voiceCredential.id, patch.voiceCredentialId), eq(schema.voiceCredential.orgId, bot.orgId)))
    if (!v) bad('Khoá giọng không có trong tổ chức')
  }

  // Skill: mỗi skillId phải là skill đã gắn (nháp hoặc đang dùng) hoặc nằm trong bảng chọn Gán skill của bot.
  const live = (await readBotSpec(sys, master, bot.id)).spec
  if (patch.skills !== undefined) {
    const known = new Map([...live.skills, ...cur.skills].map((s) => [s.skillId, s]))
    const choices = await botSkillChoices(context, bot.id)
    const allowed = new Set([...choices.org, ...choices.mine].map((s) => s.id))
    const seen = new Set<string>()
    const skills: BotSpec['skills'] = []
    for (const s of patch.skills) {
      if (seen.has(s.skillId)) continue
      seen.add(s.skillId)
      const have = cur.skills.find((x) => x.skillId === s.skillId)
      if (have) { skills.push(have); continue }
      if (!known.has(s.skillId) && !allowed.has(s.skillId)) bad('Có skill bạn không thấy hoặc không gắn được cho bot này')
      const real = await sys.transaction((tx) => readSkill(tx as Tx, master, { id: s.skillId }))
      if (!real) bad('Có skill không còn tồn tại')
      const b = { name: real!.name, description: real!.description, body: real!.body }
      skills.push({ skillId: s.skillId, ...b, contentHash: skillContentHash(b) })
    }
    out.skills = skills
  }
  const finalSkills = new Set((out.skills ?? cur.skills).map((s) => s.skillId))
  for (const [id, o] of Object.entries(overrides ?? {})) {
    if (!finalSkills.has(id)) bad('Chỉ đè được nội dung skill đang gắn trong nháp')
    if (!o) continue
    if (o.name.length > SKILL_LIMITS.name || !SKILL_NAME.test(o.name)) bad(`Tên skill dạng kebab-case không dấu, tối đa ${SKILL_LIMITS.name} ký tự`)
    if (o.description.length > SKILL_LIMITS.description) bad(`Mô tả skill tối đa ${SKILL_LIMITS.description} ký tự`)
    if (o.body.length > SKILL_LIMITS.body) bad(`Nội dung skill tối đa ${SKILL_LIMITS.body} ký tự`)
  }

  // Kết nối: mỗi connector một kết nối; mục mới phải nằm trong bảng chọn của bot.
  if (patch.connections !== undefined) {
    const known = [...live.connections, ...cur.connections]
    const groups = await botConnChoices(context, bot.id)
    const used = new Set<string>()
    const connections: BotSpec['connections'] = []
    for (const c of patch.connections) {
      if (used.has(c.connectorId)) bad('Mỗi nguồn chỉ gắn một kết nối')
      used.add(c.connectorId)
      const have = known.find((k) => k.connectorId === c.connectorId && k.connectionId === c.connectionId)
      if (have) { connections.push(have); continue }
      const opt = groups.find((g) => g.connectorId === c.connectorId)?.options.find((o) => o.connectionId === c.connectionId)
      if (!opt) bad('Có kết nối bạn không dùng được cho bot này')
      connections.push({ connectorId: c.connectorId, connectionId: c.connectionId, label: opt!.account })
    }
    out.connections = connections
  }

  const texts = [out.instructions, out.description, ...Object.values(overrides ?? {}).flatMap((b) => (b ? [b.name, b.body, b.description] : []))].filter((x): x is string => typeof x === 'string' && x !== '')
  await noSecret(context, bot.id, texts)
  return out
}

export async function draftGet(context: VCtx, input: { botId: string }) {
  const { bot, control } = await botFor(context, input.botId)
  if (!control) throw new ORPCError('FORBIDDEN', { message: 'Cần là chủ bot hoặc quản trị space để xem bản nháp' })
  return getDraft(context.deps.systemDb, context.deps.env.masterKey, bot.id).catch(rpcFail)
}

export async function draftCreate(context: VCtx, input: { botId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  return createDraft(context.deps.systemDb, context.deps.env.masterKey, { botId: bot.id, userId: context.user.id, by: `user:${context.user.id}` }).catch(rpcFail)
}

export async function draftUpdate(context: VCtx, input: { botId: string; patch: Patch; skillOverrides?: Record<string, Body | null> }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  const cur = await getDraft(sys, master, bot.id).catch(rpcFail)
  if (!cur) throw new ORPCError('NOT_FOUND', { message: 'Bot chưa có bản nháp', data: { code: 'NO_DRAFT' } })
  const patch = await cleanPatch(context, bot, cur.spec, input.patch, input.skillOverrides)
  const d = await updateDraft(sys, master, { botId: bot.id, patch, skillOverrides: input.skillOverrides }).catch(rpcFail)
  // Phiên thử nhận spec mới.
  await context.deps.runtime.botUpdated(bot.id).catch(log('báo runtime'))
  return d
}

/** Thread thử thường đã bị xoá khi gọi: runtime không tra được bot từ thread, nên phải gửi kèm botId. */
export const closeThread = (context: VCtx, botId: string, threadId: string | null | undefined) =>
  threadId ? context.deps.runtime.internal('bot-tests/close-thread', { botId, threadId }).catch(log('đóng phiên thử')) : Promise.resolve()

export async function draftApply(context: VCtx, input: { botId: string; expectLive: number; restoreSkills: string[]; acceptWiden: boolean; note?: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  const master = context.deps.env.masterKey
  // NC20: nháp đề xuất chỉ áp được khi phiên Cải thiện còn mở và bot chưa đổi từ lúc phân tích (anh chốt 01/12/2026: chặn áp, báo lỗi).
  // Kiểm và đánh dấu "cũ" NGOÀI giao dịch áp, để lần ghi stale được lưu dù việc áp bị từ chối (giao dịch áp mà ném lỗi sẽ hoàn tác nó).
  if ((await getDraft(context.deps.systemDb, master, bot.id).catch(rpcFail))?.source === 'proposal') {
    const open = await openImprovementOf(context.deps.systemDb, bot.id)
    if (!open || await staleIfChanged(context.deps.systemDb, { id: open })) {
      throw new ORPCError('BAD_REQUEST', { message: 'Bot đã đổi từ khi phân tích. Phân tích lại để có đề xuất mới.', data: { code: 'BAD_STATE' } })
    }
  }
  const done = await context.deps.systemDb.transaction(async (tx) => {
    const t = await draftTarget(tx, master, bot.id)
    // Nguồn nháp (đã kiểm ở trên) để biết có phải đánh dấu phiên "đã áp".
    const source = (await getDraft(tx, master, bot.id))?.source
    const r = await applyBotSpec(tx, master, {
      botId: bot.id, target: t.spec, targetBodies: t.bodies, expectLive: input.expectLive, actorUserId: context.user.id, restoreSkills: input.restoreSkills, forceSkills: t.forceSkills,
      acceptWiden: input.acceptWiden, by: `user:${context.user.id}`, source: 'draft', note: input.note,
      secretOk: (texts) => secretOk(context, bot.id, texts),
    })
    await attachTestRun(tx, { botId: bot.id, candidate: 'draft', version: r.version })
    if (source === 'proposal') await markImproveApplied(tx, { botId: bot.id, version: r.version })
    const { testThreadId } = await discardDraft(tx, bot.id)
    return { ...r, testThreadId }
  }).catch(rpcFail)
  await closeThread(context, bot.id, done.testThreadId)
  await context.deps.runtime.botUpdated(bot.id).catch(log('báo runtime'))
  return { version: done.version, skipped: done.skipped }
}

export async function draftDiscard(context: VCtx, input: { botId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  const { testThreadId } = await discardDraft(context.deps.systemDb, bot.id).catch(rpcFail)
  await closeThread(context, bot.id, testThreadId)
  return { ok: true as const }
}

/** Xoá thread thử cũ (kèm tin nhắn), tạo thread mới với cùng spec nháp. */
export async function draftResetChat(context: VCtx, input: { botId: string }) {
  const { bot } = await botFor(context, input.botId, { write: true })
  const master = context.deps.env.masterKey
  const r = await context.deps.systemDb.transaction(async (tx) => {
    const [row] = await tx.select({ t: schema.botDraft.testThreadId }).from(schema.botDraft).where(eq(schema.botDraft.botId, bot.id)).for('update')
    const d = row ? await getDraft(tx, master, bot.id) : null
    if (!row || !d) throw new ORPCError('NOT_FOUND', { message: 'Bot chưa có bản nháp', data: { code: 'NO_DRAFT' } })
    const testThreadId = await createTestThread(tx, master, { botId: bot.id, userId: context.user.id, purpose: 'draft', spec: d.spec, skillOverrides: d.skillOverrides, autoDeny: false })
    await tx.update(schema.botDraft).set({ testThreadId }).where(eq(schema.botDraft.botId, bot.id))
    if (row.t) await tx.delete(schema.thread).where(eq(schema.thread.id, row.t))
    return { testThreadId, old: row.t }
  }).catch(rpcFail)
  await closeThread(context, bot.id, r.old)
  return { testThreadId: r.testThreadId }
}
