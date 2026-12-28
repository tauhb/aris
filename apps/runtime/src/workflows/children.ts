// NC25: lần chạy con nhìn từ bước của cha (ChildApi) và phần của engine trong state của bước đợi con.
// Mọi hàm chạy trong giao dịch của bước cha (đã khoá dòng cha). Không bao giờ khoá dòng con ở đây: dừng và hồi sinh con chạy SAU commit, mỗi con một giao dịch.
import { and, count, eq, inArray, max } from 'drizzle-orm'
import { childOutput, childrenOf, insertChildren, readStepState, schema, WorkflowError, type ChildSpec, type RunRow, type StepRunRow, type Tx } from '@aris/db'
import { chainBlock } from '@aris/contracts/workflow-chain'
import type { ChildApi } from './types.ts'

export const ENDED_RUN: readonly string[] = ['succeeded', 'failed', 'cancelled']

/** Tạo con bị chặn (chuỗi gọi lặp/quá sâu, quá 500 con mỗi gốc): engine đổi thành lỗi bước LOOP_BLOCKED. Không con nào của lượt đó được tạo. */
export class ChildBlocked extends Error {}

/**
 * Phần của engine trong state của bước đợi con (khoá `__kids`): `n` số con khác nhau đã tạo; `revive` con đang chờ hồi sinh,
 * kèm `mark` lúc yêu cầu (trạng thái, mốc kết thúc, seq bước cuối): con còn đúng mốc đó nghĩa là chưa được hồi sinh; hồi sinh rồi kết thúc lại
 * thì có dòng bước mới hoặc trạng thái/mốc khác. Không dùng riêng `ended_at`: hai lần kết thúc có thể cùng một mốc giờ.
 */
export interface KidsState { n: number; revive?: Revive[] }
export interface Revive { id: string; mark: string }
export const KIDS_KEY = '__kids'

export function kidsOf(state: unknown): KidsState | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  const k = (state as Record<string, unknown>)[KIDS_KEY]
  return k && typeof k === 'object' && typeof (k as KidsState).n === 'number' ? k as KidsState : null
}

/** Gắn phần của engine vào state của handler (state phải là object hoặc trống). */
export function withKids(state: unknown, kids: KidsState): Record<string, unknown> {
  if (state === undefined || state === null) return { [KIDS_KEY]: kids }
  if (typeof state !== 'object' || Array.isArray(state)) throw new WorkflowError('INVALID', 'Trạng thái của bước đợi lần chạy con phải là object')
  return { ...(state as Record<string, unknown>), [KIDS_KEY]: kids }
}

/** Mốc của các con lỗi/bị dừng (con còn sống, đã xong hoặc không còn thì vắng mặt). */
export async function reviveMarks(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const R = schema.workflowRun, S = schema.workflowStepRun
  const rows = await tx.select({ id: R.id, status: R.status, endedAt: R.endedAt, seq: max(S.seq) }).from(R).leftJoin(S, eq(S.runId, R.id))
    .where(inArray(R.id, ids)).groupBy(R.id, R.status, R.endedAt)
  // Chỉ con lỗi hoặc bị dừng mới cần hồi sinh; con đã xong không bao giờ nằm trong danh sách chờ (không thì cha kẹt chờ con không thể đổi mốc).
  return new Map(rows.filter((r) => r.status === 'failed' || r.status === 'cancelled').map((r) => [r.id, `${r.status}|${r.endedAt ? r.endedAt.toISOString() : ''}|${r.seq ?? 0}`]))
}

/** Con còn chờ hồi sinh của bước (đã yêu cầu mà chưa được hồi sinh): còn đúng mốc lúc yêu cầu. */
export async function pendingRevives(tx: Tx, master: Buffer, sr: StepRunRow): Promise<Revive[]> {
  let state: unknown = null
  try { state = await readStepState(tx, master, sr) } catch { return [] }
  const want = kidsOf(state)?.revive ?? []
  if (!want.length) return []
  const marks = await reviveMarks(tx, want.map((w) => w.id))
  return want.filter((w) => marks.get(w.id) === w.mark)
}

/** Ghi nhận của một lượt chạy handler: phần `__kids` mới (nếu đổi) và việc làm sau commit. */
export interface KidsTouch { cur: KidsState | null; touched: boolean; spawned: boolean; stop: string[]; /** Con dừng kiểu `drain` (trong `stop`). */ drain: string[]; reviveIds: string[]; revive: Revive[]; release: string[] }
export const newTouch = (): KidsTouch => ({ cur: null, touched: false, spawned: false, stop: [], drain: [], reviveIds: [], revive: [], release: [] })

export function childApi(p: { tx: Tx; master: Buffer; now: Date; run: RunRow; stepRun: StepRunRow; touch: KidsTouch }): ChildApi {
  const { tx, master, run, stepRun, touch } = p
  const prev = async (): Promise<KidsState | null> => {
    if (touch.cur) return touch.cur
    try { return kidsOf(await readStepState(tx, master, stepRun)) } catch { return null }
  }
  const mine = and(eq(schema.workflowRun.parentRunId, run.id), eq(schema.workflowRun.parentStepId, stepRun.stepId))
  return {
    async spawn(list: ChildSpec[]) {
      for (const c of list) {
        if (c.kind === 'branch') continue // nhánh chạy chính workflow của cha, không tăng chuỗi
        const why = chainBlock(run.chain ?? null, c.workflow.id)
        if (why) throw new ChildBlocked(why)
      }
      let ids: string[]
      try { ids = await insertChildren(tx, master, { parent: run, stepId: stepRun.stepId, children: list, now: p.now }) } catch (e) {
        if (e instanceof WorkflowError && e.code === 'LIMIT') throw new ChildBlocked(e.message)
        throw e
      }
      const [c] = await tx.select({ n: count() }).from(schema.workflowRun).where(mine)
      const was = await prev()
      touch.cur = { ...(was ?? {}), n: Math.max(was?.n ?? 0, c?.n ?? 0) }
      touch.touched = true
      touch.spawned = true
      return ids
    },
    list: () => childrenOf(tx, { parentRunId: run.id, stepId: stepRun.stepId }),
    async created() { return (await prev())?.n ?? 0 },
    output: (r) => childOutput(tx, master, r),
    stop(ids, o) { touch.stop.push(...ids); if (o?.drain) touch.drain.push(...ids) },
    release(ids) { touch.release.push(...ids) },
    revive(ids) { touch.touched = true; touch.reviveIds.push(...ids) },
  }
}

/**
 * Chốt phần `__kids` của lượt chạy handler, trong giao dịch của bước, trước khi ghi state: con được yêu cầu hồi sinh (thuộc bước này, đã kết thúc)
 * cùng mốc kết thúc của chúng. Ghi trước commit để sập giữa lúc hồi sinh thì bộ quét làm tiếp.
 */
export async function settleTouch(tx: Tx, master: Buffer, p: { run: RunRow; stepRun: StepRunRow; touch: KidsTouch }): Promise<KidsState | null> {
  const { touch } = p
  if (!touch.touched) return null
  if (!touch.cur) { try { touch.cur = kidsOf(await readStepState(tx, master, p.stepRun)) } catch { touch.cur = null } }
  if (touch.reviveIds.length) {
    const rows = await tx.select({ id: schema.workflowRun.id }).from(schema.workflowRun)
      .where(and(eq(schema.workflowRun.parentRunId, p.run.id), eq(schema.workflowRun.parentStepId, p.stepRun.stepId), inArray(schema.workflowRun.id, [...new Set(touch.reviveIds)])))
    const marks = await reviveMarks(tx, rows.map((r) => r.id))
    touch.revive = [...marks].map(([id, mark]) => ({ id, mark }))
    touch.cur = { ...(touch.cur ?? { n: 0 }), revive: touch.revive }
  }
  return touch.cur ?? { n: 0 }
}
