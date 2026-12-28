// packages/db/src/spend-backfill.ts
import { and, eq, gt, sql } from 'drizzle-orm'
import type { Db } from './client.ts'
import { notificationPolicyOf } from './notifications.ts'
import { billingOf, builtinPriceRow, costOf } from './pricing.ts'
import { memberDepartment, spendMonth, usageRecord } from './schema/app.ts'
import { lockOrgSpend, monthOf } from './spend.ts'

/**
 * NC15b: tính bù một lần cho dòng sổ ghi trước khi nâng cấp (backfill_pending, đặt bởi migration 0082), chỉ theo bảng giá có sẵn
 * (giá công ty chỉ áp cho lời gọi từ lúc sửa). Dòng recordSpend ghi luôn có backfill_pending = false nên không bao giờ bị tính lại,
 * kể cả dòng chưa có giá. Mỗi dòng tính xong thì tắt cờ trong cùng giao dịch với phần cộng vào spend_month, nên chạy lại không cộng trùng.
 * Tiền của dòng thuộc tháng hiện tại được cộng thêm vào spend_month (không xoá dựng lại): giữ cờ warned_80/warned_100 và tiền phòng cũ.
 * Chỉ một tiến trình chạy một lúc (khoá toàn cục); từng lô chạy dưới khoá công ty, cùng khoá với recordSpend. Không gửi thông báo.
 */
export async function backfillSpend(db: Db, o: { batch?: number; now?: Date } = {}): Promise<{ priced: number }> {
  // Giao dịch giữ khoá toàn cục suốt lần chạy; việc thật chạy trên các kết nối khác.
  return db.transaction(async (guard) => {
    const got = await guard.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext('aris_spend_backfill')) as ok`)
    if (!got.rows[0]?.ok) return { priced: 0 }
    return run(db, o)
  })
}

type Target = { scope: 'org' | 'department' | 'user' | 'bot'; scopeId: string }

async function run(db: Db, o: { batch?: number; now?: Date }): Promise<{ priced: number }> {
  const batch = o.batch ?? 5000
  let priced = 0
  const orgs = (await db.selectDistinct({ orgId: usageRecord.orgId }).from(usageRecord).where(eq(usageRecord.backfillPending, true))).map((r) => r.orgId)
  for (const orgId of orgs) {
    const { timezone } = await notificationPolicyOf(db, orgId)
    const month = monthOf(o.now ?? new Date(), timezone)
    let lastId = ''
    for (;;) {
      const n = await db.transaction(async (tx) => {
        await lockOrgSpend(tx, orgId)
        const rows = await tx.select().from(usageRecord).where(and(eq(usageRecord.orgId, orgId), eq(usageRecord.backfillPending, true), gt(usageRecord.id, lastId)))
          .orderBy(usageRecord.id).limit(batch)
        if (!rows.length) return 0
        const add = new Map<string, Target & { usd: number }>()
        const bump = (t: Target, usd: number) => { const k = `${t.scope}|${t.scopeId}`; const cur = add.get(k); if (cur) cur.usd += usd; else add.set(k, { ...t, usd }) }
        for (const r of rows) {
          // Dòng gói, dòng không có token/units và dòng đã có tiền: chỉ tắt cờ.
          const empty = r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens <= 0 && !((r.units ?? 0) > 0)
          if (r.billing !== 'metered' || empty || Number(r.costUsd) > 0) {
            await tx.update(usageRecord).set({ backfillPending: false }).where(eq(usageRecord.id, r.id))
            continue
          }
          // Trước NC15b bridge không gửi billing: dòng của khoá gói (PLAN_KINDS, gói dùng khoá riêng) bị ghi metered. Sửa thành plan, tiền 0, không cộng.
          if ((await billingOf(tx, orgId, r.model)) === 'plan') {
            await tx.update(usageRecord).set({ billing: 'plan', costUsd: '0', priced: true, backfillPending: false }).where(eq(usageRecord.id, r.id))
            continue
          }
          const c = costOf({ ...r, billing: 'metered' }, builtinPriceRow(r.model))
          await tx.update(usageRecord).set({ costUsd: c.usd.toFixed(6), priced: c.priced, backfillPending: false }).where(eq(usageRecord.id, r.id))
          if (!(c.usd > 0)) continue
          priced++
          if (monthOf(r.createdAt, timezone) !== month) continue
          bump({ scope: 'org', scopeId: orgId }, c.usd)
          bump({ scope: 'bot', scopeId: r.botId }, c.usd)
          if (r.userId) {
            bump({ scope: 'user', scopeId: r.userId }, c.usd)
            const depts = await tx.select({ id: memberDepartment.departmentId }).from(memberDepartment).where(and(eq(memberDepartment.orgId, orgId), eq(memberDepartment.userId, r.userId)))
            for (const d of depts) bump({ scope: 'department', scopeId: d.id }, c.usd)
          }
        }
        for (const a of add.values()) {
          await tx.insert(spendMonth).values({ orgId, month, scope: a.scope, scopeId: a.scopeId, usd: a.usd.toFixed(6) })
            .onConflictDoUpdate({ target: [spendMonth.orgId, spendMonth.month, spendMonth.scope, spendMonth.scopeId], set: { usd: sql`${spendMonth.usd} + ${a.usd.toFixed(6)}::numeric` } })
        }
        lastId = rows.at(-1)!.id
        return rows.length
      })
      if (!n) break
    }
  }
  return { priced }
}
