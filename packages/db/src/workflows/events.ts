// NC19: sự kiện tin kênh cho workflow (hàng đợi) và danh sách workflow đang nghe một kênh. Ghi qua systemDb.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import { STEP_CONFIG, type TriggerChannelConfig } from '@aris/contracts/workflows'
import type { Db } from '../client.ts'
import { unwrapSpaceKey } from '../crypto.ts'
import { spaceKey, workflow, workflowEvent, workflowVersion } from '../schema/app.ts'
import type { Tx } from '../tenant.ts'
import { openData, sealData, wfAad, wfKey } from './seal.ts'

/**
 * Ghi sự kiện. `sourceKey` (mã tin ổn định) cho khoá chống trùng bền: cùng (workflow, khoá) chỉ ghi một lần, kể cả khi dòng cũ đã phát
 * (tới lúc dọn sau 7 ngày). Trả id dòng mới, hoặc null nếu trùng khoá.
 */
export async function insertWorkflowEvent(tx: Tx, master: Buffer, p: { orgId: string; spaceId: string; workflowId: string; payload: unknown; sourceKey?: string | null }): Promise<number | null> {
  // id bigserial nằm trong AAD nên lấy trước từ sequence.
  const r = await tx.execute<{ id: string }>(sql`select nextval(pg_get_serial_sequence('workflow_event', 'id'))::text as id`)
  const id = Number(r.rows[0]!.id)
  const key = await wfKey(tx, master, p.spaceId)
  const [row] = await tx.insert(workflowEvent).values({ id, orgId: p.orgId, spaceId: p.spaceId, workflowId: p.workflowId, sourceKey: p.sourceKey ?? null, payload: sealData(key, p.payload, wfAad.event(id, p.spaceId)) })
    .onConflictDoNothing().returning({ id: workflowEvent.id })
  return row ? id : null
}

const MAX_CLAIM_ROUNDS = 5

/**
 * Lấy sự kiện chưa xử lý theo thứ tự (created_at, id); giao dịch khác đang giữ thì bỏ qua (SKIP LOCKED).
 * - Bản mã/AAD hỏng: dòng bị cô lập (log, đánh dấu đã xử lý), không ném cả lô.
 * - Space mất/hỏng data key: dòng để nguyên (không đánh dấu, có thể tạm thời) và space đó bị lọc khỏi các vòng lấy tiếp
 *   (tối đa 5 vòng) để không chặn hàng đợi của space khác. Lỗi SQL thì ném đúng như thường.
 * - `exclude`: bỏ qua các sự kiện/workflow đã kẹt trong tick này để lô đi tiếp sang việc khác.
 */
export async function claimWorkflowEvents(tx: Tx, master: Buffer, limit: number, exclude: { ids?: number[]; workflowIds?: string[] } = {}): Promise<Array<{ id: number; workflowId: string; spaceId: string; payload: unknown; createdAt: Date }>> {
  const keys = new Map<string, Buffer>()
  const brokenSpaces = new Set<string>()
  const out = []
  const seen: number[] = [] // đã xét ở vòng trước (chưa đánh dấu nên phải loại khỏi vòng sau)
  const keyOf = async (spaceId: string): Promise<Buffer | null> => {
    const hit = keys.get(spaceId)
    if (hit) return hit
    if (brokenSpaces.has(spaceId)) return null
    const [k] = await tx.select().from(spaceKey).where(eq(spaceKey.spaceId, spaceId)) // lỗi SQL ném ra ngoài
    let key: Buffer | null = null
    if (k) { try { key = unwrapSpaceKey(master, k.wrappedKey, spaceId) } catch { key = null } }
    if (!key) { brokenSpaces.add(spaceId); console.error(`workflow_event: space ${spaceId} không có data key dùng được, để lại sự kiện`); return null }
    keys.set(spaceId, key)
    return key
  }
  for (let round = 0; round < MAX_CLAIM_ROUNDS && out.length < limit; round++) {
    const where = [isNull(workflowEvent.dispatchedAt)]
    if (brokenSpaces.size) where.push(notInArray(workflowEvent.spaceId, [...brokenSpaces]))
    if (seen.length) where.push(notInArray(workflowEvent.id, seen))
    if (exclude.ids?.length) where.push(notInArray(workflowEvent.id, exclude.ids))
    if (exclude.workflowIds?.length) where.push(notInArray(workflowEvent.workflowId, exclude.workflowIds))
    const rows = await tx.select().from(workflowEvent).where(and(...where)).orderBy(asc(workflowEvent.createdAt), asc(workflowEvent.id)).limit(limit - out.length).for('update', { skipLocked: true })
    if (!rows.length) break
    const before = brokenSpaces.size
    const bad: number[] = []
    for (const e of rows) {
      seen.push(e.id)
      const key = await keyOf(e.spaceId)
      if (!key) continue
      try {
        out.push({ id: e.id, workflowId: e.workflowId, spaceId: e.spaceId, payload: openData(key, e.payload, wfAad.event(e.id, e.spaceId)), createdAt: e.createdAt })
      } catch (err) {
        console.error(`workflow_event ${e.id}: không giải mã được, bỏ qua`, err instanceof Error ? err.message : err)
        bad.push(e.id)
      }
    }
    await markWorkflowEvents(tx, bad, new Date())
    if (brokenSpaces.size === before && !bad.length) break // không ai bị lọc/loại: lô đã đủ hoặc hết hàng
  }
  return out
}

export async function markWorkflowEvents(tx: Tx, ids: number[], now: Date): Promise<void> {
  if (!ids.length) return
  await tx.update(workflowEvent).set({ dispatchedAt: now }).where(inArray(workflowEvent.id, ids))
}

/** Workflow đang bật, chưa lưu trữ, phiên bản hiện hành có trigger.channel với channelId này. */
export async function channelListeners(q: Tx | Db, channelId: string): Promise<Array<{ workflowId: string; orgId: string; spaceId: string; config: TriggerChannelConfig }>> {
  const rows = await (q as Db).select({ id: workflow.id, orgId: workflow.orgId, spaceId: workflow.spaceId, graph: workflowVersion.graph }).from(workflow)
    .innerJoin(workflowVersion, eq(workflowVersion.id, workflow.currentVersionId))
    .where(and(eq(workflow.status, 'on'), isNull(workflow.archivedAt),
      sql`exists (select 1 from jsonb_array_elements(${workflowVersion.graph} -> 'steps') s where s ->> 'kind' = 'trigger.channel' and s -> 'config' ->> 'channelId' = ${channelId})`))
  const out = []
  for (const r of rows) {
    const s = r.graph.steps.find((x) => x.kind === 'trigger.channel')
    const c = s ? STEP_CONFIG['trigger.channel'].safeParse(s.config) : null
    if (c?.success) out.push({ workflowId: r.id, orgId: r.orgId, spaceId: r.spaceId, config: c.data })
  }
  return out
}
