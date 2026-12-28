import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm'
import { readChain, writeRest } from './bot-models.ts'
import { botNameTaken, isReservedBotName, lockBotNames } from './bot-names.ts'
import { readMemory, writeMemory } from './memory.ts'
import { dropBotFromCallers } from './workflows/callers.ts'
import { checkTrigger, createRoutine, listRoutines, RoutineError } from './routines.ts'
import { approvalRule, bot, botGroup, file, groupMember, openWork, routine, skillBot, thread, workflow } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export class BotLifecycleError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'CONFLICT' | 'INVALID', message: string) { super(message) }
}

const NAME_MAX = 60
const fitName = (base: string, tail: string) => `${base.trim().slice(0, NAME_MAX - tail.length).trimEnd()}${tail}`
const COPY_TAIL = /\s*\(bản sao(?: (\d+))?\)\s*$/
/** Bỏ "(bản sao)" hoặc "(bản sao N)" cuối tên gốc rồi đếm tiếp từ số của nó, nên nhân bản một bản sao không lặp hậu tố. */
export const copyNameOf = (raw: string) => {
  const name = raw.normalize('NFC')
  const m = COPY_TAIL.exec(name)
  // Tên chỉ là "(bản sao)" thì bóc xong rỗng: giữ nguyên tên làm base, không có gì để đếm tiếp.
  const stripped = m ? name.slice(0, m.index) : name
  const base = m && !stripped.trim() ? name : stripped
  const from = m && base !== name ? (m[1] ? Number(m[1]) : 1) : 0
  return (n: number) => { const k = n + from; return fitName(base, k === 1 ? ' (bản sao)' : ` (bản sao ${k})`) }
}
export const sameNameOf = (base: string) => (n: number) => (n === 1 ? base.trim().slice(0, NAME_MAX) : fitName(base, ` (${n})`))

export async function freeBotName(tx: Tx, spaceId: string, make: (n: number) => string): Promise<string> {
  for (let n = 1; ; n++) {
    const name = make(n)
    if (!(await botNameTaken(tx, { spaceId, name }))) return name
  }
}

export async function archiveBot(tx: Tx, botId: string): Promise<boolean> {
  const done = await tx.update(bot).set({ archivedAt: new Date() }).where(and(eq(bot.id, botId), isNull(bot.archivedAt), isNull(bot.deletedAt))).returning({ id: bot.id })
  if (!done.length) return false
  // Lịch chỉ tạm dừng, không lưu trữ: khôi phục bot thì lịch còn đó để người bật lại.
  // Routine ẩn của workflow (kind 'workflow') chỉ mượn bot giữ chỗ, không tắt: workflow vẫn chạy.
  await tx.update(routine).set({ enabled: false, nextRunAt: null }).where(and(eq(routine.botId, botId), isNull(routine.archivedAt), ne(routine.kind, 'workflow')))
  return true
}

export async function restoreBot(tx: Tx, botId: string): Promise<{ name: string } | null> {
  const [b] = await tx.select().from(bot).where(and(eq(bot.id, botId), isNotNull(bot.archivedAt), isNull(bot.deletedAt))).for('update')
  if (!b) return null
  await lockBotNames(tx, b.spaceId)
  const name = await freeBotName(tx, b.spaceId, sameNameOf(b.name))
  await tx.update(bot).set({ archivedAt: null, name }).where(eq(bot.id, botId))
  return { name }
}

/**
 * Xoá hẳn bot. Phải chạy trên systemDb: policy bot_tenant (USING deleted_at IS NULL) ẩn dòng đã xoá với aris_app.
 * Bot không có hoặc đã xoá thì không làm gì, deleted_at lần đầu giữ nguyên.
 */
export async function purgeBot(tx: Tx, botId: string): Promise<{ groupThreads: string[] }> {
  const [target] = await tx.select({ id: bot.id, spaceId: bot.spaceId }).from(bot).where(and(eq(bot.id, botId), isNull(bot.deletedAt))).for('update')
  if (!target) return { groupThreads: [] }
  const now = new Date()
  // Routine ẩn của workflow mượn bot này giữ chỗ: chuyển sang bot sống cũ nhất khác của space; hết bot thì lưu trữ và tắt workflow.
  const hidden = await tx.select({ id: routine.id, workflowId: routine.workflowId }).from(routine).where(and(eq(routine.botId, botId), eq(routine.kind, 'workflow'), isNull(routine.archivedAt)))
  if (hidden.length) {
    const [other] = await tx.select({ id: bot.id }).from(bot)
      .where(and(eq(bot.spaceId, target.spaceId), ne(bot.id, botId), isNull(bot.archivedAt), isNull(bot.deletedAt))).orderBy(asc(bot.createdAt), asc(bot.id)).limit(1)
    const ids = hidden.map((h) => h.id)
    if (other) await tx.update(routine).set({ botId: other.id, updatedAt: now }).where(inArray(routine.id, ids))
    else {
      await tx.update(routine).set({ archivedAt: now, enabled: false, nextRunAt: null, updatedAt: now }).where(inArray(routine.id, ids))
      const wfs = hidden.map((h) => h.workflowId).filter((x): x is string => x != null)
      if (wfs.length) await tx.update(workflow).set({ status: 'off', updatedAt: now }).where(and(inArray(workflow.id, wfs), eq(workflow.status, 'on')))
    }
  }
  // Rời mọi nhóm, kể cả nhóm còn dưới 2 bot sau đó: nhóm để nguyên, người tự thêm bot hoặc lưu trữ nhóm.
  const left = await tx.update(groupMember).set({ removedAt: now }).where(and(eq(groupMember.botId, botId), isNull(groupMember.removedAt))).returning({ groupId: groupMember.groupId })
  const groups = left.length ? await tx.select().from(botGroup).where(inArray(botGroup.id, left.map((l) => l.groupId))) : []
  for (const g of groups.filter((x) => x.mainBotId === botId)) {
    const [next] = await tx.select({ botId: groupMember.botId }).from(groupMember).where(and(eq(groupMember.groupId, g.id), isNull(groupMember.removedAt))).orderBy(groupMember.position).limit(1)
    await tx.update(botGroup).set({ mainBotId: next?.botId ?? null }).where(eq(botGroup.id, g.id))
  }
  await tx.update(routine).set({ archivedAt: now, enabled: false, nextRunAt: null }).where(and(eq(routine.botId, botId), isNull(routine.archivedAt)))
  await tx.delete(openWork).where(eq(openWork.botId, botId))
  // Tệp ô bảng (folder 'table') là dữ liệu của bảng, ô còn giữ mã: bỏ gắn bot (CHECK cho bot_id null khi folder 'table'), không xoá.
  await tx.update(file).set({ botId: null }).where(and(eq(file.botId, botId), eq(file.folder, 'table')))
  await tx.delete(file).where(eq(file.botId, botId))
  // Luật duyệt riêng và gắn skill của bot không còn ai dùng, mà vẫn hiện tên bot ở Cài đặt. Skill và bí mật là dữ liệu của người: giữ.
  await tx.delete(approvalRule).where(eq(approvalRule.botId, botId))
  await tx.delete(skillBot).where(eq(skillBot.botId, botId))
  // Chat riêng và cuộc mật: xoá thread kéo theo tin, sự kiện, lượt (FK cascade). Tin trong nhóm nằm ở thread nhóm nên còn.
  await tx.delete(thread).where(and(eq(thread.botId, botId), inArray(thread.kind, ['bot', 'sealed'])))
  await tx.update(bot).set({ createdByBotId: null }).where(eq(bot.createdByBotId, botId))
  await dropBotFromCallers(tx, botId) // NC25b: bot đã xoá không còn nằm trong danh sách được gọi của workflow nào
  await tx.update(bot).set({ deletedAt: now, archivedAt: sql`coalesce(${bot.archivedAt}, ${now})` }).where(eq(bot.id, botId))
  return { groupThreads: groups.filter((g) => !g.archivedAt).map((g) => g.threadId) }
}

/** Lịch chép sang bản sao được không: lịch một lần đã qua giờ thì không (checkTrigger từ chối). */
export function routineCopyable(trigger: unknown, now?: Date): boolean {
  try { checkTrigger(trigger, now); return true } catch (e) {
    if (e instanceof RoutineError) return false
    throw e
  }
}

/**
 * Nhân bản bot trong cùng space, chủ là người nhân bản. Chép cấu hình, chuỗi model, skill, lịch (tạm dừng);
 * ghi chú chỉ khi withMemory. Không chép: máy (computer_*), fleet, created_by_bot_id, nhóm, bí mật, lịch sử, việc đang mở.
 * Bot CLI giữ engine nhưng chưa gắn máy. Bot đang lưu trữ vẫn nhân bản được; bản sao hoạt động bình thường.
 * skippedRoutines: số lịch không chép được (lịch một lần đã qua giờ).
 */
export async function duplicateBot(tx: Tx, master: Buffer, p: { botId: string; ownerId: string; name?: string; withMemory: boolean }): Promise<{ bot: typeof bot.$inferSelect; skippedRoutines: number }> {
  const [src] = await tx.select().from(bot).where(and(eq(bot.id, p.botId), isNull(bot.deletedAt)))
  if (!src) throw new BotLifecycleError('NOT_FOUND', 'Không tìm thấy bot')
  await lockBotNames(tx, src.spaceId)
  let name: string
  if (p.name !== undefined) {
    name = p.name.trim()
    if (!name || name.length > NAME_MAX) throw new BotLifecycleError('INVALID', 'Tên bot từ 1 đến 60 ký tự.')
    if (isReservedBotName(name)) throw new BotLifecycleError('INVALID', 'Không đặt được tên "everyone" vì trong nhóm từ này gọi tất cả các bot.')
    if (await botNameTaken(tx, { spaceId: src.spaceId, name })) throw new BotLifecycleError('CONFLICT', `Tên "${name}" trùng một bot trong space, hãy chọn tên khác.`)
  } else name = await freeBotName(tx, src.spaceId, copyNameOf(src.name))
  const [row] = await tx.insert(bot).values({
    orgId: src.orgId, spaceId: src.spaceId, ownerId: p.ownerId, name, mascot: src.mascot, description: src.description, instructions: src.instructions,
    modelProvider: src.modelProvider, modelId: src.modelId, thinking: src.thinking, disabledTools: src.disabledTools, approvalMode: src.approvalMode,
    engine: src.engine, agent: src.agent, agentModel: src.agentModel, sectionId: src.sectionId,
  }).returning()
  const copy = row!
  await tx.insert(thread).values({ orgId: src.orgId, spaceId: src.spaceId, botId: copy.id, userId: p.ownerId })
  await writeRest(tx, copy.id, src.orgId, (await readChain(tx, src.id)).slice(1))
  const skills = await tx.select({ skillId: skillBot.skillId }).from(skillBot).where(eq(skillBot.botId, src.id))
  if (skills.length) await tx.insert(skillBot).values(skills.map((s) => ({ skillId: s.skillId, botId: copy.id, orgId: src.orgId })))
  let skippedRoutines = 0
  for (const r of await listRoutines(tx, master, { spaceId: src.spaceId, botId: src.id })) {
    try {
      await createRoutine(tx, master, { spaceId: src.spaceId, botId: copy.id, name: r.name, instruction: r.instruction, trigger: r.trigger, notify: r.notify, model: r.model, timezone: r.timezone, createdBy: `user:${p.ownerId}`, enabled: false })
    } catch (e) {
      // Lịch một lần đã qua giờ thì checkTrigger từ chối trước khi ghi: bỏ lịch đó, không làm hỏng lần nhân bản.
      if (!(e instanceof RoutineError)) throw e
      skippedRoutines++
    }
  }
  if (p.withMemory) {
    const m = await readMemory(tx, master, { spaceId: src.spaceId, scope: 'bot', botId: src.id, userId: p.ownerId })
    if (m.items.length) await writeMemory(tx, master, { spaceId: src.spaceId, scope: 'bot', botId: copy.id, userId: p.ownerId, by: `user:${p.ownerId}`, keepMeta: true, change: () => m.items })
  }
  return { bot: copy, skippedRoutines }
}
