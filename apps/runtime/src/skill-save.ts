// Bot tự lưu skill (GĐ 5C): tool cố định save_skill → bridge-call `skill.save`. Runtime kiểm tên, giới hạn, bí mật, ghi skill của chủ bot,
// đăng thẻ `skill_saved` vào thread. Chủ skill hoàn tác qua RPC skills.undoSave. Bot không xoá skill.
import { restoreSkillRevision, saveSkill, schema, SKILL_LIMITS, SKILL_NAME, SkillNameTaken, type Db, type SkillSource } from '@aris/db'
import { and, eq, gt, isNull, lt, lte, max, ne, or } from 'drizzle-orm'
import { Hono } from 'hono'
import type { BridgeCall, BridgeResult } from './computers/bridge-calls.ts'
import { HandError } from './computers/hub.ts'
import { versionBot, versionSkill } from './bot-versions.ts'
import { secretIn } from './memory.ts'
import type { Projector } from './projector.ts'
import { effectiveSkillsForBot, errCode, skillSpaces } from './skills.ts'

export type SkillSaveCall = Omit<BridgeCall, 'tool'> & { tool: 'skill.save' }
export const SAVE_SKILL_TOOL = 'save_skill'
export const isSkillSaveCall = (tool: string): tool is SkillSaveCall['tool'] => tool === 'skill.save'

/**
 * Thẻ trong thread. `revision` là số của bản cũ trong skill_revision giữ nội dung trước lần lưu này (saveSkill trả về); skill mới là 0.
 * Hoàn tác khôi phục đúng bản `revision`; 0 (skill bot vừa tạo) thì lưu trữ skill.
 */
export interface SkillSavedCard { kind: 'skill_saved'; id: string; skillId: string; name: string; created: boolean; revision: number; /** Chủ skill (chủ bot): ở nhóm chỉ người này thấy Xem, Hoàn tác. */ ownerUserId: string }

/** Câu trả về cho model. */
export const skillSavedText = (name: string) => `Đã lưu skill "${name}".`

/** Lời từ chối cho model khi lượt không do chính chủ bot nhắn (người khác, nhóm do người khác, bot khác giao, routine…). */
export const SKILL_DENIED_TEXT = 'Chỉ lưu skill khi chủ bot nhắn trực tiếp. Hãy đưa nội dung skill trong câu trả lời để chủ bot tự lưu.'
export const SKILL_DENIED = `[SKILL_DENIED] ${SKILL_DENIED_TEXT}`
const SKILL_ERROR = '[SKILL_ERROR] Không lưu được skill. Thử lại sau.'

/**
 * Lượt do chính chủ bot nhắn: lượt người (trigger user) ở thread riêng của chủ (userId) hay lượt nhóm do tin của chủ khởi động (startedBy).
 * Mọi lượt mang theo đều phải như vậy; không có lượt nào thì không phải.
 */
export function isOwnerTurn(runs: Array<{ trigger: string; userId: string | null; startedBy: string | null; othersJoined?: boolean }>, ownerId: string): boolean {
  return runs.length > 0 && runs.every((r) => r.trigger === 'user' && !r.othersJoined && (r.userId ?? r.startedBy) === ownerId)
}

/**
 * Lượt nhóm có tin người khác chủ bot đã vào lượt không. Bot đọc mọi tin mới từ mốc read_seq, kể cả tin lái vào lượt đang chạy
 * hay tin gửi cho bot khác, nên run.startedBy không đủ. Tin đã vào lượt: tin người (role user) sau câu cuối của lượt trước của bot
 * ở thread này, đến mốc bot đã đọc. Lượt ngoài nhóm (thread riêng) không có tin người khác: false.
 */
export async function othersInGroupTurn(db: Pick<Db, 'select'>, runs: Array<{ id: string }>, ownerId: string): Promise<boolean> {
  const r = schema.run, m = schema.message, gm = schema.groupMember, g = schema.botGroup
  for (const { id } of runs) {
    const [cur] = await db.select({ threadId: r.threadId, botId: r.botId, createdAt: r.createdAt }).from(r).where(eq(r.id, id))
    if (!cur) continue
    const [mem] = await db.select({ readSeq: gm.readSeq }).from(gm).innerJoin(g, eq(g.id, gm.groupId)).where(and(eq(g.threadId, cur.threadId), eq(gm.botId, cur.botId)))
    if (!mem) continue
    const [{ low }] = await db.select({ low: max(m.seq) }).from(m).innerJoin(r, eq(r.id, m.runId))
      .where(and(eq(m.threadId, cur.threadId), eq(m.role, 'bot'), eq(r.botId, cur.botId), ne(r.id, id), lt(r.createdAt, cur.createdAt)))
    const [hit] = await db.select({ id: m.id }).from(m).where(and(
      eq(m.threadId, cur.threadId), eq(m.role, 'user'), gt(m.seq, low ?? 0), lte(m.seq, mem.readSeq),
      or(isNull(m.authorId), ne(m.authorId, ownerId)),
    )).limit(1)
    if (hit) return true
  }
  return false
}

const SECRET_HINT = 'không lưu bí mật (mật khẩu, mã, khoá API) vào skill. Hãy bảo người dùng lưu ở Cài đặt → Bí mật, rồi trong skill chỉ ghi tên bí mật.'
const bad = (why: string) => new HandError('SKILL_BAD_INPUT', why)
const unique = (e: unknown) => (e as { cause?: { code?: string } }).cause?.code === '23505' || (e as { code?: string }).code === '23505'

function text(v: unknown, name: string, maxLen: number, trim: boolean): string {
  if (typeof v !== 'string') throw bad(`thiếu ${name}`)
  const s = trim ? v.trim() : v
  if (!s.trim()) throw bad(`${name} trống`)
  if (s.length > maxLen) throw bad(`${name} tối đa ${maxLen.toLocaleString('vi-VN')} ký tự`)
  return s
}

/** Số bản cũ mới nhất của skill (chưa có bản cũ là 0). */
async function lastRevision(db: Pick<Db, 'select'>, skillId: string): Promise<number> {
  const [{ last }] = await db.select({ last: max(schema.skillRevision.revision) }).from(schema.skillRevision).where(eq(schema.skillRevision.skillId, skillId))
  return last ?? 0
}

/**
 * Bridge-call `skill.save`. Tên chưa có trong skill của chủ bot → tạo (nguồn bot, space gốc là space của bot, gán cho bot);
 * đã có → cập nhật nội dung, giữ nguồn và phạm vi, bản cũ ghi `created_by_bot`. Trùng skill có sẵn hay skill người khác gán cho bot → lỗi.
 */
export async function handleSkillSaveCall(d: {
  db: Db; master: Buffer; projector: Pick<Projector, 'postCard'>; changed(spaceId: string): void
  redact?: (botId: string) => Promise<(t: string) => string>
  /** Tên skill có sẵn trong mã runtime (Office…): bot không lưu đè được. */
  builtin?: (name: string) => boolean
}, scope: string, m: SkillSaveCall): Promise<BridgeResult> {
  try {
    const [b] = await d.db.select({ spaceId: schema.bot.spaceId, orgId: schema.bot.orgId, ownerId: schema.bot.ownerId }).from(schema.bot).where(eq(schema.bot.id, m.botId))
    if (!b || `space:${b.spaceId}` !== scope) throw new HandError('DENIED', 'bot không thuộc runner này')
    // Bot con không có tool này; chặn thêm ở runtime phòng bridge đổi.
    if (m.subagentId) throw new HandError('DENIED', 'bot con không lưu skill')
    // Cửa duyệt đã từ chối lượt không phải của chủ bot; kiểm lại ở đây trước khi ghi, phòng đường gọi khác.
    const runs = m.runId ? await d.db.select({ trigger: schema.run.trigger, userId: schema.run.userId, startedBy: schema.run.startedBy, othersJoined: schema.run.othersJoined }).from(schema.run)
      .where(and(eq(schema.run.id, m.runId), eq(schema.run.botId, m.botId))) : []
    if (!isOwnerTurn(runs, b.ownerId) || await othersInGroupTurn(d.db, m.runId ? [{ id: m.runId }] : [], b.ownerId)) return { type: 'computer.result', callId: m.callId, ok: false, text: SKILL_DENIED }
    const a = m.args ?? {}
    const name = text(a.name, 'name', SKILL_LIMITS.name, true)
    if (!SKILL_NAME.test(name)) throw bad('name dạng kebab-case: chữ thường a-z, số, gạch nối, ví dụ "doi-soat-kho"')
    const description = text(a.description, 'description', SKILL_LIMITS.description, true)
    const body = text(a.body, 'body', SKILL_LIMITS.body, false)
    if (d.builtin?.(name)) throw bad('Tên trùng skill có sẵn, chọn tên khác')
    const hit = await secretIn(d.db, d.master, b.spaceId, name, description, body)
    if (hit === 'key') throw bad(`Nội dung trông như khoá API: ${SECRET_HINT}`)
    if (hit === 'value') throw bad(`Nội dung chứa giá trị một bí mật của space: ${SECRET_HINT}`)

    const sk = schema.skill
    const seen = (await effectiveSkillsForBot(d.db, m.botId)).find((s) => s.name === name)
    let saved: { id: string; created: boolean; revision: number }
    try {
      saved = await d.db.transaction(async (tx) => {
        // Tìm và ghi trong cùng giao dịch, khoá dòng: chủ đổi tên hay lưu trữ skill giữa chừng thì không ghi nhầm.
        const [mine] = await tx.select().from(sk).where(and(eq(sk.ownerUserId, b.ownerId), eq(sk.ownerKind, 'user'), eq(sk.name, name), isNull(sk.archivedAt))).for('update')
        if (mine?.installId) throw bad('Tên này là skill của plugin (chỉ đọc); chọn tên khác')
        if (mine && mine.orgId !== b.orgId) throw bad('Chủ của bạn đã có skill tên này ở tổ chức khác, chọn tên khác')
        // Skill người khác gán cho bot thắng skill của chủ khi trùng tên: lưu vào đó thì bot không bao giờ thấy, nên báo lỗi.
        if (seen && seen.id !== mine?.id) throw bad('Tên trùng skill có sẵn, chọn tên khác')
        // Chỉ sửa skill bot đang thấy: skill của chủ ở space khác, bot chưa từng đọc thân, không ghi đè mù.
        if (mine && seen?.id !== mine.id) throw bad('Đã có skill tên này ở nơi khác; chọn tên khác.')
        if (mine) {
          const r = await saveSkill(tx, d.master, {
            id: mine.id, spaceId: mine.spaceId, ownerUserId: mine.ownerUserId, name, description, body, source: mine.source as SkillSource, revisionBy: { botId: m.botId },
          })
          return { id: r.id, created: false, revision: r.revision }
        }
        const r = await saveSkill(tx, d.master, { spaceId: b.spaceId, ownerUserId: b.ownerId, name, description, body, source: 'bot' })
        // Gán cho bot vừa lưu: bot thấy skill dù chủ không là thành viên space của bot.
        await tx.insert(schema.skillBot).values({ skillId: r.id, botId: m.botId, orgId: b.orgId }).onConflictDoNothing()
        return { id: r.id, created: true, revision: r.revision }
      })
    } catch (e) {
      if (unique(e)) throw bad('Chủ của bạn vừa có skill tên này, gọi lại để cập nhật')
      throw e
    }
    for (const sp of await skillSpaces(d.db, saved.id)) d.changed(sp)
    // Đã commit: tạo mới và gán thì bot có thêm skill (bản chat); sửa skill có sẵn thì mọi bot đang gán ra bản skill.
    if (saved.created) await versionBot(d, { botId: m.botId, by: `bot:${m.botId}`, source: 'chat' })
    else await versionSkill(d, { skillId: saved.id, by: `bot:${m.botId}` })
    const redact = d.redact ? await d.redact(m.botId) : (t: string) => t
    const card: SkillSavedCard = { kind: 'skill_saved', id: crypto.randomUUID(), skillId: saved.id, name: redact(name), created: saved.created, revision: saved.revision, ownerUserId: b.ownerId }
    await d.projector.postCard(m.session ?? m.botId, m.runId, card as unknown as Record<string, unknown>)
    return { type: 'computer.result', callId: m.callId, ok: true, text: skillSavedText(name) }
  } catch (e) {
    if (e instanceof HandError) return { type: 'computer.result', callId: m.callId, ok: false, text: `[${e.code}] ${e.message}` }
    // Lỗi DB hay giải mã có thể chở câu truy vấn và tham số: chỉ ghi log, model nhận câu chung.
    console.error('[save_skill]', errCode(e))
    return { type: 'computer.result', callId: m.callId, ok: false, text: SKILL_ERROR }
  }
}

/**
 * Hoàn tác một lần lưu của bot (chỉ chủ skill; API đã kiểm). `revision` là số trên thẻ và phải còn là bản cũ mới nhất,
 * để không đè lên sửa đổi sau đó. 0 (skill bot vừa tạo) → lưu trữ; còn lại → khôi phục đúng bản `revision` (tạo thêm một bản).
 */
export async function undoSkillSave(d: { db: Db; master: Buffer; changed(spaceId: string): void }, input: { userId: string; skillId: string; revision: number }): Promise<void> {
  const [s] = await d.db.select().from(schema.skill).where(and(eq(schema.skill.id, input.skillId), isNull(schema.skill.archivedAt)))
  // Skill công ty: không hoàn tác ở đường cá nhân (kể cả tác giả).
  if (s?.ownerKind !== 'user' || s.ownerUserId !== input.userId) throw new HandError('NOT_FOUND', 'không có skill')
  if (!Number.isInteger(input.revision) || input.revision < 0) throw new HandError('BAD_PARAMS', 'revision không hợp lệ')
  const before = await skillSpaces(d.db, s.id)
  await d.db.transaction(async (tx) => {
    // Khoá hàng skill: hai lần hoàn tác cùng lúc không cùng qua được bước so phiên bản.
    await tx.select({ id: schema.skill.id }).from(schema.skill).where(eq(schema.skill.id, s.id)).for('update')
    if (await lastRevision(tx, s.id) !== input.revision) throw new HandError('CONFLICT', 'Skill đã đổi sau lần lưu này, không hoàn tác được')
    if (input.revision === 0) {
      if (s.source !== 'bot') throw new HandError('CONFLICT', 'Không có lần lưu nào của bot để hoàn tác')
      await tx.update(schema.skill).set({ archivedAt: new Date() }).where(eq(schema.skill.id, s.id))
      return
    }
    try { await restoreSkillRevision(tx, d.master, { id: s.id, revision: input.revision }) } catch (e) {
      if (unique(e) || e instanceof SkillNameTaken) throw new HandError('CONFLICT', 'Đã có skill khác trùng tên bản trước, không hoàn tác được')
      console.error('[skills.undoSave]', errCode(e))
      throw new HandError('CONFLICT', 'Không hoàn tác được skill, thử lại sau.')
    }
  })
  for (const sp of new Set([...before, ...await skillSpaces(d.db, s.id)])) d.changed(sp)
  await versionSkill(d, { skillId: s.id, by: `user:${input.userId}` })
}


/** Route nội bộ `POST /internal/skills/:id/undo` cho RPC skills.undoSave; API đã kiểm người gọi là chủ skill. */
export function skillSaveRoutes(d: { db: Db; master: Buffer; changed(spaceId: string): void }): Hono {
  const app = new Hono()
  app.onError((e, c) => {
    if (!(e instanceof HandError)) {
      console.error('[skills.undoSave]', errCode(e))
      return c.json({ code: 'INTERNAL', message: 'Không hoàn tác được skill, thử lại sau.' }, 500)
    }
    const status = e.code === 'NOT_FOUND' ? 404 : e.code === 'BAD_PARAMS' ? 400 : e.code === 'CONFLICT' ? 409 : 500
    return c.json({ code: e.code, message: e.message }, status)
  })
  app.post('/:id/undo', async (c) => {
    const b = await c.req.json() as { userId?: string; revision?: number }
    await undoSkillSave(d, { userId: b.userId ?? '', skillId: c.req.param('id'), revision: Number(b.revision) })
    return c.json({ ok: true })
  })
  return app
}
