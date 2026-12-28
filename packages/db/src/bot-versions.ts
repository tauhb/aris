import { createHash } from 'node:crypto'
import { and, desc, eq, inArray, isNull, lt, lte, max, ne, or, sql } from 'drizzle-orm'
import { BOT_VERSION_KEEP, BotSpecZ, changedLabels, widensPermissions, type BotSpec, type VersionSource } from '@aris/contracts'
import { readChain } from './bot-models.ts'
import { open, seal } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { readSkill } from './skills.ts'
import { bot, botConnection, botTestRun, botVersion, botVersionSkill, connection, skill, skillBot } from './schema/app.ts'
import type { Db } from './client.ts'
import type { Tx } from './tenant.ts'

/** JSON chuẩn: xếp khoá theo thứ tự chữ cái để băm ổn định. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v ?? null)
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
export const specHash = (spec: BotSpec): string => sha(canonicalJson(spec))
export const skillContentHash = (s: { name: string; description: string; body: string }): string => sha(`${s.name}\n${s.description}\n${s.body}`)

export type DbLike = Db | Tx
type Body = { name: string; description: string; body: string }
export interface BotVersionInfo { version: number; source: VersionSource; restoredFrom: number | null; by: string; note: string; createdAt: Date; changes: string[]
  /** Nhóm quyền bản này nới so với bản liền trước (widensPermissions); bản đầu thì rỗng. */
  widens: string[] }

const vAad = (id: string, spaceId: string) => `bot_version:${id}:${spaceId}`
const sAad = (botId: string, skillId: string, hash: string, spaceId: string) => `bot_version_skill:${botId}:${skillId}:${hash}:${spaceId}`

/** Đọc cấu hình bot thành spec. `db` PHẢI là systemDb hoặc giao dịch systemDb (R5): qua RLS, skill công ty theo phòng ban, skill và kết nối của người khác sẽ bị giấu và bản chụp lệch. */
export async function readBotSpec(db: DbLike, master: Buffer, botId: string): Promise<{ spec: BotSpec; bodies: Record<string, Body> }> {
  const [b] = await db.select().from(bot).where(eq(bot.id, botId))
  if (!b) throw new Error('không tìm thấy bot')
  const chain = (await readChain(db, b.id)).filter((e) => e.credentialId).map((e) => ({ credentialId: e.credentialId!, modelId: e.modelId }))
  const assigned = await db.select({ id: skill.id }).from(skillBot).innerJoin(skill, eq(skill.id, skillBot.skillId))
    .where(and(eq(skillBot.botId, b.id), isNull(skill.archivedAt))).orderBy(skill.name)
  const bodies: Record<string, Body> = {}
  const skills: BotSpec['skills'] = []
  for (const { id } of assigned) {
    const s = await readSkill(db as Tx, master, { id })
    if (!s) continue
    const body = { name: s.name, description: s.description, body: s.body }
    bodies[id] = body
    skills.push({ skillId: id, name: s.name, description: s.description, contentHash: skillContentHash(body) })
  }
  const conns = await db.select({ connectorId: botConnection.connectorId, connectionId: botConnection.connectionId, label: connection.accountLabel })
    .from(botConnection).innerJoin(connection, eq(connection.id, botConnection.connectionId)).where(eq(botConnection.botId, b.id)).orderBy(botConnection.connectorId)
  const spec = BotSpecZ.parse({
    specVersion: 1, name: b.name, mascot: b.mascot, description: b.description, instructions: b.instructions,
    models: chain, thinking: b.thinking, costReport: b.costReport, kbDocsOnly: b.kbDocsOnly,
    skillsOnlyAssigned: b.skillsOnlyAssigned, skills, connectorsOnlyAssigned: b.connectorsOnlyAssigned,
    connections: conns,
    approvalMode: b.approvalMode, disabledTools: [...b.disabledTools].sort(), fleetEnabled: b.fleetEnabled, memoryReview: b.memoryReview,
    computerKind: b.computerKind, computerId: b.computerId, offlineMode: b.offlineMode,
    engine: b.engine, agent: b.agent, agentComputerId: b.agentComputerId, agentModel: b.agentModel,
    voiceCredentialId: b.voiceCredentialId, voiceId: b.voiceId,
  })
  return { spec, bodies }
}

export async function latestVersion(db: DbLike, botId: string): Promise<number> {
  const [r] = await db.select({ n: max(botVersion.version) }).from(botVersion).where(eq(botVersion.botId, botId))
  return r?.n ?? 0
}

async function latestRow(db: DbLike, botId: string) {
  const [r] = await db.select().from(botVersion).where(eq(botVersion.botId, botId)).orderBy(desc(botVersion.version)).limit(1)
  return r ?? null
}

/** Khoá dòng bot (trong giao dịch) để mọi người ghi bản của cùng bot nối đuôi nhau. */
async function lockBot(tx: DbLike, botId: string): Promise<{ orgId: string; spaceId: string } | null> {
  const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, botId)).for('update')
  return b ?? null
}

/** Ghi spec thành bản mới nếu khác bản mới nhất. Gọi khi đã giữ khoá dòng bot `b`. */
async function writeVersion(db: DbLike, master: Buffer, b: { orgId: string; spaceId: string }, p: { botId: string; spec: BotSpec; bodies: Record<string, Body>; by: string; source: VersionSource; note?: string; restoredFrom?: number }): Promise<{ version: number } | null> {
  const hash = specHash(p.spec)
  const last = await latestRow(db, p.botId)
  if (last?.specHash === hash) return null
  const key = await spaceKeyOf(db, master, b.spaceId)
  const id = crypto.randomUUID()
  const version = (last?.version ?? 0) + 1
  for (const s of p.spec.skills) {
    const body = p.bodies[s.skillId]
    if (!body) continue
    await db.insert(botVersionSkill).values({ orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, skillId: s.skillId, contentHash: s.contentHash, body: seal(key, JSON.stringify(body), sAad(p.botId, s.skillId, s.contentHash, b.spaceId)) }).onConflictDoNothing()
  }
  await db.insert(botVersion).values({
    id, orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, version, spec: seal(key, JSON.stringify(p.spec), vAad(id, b.spaceId)), specHash: hash,
    skillRefs: p.spec.skills.map((s) => `${s.skillId}:${s.contentHash}`), source: p.source, restoredFrom: p.restoredFrom ?? null, by: p.by, note: (p.note ?? '').slice(0, 200),
  })
  if (version > BOT_VERSION_KEEP) {
    const cut = version - BOT_VERSION_KEEP
    await db.delete(botVersion).where(and(eq(botVersion.botId, p.botId), lte(botVersion.version, cut)))
    // Lần chạy thử gắn hoặc tham chiếu bản đã cắt cũng bỏ (kết quả xoá theo); lần đang chạy giữ lại.
    await db.delete(botTestRun).where(and(eq(botTestRun.botId, p.botId), ne(botTestRun.status, 'running'), or(lte(botTestRun.attachedVersion, cut), lte(botTestRun.candidateVersion, cut))))
    await db.execute(sql`delete from bot_version_skill s where s.bot_id = ${p.botId} and not exists (select 1 from bot_version v where v.bot_id = s.bot_id and (s.skill_id || ':' || s.content_hash) = any(v.skill_refs))`)
  }
  return { version }
}

/** Khoá bot, đọc cấu hình, so với bản mới nhất, ghi: tất cả trong một giao dịch (savepoint nếu `db` đã là giao dịch). */
export async function recordBotVersion(db: DbLike, master: Buffer, p: { botId: string; by: string; source: VersionSource; note?: string; restoredFrom?: number }): Promise<{ version: number } | null> {
  return db.transaction(async (tx) => {
    const b = await lockBot(tx, p.botId)
    if (!b) return null
    const { spec, bodies } = await readBotSpec(tx, master, p.botId)
    return writeVersion(tx, master, b, { ...p, spec, bodies })
  })
}

/** Số bản mới nhất; ghi `initial` (chưa có bản) hoặc `drift` (cấu hình lệch bản mới nhất) nếu cần. */
export async function ensureBotVersion(db: DbLike, master: Buffer, botId: string): Promise<number> {
  return db.transaction(async (tx) => {
    if (!await lockBot(tx, botId)) return 0
    const had = await latestVersion(tx, botId)
    await recordBotVersion(tx, master, { botId, by: 'system', source: had ? 'drift' : 'initial' })
    return latestVersion(tx, botId)
  })
}

export async function recordSkillVersions(db: DbLike, master: Buffer, p: { skillId: string; by: string }): Promise<void> {
  const bots = await db.select({ botId: skillBot.botId }).from(skillBot).where(eq(skillBot.skillId, p.skillId))
  for (const { botId } of bots) await recordBotVersion(db, master, { botId, by: p.by, source: 'skill' })
}

export async function backfillBotVersions(db: Db, master: Buffer, o: { batch?: number } = {}): Promise<number> {
  const batch = o.batch ?? 100
  const failed = new Set<string>()
  let made = 0
  for (;;) {
    const res = await db.execute<{ id: string }>(sql`select b.id from bot b where b.deleted_at is null and not exists (select 1 from bot_version v where v.bot_id = b.id) order by b.id limit ${batch + failed.size}`)
    const ids = res.rows.map((r) => r.id).filter((id) => !failed.has(id))
    if (!ids.length) return made
    for (const id of ids) {
      try {
        if (await recordBotVersion(db, master, { botId: id, by: 'system', source: 'initial' })) made++
      } catch (e) {
        failed.add(id)
        console.warn(`[bot-versions] không tạo được bản đầu cho bot ${id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
}

async function decode(db: DbLike, master: Buffer, row: typeof botVersion.$inferSelect, key?: Buffer) {
  const k = key ?? await spaceKeyOf(db, master, row.spaceId)
  return BotSpecZ.parse(JSON.parse(open(k, row.spec, vAad(row.id, row.spaceId))))
}

export async function skillBodiesOf(db: DbLike, master: Buffer, p: { botId: string; spaceId: string; skills: BotSpec['skills'] }): Promise<Record<string, Body>> {
  if (!p.skills.length) return {}
  const key = await spaceKeyOf(db, master, p.spaceId)
  const rows = await db.select().from(botVersionSkill).where(and(eq(botVersionSkill.botId, p.botId), inArray(botVersionSkill.skillId, p.skills.map((s) => s.skillId))))
  const out: Record<string, Body> = {}
  for (const s of p.skills) {
    const r = rows.find((x) => x.skillId === s.skillId && x.contentHash === s.contentHash)
    if (r) out[s.skillId] = JSON.parse(open(key, r.body, sAad(p.botId, s.skillId, s.contentHash, p.spaceId)))
  }
  return out
}

export async function getBotVersion(db: DbLike, master: Buffer, p: { botId: string; version: number }): Promise<{ spec: BotSpec; bodies: Record<string, Body> } | null> {
  const [row] = await db.select().from(botVersion).where(and(eq(botVersion.botId, p.botId), eq(botVersion.version, p.version)))
  if (!row) return null
  const spec = await decode(db, master, row)
  return { spec, bodies: await skillBodiesOf(db, master, { botId: p.botId, spaceId: row.spaceId, skills: spec.skills }) }
}

export async function listBotVersions(db: DbLike, master: Buffer, p: { botId: string; limit: number; before?: number }): Promise<BotVersionInfo[]> {
  const limit = Math.min(Math.max(p.limit, 1), 50)
  const rows = await db.select().from(botVersion)
    .where(and(eq(botVersion.botId, p.botId), p.before ? lt(botVersion.version, p.before) : undefined))
    .orderBy(desc(botVersion.version)).limit(limit + 1)
  if (!rows.length) return []
  const key = await spaceKeyOf(db, master, rows[0]!.spaceId)
  const specs = await Promise.all(rows.map((r) => decode(db, master, r, key)))
  return rows.slice(0, limit).map((r, i) => ({
    version: r.version, source: r.source as VersionSource, restoredFrom: r.restoredFrom, by: r.by, note: r.note, createdAt: r.createdAt,
    changes: changedLabels(specs[i + 1] ?? null, specs[i]!),
    widens: specs[i + 1] ? widensPermissions(specs[i + 1]!, specs[i]!) : [],
  }))
}
