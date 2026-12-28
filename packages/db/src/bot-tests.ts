import { and, asc, desc, eq, or, sql } from 'drizzle-orm'
import { BOT_TEST_LIMITS, BotSpecZ, BotTestCaseInputZ, type BotTestCaseInput } from '@aris/contracts'
import { draftTarget } from './bot-drafts.ts'
import { ensureBotVersion, getBotVersion, type DbLike } from './bot-versions.ts'
import { open, seal } from './crypto.ts'
import { spaceKeyOf } from './memory.ts'
import { bot, botTestCase, botTestResult, botTestRun } from './schema/app.ts'

type Body = { name: string; description: string; body: string }
export class TestCaseError extends Error {
  constructor(readonly code: 'LIMIT' | 'NOT_FOUND' | 'INVALID' | 'NO_DRAFT', m: string) { super(m) }
}

export type TestCaseView = { id: string; position: number; message: string; mustInclude: string[]; mustExclude: string[]; rubric: string; source: string }
export type ResultView = { passed: boolean | null; reply: string; reasons: string[] }
export type TestRunView = {
  id: string; status: string; stopReason: string | null; candidateKind: string; candidateVersion: number | null; baselineVersion: number
  total: number; done: number
  results: Array<{ caseId: string; message: string; candidate?: ResultView; baseline?: ResultView; regressed: boolean }>
  summary: { candidatePass: number; baselinePass: number; regressed: number }
}
export type TestRunSummary = Omit<TestRunView, 'results'> & { createdAt: Date }

const DRAFT_RUN_KEEP = 20
const cAad = (id: string, part: 'message' | 'rubric', spaceId: string) => `bot_test_case:${id}:${part}:${spaceId}`
const rAad = (id: string, part: 'candidate' | 'skills', spaceId: string) => `bot_test_run:${id}:${part}:${spaceId}`
const resAad = (runId: string, caseId: string, side: string, part: 'reply' | 'reasons', spaceId: string) => `bot_test_result:${runId}:${caseId}:${side}:${part}:${spaceId}`

function caseView(key: Buffer, r: typeof botTestCase.$inferSelect): TestCaseView {
  return {
    id: r.id, position: r.position, message: open(key, r.message, cAad(r.id, 'message', r.spaceId)), mustInclude: r.mustInclude, mustExclude: r.mustExclude,
    rubric: open(key, r.rubric, cAad(r.id, 'rubric', r.spaceId)), source: r.source,
  }
}

export async function listTestCases(db: DbLike, master: Buffer, botId: string): Promise<TestCaseView[]> {
  const rows = await db.select().from(botTestCase).where(eq(botTestCase.botId, botId)).orderBy(asc(botTestCase.position), asc(botTestCase.createdAt))
  if (!rows.length) return []
  const key = await spaceKeyOf(db, master, rows[0]!.spaceId)
  return rows.map((r) => caseView(key, r))
}

export async function createTestCase(db: DbLike, master: Buffer, p: { botId: string; input: BotTestCaseInput; by: string; source?: string; ratingId?: string }): Promise<TestCaseView> {
  const input = BotTestCaseInputZ.parse(p.input)
  return db.transaction(async (tx) => {
    // Khoá dòng bot để đếm giới hạn và đánh số vị trí không bị đua.
    const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId)).for('update')
    if (!b) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy bot')
    const rows = await tx.select({ position: botTestCase.position }).from(botTestCase).where(eq(botTestCase.botId, p.botId))
    if (rows.length >= BOT_TEST_LIMITS.cases) throw new TestCaseError('LIMIT', `Mỗi bot tối đa ${BOT_TEST_LIMITS.cases} câu thử`)
    if (p.ratingId) {
      const [dup] = await tx.select({ id: botTestCase.id }).from(botTestCase).where(eq(botTestCase.ratingId, p.ratingId))
      if (dup) throw new TestCaseError('INVALID', 'Đánh giá này đã ở bộ câu thử')
    }
    const key = await spaceKeyOf(tx, master, b.spaceId)
    const id = crypto.randomUUID()
    const [r] = await tx.insert(botTestCase).values({
      id, orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, position: rows.reduce((m, x) => Math.max(m, x.position), -1) + 1,
      message: seal(key, input.message, cAad(id, 'message', b.spaceId)), mustInclude: input.mustInclude, mustExclude: input.mustExclude,
      rubric: seal(key, input.rubric, cAad(id, 'rubric', b.spaceId)), source: p.source ?? (p.ratingId ? 'feedback' : 'manual'), ratingId: p.ratingId ?? null, createdBy: p.by,
    }).returning()
    return caseView(key, r!)
  })
}

export async function updateTestCase(db: DbLike, master: Buffer, p: { id: string; input: BotTestCaseInput }): Promise<TestCaseView> {
  const input = BotTestCaseInputZ.parse(p.input)
  const [row] = await db.select().from(botTestCase).where(eq(botTestCase.id, p.id))
  if (!row) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy câu thử')
  const key = await spaceKeyOf(db, master, row.spaceId)
  const [r] = await db.update(botTestCase).set({
    message: seal(key, input.message, cAad(p.id, 'message', row.spaceId)), mustInclude: input.mustInclude, mustExclude: input.mustExclude,
    rubric: seal(key, input.rubric, cAad(p.id, 'rubric', row.spaceId)), updatedAt: new Date(),
  }).where(eq(botTestCase.id, p.id)).returning()
  return caseView(key, r!)
}

export async function removeTestCase(db: DbLike, id: string): Promise<void> {
  await db.delete(botTestCase).where(eq(botTestCase.id, id))
}

export async function reorderTestCases(db: DbLike, p: { botId: string; ids: string[] }): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.select({ id: botTestCase.id }).from(botTestCase).where(eq(botTestCase.botId, p.botId)).for('update')
    const have = new Set(rows.map((r) => r.id))
    if (p.ids.length !== have.size || new Set(p.ids).size !== have.size || p.ids.some((i) => !have.has(i))) throw new TestCaseError('INVALID', 'Danh sách câu thử không khớp')
    for (const [i, id] of p.ids.entries()) await tx.update(botTestCase).set({ position: i }).where(eq(botTestCase.id, id))
  })
}

/** Dừng lần chạy cũ của bot, đóng băng spec ứng viên, ghi bản nền là bản mới nhất. */
export async function startTestRun(db: DbLike, master: Buffer, p: { botId: string; candidate: 'draft' | { version: number }; by: string }): Promise<{ runId: string; caseCount: number }> {
  return db.transaction(async (tx) => {
    const [b] = await tx.select({ orgId: bot.orgId, spaceId: bot.spaceId }).from(bot).where(eq(bot.id, p.botId)).for('update')
    if (!b) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy bot')
    let target: { spec: typeof BotSpecZ._output; bodies: Record<string, Body> }
    if (p.candidate === 'draft') {
      try { target = await draftTarget(tx, master, p.botId) } catch (e) { if (e && (e as { code?: string }).code === 'NO_DRAFT') throw new TestCaseError('NO_DRAFT', 'Bot chưa có bản nháp'); throw e }
    } else {
      const v = await getBotVersion(tx, master, { botId: p.botId, version: p.candidate.version })
      if (!v) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy phiên bản')
      target = v
    }
    await tx.update(botTestRun).set({ status: 'stopped', stopReason: 'replaced', finishedAt: new Date() }).where(and(eq(botTestRun.botId, p.botId), eq(botTestRun.status, 'running')))
    const baseline = await ensureBotVersion(tx, master, p.botId)
    const key = await spaceKeyOf(tx, master, b.spaceId)
    const id = crypto.randomUUID()
    const skills: Record<string, Body> = {}
    for (const s of target.spec.skills) if (target.bodies[s.skillId]) skills[s.skillId] = target.bodies[s.skillId]!
    await tx.insert(botTestRun).values({
      id, orgId: b.orgId, spaceId: b.spaceId, botId: p.botId, candidateKind: p.candidate === 'draft' ? 'draft' : 'version',
      candidateVersion: p.candidate === 'draft' ? null : p.candidate.version, baselineVersion: baseline,
      candidateSpec: seal(key, JSON.stringify(target.spec), rAad(id, 'candidate', b.spaceId)),
      candidateSkills: seal(key, JSON.stringify(skills), rAad(id, 'skills', b.spaceId)), by: p.by,
    })
    // Chỉ giữ 20 lần chạy nháp gần nhất của mỗi bot (spec §4.3); lần đang chạy giữ lại.
    await tx.execute(sql`delete from bot_test_run where bot_id = ${p.botId} and candidate_kind = 'draft' and status <> 'running' and id not in (select id from bot_test_run where bot_id = ${p.botId} and candidate_kind = 'draft' order by created_at desc limit ${DRAFT_RUN_KEEP})`)
    const cases = await tx.select({ id: botTestCase.id }).from(botTestCase).where(eq(botTestCase.botId, p.botId))
    return { runId: id, caseCount: cases.length }
  })
}

/** Spec ứng viên và nội dung skill đã đóng băng lúc bắt đầu lần chạy (runner dùng thay cho nháp, vì nháp có thể đổi tiếp). */
export async function readTestRunCandidate(db: DbLike, master: Buffer, runId: string): Promise<{ spec: typeof BotSpecZ._output; skills: Record<string, Body> } | null> {
  const [run] = await db.select({ spaceId: botTestRun.spaceId, candidateSpec: botTestRun.candidateSpec, candidateSkills: botTestRun.candidateSkills }).from(botTestRun).where(eq(botTestRun.id, runId))
  if (!run) return null
  const key = await spaceKeyOf(db, master, run.spaceId)
  return {
    spec: BotSpecZ.parse(JSON.parse(open(key, run.candidateSpec, rAad(runId, 'candidate', run.spaceId)))),
    skills: JSON.parse(open(key, run.candidateSkills, rAad(runId, 'skills', run.spaceId))),
  }
}

/** Ghi kết quả một câu. Chỉ ghi khi lần chạy còn `running` (khoá dòng lần chạy trong giao dịch nên dừng/thay không chen vào giữa); trả về đã ghi hay chưa. */
export async function saveTestResult(db: DbLike, master: Buffer, p: { runId: string; caseId: string; side: 'candidate' | 'baseline'; passed: boolean | null; reply: string; reasons: string[] }): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select({ orgId: botTestRun.orgId, spaceId: botTestRun.spaceId, status: botTestRun.status }).from(botTestRun).where(eq(botTestRun.id, p.runId)).for('share')
    if (!run) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy lần chạy')
    if (run.status !== 'running') return false
    const key = await spaceKeyOf(tx, master, run.spaceId)
    const reply = seal(key, p.reply.slice(0, BOT_TEST_LIMITS.reply), resAad(p.runId, p.caseId, p.side, 'reply', run.spaceId))
    const reasons = seal(key, JSON.stringify(p.reasons), resAad(p.runId, p.caseId, p.side, 'reasons', run.spaceId))
    await tx.insert(botTestResult).values({ runId: p.runId, caseId: p.caseId, orgId: run.orgId, spaceId: run.spaceId, side: p.side, passed: p.passed, reply, reasons })
      .onConflictDoUpdate({ target: [botTestResult.runId, botTestResult.caseId, botTestResult.side], set: { passed: p.passed, reply, reasons } })
    return true
  })
}

export async function finishTestRun(db: DbLike, p: { runId: string; status: 'done' | 'stopped' | 'failed'; stopReason?: string; costMicros?: number }): Promise<void> {
  await db.update(botTestRun).set({ status: p.status, stopReason: p.stopReason ?? null, ...(p.costMicros === undefined ? {} : { costMicros: p.costMicros }), finishedAt: new Date() })
    .where(and(eq(botTestRun.id, p.runId), eq(botTestRun.status, 'running')))
}

/** Gắn lần chạy mới nhất đúng ứng viên vào bản vừa ra. */
export async function attachTestRun(db: DbLike, p: { botId: string; candidate: 'draft' | { version: number }; version: number }): Promise<void> {
  const match = p.candidate === 'draft' ? eq(botTestRun.candidateKind, 'draft') : and(eq(botTestRun.candidateKind, 'version'), eq(botTestRun.candidateVersion, p.candidate.version))
  const [r] = await db.select({ id: botTestRun.id }).from(botTestRun).where(and(eq(botTestRun.botId, p.botId), match)).orderBy(desc(botTestRun.createdAt)).limit(1)
  if (r) await db.update(botTestRun).set({ attachedVersion: p.version }).where(eq(botTestRun.id, r.id))
}

async function viewOf(db: DbLike, master: Buffer, run: typeof botTestRun.$inferSelect): Promise<TestRunView & { createdAt: Date }> {
  const key = await spaceKeyOf(db, master, run.spaceId)
  const cases = await listTestCases(db, master, run.botId)
  const rows = await db.select().from(botTestResult).where(eq(botTestResult.runId, run.id))
  const read = (r: typeof rows[number]): ResultView => ({
    passed: r.passed, reply: open(key, r.reply, resAad(run.id, r.caseId, r.side, 'reply', r.spaceId)),
    reasons: JSON.parse(open(key, r.reasons, resAad(run.id, r.caseId, r.side, 'reasons', r.spaceId))),
  })
  const results = cases.map((c) => {
    const cand = rows.find((r) => r.caseId === c.id && r.side === 'candidate')
    const base = rows.find((r) => r.caseId === c.id && r.side === 'baseline')
    const candidate = cand ? read(cand) : undefined
    const baseline = base ? read(base) : undefined
    return { caseId: c.id, message: c.message, candidate, baseline, regressed: baseline?.passed === true && candidate?.passed === false }
  })
  const sides = run.candidateKind === 'version' && run.candidateVersion === run.baselineVersion ? 1 : 2
  return {
    id: run.id, status: run.status, stopReason: run.stopReason, candidateKind: run.candidateKind, candidateVersion: run.candidateVersion, baselineVersion: run.baselineVersion,
    total: cases.length * sides, done: rows.filter((r) => cases.some((c) => c.id === r.caseId)).length, results, createdAt: run.createdAt,
    summary: {
      candidatePass: results.filter((r) => r.candidate?.passed === true).length,
      baselinePass: results.filter((r) => r.baseline?.passed === true).length,
      regressed: results.filter((r) => r.regressed).length,
    },
  }
}

export async function testRunStatus(db: DbLike, master: Buffer, runId: string): Promise<TestRunView> {
  const [run] = await db.select().from(botTestRun).where(eq(botTestRun.id, runId))
  if (!run) throw new TestCaseError('NOT_FOUND', 'Không tìm thấy lần chạy')
  const { createdAt: _c, ...v } = await viewOf(db, master, run)
  return v
}

/** Lần chạy mới nhất gắn với bản `version` (đã gắn vào bản, hoặc chính bản đó là ứng viên). */
export async function latestRunForVersion(db: DbLike, master: Buffer, p: { botId: string; version: number }): Promise<TestRunSummary | null> {
  const [run] = await db.select().from(botTestRun)
    .where(and(eq(botTestRun.botId, p.botId), or(eq(botTestRun.attachedVersion, p.version), and(eq(botTestRun.candidateKind, 'version'), eq(botTestRun.candidateVersion, p.version)))))
    .orderBy(desc(botTestRun.createdAt)).limit(1)
  if (!run) return null
  const { results: _r, ...v } = await viewOf(db, master, run)
  return v
}
