// NC20: phân tích nền cho "Cải thiện bot" bằng Model phụ. Mỗi phiên một lượt; chỉ log tên lỗi, không bao giờ log nội dung (dữ liệu khách).
import { IMPROVE_LIMITS, ImproveResult } from '@aris/contracts'
import { billingOf, collectImproveInputs, costOf, priceFor, failImprovement, getImprovement, readBotSpec, saveImproveAnalysis, schema, testRunStatus, type ImproveRecord } from '@aris/db'
import { sql } from 'drizzle-orm'
import { helperFor, parseWith, systemBot, type HelperDeps } from '../helper-model.ts'
import { askModel, BUDGET_WHY } from '../memory-review/review.ts'
import type { TokenUsage } from '../usage.ts'
import { buildImprovePrompt, validateImprove, type CurrentConfig, type PrevAttempt } from './prompt.ts'

export class BotImprover {
  private running = new Set<Promise<void>>()
  private active = new Set<string>()
  constructor(private d: HelperDeps & { timeoutMs?: number }) {}

  /** Chạy nền, không chờ. */
  start(id: string): void {
    // Phiên đang chạy: /start gọi lại (thử lại mạng) không gọi model lần hai.
    if (this.active.has(id)) return
    this.active.add(id)
    const p: Promise<void> = this.run(id).catch(() => {}).finally(() => { this.running.delete(p); this.active.delete(id) })
    this.running.add(p)
  }

  async idle(): Promise<void> { while (this.running.size) await Promise.all([...this.running]) }

  async run(id: string): Promise<void> {
    const { db, master } = this.d
    try {
      const rec = await getImprovement(db, master, id)
      if (!rec || rec.status !== 'analyzing') return
      await this.analyze(rec)
    } catch (e) {
      console.warn('[improve]', (e as Error).name)
      await failImprovement(db, { id, error: 'Lỗi khi phân tích' }).catch(() => {})
    }
  }

  private async analyze(rec: ImproveRecord): Promise<void> {
    const { db, master } = this.d
    const fail = (error: string) => failImprovement(db, { id: rec.id, error })
    const helper = await helperFor(this.d, rec.orgId, rec.spaceId)
    if (!helper) return fail('Công ty chưa chọn Model phụ.')

    const since = new Date(Date.now() - rec.windowDays * 86_400_000)
    const inputs = await collectImproveInputs(db, master, { botId: rec.botId, since })
    if (!inputs.down.length && !inputs.failed.length && !inputs.gaps.length) {
      await saveImproveAnalysis(db, master, { id: rec.id, inputs, result: { diagnosis: [], changes: [] }, costMicros: 0 })
      return
    }

    const userId = rec.createdBy.startsWith('user:') ? rec.createdBy.slice(5) : undefined
    const { spec, bodies } = await readBotSpec(db, master, rec.botId)
    // Skill sửa được: của chính người tạo phiên, không phải skill công ty hay skill của bản cài plugin (theo bot-apply).
    const ids = spec.skills.map((s) => s.skillId)
    const rows = ids.length ? await db.select({ id: schema.skill.id, kind: schema.skill.ownerKind, owner: schema.skill.ownerUserId, install: schema.skill.installId }).from(schema.skill).where(sql`${schema.skill.id} in ${ids}`) : []
    const cur: CurrentConfig = {
      instructions: spec.instructions,
      skills: spec.skills.map((s) => {
        const r = rows.find((x) => x.id === s.skillId)
        return { id: s.skillId, name: s.name, body: bodies[s.skillId]?.body ?? '', editable: !!r && r.kind === 'user' && !!userId && r.owner === userId && r.install === null }
      }),
    }

    // Lần thử lại: đọc lượt trước TRƯỚC khi lưu (saveImproveAnalysis xoá selection và test_run_id).
    let prev: PrevAttempt | null = null
    if (rec.attempt > 1) {
      const picked = new Map((rec.selection ?? []).map((s) => [s.changeId, s.after]))
      const changes = (rec.result?.changes ?? []).filter((c) => picked.has(c.id)).map((c) => ({ ...c, after: picked.get(c.id)! }))
      let summary: PrevAttempt['summary'] = null
      if (rec.testRunId) summary = (await testRunStatus(db, master, rec.testRunId).catch(() => null))?.summary ?? null
      prev = { changes, summary, note: rec.note }
    }

    const startedAt = new Date()
    const tokens: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const r = await askModel({ ...this.d, timeoutMs: this.d.timeoutMs ?? IMPROVE_LIMITS.analyzeTimeoutMs }, systemBot({ id: 'bot:improve', orgId: rec.orgId, spaceId: rec.spaceId }), null, [helper], buildImprovePrompt(inputs, cur, prev),
      { kind: 'bot_improve', parse: parseWith(ImproveResult), maxTokens: 6000, ...(userId ? { userId } : {}),
        onUsage: (t) => { tokens.inputTokens += t.inputTokens; tokens.outputTokens += t.outputTokens; tokens.cacheReadTokens += t.cacheReadTokens; tokens.cacheWriteTokens += t.cacheWriteTokens } })
    if ('why' in r) return fail(r.why === BUDGET_WHY ? 'Vượt ngân sách' : `Model phụ không trả lời được: ${r.why}`)

    // Chi phí: gom token qua onUsage rồi tính tiền cùng cách recordSpend (khoá gói tính 0, model chưa có giá tính 0).
    const billing = await billingOf(db, rec.orgId, helper.ref)
    const cost = costOf({ kind: 'bot_improve', billing, ...tokens }, billing === 'plan' ? null : await priceFor(db, rec.orgId, helper.ref))
    const costMicros = Math.round(cost.usd * 1e6)
    await saveImproveAnalysis(db, master, { id: rec.id, inputs, result: validateImprove(r.value, { inputs, cur }), costMicros })
  }
}
