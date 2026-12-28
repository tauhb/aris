import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { teamKey, type TeamFileData } from '@aris/contracts'
import { exportBot, freeSkillName, importBot, matchOf, ownSkillIn, previewImport, resolveImportSkill, type BotFileData, type ModelChoice } from './bot-file.ts'
import { createGroup } from './groups.ts'
import { bot, botConnection, botGroup, channel, connection, connector, groupMember, skillBot } from './schema/app.ts'
import type { Tx } from './tenant.ts'

type TeamBot = TeamFileData['bots'][number]
const splitModel = (s: string) => { const i = s.indexOf('/'); return { provider: s.slice(0, i), model: s.slice(i + 1) } }

/** Bot của đội dưới dạng tệp bot, để dùng lại previewImport và importBot. Chế độ duyệt luôn Hỏi; skill do nhập đội tạo riêng nên withSkills=false khi nhập. */
export function botFileOf(team: TeamFileData, bot: TeamBot, p: { withRoutines: boolean; withSkills: boolean }): BotFileData {
  const me = teamKey(bot.name)
  return {
    format: 'aris.bot', version: 1, exportedAt: new Date().toISOString(),
    bot: { name: bot.name, mascot: bot.mascot, description: bot.description, instructions: bot.instructions, thinking: bot.thinking, approvalMode: 'ask', disabledTools: bot.disabledTools },
    models: bot.models.map(splitModel),
    skills: p.withSkills ? bot.playbooks.flatMap((n) => { const pb = team.playbooks.find((x) => x.name === n); return pb ? [{ name: pb.name, description: pb.description, content: pb.content }] : [] }) : [],
    routines: p.withRoutines ? team.routines.filter((r) => teamKey(r.bot) === me).map((r) => ({ name: r.name, schedule: r.schedule as Record<string, unknown>, instruction: r.instruction, timezone: r.timezone, notify: r.notify })) : [],
  }
}

export interface TeamPreviewData {
  name: string; description: string
  bots: Array<{
    declaredName: string; name: string; mascot: TeamBot['mascot']; description: string; instructions: string
    models: Array<{ key: string; provider: string; model: string; match: { credentialId: string; modelId: string } | null }>
    playbooks: string[]
  }>
  available: Array<{ credentialId: string; modelId: string; label: string }>
  groups: Array<{ name: string; members: string[] }>
  playbooks: Array<{ name: string; description: string; content: string; existingId: string | null; newName: string; usedBy: string[] }>
  routines: Array<{ bot: string; name: string; describe: string; error: string | null; warning: string | null }>
  channels: Array<{ kind: string; name: string; defaultBot: string | null; note: string | null; have: boolean }>
  connections: Array<{ kind: string; app: string | null; label: string | null; why: string | null; bots: string[]; have: boolean }>
}

const norm = (s: string | null | undefined) => teamKey(s ?? '')

/** Kết nối khai trong tệp khớp kết nối đang dùng được của người nhập? Chỉ để báo trạng thái, không gán gì. */
export function connectionHave(d: { kind: string; app?: string | null; label?: string | null }, mine: Array<{ kind: string; composioApp: string | null; label: string }>): boolean {
  return mine.some((c) => {
    if (c.kind !== d.kind) return false
    if (d.kind === 'google_gmail' || d.kind === 'google_calendar' || d.kind === 'google_drive') return true
    if (d.kind === 'composio_app') return norm(c.composioApp) === norm(d.app)
    return norm(c.label) === norm(d.label)
  })
}

/** Xem trước một đội trước khi nhập vào space: tên sẽ có, model khớp, playbook, lịch, kênh và kết nối. Không ghi gì. */
export async function previewTeam(tx: Tx, p: { spaceId: string; ownerId: string; file: TeamFileData; available: ModelChoice[] }): Promise<TeamPreviewData> {
  const f = p.file
  const bots: TeamPreviewData['bots'] = []
  const routines: TeamPreviewData['routines'] = []
  for (const b of f.bots) {
    const pv = await previewImport(tx, { spaceId: p.spaceId, ownerId: p.ownerId, file: botFileOf(f, b, { withRoutines: true, withSkills: false }), available: p.available })
    bots.push({ declaredName: b.name, name: pv.name, mascot: b.mascot, description: b.description, instructions: b.instructions, models: pv.models, playbooks: b.playbooks })
    for (const r of pv.routines) routines.push({ bot: b.name, name: r.name, describe: r.describe, error: r.error, warning: r.warning })
  }
  const playbooks: TeamPreviewData['playbooks'] = []
  for (const pb of f.playbooks) {
    playbooks.push({
      name: pb.name, description: pb.description, content: pb.content,
      existingId: await ownSkillIn(tx, { spaceId: p.spaceId, ownerId: p.ownerId, name: pb.name }),
      newName: await freeSkillName(tx, p.ownerId, pb.name),
      usedBy: f.bots.filter((b) => b.playbooks.includes(pb.name)).map((b) => b.name),
    })
  }
  const kinds = new Set((await tx.select({ kind: channel.kind }).from(channel).where(and(eq(channel.spaceId, p.spaceId), eq(channel.status, 'connected')))).map((c) => c.kind))
  const mine = await tx.select({ kind: connector.kind, composioApp: connector.composioApp, label: connector.label })
    .from(connection).innerJoin(connector, eq(connector.id, connection.connectorId))
    .where(and(eq(connection.userId, p.ownerId), eq(connection.status, 'ok'), isNull(connector.archivedAt)))
  return {
    name: f.name, description: f.description, bots,
    available: p.available.map((m) => ({ credentialId: m.credentialId, modelId: m.modelId, label: m.label })),
    groups: f.groups.map((g) => ({ name: g.name, members: g.members })),
    playbooks, routines,
    channels: f.channels.map((c) => ({ kind: c.kind, name: c.name, defaultBot: c.defaultBot ?? null, note: c.note ?? null, have: kinds.has(c.kind) })),
    connections: f.connections.map((c) => ({ kind: c.kind, app: c.app ?? null, label: c.label ?? null, why: c.why ?? null, bots: c.bots, have: connectionHave(c, mine) })),
  }
}

export type TeamImportPick = { instructions: boolean; models: boolean; playbooks: boolean; routines: boolean }
export type ModelRefT = { credentialId: string; modelId: string }
export interface TeamImportResult {
  bots: Array<{ name: string; botId: string }>
  groups: Array<{ name: string; groupId: string }>
  droppedGroups: string[]
  skippedRoutines: Array<{ bot: string; name: string }>
}

/**
 * Tạo cả đội trong giao dịch của người gọi (hỏng giữa chừng thì người gọi hoàn tác tất cả). Mỗi bot đi qua importBot (luôn chế độ Hỏi, fleet tắt, chủ là người nhập);
 * playbook (skill) tạo hoặc dùng lại MỘT lần cho cả đội rồi gán; lịch tạm dừng; nhóm tạo cuối cùng, bỏ thành viên đã bỏ, dưới 2 bot thì bỏ cả nhóm.
 * Không tạo hay đụng kênh, kết nối, memory. Người gọi đã kiểm tệp bằng parseTeamFile và là thành viên space; available là model dùng được ở space đó.
 * modelMap[host/model]: model chọn thay (null là không dùng); model chưa khớp mà không có trong modelMap thì dùng fallbackModel (nếu có).
 */
export async function importTeam(tx: Tx, master: Buffer, p: {
  orgId: string; spaceId: string; ownerId: string; file: TeamFileData; pick: TeamImportPick
  modelMap: Record<string, ModelRefT | null>; fallbackModel: ModelRefT | null; skillMode: Record<string, 'use' | 'new'>
  skipBots: string[]; available: ModelChoice[]
}): Promise<TeamImportResult> {
  const f = p.file
  const skipped = new Set(p.skipBots.map(teamKey))
  const active = f.bots.filter((b) => !skipped.has(teamKey(b.name)))

  // Model: khoá chung cho mọi bot nên tính một lần.
  const modelMap: Record<string, ModelRefT | null> = {}
  if (p.pick.models) for (const b of active) for (const key of b.models) {
    if (Object.hasOwn(p.modelMap, key)) { modelMap[key] = p.modelMap[key]!; continue }
    if (p.fallbackModel && !matchOf(p.available, splitModel(key))) modelMap[key] = p.fallbackModel
  }

  // Playbook: chỉ cái có bot dùng; tạo hoặc dùng lại một lần.
  const skillIds = new Map<string, string>()
  if (p.pick.playbooks) for (const pb of f.playbooks) {
    if (!active.some((b) => b.playbooks.includes(pb.name))) continue
    skillIds.set(pb.name, await resolveImportSkill(tx, master, {
      spaceId: p.spaceId, ownerId: p.ownerId, skill: { name: pb.name, description: pb.description, content: pb.content },
      mode: Object.hasOwn(p.skillMode, pb.name) ? p.skillMode[pb.name] : undefined,
    }))
  }

  const created = new Map<string, string>()
  const skippedRoutines: TeamImportResult['skippedRoutines'] = []
  for (const b of active) {
    const file = botFileOf(f, b, { withRoutines: p.pick.routines, withSkills: false })
    const r = await importBot(tx, master, {
      orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, file,
      pick: { instructions: p.pick.instructions, models: p.pick.models, skills: false, routines: p.pick.routines, memory: false },
      modelMap, skillMode: {}, available: p.available,
    })
    created.set(teamKey(b.name), r.botId)
    for (const n of r.skippedRoutines) skippedRoutines.push({ bot: b.name, name: n })
    const linked = new Set<string>()
    for (const n of b.playbooks) {
      const skillId = skillIds.get(n)
      if (!skillId || linked.has(skillId)) continue
      linked.add(skillId)
      await tx.insert(skillBot).values({ skillId, botId: r.botId, orgId: p.orgId })
    }
  }

  const names = new Map((await tx.select({ id: bot.id, name: bot.name }).from(bot).where(inArray(bot.id, [...created.values()]))).map((r) => [r.id, r.name]))
  const groups: TeamImportResult['groups'] = []
  const droppedGroups: string[] = []
  for (const g of f.groups) {
    const ids = g.members.flatMap((m) => { const id = created.get(teamKey(m)); return id ? [id] : [] })
    if (ids.length < 2) { droppedGroups.push(g.name); continue }
    const { groupId } = await createGroup(tx, { orgId: p.orgId, spaceId: p.spaceId, name: g.name, createdBy: p.ownerId, botIds: ids })
    groups.push({ name: g.name, groupId })
  }
  return {
    bots: active.map((b) => ({ name: names.get(created.get(teamKey(b.name))!) ?? b.name, botId: created.get(teamKey(b.name))! })),
    groups, droppedGroups, skippedRoutines,
  }
}

/** Lý do bot không xuất được vào đội; null là xuất được. Chủ bot hoặc quản trị space (như bots.export); bot chạy bằng CLI trên máy thì không. */
export function teamBotReason(b: { ownerId: string; engine: string }, who: { userId: string; admin: boolean }): string | null {
  if (b.ownerId !== who.userId && !who.admin) return 'Anh không phải chủ bot hay quản trị space'
  if (b.engine === 'agent') return 'Chạy bằng CLI trên máy, chưa đóng gói được'
  return null
}

const oneLineOf = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max) || '-'

/**
 * Đóng gói các bot đã chọn (người gọi đã kiểm quyền từng bot bằng teamBotReason) thành dữ liệu đội. Không memory, không khoá, không id.
 * Bot, model, routine, playbook đi qua exportBot; nhóm giữ thành viên được chọn (bot chính đứng đầu), dưới 2 bot thì bỏ và đếm;
 * kênh chỉ loại, tên, bot mặc định; kết nối chỉ loại và tên nguồn.
 */
export async function exportTeam(tx: Tx, master: Buffer, p: { spaceId: string; userId: string; botIds: string[]; name: string; description: string; now?: Date }): Promise<{ data: TeamFileData; otherSkills: number; droppedGroups: number }> {
  const bots: TeamFileData['bots'] = []
  const playbooks = new Map<string, TeamFileData['playbooks'][number]>()
  const routines: TeamFileData['routines'] = []
  const nameById = new Map<string, string>()
  let otherSkills = 0
  for (const id of p.botIds) {
    const { data, otherSkills: o } = await exportBot(tx, master, { botId: id, userId: p.userId, withMemory: false, now: p.now })
    otherSkills += o
    nameById.set(id, data.bot.name)
    bots.push({
      name: data.bot.name, mascot: data.bot.mascot as TeamBot['mascot'], description: data.bot.description, instructions: data.bot.instructions,
      thinking: data.bot.thinking as TeamBot['thinking'], disabledTools: data.bot.disabledTools,
      models: data.models.map((m) => `${m.provider}/${m.model}`), playbooks: data.skills.map((s) => s.name),
    })
    for (const s of data.skills) if (!playbooks.has(s.name)) playbooks.set(s.name, { name: s.name, description: s.description, content: s.content })
    const used = new Set<string>()
    for (const r of data.routines) {
      let name = r.name, n = 2
      while (used.has(teamKey(name))) name = `${r.name} (${n++})`
      used.add(teamKey(name))
      routines.push({ bot: data.bot.name, name, schedule: r.schedule as TeamFileData['routines'][number]['schedule'], timezone: r.timezone, notify: r.notify as 'always' | 'when_new', instruction: r.instruction })
    }
  }

  const groups: TeamFileData['groups'] = []
  let droppedGroups = 0
  const all = await tx.select({ id: botGroup.id, name: botGroup.name, main: botGroup.mainBotId }).from(botGroup).where(and(eq(botGroup.spaceId, p.spaceId), isNull(botGroup.archivedAt)))
  for (const g of all) {
    const members = await tx.select({ botId: groupMember.botId }).from(groupMember).where(and(eq(groupMember.groupId, g.id), isNull(groupMember.removedAt))).orderBy(asc(groupMember.position))
    const kept = members.map((m) => m.botId).filter((id) => nameById.has(id))
    if (g.main && kept.includes(g.main)) kept.splice(0, kept.length, g.main, ...kept.filter((id) => id !== g.main))
    if (kept.length >= 2) groups.push({ name: oneLineOf(g.name, 100), members: kept.map((id) => nameById.get(id)!) })
    else if (kept.length > 0) droppedGroups++
  }

  const chans = await tx.select({ kind: channel.kind, name: channel.name, def: channel.defaultBotId }).from(channel).where(eq(channel.spaceId, p.spaceId))
  // Kênh email không xuất: tệp đội không mang thông tin đăng nhập nên không dựng lại được hộp thư từ tệp.
  const channels: TeamFileData['channels'] = chans.filter((c) => c.kind !== 'email' && c.def && nameById.has(c.def))
    .map((c) => ({ kind: c.kind as TeamFileData['channels'][number]['kind'], name: oneLineOf(c.name, 100), defaultBot: nameById.get(c.def!)! }))

  const links = await tx.select({ connectorId: botConnection.connectorId, botId: botConnection.botId, kind: connector.kind, label: connector.label, composioApp: connector.composioApp })
    .from(botConnection).innerJoin(connector, eq(connector.id, botConnection.connectorId))
    .where(and(inArray(botConnection.botId, p.botIds), isNull(connector.archivedAt)))
  const byConnector = new Map<string, TeamFileData['connections'][number]>()
  for (const l of links) {
    const cur = byConnector.get(l.connectorId) ?? {
      kind: l.kind as TeamFileData['connections'][number]['kind'],
      ...(l.kind === 'composio_app' && l.composioApp ? { app: oneLineOf(l.composioApp, 100) } : {}),
      ...(l.kind === 'mcp' || l.kind === 'openapi' || l.kind === 'graphql' ? { label: oneLineOf(l.label, 100) } : {}),
      bots: [],
    }
    cur.bots.push(nameById.get(l.botId)!)
    byConnector.set(l.connectorId, cur)
  }

  return {
    data: { format: 'aris.team', version: 1, name: p.name, description: p.description, bots, groups, playbooks: [...playbooks.values()], routines, channels, connections: [...byConnector.values()] },
    otherSkills, droppedGroups,
  }
}
