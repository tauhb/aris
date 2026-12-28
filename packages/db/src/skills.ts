import { and, asc, desc, eq, inArray, isNull, lte, max, ne } from 'drizzle-orm'
import { open, openJson, seal, sealJson, unwrapSpaceKey } from './crypto.ts'
import { orgKeyFor } from './org-key.ts'
import { skill, skillDepartment, skillRevision, skillSpace, space, spaceKey, spaceMember, teachSession } from './schema/app.ts'
import type { Tx } from './tenant.ts'

export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SKILL_LIMITS = { name: 64, description: 300, body: 20_000, revisions: 10 } as const
export type SkillSource = 'taught' | 'manual' | 'bot' | 'github' | 'plugin'
export interface SkillScope { allSpaces: boolean; spaceIds: string[] }
export interface StoredSkill {
  id: string; spaceId: string | null; ownerUserId: string; name: string; description: string; body: string
  source: SkillSource; sourceUrl: string | null; allSpaces: boolean; spaceIds: string[]
  teachSessionId: string | null; createdAt: Date; updatedAt: Date; archivedAt: Date | null
  /** 'user': skill cá nhân; 'org': skill công ty (spaceId null). */
  ownerKind: 'user' | 'org'; mandatory: boolean; departmentIds: string[]; disabledAt: Date | null
}
/** Một bản cũ: nội dung skill TRƯỚC một lần sửa; createdByBot là bot đã ghi đè nội dung này (null: người sửa). */
export interface SkillRevisionInfo { revision: number; name: string; description: string; body: string; createdAt: Date; createdByBot: string | null }

/** Đầu vào skill sai (tên, giới hạn, phạm vi): câu tiếng Việt đưa thẳng cho người dùng được. Lỗi khác (DB…) không đưa ra ngoài. */
export class SkillInputError extends Error {}

/** Bản cũ mang tên mà skill khác (chưa lưu trữ) của cùng người đang dùng: không khôi phục được. */
export class SkillNameTaken extends SkillInputError {
  constructor(name: string) { super(`Đã có skill khác tên "${name}", không khôi phục được bản này`) }
}

/** Chỗ giữ khoá của skill: space gốc (skill cá nhân) hoặc công ty (skill công ty). */
export type Seat = { kind: 'user'; spaceId: string } | { kind: 'org'; orgId: string }
export const seatOf = (row: { ownerKind: string; spaceId: string | null; orgId: string }): Seat => {
  if (row.ownerKind === 'org') return { kind: 'org', orgId: row.orgId }
  if (!row.spaceId) throw new Error('skill cá nhân thiếu space gốc')
  return { kind: 'user', spaceId: row.spaceId }
}
const tail = (s: Seat) => (s.kind === 'org' ? `org:${s.orgId}` : s.spaceId)
/** skill:<id>:<spaceId> (cá nhân, như 0025) hoặc skill:<id>:org:<orgId> (công ty). */
export const skillAad = (id: string, s: Seat) => `skill:${id}:${tail(s)}`
export const skillRevAad = (id: string, rev: number, s: Seat) => `skill_revision:${id}:${rev}:${tail(s)}`

async function keyFor(tx: Tx, master: Buffer, spaceId: string): Promise<Buffer> {
  const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId))
  if (!k) throw new Error(`space ${spaceId} chưa có data key`)
  return unwrapSpaceKey(master, k.wrappedKey, spaceId)
}

export async function keyOfSeat(tx: Tx, master: Buffer, s: Seat): Promise<Buffer> {
  return s.kind === 'org' ? orgKeyFor(tx, master, s.orgId) : keyFor(tx, master, s.spaceId)
}

/**
 * Ghi phạm vi (đã có hàng skill). Space gốc luôn có hàng (giữ khoá mã hoá; chỉ hiệu lực khi chủ còn là thành viên).
 * Space khác: chủ đang là thành viên (cùng tổ chức) thì ghi; space chủ đã rời mà đã có hàng từ trước thì bỏ lặng lẽ
 * (form gửi lại phạm vi cũ không bị chặn); space chủ không là thành viên mà mới thêm thì từ chối.
 */
async function writeScope(tx: Tx, s: { id: string; orgId: string; spaceId: string; ownerUserId: string }, scope: SkillScope): Promise<string[]> {
  const extra = [...new Set(scope.spaceIds)].filter((x) => x !== s.spaceId)
  let keep: string[] = []
  if (extra.length) {
    const member = new Set((await tx.select({ spaceId: spaceMember.spaceId }).from(spaceMember)
      .where(and(eq(spaceMember.userId, s.ownerUserId), eq(spaceMember.orgId, s.orgId), inArray(spaceMember.spaceId, extra)))).map((r) => r.spaceId))
    const had = new Set((await tx.select({ spaceId: skillSpace.spaceId }).from(skillSpace).where(eq(skillSpace.skillId, s.id))).map((r) => r.spaceId))
    if (extra.some((x) => !member.has(x) && !had.has(x))) throw new SkillInputError('chỉ chọn được space bạn đang là thành viên')
    keep = extra.filter((x) => member.has(x))
  }
  const ids = [s.spaceId, ...keep]
  await tx.update(skill).set({ allSpaces: scope.allSpaces }).where(eq(skill.id, s.id))
  await tx.delete(skillSpace).where(eq(skillSpace.skillId, s.id))
  await tx.insert(skillSpace).values(ids.map((spaceId) => ({ skillId: s.id, spaceId, orgId: s.orgId })))
  return ids.sort()
}

/**
 * Tạo skill mới, hoặc sửa khi có id; thân mã hoá bằng khoá space gốc (skill cá nhân) hoặc khoá công ty (skill công ty).
 * Skill công ty (`ownerKind: 'org'`): cần `orgId`, `spaceId: null`; không ghi skill_space (phạm vi công ty do Task quản trị ghi).
 * Tạo: space gốc luôn vào skill_space (cộng các space trong scope); trả `revision: 0` (không có bản cũ nào).
 * Sửa: chép nội dung ĐANG CÓ (trước lần sửa này) vào skill_revision rồi mới ghi nội dung mới; chỉ giữ 10 bản gần nhất.
 * `revision` trả về là số của bản cũ vừa chép, tức bản giữ nội dung TRƯỚC lần sửa: hoàn tác lần sửa này
 * = `restoreSkillRevision({ id, revision })` đúng số đó (không phải revision - 1).
 * `revisionBy.botId` ghi vào `createdByBot` của bản cũ đó: bot đã ghi đè nội dung trong bản này.
 */
export async function saveSkill(tx: Tx, master: Buffer, input: {
  id?: string; spaceId: string | null; ownerKind?: 'user' | 'org'; orgId?: string
  ownerUserId: string; name: string; description: string; body: string
  source: SkillSource; teachSessionId?: string | null
  scope?: SkillScope; sourceUrl?: string; revisionBy?: { botId: string } | null
}): Promise<{ id: string; name: string; revision: number }> {
  if (input.name.length > SKILL_LIMITS.name || !SKILL_NAME.test(input.name)) throw new SkillInputError('tên skill dạng kebab-case không dấu, tối đa 64 ký tự')
  if (input.description.length > SKILL_LIMITS.description) throw new SkillInputError('mô tả skill tối đa 300 ký tự')
  if (!input.body || input.body.length > SKILL_LIMITS.body) throw new SkillInputError('thân skill trống hoặc quá 20 000 ký tự')
  if (input.id) {
    // Khoá dòng skill: hai lần sửa cùng lúc (người sửa, bot lưu, dạy) không cùng tính một số bản cũ.
    const [cur] = await tx.select().from(skill).where(eq(skill.id, input.id)).for('update')
    if (!cur) throw new Error('không tìm thấy skill')
    const seat = seatOf(cur)
    const key = await keyOfSeat(tx, master, seat)
    const [{ last }] = await tx.select({ last: max(skillRevision.revision) }).from(skillRevision).where(eq(skillRevision.skillId, cur.id))
    const revision = (last ?? 0) + 1
    const old = open(key, cur.body, skillAad(cur.id, seat))
    await tx.insert(skillRevision).values({
      skillId: cur.id, orgId: cur.orgId, revision, name: cur.name, description: cur.description,
      body: seal(key, old, skillRevAad(cur.id, revision, seat)), createdByBot: input.revisionBy?.botId ?? null,
    })
    await tx.delete(skillRevision).where(and(eq(skillRevision.skillId, cur.id), lte(skillRevision.revision, revision - SKILL_LIMITS.revisions)))
    await tx.update(skill).set({
      name: input.name, description: input.description, body: seal(key, input.body, skillAad(cur.id, seat)), source: input.source,
      ...(input.sourceUrl !== undefined ? { sourceUrl: input.sourceUrl } : {}), updatedAt: new Date(),
    }).where(eq(skill.id, cur.id))
    if (input.scope && seat.kind === 'user') await writeScope(tx, { ...cur, spaceId: seat.spaceId }, input.scope)
    return { id: cur.id, name: input.name, revision }
  }
  if (input.ownerKind === 'org') {
    if (!input.orgId || input.spaceId !== null) throw new Error('skill công ty cần orgId và không có spaceId')
    const id = crypto.randomUUID(), seat: Seat = { kind: 'org', orgId: input.orgId }
    const key = await keyOfSeat(tx, master, seat)
    await tx.insert(skill).values({
      id, orgId: input.orgId, spaceId: null, ownerKind: 'org', ownerUserId: input.ownerUserId, name: input.name, description: input.description,
      body: seal(key, input.body, skillAad(id, seat)), source: input.source, sourceUrl: input.sourceUrl ?? null,
    })
    return { id, name: input.name, revision: 0 }
  }
  if (!input.spaceId) throw new Error('skill cá nhân cần spaceId')
  const [sp] = await tx.select({ orgId: space.orgId }).from(space).where(eq(space.id, input.spaceId))
  if (!sp) throw new Error('không tìm thấy space')
  const key = await keyFor(tx, master, input.spaceId)
  const id = crypto.randomUUID()
  await tx.insert(skill).values({
    id, orgId: sp.orgId, spaceId: input.spaceId, ownerUserId: input.ownerUserId, teachSessionId: input.teachSessionId ?? null,
    name: input.name, description: input.description, body: seal(key, input.body, skillAad(id, { kind: 'user', spaceId: input.spaceId })), source: input.source, sourceUrl: input.sourceUrl ?? null,
  })
  await writeScope(tx, { id, orgId: sp.orgId, spaceId: input.spaceId, ownerUserId: input.ownerUserId }, input.scope ?? { allSpaces: false, spaceIds: [] })
  return { id, name: input.name, revision: 0 }
}

/** Đổi phạm vi "Có hiệu lực ở"; trả các space trong skill_space sau khi đổi (luôn có space gốc). */
export async function setSkillScope(tx: Tx, input: { id: string } & SkillScope): Promise<string[]> {
  const [s] = await tx.select().from(skill).where(eq(skill.id, input.id))
  if (!s) throw new Error('không tìm thấy skill')
  const seat = seatOf(s)
  if (seat.kind !== 'user') throw new Error('phạm vi skill công ty không đổi ở đây')
  return writeScope(tx, { ...s, spaceId: seat.spaceId }, input)
}

export async function readSkill(tx: Tx, master: Buffer, input: { id: string }): Promise<StoredSkill | null> {
  const [row] = await tx.select().from(skill).where(eq(skill.id, input.id))
  if (!row) return null
  const seat = seatOf(row)
  const body = open(await keyOfSeat(tx, master, seat), row.body, skillAad(row.id, seat))
  const spaces = await tx.select({ spaceId: skillSpace.spaceId }).from(skillSpace).where(eq(skillSpace.skillId, row.id)).orderBy(asc(skillSpace.spaceId))
  const departments = await tx.select({ departmentId: skillDepartment.departmentId }).from(skillDepartment).where(eq(skillDepartment.skillId, row.id)).orderBy(asc(skillDepartment.departmentId))
  return {
    id: row.id, spaceId: row.spaceId, ownerUserId: row.ownerUserId, name: row.name, description: row.description, body,
    source: row.source as SkillSource, sourceUrl: row.sourceUrl, allSpaces: row.allSpaces, spaceIds: spaces.map((x) => x.spaceId),
    teachSessionId: row.teachSessionId, createdAt: row.createdAt, updatedAt: row.updatedAt, archivedAt: row.archivedAt,
    ownerKind: row.ownerKind, mandatory: row.mandatory, departmentIds: departments.map((x) => x.departmentId), disabledAt: row.disabledAt,
  }
}

/** Các bản cũ của skill, mới nhất trước, thân đã giải mã. */
export async function listSkillRevisions(tx: Tx, master: Buffer, id: string): Promise<SkillRevisionInfo[]> {
  const [s] = await tx.select({ spaceId: skill.spaceId, orgId: skill.orgId, ownerKind: skill.ownerKind }).from(skill).where(eq(skill.id, id))
  if (!s) return []
  const seat = seatOf(s)
  const key = await keyOfSeat(tx, master, seat)
  const rows = await tx.select().from(skillRevision).where(eq(skillRevision.skillId, id)).orderBy(desc(skillRevision.revision))
  return rows.map((r) => ({ revision: r.revision, name: r.name, description: r.description, body: open(key, r.body, skillRevAad(id, r.revision, seat)), createdAt: r.createdAt, createdByBot: r.createdByBot }))
}

/**
 * Khôi phục đúng bản cũ số `revision` (vd. số saveSkill trả về để hoàn tác lần sửa đó): nội dung bản đó thành hiện tại,
 * nội dung đang có vào lịch sử như mọi lần sửa; trả số bản cũ mới chép.
 */
export async function restoreSkillRevision(tx: Tx, master: Buffer, input: { id: string; revision: number; revisionBy?: { botId: string } | null }): Promise<{ id: string; name: string; revision: number }> {
  const [s] = await tx.select().from(skill).where(eq(skill.id, input.id))
  const [rev] = s ? await tx.select().from(skillRevision).where(and(eq(skillRevision.skillId, s.id), eq(skillRevision.revision, input.revision))) : []
  if (!s || !rev) throw new Error('không tìm thấy bản cũ của skill')
  if (rev.name !== s.name) {
    const sameName = s.ownerKind === 'org'
      ? and(eq(skill.orgId, s.orgId), eq(skill.ownerKind, 'org'), eq(skill.name, rev.name), isNull(skill.archivedAt), ne(skill.id, s.id))
      : and(eq(skill.ownerUserId, s.ownerUserId), eq(skill.ownerKind, 'user'), eq(skill.name, rev.name), isNull(skill.archivedAt), ne(skill.id, s.id))
    const [other] = await tx.select({ id: skill.id }).from(skill).where(sameName)
    if (other) throw new SkillNameTaken(rev.name)
  }
  const seat = seatOf(s)
  const body = open(await keyOfSeat(tx, master, seat), rev.body, skillRevAad(s.id, rev.revision, seat))
  return saveSkill(tx, master, { id: s.id, spaceId: s.spaceId, ownerKind: s.ownerKind, orgId: s.orgId, ownerUserId: s.ownerUserId, name: rev.name, description: rev.description, body, source: s.source as SkillSource, revisionBy: input.revisionBy ?? null })
}

const draftAad = (id: string, spaceId: string) => `teach_session:${id}:${spaceId}`

/** Ghi bản nháp (mã hoá theo space; null là xoá nháp) cùng trạng thái và lỗi của phiên dạy. */
export async function saveTeachDraft(tx: Tx, master: Buffer, input: { id: string; draft: unknown | null; state?: string; error?: string | null }): Promise<void> {
  const [row] = await tx.select({ spaceId: teachSession.spaceId }).from(teachSession).where(eq(teachSession.id, input.id))
  if (!row) throw new Error('không tìm thấy phiên dạy')
  const draft = input.draft == null ? null : sealJson(await keyFor(tx, master, row.spaceId), input.draft, draftAad(input.id, row.spaceId))
  await tx.update(teachSession).set({ draft, ...(input.state ? { state: input.state } : {}), ...(input.error !== undefined ? { error: input.error } : {}) }).where(eq(teachSession.id, input.id))
}

export async function readTeachDraft(tx: Tx, master: Buffer, input: { id: string }): Promise<unknown | null> {
  const [row] = await tx.select({ spaceId: teachSession.spaceId, draft: teachSession.draft }).from(teachSession).where(eq(teachSession.id, input.id))
  if (!row?.draft) return null
  return openJson(await keyFor(tx, master, row.spaceId), row.draft, draftAad(input.id, row.spaceId))
}
