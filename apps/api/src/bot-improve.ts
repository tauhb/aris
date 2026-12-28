// RPC `bots.improve.*` (NC20): vòng Cải thiện bot. Runtime phân tích bằng Model phụ; API dựng nháp đề xuất, chạy bộ câu thử và trả view.
import { ORPCError } from '@orpc/server'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import {
  createDraft, discardDraft, discardImprovement, failImprovement, finishTestRun, getDraft, getImprovement, listImprovements, listTestCases, memoryPolicyOf, notificationPolicyOf, openImprovement, openImprovementOf,
  readBotSpec, retryImprovement, schema, setImproveTesting, settleImproveTest, SKILL_LIMITS, staleIfChanged, startTestRun, testRunStatus, type ImproveRecord,
} from '@aris/db'
import { IMPROVE_LIMITS, INSTRUCTIONS_MAX, improveVerdict, type ImproveSelection, type ImproveView } from '@aris/contracts'
import { closeThread } from './bot-drafts.ts'
import { botFor, log, rpcFail, secretOk, type VCtx } from './bot-version-common.ts'

const DAY = 86_400_000
const bad = (message: string, code?: string): never => { throw new ORPCError('BAD_REQUEST', { message, ...(code ? { data: { code } } : {}) }) }
type Selection = typeof ImproveSelection._output
type View = typeof ImproveView._output

async function control(context: VCtx, botId: string) {
  return (await botFor(context, botId, { write: true })).bot
}

/** Công ty phải đặt Model phụ thì mới phân tích được. */
async function helperReady(context: VCtx, orgId: string): Promise<boolean> {
  return (await memoryPolicyOf(context.deps.systemDb, orgId)).helperModel !== null
}

/** Phiên phải của bot này (không lộ phiên của bot khác). */
async function sessionOf(context: VCtx, botId: string, id: string): Promise<ImproveRecord> {
  const r = await getImprovement(context.deps.systemDb, context.deps.env.masterKey, id)
  if (!r || r.botId !== botId) throw new ORPCError('NOT_FOUND', { message: 'Không tìm thấy phiên cải thiện' })
  return r
}

/** Giao phiên cho runtime; lỗi thì đánh failed rồi báo lỗi lên. */
async function callRuntime(context: VCtx, id: string): Promise<void> {
  try {
    await context.deps.runtime.internal('improve/start', { id })
  } catch (e) {
    await failImprovement(context.deps.systemDb, { id, error: (e as Error).message }).catch(log('đánh phiên lỗi'))
    if (e instanceof ORPCError) throw e
    try { rpcFail(e) } catch (x) { if (x instanceof ORPCError) throw x }
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Không bắt đầu được phân tích, anh thử lại sau.' })
  }
}

export async function improveStart(context: VCtx, input: { botId: string }) {
  const bot = await control(context, input.botId)
  if (!await helperReady(context, bot.orgId)) bad('Công ty chưa đặt Model phụ', 'NO_HELPER')
  const { id } = await openImprovement(context.deps.systemDb, context.deps.env.masterKey, { botId: bot.id, by: `user:${context.user.id}` }).catch(rpcFail)
  await callRuntime(context, id)
  return { id }
}

export async function improveRetry(context: VCtx, input: { botId: string; id: string; note: string }) {
  const bot = await control(context, input.botId)
  await sessionOf(context, bot.id, input.id)
  if (!await helperReady(context, bot.orgId)) bad('Công ty chưa đặt Model phụ', 'NO_HELPER')
  await retryImprovement(context.deps.systemDb, { id: input.id, note: input.note }).catch(rpcFail)
  await callRuntime(context, input.id)
  return { ok: true as const }
}

export async function improveDiscard(context: VCtx, input: { botId: string; id: string }) {
  const bot = await control(context, input.botId)
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  await sessionOf(context, bot.id, input.id)
  await discardImprovement(sys, { id: input.id }).catch(rpcFail)
  // Nháp đang có là nháp của đề xuất thì bỏ cùng; nháp tự tay làm thì giữ.
  const d = await getDraft(sys, master, bot.id).catch(rpcFail)
  if (d?.source === 'proposal') {
    const { testThreadId } = await discardDraft(sys, bot.id).catch(rpcFail)
    await closeThread(context, bot.id, testThreadId)
  }
  return { ok: true as const }
}

export async function improveHistory(context: VCtx, input: { botId: string }) {
  const bot = await control(context, input.botId)
  return listImprovements(context.deps.systemDb, context.deps.env.masterKey, { botId: bot.id })
}

/** Nhãn ngắn cho từng bằng chứng, không mang chữ nhận xét của khách. */
async function evidenceOf(context: VCtx, bot: { orgId: string }, inputs: NonNullable<ImproveRecord['inputs']>): Promise<View['evidence']> {
  const sys = context.deps.systemDb
  const out: View['evidence'] = {}
  const ratingIds = [...inputs.down.map((d) => d.id), ...inputs.up.map((u) => u.id)]
  if (ratingIds.length) {
    const rows = await sys.select({ id: schema.botRating.id, rater: schema.botRating.rater, value: schema.botRating.value, surface: schema.botRating.surface }).from(schema.botRating).where(inArray(schema.botRating.id, ratingIds))
    const userIds = rows.flatMap((r) => (r.rater.startsWith('user:') ? [r.rater.slice(5)] : []))
    const contactIds = rows.flatMap((r) => (r.rater.startsWith('contact:') ? [r.rater.slice(8)] : []))
    const users = new Map((userIds.length ? await sys.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, userIds)) : []).map((u) => [u.id, u.name]))
    const contacts = new Map((contactIds.length ? await sys.select({ id: schema.channelContact.id, name: schema.channelContact.displayName }).from(schema.channelContact).where(inArray(schema.channelContact.id, contactIds)) : []).map((c) => [c.id, c.name]))
    const SURFACE: Record<string, string> = { web: 'Web', widget: 'Widget', telegram: 'Telegram', slack: 'Slack', lark: 'Lark' }
    for (const r of rows) {
      const who = r.rater.startsWith('user:') ? users.get(r.rater.slice(5)) || 'Người dùng' : r.rater.startsWith('contact:') ? contacts.get(r.rater.slice(8)) || 'Khách' : 'Khách website'
      out[r.id] = { kind: 'rating', value: r.value === -1 ? -1 : 1, label: `${r.value === -1 ? '👎' : '👍'} ${who} · ${SURFACE[r.surface] ?? r.surface}` }
    }
  }
  if (inputs.failed.length) {
    const { timezone } = await notificationPolicyOf(sys, bot.orgId)
    const fmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', timeZone: timezone })
    const rows = await sys.select({ id: schema.run.id, at: schema.run.createdAt }).from(schema.run).where(inArray(schema.run.id, inputs.failed.map((f) => f.id)))
    for (const r of rows) out[r.id] = { kind: 'run', label: `Lượt lỗi ${fmt.format(r.at)}` }
  }
  for (const g of inputs.gaps) out[g.id] = { kind: 'gap', label: `Lỗ hổng: ${g.title}` }
  return out
}

/** Phiên mở, hoặc phiên mới nhất trong 7 ngày. */
async function currentSession(context: VCtx, botId: string): Promise<string | null> {
  const sys = context.deps.systemDb
  const open = await openImprovementOf(sys, botId)
  if (open) return open
  const [r] = await sys.select({ id: schema.botImprovement.id }).from(schema.botImprovement)
    .where(and(eq(schema.botImprovement.botId, botId), gte(schema.botImprovement.createdAt, new Date(Date.now() - 7 * DAY))))
    .orderBy(desc(schema.botImprovement.createdAt), desc(schema.botImprovement.id)).limit(1)
  return r?.id ?? null
}

export async function improveGet(context: VCtx, input: { botId: string }): Promise<View | null> {
  const bot = await control(context, input.botId)
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  const id = await currentSession(context, bot.id)
  if (!id) return null
  // Lười: bản panel đổi thì đánh cũ; thử xong thì chốt.
  await staleIfChanged(sys, { id })
  let rec = (await getImprovement(sys, master, id))!
  let status: Awaited<ReturnType<typeof testRunStatus>> | null = null
  if (rec.testRunId && (rec.status === 'testing' || rec.status === 'tested')) status = await testRunStatus(sys, master, rec.testRunId).catch(() => null)
  if (rec.status === 'testing' && status?.status !== 'running') {
    await settleImproveTest(sys, { id })
    rec = (await getImprovement(sys, master, id))!
  }

  const live = await readBotSpec(sys, master, bot.id)
  const changes = (rec.result?.changes ?? []).map((c) => {
    const sk = c.target.kind === 'skill' ? live.bodies[c.target.skillId] : null
    return { ...c, before: c.target.kind === 'instructions' ? live.spec.instructions : (sk?.body ?? ''), targetName: c.target.kind === 'instructions' ? 'Chỉ dẫn cho Agent' : `Skill "${sk?.name ?? c.target.skillId}"` }
  })
  const inputs = rec.inputs
  return {
    id: rec.id, botId: rec.botId, status: rec.status, attempt: rec.attempt, baseVersion: rec.baseVersion, appliedVersion: rec.appliedVersion, createdAt: rec.createdAt, createdBy: rec.createdBy, error: rec.error, note: rec.note,
    inputs: { down: inputs?.down.length ?? 0, withComment: inputs?.down.filter((d) => d.comment).length ?? 0, failed: inputs?.failed.length ?? 0, gaps: inputs?.gaps.length ?? 0, up: inputs?.up.length ?? 0 },
    diagnosis: rec.result?.diagnosis ?? [], changes, selection: rec.selection,
    evidence: inputs ? await evidenceOf(context, bot, inputs) : {},
    testRunId: rec.testRunId, verdict: rec.status === 'tested' && status?.status === 'done' ? improveVerdict(status.summary) : null,
    costMicros: rec.costMicros, caseCount: (await listTestCases(sys, master, bot.id)).length, helperReady: await helperReady(context, bot.orgId),
  }
}

export async function improveTest(context: VCtx, input: { botId: string; id: string; selection: Selection }) {
  const bot = await control(context, input.botId)
  const sys = context.deps.systemDb, master = context.deps.env.masterKey
  await sessionOf(context, bot.id, input.id)
  // Bot đã đổi từ khi phân tích thì đề xuất cũ không còn đúng.
  if (await staleIfChanged(sys, { id: input.id })) bad('Bot đã đổi từ khi phân tích', 'BAD_STATE')
  const rec = await sessionOf(context, bot.id, input.id)
  if ((rec.status !== 'ready' && rec.status !== 'tested') || !rec.result) bad('Phiên cải thiện chưa sẵn sàng để chạy thử', 'BAD_STATE')
  if (!input.selection.length) bad('Chọn ít nhất một thay đổi để thử')

  const live = await readBotSpec(sys, master, bot.id)
  const changes: { instructions?: string } = {}
  const overrides: Record<string, { name: string; description: string; body: string }> = {}
  const seen = new Set<string>()
  for (const s of input.selection) {
    const c = rec.result!.changes.find((x) => x.id === s.changeId)
    if (!c) { bad('Có thay đổi không nằm trong đề xuất'); continue }
    if (seen.has(c.id)) bad('Mỗi thay đổi chỉ chọn một lần')
    seen.add(c.id)
    if (!s.after.trim()) bad('Nội dung sau khi sửa không được rỗng')
    if (c.target.kind === 'instructions') {
      if (s.after.length > INSTRUCTIONS_MAX) bad(`Chỉ dẫn tối đa ${INSTRUCTIONS_MAX} ký tự`)
      changes.instructions = s.after
    } else {
      const cur = live.bodies[c.target.skillId]
      if (!cur) { bad('Skill này không còn gắn với bot'); continue }
      if (s.after.length > SKILL_LIMITS.body) bad(`Nội dung skill tối đa ${SKILL_LIMITS.body} ký tự`)
      overrides[c.target.skillId] = { name: cur.name, description: cur.description, body: s.after }
    }
  }
  if (!await secretOk(context, bot.id, input.selection.map((s) => s.after))) bad('Nội dung chứa giá trị bí mật nên không dùng được; dùng tên bí mật thay cho giá trị')

  // Nháp đề xuất cũ (nếu có) sẽ bị thay: nhớ thread để đóng sau.
  const old = await getDraft(sys, master, bot.id).catch(rpcFail)
  await createDraft(sys, master, { botId: bot.id, userId: context.user.id, from: 'proposal', changes, skillOverrides: overrides, note: `Cải thiện bot lần ${rec.attempt}`, by: `user:${context.user.id}` }).catch(rpcFail)
  if (old?.source === 'proposal') await closeThread(context, bot.id, old.testThreadId)
  await context.deps.runtime.botUpdated(bot.id).catch(log('báo runtime'))

  let testRunId: string | null = null
  try {
    if ((await listTestCases(sys, master, bot.id)).length) {
      const r = await startTestRun(sys, master, { botId: bot.id, candidate: 'draft', by: `user:${context.user.id}` }).catch(rpcFail)
      testRunId = r.runId
      try {
        await context.deps.runtime.internal('bot-tests/start', { runId: r.runId })
      } catch (e) {
        await finishTestRun(sys, { runId: r.runId, status: 'failed', stopReason: 'runtime' }).catch(() => {})
        testRunId = null
        rpcFail(e)
      }
    }
    await setImproveTesting(sys, master, { id: rec.id, selection: input.selection, testRunId }).catch(rpcFail)
  } catch (e) {
    // Dọn: dừng lần chạy vừa tạo và bỏ nháp đề xuất vừa dựng, rồi báo lỗi.
    if (testRunId) await finishTestRun(sys, { runId: testRunId, status: 'stopped', stopReason: 'improve-aborted' }).catch(() => {})
    const { testThreadId } = await discardDraft(sys, bot.id).catch(() => ({ testThreadId: null }))
    await closeThread(context, bot.id, testThreadId)
    throw e
  }
  return { testRunId }
}
