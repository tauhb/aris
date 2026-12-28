import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import { widensPermissions, type BotSpec } from '@aris/contracts'
import { botNameTaken, lockBotNames } from './bot-names.ts'
import { writeRest } from './bot-models.ts'
import { clearBotConnection, setBotConnection } from './connections.ts'
import { credentialsForSpace } from './credential-scope.ts'
import { readSkill, saveSkill } from './skills.ts'
import { ensureBotVersion, readBotSpec, recordBotVersion } from './bot-versions.ts'
import { MODE_ORDER } from './approvals.ts'
import { bot, botConnection, computer, connection, skill, skillBot, spaceApprovalPolicy, voiceCredential } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type Body = { name: string; description: string; body: string }
export type Skipped = { kind: 'model' | 'skill' | 'connection' | 'computer' | 'voice' | 'name' | 'agent' | 'text' | 'approval'; label: string; reason: string }
export class BotApplyError extends Error {
  constructor(readonly code: 'CONFLICT' | 'WIDEN_NOT_ACCEPTED' | 'NOT_FOUND', m: string) { super(m) }
}

/** Đối chiếu spec đích với những gì còn tồn tại; trả spec đã lọc và danh sách bỏ qua. Không ghi. */
type Guard = { actorUserId: string; secretOk?: (texts: string[]) => Promise<boolean> }
async function resolveTarget(tx: Tx, botRow: typeof bot.$inferSelect, live: BotSpec, target: BotSpec, g: Guard): Promise<{ spec: BotSpec; skipped: Skipped[] }> {
  const skipped: Skipped[] = []
  const creds = await credentialsForSpace(tx, botRow.orgId, botRow.spaceId)
  const usable = (m: { credentialId: string; modelId: string }) => creds.some((c) => c.id === m.credentialId && c.models.includes(m.modelId))
  const models = target.models.filter((m) => usable(m) || (skipped.push({ kind: 'model', label: m.modelId, reason: 'Khoá model đã xoá hoặc space không dùng được' }), false))
  const visible = target.skills.length ? await tx.select({ id: skill.id }).from(skill).where(and(inArray(skill.id, target.skills.map((s) => s.skillId)), isNull(skill.archivedAt))) : []
  const skills = target.skills.filter((s) => visible.some((v) => v.id === s.skillId) || (skipped.push({ kind: 'skill', label: s.name, reason: 'Skill đã lưu trữ hoặc anh không còn quyền thấy' }), false))
  const conns = target.connections.length ? await tx.select({ id: connection.id }).from(connection).where(inArray(connection.id, target.connections.map((c) => c.connectionId))) : []
  const connections = target.connections.filter((c) => conns.some((x) => x.id === c.connectionId) || (skipped.push({ kind: 'connection', label: c.label, reason: 'Kết nối đã gỡ' }), false))
  let { computerId, computerKind, voiceCredentialId, voiceId, agentComputerId, engine, agent, agentModel, name } = target
  const gone = async (table: typeof computer | typeof voiceCredential, id: string) => !(await tx.select({ id: table.id }).from(table).where(eq(table.id, id))).length
  if (computerId && await gone(computer, computerId)) { skipped.push({ kind: 'computer', label: 'Máy ngoài', reason: 'Máy đã xoá' }); computerId = live.computerId; computerKind = live.computerKind }
  if (voiceCredentialId && await gone(voiceCredential, voiceCredentialId)) { skipped.push({ kind: 'voice', label: 'Giọng', reason: 'Khoá giọng đã xoá' }); voiceCredentialId = live.voiceCredentialId; voiceId = live.voiceId }
  if (engine === 'agent' && agentComputerId && await gone(computer, agentComputerId)) { skipped.push({ kind: 'agent', label: agent ?? 'CLI', reason: 'Máy chạy CLI đã mất' }); ({ engine, agent, agentComputerId, agentModel } = live) }
  if (name !== live.name && await botNameTaken(tx, { spaceId: botRow.spaceId, name, exceptId: botRow.id })) { skipped.push({ kind: 'name', label: name, reason: 'Tên trùng một bot khác đang dùng' }); name = live.name }
  // Cách chạy CLI và tự nhớ chỉ chủ bot đổi được (ngoài chủ, các ngăn bot cũng không cho quản trị đổi qua nháp).
  let { memoryReview, approvalMode, instructions, description } = target
  const isOwner = g.actorUserId === botRow.ownerId
  const engineChanged = engine !== live.engine || agent !== live.agent || agentComputerId !== live.agentComputerId || agentModel !== live.agentModel
  let kept = false
  if (!isOwner && (engineChanged || memoryReview !== live.memoryReview)) {
    skipped.push({ kind: 'agent', label: 'Cách chạy CLI / tự nhớ', reason: 'Chỉ chủ bot đổi được cách chạy CLI / tự nhớ' })
    kept = true
    ;({ engine, agent, agentComputerId, agentModel, memoryReview } = live)
  }
  const [pol] = await tx.select({ min: spaceApprovalPolicy.minMode }).from(spaceApprovalPolicy).where(eq(spaceApprovalPolicy.spaceId, botRow.spaceId))
  const min = (pol?.min ?? 'never') as BotSpec['approvalMode']
  if (MODE_ORDER[approvalMode] < MODE_ORDER[min]) { skipped.push({ kind: 'approval', label: 'Chế độ duyệt', reason: 'Space đặt mức tối thiểu chặt hơn, nâng lên mức tối thiểu' }); approvalMode = min }
  if (g.secretOk) {
    const changed = ([['instructions', instructions, live.instructions], ['description', description, live.description]] as const).filter(([, t, l]) => t !== l && t !== '')
    if (changed.length && !await g.secretOk(changed.map(([, t]) => t))) {
      skipped.push({ kind: 'text', label: 'Chỉ dẫn / mô tả', reason: 'Có giá trị bí mật, giữ nội dung hiện tại' })
      instructions = live.instructions; description = live.description
    }
  }
  const noModel = engine === 'dsh' && !models.length && (target.models.length > 0 || kept)
  if (noModel) skipped.push({ kind: 'model', label: 'chuỗi model', reason: 'Không còn model nào dùng được; giữ chuỗi hiện tại' })
  return { spec: { ...target, name, memoryReview, approvalMode, instructions, description, models: noModel ? live.models : models, skills, connections, computerId, computerKind, voiceCredentialId, voiceId, engine, agent, agentComputerId, agentModel }, skipped }
}

/** Xem trước việc áp một spec. `tx` PHẢI là systemDb hoặc giao dịch systemDb (R5): spec không phụ thuộc người đọc; nơi gọi tự kiểm quyền (botOf.control) trước. */
export async function previewApply(tx: Tx, master: Buffer, p: { botId: string; target: BotSpec; targetBodies: Record<string, Body>; actorUserId: string; secretOk?: Guard['secretOk'] }) {
  const [b] = await tx.select().from(bot).where(eq(bot.id, p.botId))
  if (!b) throw new BotApplyError('NOT_FOUND', 'Không tìm thấy bot')
  const live = await ensureBotVersion(tx, master, p.botId)
  const { spec: cur } = await readBotSpec(tx, master, p.botId)
  const { spec, skipped } = await resolveTarget(tx, b, cur, p.target, p)
  const sharedSkills: Array<{ skillId: string; name: string; otherBots: string[]; differs: boolean }> = []
  for (const s of spec.skills) {
    const others = await tx.select({ name: bot.name }).from(skillBot).innerJoin(bot, eq(bot.id, skillBot.botId)).where(and(eq(skillBot.skillId, s.skillId), ne(skillBot.botId, p.botId)))
    const curHash = cur.skills.find((x) => x.skillId === s.skillId)?.contentHash
    sharedSkills.push({ skillId: s.skillId, name: s.name, otherBots: others.map((o) => o.name), differs: !!curHash && curHash !== s.contentHash && !!p.targetBodies[s.skillId] })
  }
  return { live, widens: widensPermissions(cur, spec), skipped, sharedSkills }
}

/**
 * Áp một spec lên bot đang dùng. `tx` PHẢI là giao dịch systemDb (R5): bot_connection không cho aris_app ghi, và RLS sẽ giấu skill/kết nối của người khác khiến bản chụp lệch.
 * Nơi gọi tự kiểm quyền (botOf.control) trước. Nội dung skill chỉ ghi khi là skill cá nhân của `actorUserId`.
 */
export async function applyBotSpec(tx: Tx, master: Buffer, p: { botId: string; target: BotSpec; targetBodies: Record<string, Body>; expectLive: number; actorUserId: string; restoreSkills: string[]; forceSkills?: string[]; acceptWiden: boolean; by: string; source: 'restore' | 'draft'; restoredFrom?: number; note?: string; secretOk?: Guard['secretOk'] }): Promise<{ version: number; skipped: Skipped[] }> {
  const [pre] = await tx.select({ spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId))
  if (!pre) throw new BotApplyError('NOT_FOUND', 'Không tìm thấy bot')
  await lockBotNames(tx, pre.spaceId)
  const [b] = await tx.select().from(bot).where(eq(bot.id, p.botId)).for('update')
  if (!b) throw new BotApplyError('NOT_FOUND', 'Không tìm thấy bot')
  const live = await ensureBotVersion(tx, master, p.botId)
  if (live !== p.expectLive) throw new BotApplyError('CONFLICT', 'Bot vừa đổi, xem lại so sánh')
  const { spec: cur } = await readBotSpec(tx, master, p.botId)
  const { spec, skipped } = await resolveTarget(tx, b, cur, p.target, p)
  if (widensPermissions(cur, spec).length && !p.acceptWiden) throw new BotApplyError('WIDEN_NOT_ACCEPTED', 'Bản này nới quyền của bot, cần xác nhận')
  const head = spec.models[0]
  const patch: Partial<typeof bot.$inferInsert> = {
    name: spec.name, mascot: spec.mascot, description: spec.description, instructions: spec.instructions,
    modelProvider: spec.engine === 'agent' ? null : head?.credentialId ?? null, modelId: spec.engine === 'agent' ? null : head?.modelId ?? null,
    thinking: spec.thinking, costReport: spec.costReport, kbDocsOnly: spec.kbDocsOnly, skillsOnlyAssigned: spec.skillsOnlyAssigned, connectorsOnlyAssigned: spec.connectorsOnlyAssigned,
    approvalMode: spec.approvalMode, disabledTools: spec.disabledTools, fleetEnabled: spec.fleetEnabled, memoryReview: spec.memoryReview,
    computerKind: spec.computerKind, computerId: spec.computerId, offlineMode: spec.offlineMode,
    engine: spec.engine, agent: spec.agent, agentComputerId: spec.agentComputerId, agentModel: spec.agentModel,
    voiceCredentialId: spec.voiceCredentialId, voiceId: spec.voiceId,
  }
  await tx.update(bot).set(patch).where(eq(bot.id, b.id))
  await writeRest(tx, b.id, b.orgId, spec.engine === 'agent' ? [] : spec.models.slice(1))
  // Skill: gán đúng danh sách; nội dung chỉ ghi khi được chọn hoặc là nội dung nháp.
  const want = new Set(spec.skills.map((s) => s.skillId))
  const have = await tx.select({ id: skillBot.skillId }).from(skillBot).where(eq(skillBot.botId, b.id))
  const drop = have.filter((h) => !want.has(h.id)).map((h) => h.id)
  if (drop.length) await tx.delete(skillBot).where(and(eq(skillBot.botId, b.id), inArray(skillBot.skillId, drop)))
  for (const s of spec.skills) if (!have.some((h) => h.id === s.skillId)) await tx.insert(skillBot).values({ skillId: s.skillId, botId: b.id, orgId: b.orgId, assignedBy: p.by.startsWith('user:') ? p.by.slice(5) : null })
  for (const id of new Set([...p.restoreSkills, ...(p.forceSkills ?? [])])) {
    const body = p.targetBodies[id]
    const curSkill = want.has(id) && body ? await readSkill(tx, master, { id }) : null
    if (!body || !curSkill) { skipped.push({ kind: 'skill', label: body?.name ?? id, reason: 'Không còn nội dung của skill này trong phiên bản' }); continue }
    if (curSkill.ownerKind === 'org') { skipped.push({ kind: 'skill', label: curSkill.name, reason: 'Skill của công ty, chỉ quản trị sửa được' }); continue }
    if (curSkill.ownerUserId !== p.actorUserId) { skipped.push({ kind: 'skill', label: curSkill.name, reason: 'Skill của người khác, chỉ chủ skill sửa được' }); continue }
    await saveSkill(tx, master, { id, spaceId: curSkill.spaceId, ownerUserId: curSkill.ownerUserId, name: body.name, description: body.description, body: body.body, source: curSkill.source })
  }
  // Kết nối: mỗi connector một kết nối (bot_connection_bot_connector_uidx).
  const haveC = await tx.select().from(botConnection).where(eq(botConnection.botId, b.id))
  for (const h of haveC) if (!spec.connections.some((c) => c.connectorId === h.connectorId && c.connectionId === h.connectionId)) await clearBotConnection(tx, { botId: b.id, connectorId: h.connectorId })
  for (const c of spec.connections) if (!haveC.some((h) => h.connectorId === c.connectorId && h.connectionId === c.connectionId)) await setBotConnection(tx, { botId: b.id, connectorId: c.connectorId, connectionId: c.connectionId, setBy: p.by })
  const r = await recordBotVersion(tx, master, { botId: b.id, by: p.by, source: p.source, restoredFrom: p.restoredFrom, note: p.note })
  return { version: r?.version ?? live, skipped }
}
