import { and, eq, inArray, isNull } from 'drizzle-orm'
import { applyBotChange, botNameKey, botNameTaken, botsWaiting, checkTrigger, claimDecisionApply, createRoutine, createGroup, describeTrigger, ensureSection, GROUP_MAX_BOTS, GROUP_MIN_BOTS, GroupError, groupMembers, instructionsVersion, lockBotNames, nextRun, privateSessionKey, readDecision, ROUTINE_LIMITS, routineTimezone, RoutineError, schema, SectionError, threadForPerson, updateGroup, type BotChanges, type Db, type Tx, effectiveMode, type Mode } from '@aris/db'
import type { BridgeCall, BridgeResult } from '../computers/bridge-calls.ts'
import { HandError } from '../computers/hub.ts'

import type { BotSettings } from '../bot-settings.ts'
import { versionBot } from '../bot-versions.ts'
import type { Projector } from '../projector.ts'

export const FLEET_HARD_TOOLS = new Set(['spawn_bot', 'set_child_instructions', 'set_child_bot_model', 'create_child_routine', 'create_group', 'update_group'])
export const FLEET_TOOLS = new Set([...FLEET_HARD_TOOLS, 'list_fleet', 'organize_bot'])
const CALLS = ['fleet.list', 'fleet.organize', 'fleet.spawn', 'fleet.setInstructions', 'fleet.setModel', 'fleet.createRoutine', 'fleet.createGroup', 'fleet.updateGroup']
export const isFleetCall = (tool: string) => CALLS.includes(tool)
export const MAX_CHILDREN = 10
const MAX_CHILD_ROUTINES = 3
const MIN_GAP_MS = 30 * 60_000
const GAP_MAX_RUNS = 2000
const GAP_HORIZON_MS = 370 * 24 * 3600_000
const LIST_MAX = 200
/** Bằng giới hạn tên nhóm ở contract của web (Task 11). */
const GROUP_NAME_MAX = 60
const bad = (m: string) => new HandError('BAD_PARAMS', m)
type BotRow = typeof schema.bot.$inferSelect

/** Quản lý bot con: runtime là nơi quyết định quyền, bridge chỉ chuyển lời gọi. */
export class Fleet {
  constructor(private o: {
    db: Db; master: Buffer; projector: Pick<Projector, 'postCard'>
    settings: Pick<BotSettings, 'clean' | 'noSecret'>
    updated(botId: string): Promise<void>
    /** Nhóm đổi thành viên: huỷ lượt của bot bị gỡ. */
    groupChanged(threadId: string, removed: string[]): Promise<void>
  }) {}

  private async bot(id: string): Promise<BotRow> {
    const [b] = await this.o.db.select().from(schema.bot).where(eq(schema.bot.id, id))
    if (!b) throw new HandError('NOT_FOUND', 'không có bot')
    return b
  }

  /** Lý do từ chối, null là qua. Kiểm ở cửa duyệt cho mọi lời gọi, cả đọc. */
  async authorize(botId: string, runs: Array<{ trigger: string }>): Promise<string | null> {
    const b = await this.bot(botId)
    if (!b.fleetEnabled) return 'Quản lý bot con: fleet đang tắt cho bot này. Nhờ người dùng bật trong ngăn của bot.'
    if (!runs.length || runs.some((r) => r.trigger !== 'user')) return 'Tool quản lý bot con chỉ dùng được trong lượt người dùng bắt đầu.'
    return null
  }

  /** Con của mình, đang hoạt động, cùng space và cùng chủ. Không lộ bot khác có tồn tại hay không. */
  private async child(me: BotRow, id: unknown, db: Pick<Db, 'select'> = this.o.db): Promise<BotRow> {
    const [c] = typeof id === 'string' && id ? await db.select().from(schema.bot).where(eq(schema.bot.id, id)) : []
    if (!c || c.createdByBotId !== me.id || c.spaceId !== me.spaceId || c.ownerId !== me.ownerId || c.archivedAt) throw new HandError('DENIED', 'Bot này không do bạn tạo, nên bạn không quản lý được.')
    return c
  }

  private async children(me: BotRow, db: Pick<Db, 'select'> = this.o.db): Promise<BotRow[]> {
    return db.select().from(schema.bot).where(and(eq(schema.bot.createdByBotId, me.id), eq(schema.bot.spaceId, me.spaceId), eq(schema.bot.ownerId, me.ownerId), isNull(schema.bot.archivedAt)))
  }

  private async list(me: BotRow, a: Record<string, unknown>) {
    const sections = await this.o.db.select().from(schema.botSection).where(eq(schema.botSection.spaceId, me.spaceId))
    const sectionName = (id: string | null) => sections.find((s) => s.id === id)?.name ?? null
    if (a.bot_id !== undefined) {
      const c = await this.child(me, a.bot_id)
      const version = await this.o.db.transaction((tx) => instructionsVersion(tx, c.id))
      return { id: c.id, name: c.name, description: c.description, model: c.modelProvider && c.modelId ? `${c.modelProvider}/${c.modelId}` : null, section: sectionName(c.sectionId), instructions: c.instructions, version }
    }
    const kids = await this.children(me)
    const waiting = new Set((await this.o.db.transaction((tx) => botsWaiting(tx, this.o.master, [me.spaceId]))).map((w) => w.botId))
    return {
      count: `${kids.length}/${MAX_CHILDREN}`, sections: sections.map((s) => s.name), truncated: kids.length > LIST_MAX,
      bots: kids.slice(0, LIST_MAX).map((c) => ({ id: c.id, name: c.name, description: c.description, model: c.modelId, section: sectionName(c.sectionId), waiting: waiting.has(c.id) })),
    }
  }

  private async organize(me: BotRow, a: Record<string, unknown>) {
    const c = await this.child(me, a.bot_id)
    if (a.section === null || a.section === '') {
      await this.o.db.update(schema.bot).set({ sectionId: null }).where(eq(schema.bot.id, c.id))
      return { section: null }
    }
    if (typeof a.section !== 'string') throw bad('section phải là tên, hoặc null để bỏ khỏi section')
    const s = await this.o.db.transaction((tx) => ensureSection(tx, { spaceId: c.spaceId, orgId: c.orgId, name: a.section as string })).catch((e) => { throw e instanceof SectionError ? bad(e.message) : e })
    await this.o.db.update(schema.bot).set({ sectionId: s.id }).where(eq(schema.bot.id, c.id))
    return { section: s.name }
  }

  /** Kiểm tham số rồi trả JSON cho thẻ; ném BAD_PARAMS để cửa duyệt từ chối ngay, không hiện thẻ. */
  async preview(botId: string, runId: string | undefined, tool: string, args: unknown): Promise<string> {
    const me = await this.bot(botId)
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
    if (tool === 'spawn_bot') return JSON.stringify({ action: 'spawn', ...(await this.spawnPlan(me, a)) })
    if (tool === 'set_child_instructions') return JSON.stringify(await this.instructionsPlan(me, runId, a))
    if (tool === 'set_child_bot_model') return JSON.stringify(await this.modelPlan(me, a))
    if (tool === 'create_child_routine') return JSON.stringify(await this.routinePlan(me, a))
    if (tool === 'create_group') return JSON.stringify(await this.groupCreatePlan(me, a))
    if (tool === 'update_group') return JSON.stringify(await this.groupUpdatePlan(me, a))
    throw bad(`không có tool ${tool}`)
  }

  /**
   * Bot theo tên trong space, cùng chủ, chưa lưu trữ, không phải CLI. Nhóm không phải ranh giới quyền nhưng bot của người khác chưa chốt (mục 14).
   * `skip`: bot đã là thành viên thì không thêm nữa nên bỏ qua, không kiểm chủ hay CLI.
   */
  private async groupBots(me: BotRow, names: unknown, skip: Set<string> = new Set()): Promise<BotRow[]> {
    if (!Array.isArray(names)) throw bad('bots phải là danh sách tên')
    const rows = await this.o.db.select().from(schema.bot).where(and(eq(schema.bot.spaceId, me.spaceId), isNull(schema.bot.archivedAt)))
    return names.flatMap((n) => {
      const hit = rows.find((b) => botNameKey(b.name) === botNameKey(String(n)))
      if (!hit) throw bad(`không có bot tên "${String(n)}" trong space`)
      if (skip.has(hit.id)) return []
      if (hit.ownerId !== me.ownerId) throw bad(`${hit.name} không cùng chủ với bạn nên chưa thêm được vào nhóm.`)
      if (hit.engine === 'agent') throw bad(`${hit.name} chạy bằng CLI trên máy nên chưa dùng được trong nhóm.`)
      return [hit]
    })
  }

  private async groupName(me: BotRow, raw: unknown): Promise<string> {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim()
    if (!name || name.length > GROUP_NAME_MAX) throw bad(`tên nhóm từ 1 đến ${GROUP_NAME_MAX} ký tự`)
    await this.o.settings.noSecret(me.id, [['name', name]])
    return name
  }

  private async groupCreatePlan(me: BotRow, a: Record<string, unknown>) {
    const name = await this.groupName(me, a.name)
    const others = (await this.groupBots(me, a.bots)).filter((b) => b.id !== me.id)
    const main = a.main === undefined ? me : (await this.groupBots(me, [a.main]))[0]!
    const all = [me, ...others.filter((b, i) => others.findIndex((x) => x.id === b.id) === i)]
    if (!all.some((b) => b.id === main.id)) throw bad('Bot chính phải là thành viên của nhóm.')
    if (all.length < GROUP_MIN_BOTS || all.length > GROUP_MAX_BOTS) throw bad(`Nhóm cần ${GROUP_MIN_BOTS}–${GROUP_MAX_BOTS} bot.`)
    // Bot chính đứng đầu vì createGroup lấy bot đầu làm bot chính; thẻ giữ thứ tự người đọc dễ theo dõi.
    return { action: 'group-create', name, main: main.name, members: all.map((b) => ({ id: b.id, name: b.name })), order: [main.id, ...all.filter((b) => b.id !== main.id).map((b) => b.id)] }
  }

  private async groupOfMine(me: BotRow, name: unknown) {
    const rows = await this.o.db.select().from(schema.botGroup).where(and(eq(schema.botGroup.spaceId, me.spaceId), isNull(schema.botGroup.archivedAt)))
    const hits = rows.filter((g) => botNameKey(g.name) === botNameKey(String(name ?? '')))
    const mine: typeof rows = []
    for (const g of hits) if ((await this.o.db.transaction((tx) => groupMembers(tx, g.id))).some((m) => m.botId === me.id)) mine.push(g)
    if (!mine.length) throw bad('Bạn không phải thành viên của nhóm nào tên này.')
    if (mine.length > 1) throw bad('Có nhiều nhóm cùng tên, báo người dùng đổi tên một nhóm.')
    return mine[0]!
  }

  private async groupUpdatePlan(me: BotRow, a: Record<string, unknown>) {
    const g = await this.groupOfMine(me, a.group)
    const asked = a.name === undefined ? undefined : await this.groupName(me, a.name)
    // Tên trùng tên hiện tại không phải thay đổi.
    const name = asked === g.name ? undefined : asked
    const members = await this.o.db.transaction((tx) => groupMembers(tx, g.id))
    // Lọc thành viên đã có trước khi kiểm chủ: thành viên cũ khác chủ ghi lại trong add không phải lỗi.
    const add = a.add === undefined ? [] : await this.groupBots(me, a.add, new Set(members.map((m) => m.botId)))
    const remove = (Array.isArray(a.remove) ? a.remove : []).map((n) => {
      const hit = members.find((m) => botNameKey(m.name) === botNameKey(String(n)))
      if (!hit) throw bad(`${String(n)} không ở trong nhóm.`)
      // Gỡ bot huỷ lượt của bot đó: như API, chỉ bot cùng chủ mới gỡ được.
      if (hit.ownerId !== me.ownerId) throw bad(`${hit.name} không cùng chủ với bạn nên không gỡ được khỏi nhóm.`)
      return hit
    })
    // Bot chính chọn trong số thành viên sau khi thêm và bớt.
    const pool = [...members.filter((m) => !remove.some((r) => r.botId === m.botId)).map((m) => ({ botId: m.botId, name: m.name })), ...add.map((b) => ({ botId: b.id, name: b.name }))]
    const picked = a.main === undefined ? undefined : pool.find((m) => botNameKey(m.name) === botNameKey(String(a.main)))
    if (a.main !== undefined && !picked) throw bad('Bot chính phải là thành viên của nhóm.')
    // Chọn lại đúng bot chính hiện tại không phải thay đổi.
    const main = picked && picked.botId !== g.mainBotId ? picked : undefined
    if (pool.length < GROUP_MIN_BOTS || pool.length > GROUP_MAX_BOTS) throw bad(`Nhóm cần ${GROUP_MIN_BOTS}–${GROUP_MAX_BOTS} bot.`)
    if (!name && !add.length && !remove.length && !main) throw bad('Không có gì để sửa: đổi tên, đổi bot chính, thêm hay gỡ bot.')
    const mainBefore = main ? members.find((m) => m.botId === g.mainBotId)?.name ?? null : null
    return { action: 'group-update', groupId: g.id, threadId: g.threadId, group: g.name, ...(name ? { name } : {}), added: add.map((b) => b.name), addIds: add.map((b) => b.id), removed: remove.map((m) => m.name), removeIds: remove.map((m) => m.botId), ...(main ? { main: main.name, mainId: main.botId, mainBefore } : {}) }
  }

  private async applyGroupCreate(me: BotRow, runId: string, decisionId: string, p: { name: string; order: string[]; main: string; members: Array<{ id: string; name: string }> }) {
    const made = await this.o.db.transaction(async (tx) => {
      if (!(await claimDecisionApply(tx, decisionId))) return null
      // Kiểm lại cùng chủ lúc áp dụng: bot có thể đã đổi chủ từ khi thẻ được tạo.
      const owners = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(inArray(schema.bot.id, p.order))
      if (owners.length !== p.order.length || owners.some((b) => b.ownerId !== me.ownerId)) throw bad('Có bot không còn cùng chủ với bạn.')
      return createGroup(tx, { orgId: me.orgId, spaceId: me.spaceId, name: p.name, createdBy: me.ownerId, botIds: p.order })
    }).catch((e) => { if (e instanceof GroupError) throw bad(e.message); throw e })
    if (!made) return { name: p.name, repeat: true, note: 'Nhóm đã được tạo trước đó.' }
    await this.o.projector.postCard(me.id, runId, { kind: 'group-created', id: crypto.randomUUID(), groupId: made.groupId, name: p.name }).catch((e) => console.error('[fleet] thẻ tạo nhóm:', (e as Error).message))
    // Kể đủ thành viên, cả bot gọi, và nói rõ luồng chung: bot từng kể thiếu chính mình và nói các bot không thấy tin của nhau.
    const members = p.members.map((m) => (m.id === me.id ? `${m.name} (bạn)` : m.name))
    return { name: p.name, members, main: p.main, note: `Đã tạo nhóm "${p.name}" gồm ${members.join(', ')}; bot chính là ${p.main}. Mọi thành viên cùng đọc một luồng nhóm nên thấy tin của nhau; bộ nhớ, tệp và máy vẫn riêng từng bot. Người dùng mở nhóm để nhắn.` }
  }

  private async applyGroupUpdate(me: BotRow, decisionId: string, p: { groupId: string; threadId: string; group: string; name?: string; addIds: string[]; removeIds: string[]; mainId?: string }) {
    const done = await this.o.db.transaction(async (tx) => {
      if (!(await claimDecisionApply(tx, decisionId))) return null
      // Kiểm lại lúc áp dụng: trong lúc chờ duyệt nhóm có thể đã lưu trữ, bot gọi đã rời nhóm, bot thêm hay gỡ đã đổi chủ.
      const [g] = await tx.select({ archivedAt: schema.botGroup.archivedAt }).from(schema.botGroup).where(eq(schema.botGroup.id, p.groupId)).for('update')
      if (!g || g.archivedAt) throw bad('Nhóm đã bị lưu trữ.')
      if (!(await groupMembers(tx, p.groupId)).some((m) => m.botId === me.id)) throw bad('Bạn không còn là thành viên của nhóm này.')
      const ids = [...new Set([...p.addIds, ...p.removeIds])]
      if (ids.length) {
        const owners = await tx.select({ id: schema.bot.id, ownerId: schema.bot.ownerId }).from(schema.bot).where(inArray(schema.bot.id, ids))
        if (owners.length !== ids.length || owners.some((b) => b.ownerId !== me.ownerId)) throw bad('Có bot không còn cùng chủ với bạn.')
      }
      return updateGroup(tx, { groupId: p.groupId, name: p.name, addBotIds: p.addIds, removeBotIds: p.removeIds, mainBotId: p.mainId })
    }).catch((e) => { if (e instanceof GroupError) throw bad(e.message); throw e })
    if (done) await this.o.groupChanged(p.threadId, done.removed).catch((e) => console.error('[fleet] báo đổi nhóm:', (e as Error).message))
    return { group: p.name ?? p.group, ...(done ? {} : { repeat: true }), note: done ? 'Đã cập nhật nhóm.' : 'Đã cập nhật trước đó.' }
  }

  /** Phần kiểm không cần khoá: tham số, kiểu lịch, khoảng cách, độ dài, bí mật. Gọi trước khi mở transaction giữ khoá. */
  private async routinePrepare(me: BotRow, a: Record<string, unknown>) {
    const c = await this.child(me, a.bot_id)
    const name = String(a.name ?? ''), instruction = String(a.instruction ?? '')
    const now = new Date()
    let trigger: ReturnType<typeof checkTrigger>
    try { trigger = checkTrigger(a.trigger, now) } catch (e) { if (e instanceof RoutineError) throw bad(e.message); throw e }
    if ((trigger.kind !== 'schedule' && trigger.kind !== 'once') || (trigger as { remind?: boolean }).remind) throw bad('Chỉ kiểu lịch (schedule hoặc once) mới đặt được cho bot con.')
    if (!name.trim() || !instruction.trim()) throw bad('thiếu name hoặc instruction')
    if (name.length > ROUTINE_LIMITS.name) throw bad(`Tên lịch quá dài, tối đa ${ROUTINE_LIMITS.name} ký tự.`)
    if (instruction.length > ROUTINE_LIMITS.instruction) throw bad(`Chỉ dẫn của lịch quá dài, tối đa ${ROUTINE_LIMITS.instruction} ký tự.`)
    const timezone = await this.o.db.transaction((t) => routineTimezone(t, `bot:${me.id}`))
    if (trigger.kind === 'schedule') {
      // Đo khoảng cách thật giữa các lần chạy trong 370 ngày (tối đa 2000 lần), phủ cả cron lẫn every; nextRun null thì dừng.
      const end = now.getTime() + GAP_HORIZON_MS
      let prev = nextRun(trigger, timezone, now)
      for (let i = 0; i < GAP_MAX_RUNS && prev && prev.getTime() <= end; i++) {
        const next = nextRun(trigger, timezone, prev)
        if (next && next.getTime() - prev.getTime() < MIN_GAP_MS) throw bad('Lịch cho bot con phải cách nhau tối thiểu 30 phút.')
        prev = next
      }
    }
    await this.o.settings.noSecret(c.id, [['instructions', instruction], ['name', name]])
    return { action: 'routine', childId: c.id, childName: c.name, childMascot: c.mascot, name, instruction, trigger, describe: describeTrigger(trigger, timezone) }
  }

  /** Số lịch đang bật do bot tạo; vượt giới hạn thì ném. Gọi trong khoá dòng con khi áp dụng. */
  private async routineRoom(me: BotRow, c: { id: string; name: string }, db: Pick<Db, 'select'>) {
    const r = schema.routine
    const mine = await db.select({ id: r.id }).from(r).where(and(eq(r.botId, c.id), eq(r.createdBy, `bot:${me.id}`), eq(r.enabled, true), isNull(r.archivedAt)))
    if (mine.length >= MAX_CHILD_ROUTINES) throw bad(`${c.name} đã có đủ ${MAX_CHILD_ROUTINES} lịch do bạn đặt.`)
    return mine.length
  }

  private async routinePlan(me: BotRow, a: Record<string, unknown>) {
    const p = await this.routinePrepare(me, a)
    return { ...p, used: await this.routineRoom(me, { id: p.childId, name: p.childName }, this.o.db) }
  }

  private routineResult(plan: { childName: string; name: string; describe: string }, repeat = false) {
    return repeat
      ? { applied: true, repeat: true, child: plan.childName, name: plan.name, note: `Lịch "${plan.name}" của bot con "${plan.childName}" (${plan.describe}) đã được tạo trước đó; thao tác này đã áp dụng rồi, không cần làm lại.` }
      : { applied: true, child: plan.childName, name: plan.name, describe: plan.describe, note: `Đã tạo lịch "${plan.name}" cho bot con "${plan.childName}" (${plan.describe}).` }
  }

  private async applyRoutine(me: BotRow, decisionId: string, p: { childId: string; childName: string; name: string; instruction: string; trigger: unknown; describe: string }) {
    // Kiểm tham số, đo lịch, quét bí mật ngoài khoá: tình hình có thể đổi trong lúc chờ duyệt.
    const plan = await this.routinePrepare(me, { bot_id: p.childId, name: p.name, instruction: p.instruction, trigger: p.trigger })
    const made = await this.o.db.transaction(async (tx) => {
      // Khoá dòng con: hai thẻ đồng thời cho cùng con xếp hàng, nên đếm sau khoá là đếm đúng.
      const [locked] = await tx.select().from(schema.bot).where(eq(schema.bot.id, p.childId)).for('update')
      if (!locked || locked.createdByBotId !== me.id || locked.archivedAt) throw new HandError('DENIED', 'Bot này không do bạn tạo, nên bạn không quản lý được.')
      // Claim trước khi đếm: lần áp dụng thứ hai của cùng quyết định trả kết quả lặp chứ không báo đủ lịch.
      if (!(await claimDecisionApply(tx, decisionId))) return false
      await this.routineRoom(me, locked, tx)
      await createRoutine(tx, this.o.master, { spaceId: me.spaceId, botId: p.childId, name: plan.name, instruction: plan.instruction, trigger: plan.trigger, createdBy: `bot:${me.id}` })
      return true
    }).catch((e) => { throw e instanceof RoutineError ? bad(e.message) : e })
    return made ? this.routineResult(plan) : this.routineResult(p, true)
  }

  private modelOf = (c: BotRow) => (c.modelProvider && c.modelId ? `${c.modelProvider}/${c.modelId}` : '')

  private async instructionsPlan(me: BotRow, runId: string | undefined, a: Record<string, unknown>) {
    const c = await this.child(me, a.bot_id)
    if (typeof a.instructions !== 'string') throw bad('thiếu instructions')
    const instructions = await this.o.settings.clean(c, 'instructions', a.instructions)
    if (instructions === c.instructions) throw bad('chỉ dẫn không có gì thay đổi')
    await this.o.settings.noSecret(c.id, [['instructions', instructions]])
    const version = await this.o.db.transaction((tx) => instructionsVersion(tx, c.id))
    if (a.expected_version !== version) throw bad(`Phiên bản chỉ dẫn đã đổi (hiện là ${version}). Đọc lại bằng list_fleet với bot_id rồi làm lại.`)
    await this.onePerRun(me, runId, c.id)
    return { action: 'instructions', childId: c.id, childName: c.name, childMascot: c.mascot, before: c.instructions, instructions, version }
  }

  /** Mỗi lượt của bot cha chỉ đổi chỉ dẫn của một con một lần. Gọi cả lúc xem thẻ lẫn lúc áp dụng (trong transaction). */
  private async onePerRun(me: BotRow, runId: string | undefined, childId: string, db: Pick<Db, 'select'> = this.o.db) {
    if (!runId) return
    const r = schema.botRevision
    const [hit] = await db.select({ id: r.id }).from(r).where(and(eq(r.botId, childId), eq(r.field, 'instructions'), eq(r.runId, runId), eq(r.by, `bot:${me.id}`))).limit(1)
    if (hit) throw bad('Mỗi lượt chỉ đổi chỉ dẫn của một bot con một lần.')
  }

  private async applyInstructions(me: BotRow, runId: string, decisionId: string, p: { childId: string; instructions: string; version: number }) {
    const c = await this.child(me, p.childId)
    await this.o.settings.noSecret(c.id, [['instructions', p.instructions]])
    // Phiên bản và "một lần mỗi lượt" kiểm lại trong transaction, sau khi khoá dòng bot.
    const out = await this.commitChange(me, c, runId, decisionId, { instructions: p.instructions }, 'chỉ dẫn', async (tx) => {
      await this.onePerRun(me, runId, c.id, tx)
      const version = await instructionsVersion(tx, c.id)
      if (version !== p.version) throw new HandError('DENIED', `Phiên bản chỉ dẫn đã đổi (hiện là ${version}) trong lúc chờ duyệt. Đọc lại bằng list_fleet rồi làm lại.`)
    })
    return 'repeat' in out ? this.repeatResult({ action: 'instructions', childName: c.name }) : out
  }

  private async modelPlan(me: BotRow, a: Record<string, unknown>) {
    const c = await this.child(me, a.bot_id)
    if (typeof a.model !== 'string' || !a.model) throw bad('thiếu model')
    const model = await this.o.settings.clean(c, 'model', a.model)
    const before = this.modelOf(c)
    if (model === before) throw bad('model không có gì thay đổi')
    return { action: 'model', childId: c.id, childName: c.name, childMascot: c.mascot, before, model }
  }

  private async applyModel(me: BotRow, runId: string, decisionId: string, p: { childId: string; model: string }) {
    const c = await this.child(me, p.childId)
    const model = await this.o.settings.clean(c, 'model', p.model)
    const out = await this.commitChange(me, c, runId, decisionId, { model }, `model thành ${model.slice(model.indexOf('/') + 1)}`)
    return 'repeat' in out ? this.repeatResult({ action: 'model', childName: c.name, model }) : 'unchanged' in out ? out : { ...out, note: 'Model mới có hiệu lực từ lượt sau của bot con.' }
  }

  /** Kết quả khi thao tác đã áp dụng từ trước: đủ ý để model biết không cần làm lại. */
  private repeatResult(plan: { action: string; childName: string; model?: string }) {
    const what = plan.action === 'model' ? `Model của bot con "${plan.childName}" đã được đổi thành ${plan.model}` : `Chỉ dẫn của bot con "${plan.childName}" đã được cập nhật`
    return { applied: true, repeat: true, child: plan.childName, note: `${what} trước đó; thao tác này đã áp dụng rồi, không cần làm lại.` }
  }

  private async commitChange(me: BotRow, c: BotRow, runId: string, decisionId: string, changes: BotChanges, what: string, guard?: (tx: Tx) => Promise<void>) {
    const applied = await this.o.db.transaction(async (tx) => {
      // Khoá dòng con trước mọi kiểm tra: hai quyết định đồng thời lên cùng con phải xếp hàng.
      const [locked] = await tx.select().from(schema.bot).where(eq(schema.bot.id, c.id)).for('update')
      if (!locked || locked.createdByBotId !== me.id || locked.archivedAt) throw new HandError('DENIED', 'Bot này không do bạn tạo, nên bạn không quản lý được.')
      if (!(await claimDecisionApply(tx, decisionId))) return null
      if (guard) await guard(tx)
      return applyBotChange(tx, this.o.master, { botId: c.id, changes, by: `bot:${me.id}`, runId })
    })
    if (!applied) return { repeat: true as const }
    // Giao dịch đã commit: ghi phiên bản của bot con (lỗi chỉ ghi log).
    await versionBot(this.o, { botId: c.id, by: `bot:${me.id}`, source: 'chat' })
    // Giá trị đã đúng như vậy (người vừa đổi trong lúc thẻ chờ): không có gì để hoàn tác nên không đăng thẻ.
    if (!applied.revisionIds.length) return { applied: false, unchanged: true, note: `${c.name} đã có đúng giá trị này, không có gì thay đổi.` }
    // Đã ghi xong: thẻ hay thông báo hỏng thì ghi log, không báo lỗi làm bot làm lại.
    try {
      await this.o.updated(c.id)
      await this.o.projector.postCard(c.id, undefined, { kind: 'bot-change', id: crypto.randomUUID(), botId: c.id, revisionIds: applied.revisionIds, summary: `${me.name} đổi ${what}`, state: 'applied', at: new Date().toISOString() })
    } catch (e) { console.error('[fleet] không đăng được thẻ sau khi đổi bot con:', (e as Error).message) }
    return { applied: true }
  }

  /** Phần kiểm không cần khoá: trường bắt buộc, làm sạch, bí mật. Gọi trước khi mở transaction giữ khoá. */
  private async spawnPrepare(me: BotRow, a: Record<string, unknown>) {
    if (me.createdByBotId) throw bad('Bot con không tạo được bot cháu.')
    for (const k of ['name', 'description', 'instructions']) if (typeof a[k] !== 'string' || !(a[k] as string).trim()) throw bad(`thiếu ${k}`)
    const name = await this.o.settings.clean(me, 'name', a.name as string)
    const description = await this.o.settings.clean(me, 'description', a.description as string)
    const instructions = await this.o.settings.clean(me, 'instructions', a.instructions as string)
    // Giá trị mặc định lấy từ cha cũng được kiểm, để thẻ không hiện rồi mới hỏng lúc áp dụng.
    const mascot = await this.o.settings.clean(me, 'mascot', a.mascot === undefined ? me.mascot : String(a.mascot))
    const rawModel = a.model === undefined ? (me.modelProvider && me.modelId ? `${me.modelProvider}/${me.modelId}` : '') : String(a.model)
    if (!rawModel) throw bad('Bạn chưa có model nên phải chỉ định model cho bot con.')
    const model = await this.o.settings.clean(me, 'model', rawModel)
    await this.o.settings.noSecret(me.id, [['name', name], ['description', description], ['instructions', instructions]])
    return { name, description, mascot, model, instructions }
  }

  /** Phần phải kiểm trong khoá: giới hạn số con và trùng tên. */
  private async spawnRoom(me: BotRow, name: string, db: Pick<Db, 'select'>) {
    if ((await this.children(me, db)).length >= MAX_CHILDREN) throw bad(`Bạn đã có đủ ${MAX_CHILDREN} bot con.`)
    if (await botNameTaken(db, { spaceId: me.spaceId, name })) throw bad(`Tên "${name}" trùng một bot trong space, vì message_bot tìm bot theo tên nên hãy chọn tên khác.`)
  }

  private async spawnPlan(me: BotRow, a: Record<string, unknown>) {
    const plan = await this.spawnPrepare(me, a)
    await this.spawnRoom(me, plan.name, this.o.db)
    return plan
  }

  /** Người sửa chỉ dẫn trên thẻ: kiểm lại như nội dung của bot. */
  async edit(botId: string, summary: string, edited: string): Promise<string> {
    const me = await this.bot(botId)
    const s = JSON.parse(summary) as { action: string; instructions?: string }
    if (s.action !== 'spawn' && s.action !== 'instructions') throw bad('thẻ này không có chỉ dẫn để sửa')
    if (!edited.trim()) throw bad('chỉ dẫn không được rỗng')
    const instructions = await this.o.settings.clean(me, 'instructions', edited)
    await this.o.settings.noSecret(me.id, [['instructions', instructions]])
    return JSON.stringify({ ...s, instructions })
  }

  /** Chỉ áp dụng nội dung trên quyết định người đã duyệt. */
  private async apply(me: BotRow, runId: string | undefined, call: string, toolCallId: unknown) {
    const TOOL: Record<string, string> = { 'fleet.spawn': 'spawn_bot', 'fleet.setInstructions': 'set_child_instructions', 'fleet.setModel': 'set_child_bot_model', 'fleet.createRoutine': 'create_child_routine', 'fleet.createGroup': 'create_group', 'fleet.updateGroup': 'update_group' }
    const d = runId && typeof toolCallId === 'string' && toolCallId ? await this.o.db.transaction((tx) => readDecision(tx, this.o.master, { runId, toolCallId })) : null
    if (!d || d.botId !== me.id || d.tool !== TOOL[call] || d.verdict !== 'allow' || d.source !== 'user') throw new HandError('DENIED', 'thao tác này chưa được người dùng duyệt')
    const plan = JSON.parse(d.summary)
    if (d.appliedAt && (plan.action === 'group-create' || plan.action === 'group-update')) return { repeat: true, note: 'Đã áp dụng trước đó.' }
    if (d.appliedAt) return plan.action === 'spawn' ? this.spawnResult(plan.name, true) : plan.action === 'instructions' || plan.action === 'model' ? this.repeatResult(plan) : this.routineResult(plan, true)
    if (plan.action === 'spawn') return this.applySpawn(me, runId!, d.id, plan)
    if (plan.action === 'instructions') return this.applyInstructions(me, runId!, d.id, plan)
    if (plan.action === 'model') return this.applyModel(me, runId!, d.id, plan)
    if (plan.action === 'group-create') return this.applyGroupCreate(me, runId!, d.id, plan)
    if (plan.action === 'group-update') return this.applyGroupUpdate(me, d.id, plan)
    return this.applyRoutine(me, d.id, plan)
  }

  private spawnResult(name: string, repeat = false) {
    return { name, ...(repeat ? { repeat: true } : {}), note: 'Đã tạo. Dùng message_bot với tên này để giao việc.' }
  }

  private async applySpawn(me: BotRow, runId: string, decisionId: string, p: { name: string; description: string; mascot: string; model: string; instructions: string }) {
    // Làm sạch và quét bí mật ngoài khoá; chỉ đếm con và kiểm trùng tên nằm trong khoá.
    const plan = await this.spawnPrepare(me, p)
    const made = await this.o.db.transaction(async (tx): Promise<{ repeat: true; name: string } | { repeat?: undefined; child: BotRow; childKey: string }> => {
      // Khoá theo space: hai quyết định đồng thời không cùng vượt giới hạn hay trùng tên.
      await lockBotNames(tx, me.spaceId)
      // Claim trước khi kiểm: lần áp dụng thứ hai của cùng quyết định trả kết quả lặp chứ không báo trùng tên.
      if (!(await claimDecisionApply(tx, decisionId))) return { repeat: true as const, name: plan.name }
      await this.spawnRoom(me, plan.name, tx)
      const at = plan.model.indexOf('/')
      // Bot con không lỏng hơn bot cha: đọc mức của cha trong giao dịch, người có thể vừa đổi.
      const [parent] = await tx.select({ approvalMode: schema.bot.approvalMode }).from(schema.bot).where(eq(schema.bot.id, me.id))
      const [row] = await tx.insert(schema.bot).values({
        orgId: me.orgId, spaceId: me.spaceId, ownerId: me.ownerId, name: plan.name, description: plan.description, mascot: plan.mascot, instructions: plan.instructions,
        modelProvider: plan.model.slice(0, at), modelId: plan.model.slice(at + 1), thinking: me.thinking, computerKind: 'team', approvalMode: effectiveMode('risky', (parent?.approvalMode ?? 'ask') as Mode), createdByBotId: me.id,
      }).returning()
      const [d] = await tx.select({ by: schema.approvalDecision.decidedBy, source: schema.approvalDecision.source }).from(schema.approvalDecision).where(eq(schema.approvalDecision.id, decisionId))
      const [caller] = await tx.select({ userId: schema.run.userId }).from(schema.run).where(eq(schema.run.id, runId))
      // Thread đầu của bot con: người bấm duyệt; tự duyệt thì người của lượt gọi; không có thì chủ bot. Chủ bot con vẫn là chủ bot cha.
      const person = (d?.source === 'user' ? d.by : null) ?? caller?.userId ?? null
      const childThread = await threadForPerson(tx, { botId: row!.id, userId: person })
      return { child: row!, childKey: privateSessionKey(childThread, row!) }
    })
    if (made.repeat) return this.spawnResult(made.name, true)
    const child = made.child
    // Bản 1 của bot con (nguồn initial, người tạo là bot cha); lỗi chỉ log.
    await versionBot(this.o, { botId: child.id, by: `bot:${me.id}`, source: 'initial' })
    // Bot đã tạo xong: thẻ hỏng thì ghi log, không báo lỗi làm bot tạo lần nữa.
    try {
      await this.o.projector.postCard(me.id, runId, { kind: 'bot-spawned', id: crypto.randomUUID(), botId: child.id, name: child.name, mascot: child.mascot, byName: me.name })
      await this.o.projector.postCard(made.childKey, undefined, { kind: 'bot-created', id: crypto.randomUUID(), byName: me.name })
    } catch (e) { console.error('[fleet] không đăng được thẻ sau khi tạo bot:', (e as Error).message) }
    return { id: child.id, ...this.spawnResult(child.name) }
  }

  async handleCall(scope: string, m: BridgeCall | (Omit<BridgeCall, 'tool'> & { tool: string })): Promise<BridgeResult> {
    try {
      const me = await this.bot(m.botId)
      if (`space:${me.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
      const a = (m.args ?? {}) as Record<string, unknown>
      // Lần kiểm thứ hai, phòng lời gọi không đi qua cửa duyệt: bridge có truyền lượt liên quan.
      const ids = [...new Set([m.runId, ...(Array.isArray(a.relatedRunIds) ? a.relatedRunIds.map(String) : [])].filter((x): x is string => !!x))]
      // Chỉ tính lượt của đúng bot này; thiếu một lượt (lạ hoặc của bot khác) là từ chối.
      const runs = ids.length ? await this.o.db.select({ trigger: schema.run.trigger }).from(schema.run).where(and(inArray(schema.run.id, ids), eq(schema.run.botId, m.botId))) : []
      if (runs.length !== ids.length) throw new HandError('DENIED', 'Lượt chạy không hợp lệ cho tool quản lý bot con.')
      const why = await this.authorize(m.botId, runs)
      if (why) throw new HandError('DENIED', why)
      const out = m.tool === 'fleet.list' ? await this.list(me, a) : m.tool === 'fleet.organize' ? await this.organize(me, a) : await this.apply(me, m.runId, m.tool, a.toolCallId)
      return { type: 'computer.result', callId: m.callId, ok: true, text: JSON.stringify(out) }
    } catch (e) {
      const code = e instanceof HandError ? e.code : 'INTERNAL'
      return { type: 'computer.result', callId: m.callId, ok: false, text: `[${code}] ${(e as Error).message}` }
    }
  }
}
