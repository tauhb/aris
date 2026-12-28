// Lượt rà memory sau mỗi lượt người của chủ bot (GĐ 5F). Chạy nền, mỗi bot một hàng đợi; lỗi chỉ ghi log, không báo trong chat.
import { isAnthropicBaseUrl, isDeepseekBaseUrl } from '@aris/contracts'
import { botDocsOnly } from '../kb/docs-only.ts'
import { readJsonLimited } from '@aris/contracts/model-egress'
import {
  bookTimezone, companyModelRefs, credentialsForSpace, directlyCallable, memoryPolicyOf, MemoryError, open, readMemory, reviewBy, runLastBotText, runUserTexts, schema,
  localDay, secretValues, usableChain, writeMemory, type Db, type MemorySavedCard, type MemoryState,
} from '@aris/db'
import { eq } from 'drizzle-orm'
import { anthropicCompletion, anthropicRequest } from '../anthropic-messages.ts'
import { callModel, isSwitchStatus } from '../model-call.ts'
import type { Projector } from '../projector.ts'
import { errCode } from '../skills.ts'
import { recordUsage, usageFromCompletion, type TokenUsage, type UsageKind, holdBudget, charsOf, type Hold } from '../usage.ts'
import { checkOps, FORGOTTEN_WHY, parseOps, type Checked, type Dropped } from './ops.ts'
import { reviewMessages } from './prompt.ts'

export const REVIEW_TIMEOUT_MS = 60_000
/** Năm thao tác, mỗi mục ≤ 300 ký tự: 1024 token đủ khi đã tắt suy luận. */
const MAX_TOKENS = 1024

export interface ReviewDeps {
  db: Db; master: Buffer
  projector: Pick<Projector, 'postCard' | 'memoryRevised'>
  changed(spaceId: string, botId: string): void
  /** Che bí mật trước khi gửi model (redactors.forBot). */
  redactModel(botId: string): Promise<(t: string) => string>
  /** Che bí mật trong thẻ (redactors.forUser). */
  redactCard(botId: string): Promise<(t: string) => string>
  fetch?: typeof fetch; timeoutMs?: number; deepseekHosts?: string[]
  /** Runtime đóng: huỷ lời gọi model đang chờ. */
  signal?: AbortSignal
}

export type ReviewOutcome =
  | { status: 'skipped'; why: string }
  | { status: 'none'; dropped: Dropped[] }
  | { status: 'failed'; why: string; dropped?: Dropped[] }
  | { status: 'written'; card: MemorySavedCard; dropped: Dropped[] }

type BotRow = typeof schema.bot.$inferSelect
type RunRow = typeof schema.run.$inferSelect

/** Lượt được rà: đã xong, do người nhắn, ở thread riêng của chủ bot (lượt nhóm có user_id null), bot và công ty đều bật tự nhớ. */
export async function eligible(db: Db, runId: string): Promise<{ ok: true; run: RunRow; bot: BotRow } | { ok: false; why: string }> {
  const [run] = await db.select().from(schema.run).where(eq(schema.run.id, runId))
  if (!run) return { ok: false, why: 'không có lượt' }
  if (run.status !== 'completed') return { ok: false, why: 'lượt chưa xong' }
  if (run.trigger !== 'user') return { ok: false, why: 'không phải lượt người nhắn' }
  // Trò chuyện mật (GĐ 3 đợt 4): người chat có thể là chủ bot nên phải xét loại thread; thread không còn cũng bỏ.
  const [th] = await db.select({ kind: schema.thread.kind }).from(schema.thread).where(eq(schema.thread.id, run.threadId))
  if (!th || th.kind === 'sealed') return { ok: false, why: 'trò chuyện mật' }
  const [bot] = await db.select().from(schema.bot).where(eq(schema.bot.id, run.botId))
  if (!bot || bot.archivedAt || bot.deletedAt) return { ok: false, why: 'không có bot' }
  if (run.userId !== bot.ownerId) return { ok: false, why: 'không phải thread riêng của chủ bot' }
  if (!bot.memoryReview) return { ok: false, why: 'bot tắt tự nhớ' }
  // NC6: bot chỉ trả lời theo tài liệu không đọc, không ghi memory, nên cũng không tự nhớ sau lượt.
  if (await botDocsOnly(db, bot.id, bot.kbDocsOnly)) return { ok: false, why: 'bot chỉ trả lời theo tài liệu' }
  if (!(await memoryPolicyOf(db, bot.orgId)).memoryReview) return { ok: false, why: 'công ty tắt tự nhớ' }
  return { ok: true, run, bot }
}

/** Ứng viên theo thứ tự: model phụ của công ty (khoá công ty còn dùng được), rồi chuỗi model của bot; bỏ trùng, chỉ khoá gọi thẳng được. */
export async function candidates(db: Db, bot: BotRow) {
  const creds = (await credentialsForSpace(db, bot.orgId, bot.spaceId)).filter(directlyCallable)
  const refs: string[] = []
  const { helperModel } = await memoryPolicyOf(db, bot.orgId)
  if (helperModel && companyModelRefs(creds).some((m) => m.ref === helperModel)) refs.push(helperModel)
  for (const r of await usableChain(db, bot)) if (!refs.includes(r)) refs.push(r)
  return refs.flatMap((ref) => {
    const at = ref.indexOf('/')
    const cred = creds.find((c) => c.id === ref.slice(0, at))
    return cred ? [{ ref, cred, model: ref.slice(at + 1) }] : []
  })
}
export type Candidate = Awaited<ReturnType<typeof candidates>>[number]

/**
 * Một lời gọi rà, không tool. JSON hỏng (hay bị cắt vì hết token) gọi lại một lần trên cùng model; lỗi mạng hay mã đổi được
 * (isSwitchStatus) thì sang model sau; lỗi khác dừng. Mọi phản hồi có usage đều ghi sổ `memory_review`.
 */
export async function ask(d: ReviewDeps, bot: BotRow, runId: string, cands: Candidate[], messages: unknown[]): Promise<{ raw: unknown[] } | { why: string }> {
  const r = await askModel(d, bot, runId, cands, messages, { kind: 'memory_review', parse: parseOps })
  return 'why' in r ? r : { raw: r.value }
}

export const BUDGET_WHY = 'đã chạm trần chi tiêu'
export const JSON_BAD_WHY = 'model trả JSON hỏng hai lần'
export const REFUSED_WHY = 'model từ chối trả lời'

/** Lõi gọi Model phụ dùng chung (rà memory, tóm tắt cho người trực): chuỗi ứng viên, JSON hỏng gọi lại một lần, ghi sổ usage theo `kind`. */
export async function askModel<T>(d: Pick<ReviewDeps, 'db' | 'master' | 'fetch' | 'timeoutMs' | 'deepseekHosts' | 'signal'>, bot: Pick<BotRow, 'id' | 'orgId' | 'spaceId'>, runId: string | null, cands: Candidate[], messages: unknown[], o: { kind: UsageKind; parse(text: string): T | null; maxTokens?: number; userId?: string; onUsage?: (t: TokenUsage) => void; /** Lời gọi trần token nhỏ (chọn bot, xếp lại Kho, phân loại, bàn giao): với Claude đi Messages API gốc, kẻo suy nghĩ ăn hết trần. */ quick?: true }): Promise<{ value: T } | { why: string; /** Lỗi tạm thời (mạng, 429, 5xx, quá giờ): gọi lại sau có thể được. */ retryable?: true }> {
  const doFetch = d.fetch ?? callModel
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), d.timeoutMs ?? REVIEW_TIMEOUT_MS)
  const stop = () => ac.abort()
  if (d.signal?.aborted) ac.abort(); else d.signal?.addEventListener('abort', stop, { once: true })
  let held: Hold | undefined
  try {
    let last = 'chưa có model'
    let transient = false // lỗi cuối cùng có phải loại tạm thời
    for (const { ref, cred, model } of cands) {
      const key = open(d.master, cred.apiKey, `model_credential:${cred.id}`)
      // Mức suy luận thấp nhất: DeepSeek tắt suy luận; model khác không gửi trường suy luận.
      const thinking = isDeepseekBaseUrl(cred.baseUrl, d.deepseekHosts) ? { thinking: { type: 'disabled' } } : {}
      const native = !!o.quick && isAnthropicBaseUrl(cred.baseUrl)
      let json = !native // Messages API không có response_format.
      let retried = false
      for (;;) {
        await held?.release()
        // Chạm trần thì dừng (spec 6.2). Model chưa có giá không bị chặn.
        const hold = await holdBudget(d.db, { orgId: bot.orgId, botId: bot.id, runId, model: ref, userId: o.userId, inputChars: charsOf(messages), maxOutput: o.maxTokens ?? MAX_TOKENS })
        if (!hold) return { why: BUDGET_WHY }
        held = hold
        const req = native ? anthropicRequest({ baseUrl: cred.baseUrl, apiKey: key, model, maxTokens: o.maxTokens ?? MAX_TOKENS, messages }) : {
          url: `${cred.baseUrl.replace(/\/$/, '')}/chat/completions`,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: { model, max_tokens: o.maxTokens ?? MAX_TOKENS, messages, ...thinking, ...(json ? { response_format: { type: 'json_object' } } : {}) },
        }
        let r: Response
        try {
          r = await doFetch(req.url, { method: 'POST', signal: ac.signal, headers: req.headers, body: JSON.stringify(req.body) })
        } catch {
          if (ac.signal.aborted) return { why: 'quá giờ', retryable: true }
          last = `model ${ref} lỗi mạng`; transient = true
          break
        }
        // Model không hỗ trợ response_format: hỏi lại không có nó.
        if (r.status === 400 && json) { json = false; continue }
        if (!r.ok) {
          last = `model ${ref} trả lỗi ${r.status}`; transient = r.status === 429 || r.status >= 500
          if (isSwitchStatus(r.status)) break
          return { why: last }
        }
        type Completion = { usage?: Record<string, any>; choices?: Array<{ finish_reason?: string; message?: { content?: string; reasoning_content?: string } }> }
        let j: Completion
        try {
          j = await readJsonLimited<Completion>(r as never)
          if (native) j = anthropicCompletion(j as never)
        } catch {
          // Hết giờ khi đang đọc thân, hay thân không phải JSON: coi như lỗi mạng của model này.
          if (ac.signal.aborted) return { why: 'quá giờ', retryable: true }
          last = `model ${ref} lỗi mạng`; transient = true
          break
        }
        const tokens = usageFromCompletion(j)
        if (tokens) await recordUsage(d.db, { orgId: bot.orgId, spaceId: bot.spaceId, botId: bot.id, runId, kind: o.kind, model: ref, callId: hold.callId, ...(o.userId ? { userId: o.userId } : {}), ...tokens })
        if (tokens) o.onUsage?.(tokens)
        // Messages API từ chối trả lời: hỏi lại cũng vậy.
        if (native && j.choices?.[0]?.finish_reason === 'content_filter') return { why: REFUSED_WHY }
        const msg = j.choices?.[0]?.message
        const value = j.choices?.[0]?.finish_reason === 'length' ? null : o.parse(msg?.content?.trim() || msg?.reasoning_content?.trim() || '')
        if (value) return { value }
        if (!retried) { retried = true; continue }
        return { why: JSON_BAD_WHY }
      }
    }
    return transient ? { why: last, retryable: true } : { why: last }
  } finally { clearTimeout(timer); d.signal?.removeEventListener('abort', stop); await held?.release() }
}

/** Rà một lượt: kiểm điều kiện, gọi model, kiểm thao tác, ghi một giao dịch, đăng thẻ. Không ném lỗi. */
export async function reviewRun(d: ReviewDeps, runId: string): Promise<ReviewOutcome> {
  try {
    const e = await eligible(d.db, runId)
    if (!e.ok) return { status: 'skipped', why: e.why }
    const { run, bot } = e
    const where = { spaceId: bot.spaceId, scope: 'bot' as const, botId: bot.id, userId: bot.ownerId }
    const { texts, reply, mem } = await d.db.transaction(async (tx) => ({
      texts: await runUserTexts(tx, d.master, runId),
      reply: await runLastBotText(tx, d.master, runId),
      mem: await readMemory(tx, d.master, where),
    }))
    if (!texts.some((x) => x.trim())) return { status: 'skipped', why: 'lượt không có tin người dùng' }
    const cands = await candidates(d.db, bot)
    if (!cands.length) return { status: 'failed', why: 'chưa có model' }
    const redact = await d.redactModel(bot.id)
    const today = localDay(new Date(), await bookTimezone(d.db, { spaceId: bot.spaceId, scope: 'bot', userId: bot.ownerId }))
    const topics = mem.forgotten.map((f) => f.topic)
    const messages = reviewMessages({ userTexts: texts.map(redact), botReply: redact(reply), items: mem.items.map((i) => ({ ...i, text: redact(i.text) })), forgotten: topics.map(redact), today })
    const asked = await ask(d, bot, runId, cands, messages)
    if ('why' in asked) return { status: 'failed', why: asked.why }
    if (!asked.raw.length) return { status: 'none', dropped: [] }
    const values = await d.db.transaction((tx) => secretValues(tx, d.master, { spaceId: bot.spaceId }))
    let base: MemoryState = mem
    let checked: Checked = checkOps(asked.raw, base.items, { botId: bot.id, secretValues: values, today, forgotten: topics })
    if (!checked.ops.length) return { status: 'none', dropped: checked.dropped }
    const batchId = crypto.randomUUID()
    let saved: MemoryState
    for (let attempt = 0; ; attempt++) {
      try {
        const items = checked.items
        saved = await d.db.transaction((tx) => writeMemory(tx, d.master, { ...where, baseRevision: base.revision, by: reviewBy(bot.id), source: 'review', batchId, change: () => items }))
        break
      } catch (err) {
        // Người hay bot vừa ghi: đọc lại và áp lại thao tác một lần.
        if (err instanceof MemoryError && err.code === 'CONFLICT' && attempt === 0 && err.latest) {
          base = err.latest
          checked = checkOps(asked.raw, base.items, { botId: bot.id, secretValues: values, today, forgotten: base.forgotten.map((f) => f.topic) })
          if (!checked.ops.length) return { status: 'none', dropped: checked.dropped }
          continue
        }
        if (err instanceof MemoryError) return { status: 'failed', why: err.code, dropped: checked.dropped }
        throw err
      }
    }
    await d.projector.memoryRevised({ spaceId: bot.spaceId, scope: 'bot', botId: bot.id, userId: bot.ownerId, revision: saved.revision })
    d.changed(bot.spaceId, bot.id)
    const r = await d.redactCard(bot.id)
    const cardId = crypto.randomUUID()
    const card: MemorySavedCard = {
      kind: 'memory_saved', id: cardId, botId: bot.id, revisionBefore: base.revision, revisionAfter: saved.revision, ownerUserId: bot.ownerId, batchId,
      ops: checked.ops.map((o) => ({ op: o.op, id: o.id, text: r(o.text), ...(o.before !== undefined ? { before: r(o.before) } : {}), ...(o.exp ? { exp: o.exp } : {}) })),
    }
    await d.projector.postCard(bot.id, runId, card as unknown as Record<string, unknown>, run.threadId, cardId)
    return { status: 'written', card, dropped: checked.dropped }
  } catch (e) {
    // Lỗi DB hay giải mã có thể chở nội dung: chỉ giữ mã lỗi.
    return { status: 'failed', why: errCode(e) }
  }
}

type Queue = { running: boolean; waiting: string[] }

/** Mỗi bot một hàng đợi, rà tuần tự; giữ tối đa 3 lượt chờ, quá thì bỏ lượt cũ nhất. Khởi động lại thì lượt chờ mất. */
export class MemoryReview {
  private queues = new Map<string, Queue>()
  private jobs = new Set<Promise<void>>()
  private intake: Promise<void> = Promise.resolve()
  private closed = false
  constructor(private d: ReviewDeps, private o: { maxWaiting?: number; review?: (runId: string) => Promise<ReviewOutcome>; log?: (line: string) => void } = {}) {}

  /** Nghe lượt xong của projector; chỉ đưa vào hàng, không chờ lượt rà (không chặn câu trả lời). */
  attach(p: Pick<Projector, 'onFinish'>): void {
    p.onFinish(async (runId, status) => { if (status === 'completed') void this.enqueue(runId) })
  }

  /** Kiểm điều kiện rồi đưa lượt vào hàng của bot, đúng thứ tự gọi. Xong khi lượt đã vào hàng hoặc bị bỏ qua. */
  enqueue(runId: string): Promise<void> {
    if (this.closed) return this.intake
    this.intake = this.intake.then(async () => {
      if (this.closed) return
      const e = await eligible(this.d.db, runId)
      if (!e.ok || this.closed) return
      const q = this.queues.get(e.bot.id) ?? { running: false, waiting: [] }
      this.queues.set(e.bot.id, q)
      q.waiting.push(runId)
      const max = this.o.maxWaiting ?? 3
      while (q.waiting.length > max) this.log(`bỏ lượt chờ ${q.waiting.shift()} của bot ${e.bot.id}: hàng đợi quá ${max}`)
      if (!q.running) this.track(this.drain(e.bot.id, q))
    }).catch((err) => { this.log(`không đưa được lượt ${runId} vào hàng: ${errCode(err)}`) })
    return this.intake
  }

  /** Cho test: chờ hàng nhận xong và mọi lượt rà chạy xong. */
  async idle(): Promise<void> {
    await this.intake
    while (this.jobs.size) await Promise.allSettled([...this.jobs])
  }

  /** Runtime đóng: không nhận lượt mới, bỏ lượt chờ, chờ lượt đang rà dừng (lời gọi model bị huỷ qua d.signal). */
  async close(): Promise<void> {
    this.closed = true
    for (const q of this.queues.values()) q.waiting.length = 0
    await this.idle()
  }

  private async drain(botId: string, q: Queue): Promise<void> {
    q.running = true
    try {
      for (let runId = q.waiting.shift(); runId && !this.closed; runId = q.waiting.shift()) {
        const out = await (this.o.review ?? ((id: string) => reviewRun(this.d, id)))(runId)
        if (out.status === 'failed' && !this.closed) this.log(`${runId}: ${out.why}`)
        // NC7: thao tác bị loại vì chủ đề đã quên: chỉ ghi số, không ghi nội dung.
        const forgot = 'dropped' in out ? (out.dropped ?? []).filter((x) => x.why === FORGOTTEN_WHY).length : 0
        if (forgot && !this.closed) this.log(`${runId}: bỏ ${forgot} thao tác vì chủ đề đã quên`)
      }
    } finally {
      q.running = false
      if (!q.waiting.length) this.queues.delete(botId)
    }
  }

  private track(p: Promise<void>) {
    const job = p.catch((err) => { this.log(`lỗi hàng đợi: ${errCode(err)}`) })
    this.jobs.add(job)
    void job.finally(() => this.jobs.delete(job))
  }

  private log(line: string) { (this.o.log ?? ((l: string) => console.error(`[memory-review] ${l}`)))(line) }
}
