// Job đêm NC21a "Hôm nay": mỗi người qua 3:30 theo giờ riêng được tối đa 3 lượt model (viết đề xuất, kiểm, tóm tắt hôm qua),
// lưu đề xuất, báo cáo ngày và gửi bản tin sáng. Tiền ghi vào người nhận (userId). Lỗi một người không chặn người khác.
import { redactKeys, HighlightsJson, SuggestionsJson, VerdictsJson, type ReportBody } from '@aris/contracts'
import {
  accountingBot, bumpTurns, checkBudget, claimNights, costOfDay, dayRange, expireSuggestions, finishNight,
  limitsFor, notify, openWatchCount, routinesOfDay, runLastBotText, runsOfDay, saveReport, saveSuggestions, schema, STALE_WORK_DAYS, suggestionMemory, todayCards, touchNight, REPORT_THREAD_KINDS,
  type ClaimedNight, type Db,
} from '@aris/db'
import { and, asc, eq, gte, lt, sql, inArray } from 'drizzle-orm'
import { candidateOf, parseWith } from '../helper-model.ts'
import { askModel } from '../memory-review/review.ts'
import { errCode } from '../skills.ts'
import { highlightMessages, verifyMessages, writeMessages } from './prompt.ts'
import { gatherSources } from './sources.ts'
import { checkDrafts } from './verify.ts'

export const PROACTIVE_TICK_MS = 900_000
export const PROACTIVE_MAX_TURNS = 3
const MAX_RUN_TEXTS = 20

export interface ProactiveDeps {
  db: Db; master: Buffer
  /** Che bí mật trước khi gửi model (redactors.forBot). */
  redactModel(botId: string): Promise<(t: string) => string>
  fetch?: typeof fetch; timeoutMs?: number; deepseekHosts?: string[]; signal?: AbortSignal
  now?: () => Date
  log?: (line: string) => void
}

const log = (d: ProactiveDeps, line: string) => (d.log ?? ((l: string) => console.error(`[trợ lý chủ động] ${l}`)))(line)

/** 'YYYY-MM-DD' trừ một ngày (lịch UTC trên chuỗi). */
export function previousDay(day: string): string {
  const t = new Date(`${day}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() - 1)
  return t.toISOString().slice(0, 10)
}

async function policyOf(d: ProactiveDeps, orgId: string): Promise<{ helperModel: string | null; verifierModel: string | null }> {
  const [p] = await d.db.select({ h: schema.orgPolicy.helperModel, v: schema.orgPolicy.proactiveVerifierModel }).from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, orgId))
  return { helperModel: p?.h ?? null, verifierModel: p?.v ?? null }
}

/** Phần báo cáo tính bằng code (không gọi model). */
async function baseReport(d: ProactiveDeps, n: ClaimedNight, day: string, now: Date): Promise<ReportBody> {
  const runs = await runsOfDay(d.db, { userId: n.userId, day, tz: n.tz })
  const routines = await routinesOfDay(d.db, { userId: n.userId, day, tz: n.tz })
  const usd = await costOfDay(d.db, { orgId: n.orgId, userId: n.userId, day, tz: n.tz })
  const lim = (await limitsFor(d.db, { orgId: n.orgId, userId: n.userId, now })).find((x) => x.scope === 'user')
  const cards = (await d.db.transaction((tx) => todayCards(tx, d.master, { userId: n.userId, now }))).length
  const a = schema.assistantSuggestion, w = schema.openWork
  const [open] = await d.db.select({ c: sql<number>`count(*)::int` }).from(a).where(and(eq(a.userId, n.userId), eq(a.state, 'open')))
  const stale = new Date(now.getTime() - STALE_WORK_DAYS * 86_400_000)
  const [staleWork] = await d.db.select({ c: sql<number>`count(*)::int` }).from(w).where(and(eq(w.userId, n.userId), eq(w.state, 'open'), lt(w.updatedAt, stale)))
  return {
    runs, routines,
    cost: { usd, limitUsd: lim?.limitUsd ?? null, share: lim?.share ?? null },
    waiting: { cards, suggestions: open?.c ?? 0, staleWork: staleWork?.c ?? 0 },
  }
}

/** Câu trả lời cuối của từng lượt hôm qua của người đó, đã che bí mật, mới nhất trước, tối đa MAX_RUN_TEXTS. */
async function yesterdayRunTexts(d: ProactiveDeps, n: ClaimedNight, day: string, redact: (t: string) => string) {
  const { from, to } = dayRange(day, n.tz)
  const r = schema.run, b = schema.bot
  return d.db.transaction(async (tx) => {
    // Lượt trò chuyện mật không vào (loại ngay trong truy vấn để không chiếm chỗ trong MAX_RUN_TEXTS).
    const rows = await tx.select({ runId: r.id, threadId: r.threadId, botId: r.botId, botName: b.name }).from(r).innerJoin(b, eq(b.id, r.botId))
      .innerJoin(schema.thread, eq(schema.thread.id, r.threadId))
      .where(and(eq(r.userId, n.userId), gte(r.createdAt, from), lt(r.createdAt, to), inArray(schema.thread.kind, [...REPORT_THREAD_KINDS]))).orderBy(sql`${r.createdAt} DESC`, asc(r.id)).limit(MAX_RUN_TEXTS)
    const out: Array<{ runId: string; threadId: string; botId: string; botName: string; text: string }> = []
    for (const x of rows) {
      const text = await runLastBotText(tx, d.master, x.runId)
      if (text.trim()) out.push({ ...x, text: redact(redactKeys(text)) })
    }
    return out
  })
}

async function briefing(d: ProactiveDeps, n: ClaimedNight, body: ReportBody, created: number, watch: number, now: Date) {
  const runs = body.runs.reduce((s, x) => s + x.runs, 0)
  await notify(d.db, {
    orgId: n.orgId, userIds: [n.userId], type: 'today.briefing', title: 'Hôm nay của bạn',
    body: `${body.waiting.cards} việc cần bạn · ${created} đề xuất mới · hôm qua bot làm ${runs} lượt${watch > 0 ? ` · ${watch} mục theo dõi` : ''}`,
    link: '/app/today', dedupeKey: `today:${n.userId}:${n.night}`, now,
  })
}

export async function nightFor(d: ProactiveDeps, n: ClaimedNight, now: Date): Promise<'done' | 'skipped_budget' | 'failed'> {
  const yesterday = previousDay(n.night)
  // Nhịp sống: người cuối lô chờ lâu không bị coi là chết rồi bị nhận lại.
  await touchNight(d.db, { userId: n.userId, night: n.night })
  await expireSuggestions(d.db, { userId: n.userId, now })
  const policy = await policyOf(d, n.orgId)
  const counts = await baseReport(d, n, yesterday, now)
  // NC21b: mục Theo dõi còn mở chỉ dùng cho bản tin (không vào ReportBody).
  const watch = await openWatchCount(d.db, n.userId)
  const finish = async (state: 'done' | 'skipped_budget' | 'failed', note: string | null, body: ReportBody, turns: number, created: number) => {
    await saveReport(d.db, { orgId: n.orgId, userId: n.userId, day: yesterday, body })
    await finishNight(d.db, { userId: n.userId, night: n.night, state, turns, note })
    // Không có gì để báo (ca 7) và đêm bỏ vì chạm trần thì không gửi bản tin.
    // Bản tin lỗi chỉ ghi nhật ký: đêm đã lưu xong không được bị catch ngoài ghi đè thành failed.
    if (state !== 'skipped_budget' && (created > 0 || body.runs.length > 0 || body.waiting.cards > 0 || watch > 0)) {
      try { await briefing(d, n, body, created, watch, now) } catch (e) { log(d, `${n.userId}: bản tin sáng lỗi (${errCode(e)})`) }
    }
    return state
  }
  const acct = await accountingBot(d.db, { orgId: n.orgId, userId: n.userId, now })
  if (!acct) return finish('failed', 'không có bot hạch toán', counts, 0, 0)
  const helper = await candidateOf(d, n.orgId, acct.spaceId, policy.helperModel)
  if (!helper) return finish('failed', 'chưa có model phụ', counts, 0, 0)
  const verdict = await checkBudget(d.db, { orgId: n.orgId, userId: n.userId, botId: null, model: helper.ref, now })
  if (!verdict.ok) return finish('skipped_budget', null, counts, 0, 0)

  let turns = 0, created = 0, note: string | null = null
  const turn = async () => (turns = await bumpTurns(d.db, { userId: n.userId, night: n.night })) <= PROACTIVE_MAX_TURNS
  const redact = await d.redactModel(acct.id)
  const { sources, bots } = await gatherSources(d.db, d.master, { orgId: n.orgId, userId: n.userId, now, redact })
  const mem = await suggestionMemory(d.db, { userId: n.userId, now })
  if (sources.length && await turn()) {
    const w = await askModel<SuggestionsJson>(d, acct, null, [helper], writeMessages({ today: n.night, bots, sources, dismissed: mem.dismissed }), { kind: 'proactive', parse: parseWith(SuggestionsJson), maxTokens: 3000, userId: n.userId })
    if ('why' in w) note = `viết: ${w.why}`
    else {
      const { kept, rejected } = checkDrafts(w.value.suggestions, { sources, bots, blockedKeys: new Set([...mem.openKeys, ...mem.dismissed.map((x) => x.key)]) })
      for (const r of rejected) log(d, `${n.userId}: loại "${r.draft.title}" (${r.why})`)
      if (kept.length && await turn()) {
        const verifier = (await candidateOf(d, n.orgId, acct.spaceId, policy.verifierModel)) ?? helper
        const v = await askModel<VerdictsJson>(d, acct, null, [verifier], verifyMessages({ drafts: kept, sources, dismissed: mem.dismissed }), { kind: 'proactive', parse: parseWith(VerdictsJson), maxTokens: 1500, userId: n.userId })
        if ('why' in v) note = `kiểm: ${v.why}`
        else {
          const pass = new Set(v.value.verdicts.filter((x) => x.pass).map((x) => x.index))
          for (const x of v.value.verdicts.filter((x) => !x.pass)) log(d, `${n.userId}: model kiểm bỏ #${x.index}: ${x.reason}`)
          created = await saveSuggestions(d.db, kept.filter((_, i) => pass.has(i)).map((k) => ({
            orgId: n.orgId, spaceId: k.spaceId, userId: n.userId, botId: k.botId, title: k.title, draft: k.draft, evidence: k.evidence, night: n.night, dedupeKey: k.key,
          })))
        }
      }
    }
  }
  const body: ReportBody = { ...counts, waiting: { ...counts.waiting, suggestions: counts.waiting.suggestions + created } }
  const lastRuns = await yesterdayRunTexts(d, n, yesterday, redact)
  if (lastRuns.length && await turn()) {
    const h = await askModel<HighlightsJson>(d, acct, null, [helper], highlightMessages({ day: yesterday, runs: lastRuns }), { kind: 'proactive', parse: parseWith(HighlightsJson), maxTokens: 1500, userId: n.userId })
    if ('why' in h) note = note ?? `tóm tắt: ${h.why}`
    else {
      // botId lấy từ lượt thật theo runId, không tin botId model trả.
      const real = new Map(lastRuns.map((r) => [`${r.runId}|${r.threadId}`, r.botId]))
      body.highlights = h.value.highlights.filter((x) => real.has(`${x.runId}|${x.threadId}`)).map((x) => ({ ...x, botId: real.get(`${x.runId}|${x.threadId}`)! }))
    }
  }
  const failed = note?.startsWith('viết:') ?? false
  return finish(failed ? 'failed' : 'done', note, body, Math.min(turns, PROACTIVE_MAX_TURNS), created)
}

/** Hẹn giờ gọi `run` mỗi 15 phút; gọi khi đang chạy thì chờ lượt đang chạy. */
export class ProactiveNightly {
  private running: Promise<void> | null = null
  constructor(private d: ProactiveDeps) {}

  run(o: { now?: Date } = {}): Promise<void> {
    if (this.running) return this.running
    this.running = this.once(o.now ?? this.d.now?.() ?? new Date()).finally(() => { this.running = null })
    return this.running
  }

  async idle(): Promise<void> { await this.running?.catch(() => {}) }

  private async once(now: Date): Promise<void> {
    for (const n of await claimNights(this.d.db, now)) {
      if (this.d.signal?.aborted) return
      try { await nightFor(this.d, n, now) } catch (e) {
        log(this.d, `${n.userId}: ${errCode(e)}`)
        await finishNight(this.d.db, { userId: n.userId, night: n.night, state: 'failed', turns: 0, note: errCode(e) }).catch(() => {})
      }
    }
  }
}
