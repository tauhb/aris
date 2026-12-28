import { and, eq, inArray, isNull } from 'drizzle-orm'
import { BotLifecycleError, freeBotName, sameNameOf } from './bot-lifecycle.ts'
import { readChain, writeRest } from './bot-models.ts'
import { isReservedBotName, lockBotNames } from './bot-names.ts'
import { MEMORY_LIMITS, newItemId, readMemory, renderItems, writeMemory } from './memory.ts'
import { createRoutine, listRoutines, ROUTINE_LIMITS, RoutineError } from './routines.ts'
import { describe as describeTrigger, TriggerError, validateTrigger, validTimezone } from './schedule.ts'
import { readSkill, saveSkill, SKILL_LIMITS } from './skills.ts'
import { bot, modelCredential, skill, skillBot, thread } from './schema/app.ts'
import type { Tx } from './tenant.ts'

/** Bản dữ liệu của tệp .aris.json; API kiểm lại bằng BotFile (contracts) trước khi trả. */
export interface BotFileData {
  format: 'aris.bot'; version: 1; exportedAt: string
  bot: { name: string; mascot: string; description: string; instructions: string; thinking: string | null; approvalMode: string; disabledTools: string[] }
  models: Array<{ provider: string; model: string }>
  skills: Array<{ name: string; description: string; content: string }>
  routines: Array<{ name: string; schedule: Record<string, unknown>; instruction: string; timezone: string; notify: string }>
  memory?: Array<{ text: string }>
}

/** Host của base URL nhà cung cấp, '' nếu URL hỏng. Tệp nhận model theo host + tên model, không theo id nhà cung cấp. */
export const providerOf = (baseUrl: string): string => { try { return new URL(baseUrl).host } catch { return '' } }
const FILE_TRIGGERS = new Set(['schedule', 'once', 'watch'])

/**
 * Đọc cấu hình bot thành dữ liệu tệp. Không có bí mật, khoá, id nội bộ, lịch sử; lịch webhook/GitHub bỏ,
 * routine.model bỏ; ghi chú chỉ khi withMemory. Chạy trên tx của người gọi: nhà cung cấp RLS ẩn thì model đó không vào tệp.
 * Chỉ skill của người export (userId) vào tệp: admin space export bot có skill của thành viên khác thì skill đó bỏ ra, otherSkills đếm để báo.
 */
export async function exportBot(tx: Tx, master: Buffer, p: { botId: string; userId: string; withMemory: boolean; now?: Date }): Promise<{ data: BotFileData; otherSkills: number }> {
  const [b] = await tx.select().from(bot).where(and(eq(bot.id, p.botId), isNull(bot.deletedAt)))
  if (!b) throw new Error('không tìm thấy bot')
  const chain = (await readChain(tx, b.id)).filter((e) => e.credentialId)
  const creds = chain.length
    ? await tx.select({ id: modelCredential.id, baseUrl: modelCredential.baseUrl }).from(modelCredential).where(inArray(modelCredential.id, chain.map((e) => e.credentialId!)))
    : []
  const models = chain.flatMap((e) => {
    const host = providerOf(creds.find((c) => c.id === e.credentialId)?.baseUrl ?? '')
    return host ? [{ provider: host, model: e.modelId }] : []
  })
  const assigned = await tx.select({ id: skill.id, ownerUserId: skill.ownerUserId }).from(skillBot).innerJoin(skill, eq(skill.id, skillBot.skillId)).where(and(eq(skillBot.botId, b.id), eq(skill.ownerKind, 'user'), isNull(skill.archivedAt)))
  const skills: BotFileData['skills'] = []
  for (const s of assigned.filter((x) => x.ownerUserId === p.userId)) {
    const full = await readSkill(tx, master, { id: s.id })
    if (full) skills.push({ name: full.name, description: full.description, content: full.body })
  }
  const now = p.now ?? new Date()
  // listRoutines đã bỏ lịch lưu trữ. Lịch một lần chỉ vào tệp khi còn chờ chạy: lời nhắc (remind) là việc riêng của người,
  // nhập sang sẽ thành việc gọi model; lịch đã chạy hoặc đã qua giờ thì import từ chối.
  const pending = (r: { trigger: { kind: string; at?: string; remind?: true }; lastRunAt: Date | null }) =>
    r.trigger.kind !== 'once' || (!r.trigger.remind && !r.lastRunAt && new Date(r.trigger.at ?? '').getTime() > now.getTime())
  const routines = (await listRoutines(tx, master, { spaceId: b.spaceId, botId: b.id })).filter((r) => FILE_TRIGGERS.has(r.trigger.kind) && pending(r)).map((r) => {
    const { remind: _remind, ...schedule } = r.trigger as Record<string, unknown>
    return { name: r.name, schedule, instruction: r.instruction, timezone: r.timezone, notify: r.notify }
  })
  const out: BotFileData = {
    format: 'aris.bot', version: 1, exportedAt: now.toISOString(),
    bot: { name: b.name, mascot: b.mascot, description: b.description, instructions: b.instructions, thinking: b.thinking, approvalMode: b.approvalMode, disabledTools: b.disabledTools },
    models, skills, routines,
  }
  if (p.withMemory) out.memory = (await readMemory(tx, master, { spaceId: b.spaceId, scope: 'bot', botId: b.id, userId: p.userId })).items.map((i) => ({ text: i.text }))
  return { data: out, otherSkills: assigned.filter((x) => x.ownerUserId !== p.userId).length }
}

/** Model dùng được ở space đích; host là host base URL của nhà cung cấp, để khớp mục model trong tệp. */
export interface ModelChoice { credentialId: string; modelId: string; label: string; host: string }
export type ImportPick = { instructions: boolean; models: boolean; skills: boolean; routines: boolean; memory: boolean }
type ModelRef = { credentialId: string; modelId: string }

export interface ImportPreviewData {
  bot: { name: string; mascot: string; description: string }
  name: string; exportedAt: string
  instructions: { chars: number }
  models: Array<{ key: string; provider: string; model: string; match: ModelRef | null }>
  available: Array<ModelRef & { label: string }>
  skills: Array<{ name: string; description: string; existingId: string | null; newName: string }>
  routines: Array<{ name: string; describe: string; error: string | null; warning: string | null }>
  /** count: số mục sẽ nhập; skipped: mục bỏ vì trống, nhiều dòng, có <!-- hoặc vượt 16 KiB. */
  memory: { count: number; skipped: number }
}

const modelKey = (m: { provider: string; model: string }) => `${m.provider}/${m.model}`
export const matchOf = (available: ModelChoice[], m: { provider: string; model: string }) => available.find((x) => x.host === m.provider && x.modelId === m.model) ?? null

/**
 * Tên skill còn trống của người dùng (skill là duy nhất theo chủ, mọi space): base, base-imported, base-imported-2…, cắt cho vừa 64 ký tự.
 * skip: tên đã biết là trùng dù không thấy qua RLS (skill ở space người đó đã rời).
 */
export async function freeSkillName(tx: Tx, ownerUserId: string, base: string, skip: ReadonlySet<string> = new Set()): Promise<string> {
  const taken = async (n: string) => skip.has(n) || (await tx.select({ id: skill.id }).from(skill).where(and(eq(skill.ownerUserId, ownerUserId), eq(skill.ownerKind, 'user'), eq(skill.name, n), isNull(skill.archivedAt)))).length > 0
  if (!(await taken(base))) return base
  for (let i = 1; ; i++) {
    const tail = i === 1 ? '-imported' : `-imported-${i}`
    const n = `${base.slice(0, SKILL_LIMITS.name - tail.length).replace(/-+$/, '')}${tail}`
    if (!(await taken(n))) return n
  }
}

export async function ownSkillIn(tx: Tx, p: { spaceId: string; ownerId: string; name: string }): Promise<string | null> {
  const [s] = await tx.select({ id: skill.id }).from(skill).where(and(eq(skill.spaceId, p.spaceId), eq(skill.ownerUserId, p.ownerId), eq(skill.name, p.name), isNull(skill.archivedAt)))
  return s?.id ?? null
}

/** Tên gốc là "everyone" (gọi mọi bot trong nhóm) thì bắt đầu từ "(2)". */
const importNameOf = (base: string) => (isReservedBotName(base) ? (n: number) => sameNameOf(base)(n + 1) : sameNameOf(base))

/**
 * Ghi chú nhập được, theo đúng luật writeMemory: một dòng, không trống, không có <!--, tổng không quá 16 KiB.
 * Tệp là dữ liệu ngoài: mục hỏng bị bỏ và đếm, không làm hỏng cả lần nhập.
 */
function importableMemory(memory: BotFileData['memory']): { items: Array<{ id: string; text: string }>; skipped: number } {
  const items: Array<{ id: string; text: string }> = []
  const taken = new Set<string>()
  let bytes = 0, skipped = 0
  for (const m of memory ?? []) {
    const text = m.text
    if (!text.trim() || /[\r\n]/.test(text) || text.includes('<!--') || text.length > MEMORY_LIMITS.item) { skipped++; continue }
    const id = newItemId(taken)
    const size = Buffer.byteLength(renderItems([{ id, text }], { meta: false }))
    if (bytes + size > MEMORY_LIMITS.doc) { skipped++; continue }
    taken.add(id); bytes += size; items.push({ id, text })
  }
  return { items, skipped }
}

const WATCH_LOCAL = 'Lịch theo dõi chạy lệnh hoặc đọc tệp trên máy khi bật. Kiểm lại trước khi bật.'

function checkRoutine(r: BotFileData['routines'][number]): { describe: string; error: string | null; warning: string | null } {
  const source = (r.schedule as { kind?: unknown; source?: unknown })
  const warning = source.kind === 'watch' && (source.source === 'command' || source.source === 'file') ? WATCH_LOCAL : null
  return { ...routineError(r), warning }
}

function routineError(r: BotFileData['routines'][number]): { describe: string; error: string | null } {
  if (!validTimezone(r.timezone)) return { describe: '', error: 'Múi giờ không hợp lệ' }
  // Cùng giới hạn createRoutine: lịch xem trước là hợp lệ thì lúc nhập không bị bỏ.
  if (!r.instruction.trim() || r.instruction.length > ROUTINE_LIMITS.instruction) return { describe: '', error: 'Chỉ dẫn routine trống hoặc quá dài' }
  try { return { describe: describeTrigger(validateTrigger(r.schedule), r.timezone), error: null } } catch (e) {
    if (e instanceof TriggerError) return { describe: '', error: e.message }
    throw e
  }
}

/** Xem trước khi nhập: tên sẽ có, model khớp theo host + tên model, skill trùng tên, lịch lỗi. Không ghi gì. */
export async function previewImport(tx: Tx, p: { spaceId: string; ownerId: string; file: BotFileData; available: ModelChoice[] }): Promise<ImportPreviewData> {
  const f = p.file
  const skills: ImportPreviewData['skills'] = []
  for (const s of f.skills) {
    skills.push({ name: s.name, description: s.description, existingId: await ownSkillIn(tx, { spaceId: p.spaceId, ownerId: p.ownerId, name: s.name }), newName: await freeSkillName(tx, p.ownerId, s.name) })
  }
  return {
    bot: { name: f.bot.name, mascot: f.bot.mascot, description: f.bot.description },
    name: await freeBotName(tx, p.spaceId, importNameOf(f.bot.name)),
    exportedAt: f.exportedAt,
    instructions: { chars: f.bot.instructions.length },
    models: f.models.map((m) => {
      const hit = matchOf(p.available, m)
      return { key: modelKey(m), provider: m.provider, model: m.model, match: hit ? { credentialId: hit.credentialId, modelId: hit.modelId } : null }
    }),
    available: p.available.map((m) => ({ credentialId: m.credentialId, modelId: m.modelId, label: m.label })),
    skills,
    routines: f.routines.map((r) => ({ name: r.name, ...checkRoutine(r) })),
    memory: (({ items, skipped }) => ({ count: items.length, skipped }))(importableMemory(f.memory)),
  }
}

const uniqueViolation = (e: unknown): boolean => {
  for (let c: unknown = e; c && typeof c === 'object'; c = (c as { cause?: unknown }).cause) if ((c as { code?: unknown }).code === '23505') return true
  return false
}

/**
 * Skill cho một mục skill của tệp: mode 'use' (mặc định khi người nhập đã có skill cùng tên ở space) gắn skill có sẵn, còn lại tạo bản mới.
 * Skill duy nhất theo chủ ở mọi space; RLS ẩn skill ở space đã rời nên tên có thể vẫn trùng: savepoint rồi thử tên sau.
 */
export async function resolveImportSkill(tx: Tx, master: Buffer, p: {
  spaceId: string; ownerId: string; skill: { name: string; description: string; content: string }; mode?: 'use' | 'new'
}): Promise<string> {
  const existing = await ownSkillIn(tx, { spaceId: p.spaceId, ownerId: p.ownerId, name: p.skill.name })
  const mode = p.mode ?? (existing ? 'use' : 'new')
  if (mode === 'use' && existing) return existing
  const skip = new Set<string>()
  for (;;) {
    const n = await freeSkillName(tx, p.ownerId, p.skill.name, skip)
    try {
      return (await tx.transaction((sp) => saveSkill(sp, master, { spaceId: p.spaceId, ownerUserId: p.ownerId, name: n, description: p.skill.description, body: p.skill.content, source: 'manual' }))).id
    } catch (e) {
      if (!uniqueViolation(e) || skip.has(n)) throw e
      skip.add(n)
    }
  }
}

/**
 * Tạo bot mới từ tệp trong space đích, chủ là người nhập. Luôn ở chế độ Hỏi; fleet tắt, không created_by_bot_id.
 * Tên, linh vật, mô tả, thinking, tool tắt luôn lấy; phần còn lại theo pick. Lịch tạm dừng; lịch lỗi thì bỏ, trả tên trong skippedRoutines; ghi chú hỏng bỏ, trả số trong skippedMemory.
 * Người gọi đã kiểm tệp bằng parseBotFile và là thành viên space; available là model dùng được ở space đó.
 */
export async function importBot(tx: Tx, master: Buffer, p: {
  orgId: string; spaceId: string; ownerId: string; file: BotFileData; pick: ImportPick
  modelMap: Record<string, ModelRef | null>; skillMode: Record<string, 'use' | 'new'>; available: ModelChoice[]
}): Promise<{ botId: string; skippedRoutines: string[]; skippedMemory: number }> {
  const f = p.file
  await lockBotNames(tx, p.spaceId)
  const name = await freeBotName(tx, p.spaceId, importNameOf(f.bot.name))
  const chosen: ModelRef[] = []
  if (p.pick.models) for (const m of f.models) {
    const key = modelKey(m)
    const want = Object.hasOwn(p.modelMap, key) ? p.modelMap[key] : matchOf(p.available, m)
    if (!want) continue
    if (!p.available.some((x) => x.credentialId === want.credentialId && x.modelId === want.modelId)) throw new BotLifecycleError('INVALID', 'Model này không dùng được ở space.')
    if (!chosen.some((c) => c.credentialId === want.credentialId && c.modelId === want.modelId)) chosen.push({ credentialId: want.credentialId, modelId: want.modelId })
  }
  const [row] = await tx.insert(bot).values({
    orgId: p.orgId, spaceId: p.spaceId, ownerId: p.ownerId, name, mascot: f.bot.mascot, description: f.bot.description,
    instructions: p.pick.instructions ? f.bot.instructions : '', thinking: f.bot.thinking, disabledTools: f.bot.disabledTools,
    approvalMode: 'ask', modelProvider: chosen[0]?.credentialId ?? null, modelId: chosen[0]?.modelId ?? null,
  }).returning({ id: bot.id })
  const botId = row!.id
  await tx.insert(thread).values({ orgId: p.orgId, spaceId: p.spaceId, botId, userId: p.ownerId })
  await writeRest(tx, botId, p.orgId, chosen.slice(1))

  if (p.pick.skills) {
    const attached = new Set<string>()
    for (const s of f.skills) {
      const skillId = await resolveImportSkill(tx, master, { spaceId: p.spaceId, ownerId: p.ownerId, skill: s, mode: Object.hasOwn(p.skillMode, s.name) ? p.skillMode[s.name] : undefined })
      if (attached.has(skillId)) continue
      attached.add(skillId)
      await tx.insert(skillBot).values({ skillId, botId, orgId: p.orgId })
    }
  }

  const skippedRoutines: string[] = []
  if (p.pick.routines) for (const r of f.routines) {
    try {
      await createRoutine(tx, master, { spaceId: p.spaceId, botId, name: r.name, instruction: r.instruction, trigger: r.schedule, notify: r.notify as 'always' | 'when_new', model: null, timezone: r.timezone, createdBy: `user:${p.ownerId}`, enabled: false })
    } catch (e) {
      if (!(e instanceof RoutineError)) throw e
      skippedRoutines.push(r.name)
    }
  }

  let skippedMemory = 0
  if (p.pick.memory && f.memory?.length) {
    const { items, skipped } = importableMemory(f.memory)
    skippedMemory = skipped
    if (items.length) await writeMemory(tx, master, { spaceId: p.spaceId, scope: 'bot', botId, userId: p.ownerId, by: `user:${p.ownerId}`, change: () => items })
  }
  return { botId, skippedRoutines, skippedMemory }
}
