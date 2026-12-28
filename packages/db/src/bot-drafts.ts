import { eq } from 'drizzle-orm'
import { BotSpecZ, type BotSpec } from '@aris/contracts'
import { ensureBotVersion, getBotVersion, latestVersion, readBotSpec, skillContentHash, type DbLike } from './bot-versions.ts'
import { open, seal } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { readSkill } from './skills.ts'
import type { Tx } from './tenant.ts'
import { bot, botDraft, botTestThread, thread } from './schema/app.ts'

type Body = { name: string; description: string; body: string }
export type DraftErrorCode = 'DRAFT_EXISTS' | 'NOT_FOUND' | 'NO_DRAFT'
export class DraftError extends Error {
  constructor(readonly code: DraftErrorCode, m: string) { super(m) }
}

export interface DraftView {
  spec: BotSpec; skillOverrides: Record<string, Body>; baseVersion: number; liveVersion: number; stale: boolean
  source: 'manual' | 'proposal'; note: string; testThreadId: string; updatedAt: Date
}

const dAad = (botId: string, part: 'spec' | 'skills', spaceId: string) => `bot_draft:${botId}:${part}:${spaceId}`
const tAad = (threadId: string, part: 'spec' | 'skills', spaceId: string) => `bot_test_thread:${threadId}:${part}:${spaceId}`

async function botScope(db: DbLike, botId: string): Promise<{ orgId: string; spaceId: string }> {
  const [b] = await db.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, botId))
  if (!b) throw new DraftError('NOT_FOUND', 'Không tìm thấy bot')
  return b
}

/** Tạo thread loại 'test' và dòng bot_test_thread giữ spec của phiên thử. `db` là systemDb hoặc giao dịch systemDb (R5). */
export async function createTestThread(db: DbLike, master: Buffer, p: { botId: string; userId: string; purpose: 'draft' | 'run'; runId?: string; spec: BotSpec; skillOverrides: Record<string, Body>; autoDeny: boolean }): Promise<string> {
  return db.transaction(async (tx) => {
    const { orgId, spaceId } = await botScope(tx, p.botId)
    const key = await spaceKeyOf(tx, master, spaceId)
    const threadId = crypto.randomUUID()
    await tx.insert(thread).values({ id: threadId, orgId, spaceId, botId: p.botId, userId: p.userId, kind: 'test' })
    await tx.insert(botTestThread).values({
      threadId, orgId, spaceId, botId: p.botId, purpose: p.purpose, runId: p.runId ?? null,
      spec: seal(key, JSON.stringify(p.spec), tAad(threadId, 'spec', spaceId)),
      skillOverrides: seal(key, JSON.stringify(p.skillOverrides), tAad(threadId, 'skills', spaceId)),
      autoDeny: p.autoDeny,
    })
    return threadId
  })
}

export async function readTestThread(db: DbLike, master: Buffer, threadId: string): Promise<{ botId: string; purpose: 'draft' | 'run'; spec: BotSpec; skillOverrides: Record<string, Body>; autoDeny: boolean } | null> {
  const [r] = await db.select().from(botTestThread).where(eq(botTestThread.threadId, threadId))
  if (!r) return null
  const key = await spaceKeyOf(db, master, r.spaceId)
  return {
    botId: r.botId, purpose: r.purpose as 'draft' | 'run', autoDeny: r.autoDeny,
    spec: BotSpecZ.parse(JSON.parse(open(key, r.spec, tAad(threadId, 'spec', r.spaceId)))),
    skillOverrides: JSON.parse(open(key, r.skillOverrides, tAad(threadId, 'skills', r.spaceId))),
  }
}

async function view(db: DbLike, master: Buffer, row: typeof botDraft.$inferSelect): Promise<DraftView> {
  const key = await spaceKeyOf(db, master, row.spaceId)
  const live = await latestVersion(db, row.botId)
  return {
    spec: BotSpecZ.parse(JSON.parse(open(key, row.spec, dAad(row.botId, 'spec', row.spaceId)))),
    skillOverrides: JSON.parse(open(key, row.skillOverrides, dAad(row.botId, 'skills', row.spaceId))),
    baseVersion: row.baseVersion, liveVersion: live, stale: live > row.baseVersion,
    source: row.source as 'manual' | 'proposal', note: row.note, testThreadId: row.testThreadId ?? '', updatedAt: row.updatedAt,
  }
}

/** Đồng bộ mục skill trong spec với nội dung đè: đè thì lấy tên, mô tả, hash từ bản đè; vừa bỏ đè thì quay về bản nền, rồi nội dung thật; skill đã mất thì loại khỏi spec. */
async function syncSkills(db: DbLike, master: Buffer, p: { botId: string; baseVersion: number; spec: BotSpec; overrides: Record<string, Body>; dropped: string[] }): Promise<BotSpec> {
  const base = p.dropped.length ? await getBotVersion(db, master, { botId: p.botId, version: p.baseVersion }) : null
  const skills: BotSpec['skills'] = []
  for (const s of p.spec.skills) {
    const o = p.overrides[s.skillId]
    if (o) { skills.push({ ...s, name: o.name, description: o.description, contentHash: skillContentHash(o) }); continue }
    if (!p.dropped.includes(s.skillId)) { skills.push(s); continue }
    const orig = base?.spec.skills.find((x) => x.skillId === s.skillId)
    if (orig) { skills.push(orig); continue }
    const liveSkill = await readSkill(db as Tx, master, { id: s.skillId })
    if (liveSkill) {
      const b = { name: liveSkill.name, description: liveSkill.description, body: liveSkill.body }
      skills.push({ ...s, ...b, contentHash: skillContentHash(b) })
    }
  }
  return BotSpecZ.parse({ ...p.spec, skills })
}

export async function getDraft(db: DbLike, master: Buffer, botId: string): Promise<DraftView | null> {
  const [row] = await db.select().from(botDraft).where(eq(botDraft.botId, botId))
  return row ? view(db, master, row) : null
}

export async function createDraft(db: DbLike, master: Buffer, p: { botId: string; userId: string; from?: 'manual' | 'proposal'; changes?: Partial<BotSpec>; skillOverrides?: Record<string, Body>; note?: string; by: string }): Promise<DraftView> {
  return db.transaction(async (tx) => {
    const { orgId, spaceId } = await botScope(tx, p.botId)
    // Khoá dòng bot để hai lần tạo nháp cùng lúc nối đuôi nhau.
    await tx.select({ id: bot.id }).from(bot).where(eq(bot.id, p.botId)).for('update')
    const from = p.from ?? 'manual'
    const had = await getDraft(tx, master, p.botId)
    if (had) {
      if (from === 'manual') return had
      if (had.source === 'manual') throw new DraftError('DRAFT_EXISTS', 'Bot đang có một bản nháp dở. Áp dụng hoặc bỏ nháp đó trước.')
      await discardDraft(tx, p.botId) // đề xuất mới thay đề xuất cũ chưa ai duyệt
    }
    const base = await ensureBotVersion(tx, master, p.botId)
    const v = await getBotVersion(tx, master, { botId: p.botId, version: base })
    if (!v) throw new DraftError('NOT_FOUND', 'Không đọc được bản mới nhất của bot')
    const skillOverrides = p.skillOverrides ?? {}
    const spec = await syncSkills(tx, master, { botId: p.botId, baseVersion: base, spec: BotSpecZ.parse({ ...v.spec, ...(p.changes ?? {}) }), overrides: skillOverrides, dropped: [] })
    const testThreadId = await createTestThread(tx, master, { botId: p.botId, userId: p.userId, purpose: 'draft', spec, skillOverrides, autoDeny: false })
    const key = await spaceKeyOf(tx, master, spaceId)
    const [row] = await tx.insert(botDraft).values({
      botId: p.botId, orgId, spaceId, spec: seal(key, JSON.stringify(spec), dAad(p.botId, 'spec', spaceId)),
      skillOverrides: seal(key, JSON.stringify(skillOverrides), dAad(p.botId, 'skills', spaceId)),
      baseVersion: base, source: from, note: (p.note ?? '').slice(0, 200), createdBy: p.by, testThreadId,
    }).returning()
    return view(tx, master, row!)
  })
}

export async function updateDraft(db: DbLike, master: Buffer, p: { botId: string; patch: Partial<BotSpec>; skillOverrides?: Record<string, Body | null> }): Promise<DraftView> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(botDraft).where(eq(botDraft.botId, p.botId)).for('update')
    if (!row) throw new DraftError('NO_DRAFT', 'Bot chưa có bản nháp')
    const cur = await view(tx, master, row)
    const overrides = { ...cur.skillOverrides }
    const dropped: string[] = []
    for (const [id, b] of Object.entries(p.skillOverrides ?? {})) {
      if (b === null) { delete overrides[id]; dropped.push(id) } else overrides[id] = b
    }
    const spec = await syncSkills(tx, master, { botId: p.botId, baseVersion: row.baseVersion, spec: BotSpecZ.parse({ ...cur.spec, ...p.patch }), overrides, dropped })
    const key = await spaceKeyOf(tx, master, row.spaceId)
    const sealedSpec = seal(key, JSON.stringify(spec), dAad(p.botId, 'spec', row.spaceId))
    const sealedSkills = seal(key, JSON.stringify(overrides), dAad(p.botId, 'skills', row.spaceId))
    const [upd] = await tx.update(botDraft).set({ spec: sealedSpec, skillOverrides: sealedSkills, updatedAt: new Date() }).where(eq(botDraft.botId, p.botId)).returning()
    if (row.testThreadId) {
      await tx.update(botTestThread).set({
        spec: seal(key, JSON.stringify(spec), tAad(row.testThreadId, 'spec', row.spaceId)),
        skillOverrides: seal(key, JSON.stringify(overrides), tAad(row.testThreadId, 'skills', row.spaceId)),
      }).where(eq(botTestThread.threadId, row.testThreadId))
    }
    return view(tx, master, upd!)
  })
}

/** Xoá thread thử (cascade bot_test_thread, tin nhắn) rồi xoá nháp; trả `testThreadId` để API báo runtime đóng phiên. */
export async function discardDraft(db: DbLike, botId: string): Promise<{ testThreadId: string | null }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ t: botDraft.testThreadId }).from(botDraft).where(eq(botDraft.botId, botId)).for('update')
    if (!row) return { testThreadId: null }
    await tx.delete(botDraft).where(eq(botDraft.botId, botId))
    if (row.t) await tx.delete(thread).where(eq(thread.id, row.t))
    return { testThreadId: row.t }
  })
}

/** Spec nháp + nội dung skill: bản đè nếu có, còn lại lấy nội dung thật hiện tại (rồi từ bản nền nếu skill đã mất).
 * Nháp không sửa được cách chạy CLI và cờ tự nhớ (DraftPatchZ), nên mấy trường đó lấy từ bot đang chạy:
 * áp nháp không trả lại giá trị cũ khi chủ bot vừa đổi ở ngăn bot. */
export async function draftTarget(db: DbLike, master: Buffer, botId: string): Promise<{ spec: BotSpec; bodies: Record<string, Body>; forceSkills: string[] }> {
  const d = await getDraft(db, master, botId)
  if (!d) throw new DraftError('NO_DRAFT', 'Bot chưa có bản nháp')
  const cur = await readBotSpec(db, master, botId)
  const live = cur.bodies
  const { engine, agent, agentComputerId, agentModel, memoryReview } = cur.spec
  const spec = BotSpecZ.parse({ ...d.spec, engine, agent, agentComputerId, agentModel, memoryReview })
  const baseBodies = d.spec.skills.some((s) => !d.skillOverrides[s.skillId] && !live[s.skillId])
    ? (await getBotVersion(db, master, { botId, version: d.baseVersion }))?.bodies ?? {} : {}
  const bodies: Record<string, Body> = {}
  for (const s of d.spec.skills) {
    const b = d.skillOverrides[s.skillId] ?? live[s.skillId] ?? baseBodies[s.skillId]
    if (b) bodies[s.skillId] = b
  }
  return { spec, bodies, forceSkills: d.spec.skills.map((s) => s.skillId).filter((id) => d.skillOverrides[id]) }
}
