// NC18: hàng đợi sự kiện dòng bảng cho routine/workflow. Lấy và đánh dấu đã giao chạy trên kết nối hệ thống (aris_app không đổi được dispatched_at).
// NC25b: sửa dòng dưới withTenant được gộp vào sự kiện row_updated chưa giao (RLS 0097 chỉ cho đổi changed/before/chain/origin_routine_id của loại đó).
import { isDeepStrictEqual } from 'node:util'
import { and, asc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { Chain } from '@aris/contracts/workflow-chain'
import type { Db } from '../client.ts'
import type { Tx } from '../tenant.ts'
import { dataTableEvent, dataTableRow } from '../schema/app.ts'
import { openData, sealData, wfKey } from '../workflows/seal.ts'

/**
 * Lấy tối đa `limit` sự kiện chưa xử lý, cũ nhất trước; `SKIP LOCKED` để nhiều bộ xử lý không giẫm nhau.
 * Không có `now`: chỉ sự kiện dòng mới (bộ xử lý NC18 không nuốt sự kiện sửa). Có `now`: thêm sự kiện sửa đã tới hạn (`due_at <= now`);
 * sự kiện sửa không còn cột nào đổi (sửa rồi trả lại) hoặc dòng đã bị xoá thì đánh dấu đã giao ngay và không trả về.
 */
export async function claimRowEvents(tx: Tx, limit: number, now?: Date): Promise<Array<typeof dataTableEvent.$inferSelect>> {
  const E = dataTableEvent
  const kinds = now ? or(eq(E.kind, 'row_created'), and(eq(E.kind, 'row_updated'), or(isNull(E.dueAt), lte(E.dueAt, now)))) : eq(E.kind, 'row_created')
  const got = await tx.select().from(E).where(and(isNull(E.dispatchedAt), kinds)).orderBy(asc(E.id)).limit(limit).for('update', { skipLocked: true })
  const upd = now ? got.filter((e) => e.kind === 'row_updated') : []
  if (!upd.length) return got
  const alive = new Set((await tx.select({ id: dataTableRow.id }).from(dataTableRow).where(inArray(dataTableRow.id, [...new Set(upd.map((e) => e.rowId))]))).map((r) => r.id))
  const drop = new Set(upd.filter((e) => !e.changed?.length || !alive.has(e.rowId)).map((e) => e.id))
  await markDispatched(tx, [...drop], now!)
  return got.filter((e) => !drop.has(e.id))
}

export async function markDispatched(tx: Tx, ids: number[], now: Date): Promise<void> {
  if (!ids.length) return
  await tx.update(dataTableEvent).set({ dispatchedAt: now }).where(inArray(dataTableEvent.id, ids))
}

/** Hai lần sửa gộp trong 10 giây kể từ lần sửa đầu (không trượt). */
export const ROW_UPDATE_MERGE_MS = 10_000

const beforeAad = (id: number, spaceId: string) => `data_table_event:${id}:${spaceId}:before`
const depthOf = (c: Chain | null | undefined) => (c ? c.depth : -1)
const sameJson = (a: unknown, b: unknown) => isDeepStrictEqual(a ?? null, b ?? null)

/**
 * Chuỗi khi gộp hai lần sửa (R4): giữ id và độ sâu của chuỗi sâu nhất, path là hợp hai path (path của chuỗi sâu nhất trước),
 * để chainBlock vẫn chặn mọi workflow đã góp lần sửa tự kích hoạt lại. Chuỗi null (người sửa tay) không góp gì.
 */
function mergeChain(a: Chain | null, b: Chain | null): Chain | null {
  if (!a || !b) return a ?? b
  const [deep, other] = depthOf(b) > depthOf(a) ? [b, a] : [a, b]
  return { ...deep, path: [...new Set([...deep.path, ...other.path])] }
}

/**
 * Bảng có kích hoạt đang bật nghe dòng sửa không (routine thường hoặc routine ẩn của workflow, `trigger.on` là 'updated' | 'both').
 * Đúng một truy vấn: đường sửa dòng khi không ai nghe chỉ tốn thêm chừng đó.
 */
export async function hasRowUpdateListener(tx: Tx, t: { id: string; spaceId: string }): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`select exists(select 1 from routine where space_id = ${t.spaceId} and enabled and archived_at is null
    and trigger->>'kind' = 'table_row' and trigger->>'tableId' = ${t.id} and trigger->>'on' in ('updated', 'both')) as ok`)
  return r.rows[0]?.ok === true
}

/** Bảng có kích hoạt đang bật (mọi loại sự kiện dòng, gồm routine ẩn của workflow): ghi dòng khi đó làm chạy việc khác. */
export async function tableHasActiveTrigger(tx: Tx | Db, t: { id: string; spaceId: string }): Promise<boolean> {
  const r = await tx.execute<{ ok: boolean }>(sql`select exists(select 1 from routine where space_id = ${t.spaceId} and enabled and archived_at is null
    and trigger->>'kind' = 'table_row' and trigger->>'tableId' = ${t.id}) as ok`)
  return r.rows[0]?.ok === true
}

/**
 * Phát sự kiện sửa của một dòng (gọi từ updateRow/moveRow khi có ô đổi). Không ai nghe thì không ghi gì.
 * `before`/`after`: giá trị cũ, mới của các cột vừa đổi; `current`: toàn bộ giá trị dòng sau lần sửa (để bỏ cột đã trở về giá trị cũ khi gộp).
 */
export async function emitRowUpdated(tx: Tx, t: { id: string; orgId: string; spaceId: string }, rowId: string, before: Record<string, unknown>, after: Record<string, unknown>,
  current: Record<string, unknown>, o: { master: Buffer; chain: Chain | null; originRoutineId: string | null }): Promise<void> {
  if (!(await hasRowUpdateListener(tx, t))) return
  await upsertRowUpdated(tx, o.master, { orgId: t.orgId, spaceId: t.spaceId, tableId: t.id, rowId, changed: Object.keys(after), before, current, chain: o.chain, originRoutineId: o.originRoutineId })
}

/** Giá trị cũ của cột đổi (đã mở niêm) của một sự kiện sửa; hỏng bản mã thì {}. */
export function openRowUpdateBefore(key: Buffer, e: Pick<typeof dataTableEvent.$inferSelect, 'id' | 'spaceId' | 'before'>): Record<string, unknown> {
  try { return openData<Record<string, unknown>>(key, e.before, beforeAad(e.id, e.spaceId)) ?? {} } catch (err) { console.warn(`data_table_event ${e.id}: không mở được giá trị cũ (${err instanceof Error ? err.name : 'lỗi'}), coi như rỗng`); return {} }
}

/**
 * Ghi sự kiện `row_updated` của một dòng; đã có sự kiện sửa chưa giao của dòng này thì gộp vào đó (kể cả hai giao dịch song song nhờ
 * chỉ mục duy nhất một phần): `changed` là hợp, `before` giữ giá trị của lần sửa đầu cho mỗi cột (cột mới đổi thì lấy giá trị trước lần sửa này),
 * `due_at` giữ nguyên (không trượt), chuỗi gộp theo `mergeChain` (R4), nguồn (`origin_routine_id`) khác nhau thì về null
 * (routine đã ghi vẫn nhận phần sửa của người khác; chuỗi chặn nó tự kích hoạt).
 * `before`: giá trị cũ của các cột trong `changed`. `current` (giá trị dòng sau lần sửa này): khi gộp, cột có giá trị hiện tại bằng `before` (sửa rồi trả lại)
 * bị bỏ khỏi `changed` nhưng `before` của nó vẫn giữ; `changed` rỗng thì claimRowEvents bỏ sự kiện. Trả mã sự kiện.
 */
export async function upsertRowUpdated(tx: Tx, master: Buffer, p: {
  orgId: string; spaceId: string; tableId: string; rowId: string; changed: string[]; before: Record<string, unknown>
  current?: Record<string, unknown>; chain?: Chain | null; originRoutineId?: string | null; now?: Date
}): Promise<number> {
  const now = p.now ?? new Date()
  const key = await wfKey(tx, master, p.spaceId)
  const changed = [...new Set(p.changed)].sort()
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await tx.execute<{ id: string }>(sql`select nextval(pg_get_serial_sequence('data_table_event', 'id'))::text as id`)
    const id = Number(r.rows[0]!.id)
    const [ins] = await tx.insert(dataTableEvent).values({
      id, orgId: p.orgId, spaceId: p.spaceId, tableId: p.tableId, rowId: p.rowId, kind: 'row_updated', originRoutineId: p.originRoutineId ?? null,
      chain: p.chain ?? null, changed, before: sealData(key, p.before, beforeAad(id, p.spaceId)), dueAt: new Date(now.getTime() + ROW_UPDATE_MERGE_MS), createdAt: now,
    }).onConflictDoNothing().returning({ id: dataTableEvent.id })
    if (ins) return id
    // Có sự kiện sửa chưa giao: khoá nó (đợi giao dịch song song xong nếu cần) rồi gộp. Đã giao giữa chừng thì thử chèn lại.
    const [cur] = await tx.select().from(dataTableEvent)
      .where(and(eq(dataTableEvent.tableId, p.tableId), eq(dataTableEvent.rowId, p.rowId), eq(dataTableEvent.kind, 'row_updated'), isNull(dataTableEvent.dispatchedAt))).for('update')
    if (!cur) continue
    const before = { ...p.before, ...openRowUpdateBefore(key, cur) }
    const merged = [...new Set([...(cur.changed ?? []), ...changed])].sort().filter((c) => !p.current || !sameJson(p.current[c], before[c]))
    const chain = mergeChain(cur.chain, p.chain ?? null)
    const origin = cur.originRoutineId === (p.originRoutineId ?? null) ? cur.originRoutineId : null
    // Chuỗi và nguồn chỉ vào SET khi thật sự đổi: aris_app (người sửa tay) chỉ được đổi changed/before và đặt nguồn về null.
    await tx.update(dataTableEvent).set({
      changed: merged, before: sealData(key, before, beforeAad(cur.id, cur.spaceId)),
      ...(sameJson(chain, cur.chain) ? {} : { chain }), ...(origin === cur.originRoutineId ? {} : { originRoutineId: origin }),
    }).where(eq(dataTableEvent.id, cur.id))
    return cur.id
  }
  throw new Error('data_table_event: không gộp được sự kiện sửa sau 5 lần thử')
}
