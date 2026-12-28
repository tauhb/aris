// GĐ 3 đợt 3: đánh thức, hết hạn và gửi lại các lượt đỗ vì hết ngân sách hay vì mọi model đang gián đoạn.
import { automationPaused } from '@aris/contracts/automation-paused'
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm'
import { chainSignature, NO_OUTAGE, checkBudget, lockOrgSpend, OUTAGE_PARK_TTL_MS, STOPPED, sweptPark, SWEPT_REASONS, notifyIn, SEALED_NOTIFICATION_TITLE, priceFor, pruneHolds, readChain, readRunPrompt, schema, usagePerson, type Db, type Tx } from '@aris/db'
import type { Projector } from './projector.ts'
import { realBot, type SessionKey } from './session-key.ts'
import { runSessionCols, sessionOfThread } from './session-thread.ts'
import { OUTAGE_EXPIRED_NOTE } from './budget-parks.ts'
import type { PromptInput } from './supervisor.ts'

export const EXPIRED_NOTE = 'Đã huỷ vì chờ ngân sách quá 7 ngày.'
/** Số lượt chờ model đánh thức mỗi vòng quét, để nhà cung cấp vừa hồi phục không bị dồn. */
export const OUTAGE_WAKE_PER_SWEEP = 3

export class BudgetParking {
  constructor(private o: { db: Db; master: Buffer; projector: Projector; supervisor: () => { prompt(p: PromptInput): Promise<void> } }) {}

  /** Cùng nhịp quét thẻ chờ: huỷ lượt quá hạn, rồi đánh thức lượt đủ tiền theo thứ tự đỗ. */
  async sweep(now: Date): Promise<{ woken: string[]; expired: string[] }> {
    await pruneHolds(this.o.db, now)
    const out = { woken: [] as string[], expired: [] as string[] }
    await this.closeLeftoverCards()
    // Máy vừa khôi phục đang tạm dừng việc tự động: không đánh thức, không hết hạn.
    if (automationPaused()) return out
    const due = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'budget'), lte(schema.run.parkExpiresAt, now)))
    for (const { id } of due) if (await this.cancel(id, 'expired')) out.expired.push(id)
    const stale = await this.o.db.select({ id: schema.run.id }).from(schema.run)
      .where(and(eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'model_outage'), lte(schema.run.outageSince, new Date(now.getTime() - OUTAGE_PARK_TTL_MS))))
    for (const { id } of stale) if (await this.expireOutage(id)) out.expired.push(id)
    let outageWoken = 0
    // Tiền đã hứa cho các lượt đánh thức trong vòng này, theo công ty: chặt hơn cần với trần bot hay người, lượt bị hoãn được xét lại ở vòng sau.
    const promised = new Map<string, number>()
    for (const r of await this.parkedRuns(['parked'])) {
      try {
        if (!(await this.alive(r))) { await this.cancel(r.runId, 'superseded'); continue }
        if (r.parkReason === 'model_outage') {
          if (outageWoken >= OUTAGE_WAKE_PER_SWEEP || !(await this.wakeOutage(r, now))) continue
          outageWoken++
          out.woken.push(r.runId)
          continue
        }
        const woke = await this.o.db.transaction((tx) => this.claim(tx, r, promised.get(r.orgId) ?? 0, now))
        if (woke === null) continue
        promised.set(r.orgId, (promised.get(r.orgId) ?? 0) + woke)
        // Gửi hỏng thì trả lượt về `parked` để vòng sau thử lại, không để kẹt `waiting` mà chẳng ai gửi.
        await this.send(r).catch(async (e) => {
          await this.o.db.update(schema.run).set({ status: 'parked', parkedSince: now, ...(woke > 0 ? { budgetNeedUsd: String(woke) } : {}) })
            .where(and(eq(schema.run.id, r.runId), eq(schema.run.status, 'waiting'), eq(schema.run.parkReason, 'budget')))
          throw e
        })
        out.woken.push(r.runId)
      } catch (e) { console.error(`[budget] đánh thức lượt ${r.runId}:`, (e as Error).message) }
    }
    return out
  }

  /** Người bấm "Thử lại ngay". false: lượt không còn chờ model, hay không chạy được lúc này. */
  async retry(runId: string, now: Date = new Date()): Promise<boolean> {
    if (automationPaused()) return false
    const r = (await this.parkedRuns(['parked'])).find((x) => x.runId === runId && x.parkReason === 'model_outage')
    if (!r) return false
    if (!(await this.alive(r))) { await this.cancel(runId, 'superseded'); return false }
    return this.wakeOutage(r, now, true)
  }

  /**
   * Tới giờ thử lại, hay bot đã đổi chuỗi model: nhận quyền (khoá dòng, nên hai vòng quét không chạy một lượt hai lần) rồi gửi.
   * Ngân sách do supervisor kiểm trước khi gửi: hết tiền thì lượt chuyển sang đỗ vì ngân sách.
   */
  private async wakeOutage(r: Parameters<BudgetParking['send']>[0], now: Date, force = false): Promise<boolean> {
    // Con còn chạy (hay vừa xong): lượt đánh thức của con làm tiếp việc này, gửi nữa là làm hai lần.
    if (this.o.projector.childrenBusy(r.runId, now.getTime())) return false
    const claimed = await this.o.db.transaction(async (tx) => {
      const [x] = await tx.select({ status: schema.run.status, reason: schema.run.parkReason, end: schema.run.endReason, at: schema.run.outageRetryAt, chain: schema.run.outageChain })
        .from(schema.run).where(eq(schema.run.id, r.runId)).for('update')
      if (x?.status !== 'parked' || x.reason !== 'model_outage' || x.end === STOPPED) return false
      if (!force && x.at && x.at > now && x.chain === await chainSignature(tx, r.botId)) return false
      // Tin người dùng khác trong cuộc chat đang chạy hay chờ chạy: để nó xong trước, kẻo một yêu cầu được trả lời hai lần.
      const [busy] = await tx.select({ id: schema.run.id }).from(schema.run)
        .where(and(eq(schema.run.threadId, r.threadId), ne(schema.run.id, r.runId), eq(schema.run.trigger, 'user'), isNull(schema.run.parkReason), inArray(schema.run.status, ['queued', 'waiting', 'running']))).limit(1)
      if (busy) return false
      await tx.update(schema.run).set({ status: 'waiting', startedAt: null, parkedSince: null,
        parkedMs: sql`${schema.run.parkedMs} + GREATEST(0, COALESCE(EXTRACT(EPOCH FROM (${now.toISOString()}::timestamptz - ${schema.run.parkedSince})) * 1000, 0))::bigint` }).where(eq(schema.run.id, r.runId))
      return true
    })
    if (!claimed) return false
    await this.o.projector.closeOutageCard(r.runId, 'retrying').catch((e) => console.error(`[outage] đổi dòng trạng thái ${r.runId}:`, (e as Error).message))
    await this.send(r).catch(async (e) => {
      const retryAt = new Date(now.getTime() + 60_000)
      const back = await this.o.db.update(schema.run).set({ status: 'parked', parkedSince: now, outageRetryAt: retryAt })
        .where(and(eq(schema.run.id, r.runId), eq(schema.run.status, 'waiting'), eq(schema.run.parkReason, 'model_outage'))).returning({ id: schema.run.id })
      if (back.length) await this.o.projector.closeOutageCard(r.runId, 'waiting', { retryAt })
      throw e
    })
    return true
  }

  /** Quá 24 giờ: báo như một lượt lỗi thường. */
  private async expireOutage(runId: string): Promise<boolean> {
    const claimed = await this.o.db.update(schema.run).set({ status: 'waiting', parkedSince: null })
      .where(and(eq(schema.run.id, runId), eq(schema.run.status, 'parked'), eq(schema.run.parkReason, 'model_outage'))).returning({ id: schema.run.id })
    if (!claimed.length) return false
    await this.o.projector.closeOutageCard(runId, 'expired').catch((e) => console.error(`[outage] đóng dòng trạng thái ${runId}:`, (e as Error).message))
    await this.o.projector.failRun(runId, OUTAGE_EXPIRED_NOTE)
    return true
  }

  /** Lượt bị đóng ngoài projector (API bấm Dừng lúc đang trong hàng) để lại thẻ chờ: đóng theo. */
  private async closeLeftoverCards() {
    const w = schema.waitingCard
    const rows = await this.o.db.select({ runId: schema.run.id, status: schema.run.status }).from(w).innerJoin(schema.run, eq(schema.run.id, w.runId))
      .where(and(eq(w.kind, 'budget_stop'), isNull(w.closedAt), inArray(schema.run.status, ['completed', 'failed', 'cancelled'])))
    for (const r of rows) await this.o.projector.closeBudgetCards(r.runId, r.status === 'completed' ? 'resumed' : 'cancelled')
    const gone = await this.o.db.select({ runId: schema.run.id, status: schema.run.status }).from(schema.run)
      .where(and(isNotNull(schema.run.outageCardId), inArray(schema.run.status, ['completed', 'failed', 'cancelled'])))
    for (const r of gone) {
      await this.o.projector.closeOutageCard(r.runId, r.status === 'cancelled' ? 'cancelled' : r.status === 'completed' ? 'resumed' : 'failed', { forget: true })
      await this.o.db.update(schema.run).set(NO_OUTAGE).where(eq(schema.run.id, r.runId))
    }
  }

  /** Lúc khởi động: lượt đã đánh thức mà chưa chạy (hàng bộ nhớ đã mất). Lượt còn `parked` để vòng quét lo. */
  async resendAfterRestart(): Promise<void> {
    if (automationPaused()) return
    for (const r of await this.parkedRuns(['waiting', 'queued'])) {
      try {
        if (!(await this.alive(r))) { await this.cancel(r.runId, 'superseded'); continue }
        await this.o.db.update(schema.run).set({ status: 'waiting' }).where(and(eq(schema.run.id, r.runId), eq(schema.run.status, 'queued')))
        await this.send(r)
      } catch (e) { console.error(`[budget] gửi lại lượt ${r.runId}:`, (e as Error).message) }
    }
  }

  /** Huỷ lượt đỗ vì ngân sách hay model. false: lượt không còn chờ (đã chạy lại, đã huỷ). */
  async cancel(runId: string, by: { userId: string } | 'expired' | 'superseded'): Promise<boolean> {
    // Người bấm và hết hạn chỉ huỷ lượt còn đỗ: lượt đã gửi cho bot thì Dừng mới dừng được nó.
    const statuses = by === 'superseded' ? ['parked', 'waiting', 'queued'] : ['parked']
    const claimed = await this.o.db.update(schema.run)
      .set({ status: 'cancelled', parkedSince: null, ...(by === 'superseded' ? {} : { endReason: sql`case when ${schema.run.parkReason} = 'budget' then 'budget_exceeded' else ${schema.run.endReason} end` }) })
      .where(and(eq(schema.run.id, runId), inArray(schema.run.parkReason, [...SWEPT_REASONS]), inArray(schema.run.status, statuses))).returning({ id: schema.run.id, reason: schema.run.parkReason })
    if (!claimed.length || !sweptPark(claimed[0]!.reason)) return false
    if (claimed[0]!.reason === 'model_outage') {
      await this.o.projector.closeOutageCard(runId, 'cancelled', typeof by === 'object' ? { decidedBy: by.userId } : {}).catch((e) => console.error(`[outage] đóng dòng trạng thái ${runId}:`, (e as Error).message))
      await this.o.projector.endParked(runId, 'Đã dừng việc đang chờ AI.')
      return true
    }
    if (by === 'expired') await this.tellExpired(runId).catch((e) => console.error(`[budget] báo hết hạn ${runId}:`, (e as Error).message))
    if (typeof by === 'object') await this.o.projector.closeBudgetCards(runId, 'cancelled', by.userId).catch((e) => console.error(`[budget] đóng thẻ ${runId}:`, (e as Error).message))
    await this.o.projector.endParked(runId, by === 'expired' ? EXPIRED_NOTE : 'Đã huỷ việc đang chờ ngân sách.')
    return true
  }

  private parkedRuns(statuses: string[]) {
    return this.o.db.select({ runId: schema.run.id, orgId: schema.run.orgId, spaceId: schema.run.spaceId, trigger: schema.run.trigger, parkReason: schema.run.parkReason, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId))
      .where(and(inArray(schema.run.parkReason, [...SWEPT_REASONS]), inArray(schema.run.status, statuses))).orderBy(asc(schema.run.parkedSince), asc(schema.run.createdAt))
  }

  /** Bot còn chạy được và người đứng sau lượt còn trong space. */
  private async alive(r: { runId: string; spaceId: string; botId: string }): Promise<boolean> {
    const [b] = await this.o.db.select({ engine: schema.bot.engine, archivedAt: schema.bot.archivedAt, deletedAt: schema.bot.deletedAt }).from(schema.bot).where(eq(schema.bot.id, r.botId))
    if (!b || b.archivedAt || b.deletedAt || b.engine === 'agent') return false
    const userId = await usagePerson(this.o.db, { botId: r.botId, runId: r.runId })
    if (!userId) return true
    const got = await this.o.db.execute(sql`SELECT 1 FROM space s JOIN member om ON om.organization_id = s.org_id AND om.user_id = ${userId} WHERE s.id = ${r.spaceId} AND (s.owner_id = ${userId} OR EXISTS (SELECT 1 FROM space_member m WHERE m.space_id = s.id AND m.user_id = ${userId}))`)
    return got.rows.length > 0
  }

  /** Nhận quyền đánh thức: khoá tiền của công ty, khoá lượt, còn chỗ thì sang `waiting`. Trả số tiền đã hứa, hoặc null. */
  private async claim(tx: Tx, r: { runId: string; orgId: string; botId: string }, promisedUsd: number, now: Date): Promise<number | null> {
    await lockOrgSpend(tx, r.orgId)
    const [x] = await tx.select({ status: schema.run.status, reason: schema.run.parkReason, need: schema.run.budgetNeedUsd }).from(schema.run).where(eq(schema.run.id, r.runId)).for('update')
    if (x?.status !== 'parked' || x.reason !== 'budget') return null
    const chain = await readChain(tx, r.botId)
    const ids = chain.flatMap((c) => (c.credentialId ? [c.credentialId] : []))
    const creds = ids.length ? await tx.select({ id: schema.modelCredential.id, authKind: schema.modelCredential.authKind }).from(schema.modelCredential).where(inArray(schema.modelCredential.id, ids)) : []
    const metered = chain.filter((c) => creds.find((k) => k.id === c.credentialId)?.authKind === 'api_key')
    const head = chain[0]
    // `budget_need_usd` có (kể cả 0, khi model chưa có giá bị chặn ở trần đầy): gateway đã từ chối một model trả theo lượt
    // (có thể là model dự phòng) nên kiểm trần dù đầu chuỗi là gói.
    const refused = x.need !== null, recorded = Number(x.need ?? 0)
    let need = recorded
    // Khoá gói không bao giờ bị chặn theo trần; model chưa có giá không giữ chỗ (nhưng trần đã đầy thì vẫn chặn).
    if (refused ? metered.length > 0 : metered[0] !== undefined && metered[0] === head) {
      const priced = await Promise.all(metered.map((c) => priceFor(tx, r.orgId, `${c.credentialId}/${c.modelId}`)))
      if (!priced.some(Boolean)) need = 0
      const model = `${metered[0]!.credentialId}/${metered[0]!.modelId}`
      const userId = await usagePerson(tx, { botId: r.botId, runId: r.runId })
      const want = need + promisedUsd
      const v = await checkBudget(tx, { orgId: r.orgId, botId: r.botId, userId, model, ...(want > 0 ? { needUsd: want } : {}), now })
      if (!v.ok) return null
    } else if (recorded > 0) need = 0
    await tx.update(schema.run).set({ status: 'waiting', startedAt: null, parkedSince: null, budgetNeedUsd: null,
      parkedMs: sql`${schema.run.parkedMs} + GREATEST(0, COALESCE(EXTRACT(EPOCH FROM (${now.toISOString()}::timestamptz - ${schema.run.parkedSince})) * 1000, 0))::bigint` }).where(eq(schema.run.id, r.runId))
    return need
  }

  private async send(r: { runId: string; trigger: string; threadId: string; threadKind: string; threadUserId: string | null; ownerId: string; botId: string }): Promise<void> {
    const prompt = await this.o.db.transaction((tx) => readRunPrompt(tx, this.o.master, r.runId))
    const session: SessionKey = sessionOfThread(r)
    if (!prompt) { await this.o.projector.failRun(r.runId, 'Không còn lời nhắn để chạy tiếp, hãy gửi lại yêu cầu.'); return }
    // Routine "chỉ báo khi có gì mới": lượt chạy lại vẫn giữ tin tới cuối lượt.
    const [quiet] = await this.o.db.select({ id: schema.routineRun.id }).from(schema.routineRun).innerJoin(schema.routine, eq(schema.routine.id, schema.routineRun.routineId))
      .where(and(eq(schema.routineRun.runId, r.runId), eq(schema.routine.notify, 'when_new')))
    if (quiet) this.o.projector.holdText(r.runId)
    await this.o.supervisor().prompt({ botId: session, runId: r.runId, text: prompt.text, mode: 'queue', ...(prompt.files ? { files: prompt.files } : {}), ...(prompt.resume ? { resume: prompt.resume } : {}), ...(prompt.toolset ? { toolset: prompt.toolset } : {}) })
  }

  /** Thẻ `expired`, tin trong chat và thông báo cho người đứng sau lượt. */
  private async tellExpired(runId: string): Promise<void> {
    const [r] = await this.o.db.select({ orgId: schema.run.orgId, name: schema.bot.name, ...runSessionCols }).from(schema.run)
      .innerJoin(schema.thread, eq(schema.thread.id, schema.run.threadId)).innerJoin(schema.bot, eq(schema.bot.id, schema.run.botId)).where(eq(schema.run.id, runId))
    if (!r) return
    await this.o.projector.closeBudgetCards(runId, 'expired')
    await this.o.projector.postSystem(sessionOfThread(r), runId, [{ type: 'text', text: EXPIRED_NOTE }])
    // Cuộc mật (GĐ 3 đợt 4): chỉ báo người trong cuộc, bằng câu cố định, không tên bot.
    if (r.threadKind === 'sealed') {
      const own = r.threadUserId
      if (own) await this.o.db.transaction((tx) => notifyIn(tx, { orgId: r.orgId, userIds: [own], type: 'card.budget', title: SEALED_NOTIFICATION_TITLE, body: '', link: `/app/${r.botId}?sealed=${r.threadId}`, dedupeKey: `budget-expired:${runId}`, now: new Date() }))
      return
    }
    const userId = (await usagePerson(this.o.db, { botId: realBot(r.botId as SessionKey), runId })) ?? r.ownerId
    await this.o.db.transaction((tx) => notifyIn(tx, { orgId: r.orgId, userIds: [userId], type: 'card.budget', title: `${r.name}: đã huỷ việc vì chờ ngân sách quá 7 ngày`, body: EXPIRED_NOTE, link: `/app/${r.botId}`, dedupeKey: `budget-expired:${runId}`, now: new Date() }))
  }
}
