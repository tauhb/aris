// NC25: bước "Song song" (flow.parallel) và "Gộp" (flow.join), spec mục 9. Mỗi nhánh có bước là một lần chạy con `branch` chạy chính đồ của cha
// từ bước đầu của nhánh tới trước Gộp. Nhánh rỗng không có con. Mọi nhánh xong: cổng nội bộ `__join` (engine đi tới Gộp của vùng, không có Gộp thì
// lần chạy xong). Một nhánh lỗi: dừng các nhánh còn lại (nhánh đang làm dở một bước được làm xong bước đó rồi tự dừng), chờ mọi nhánh kết thúc rồi đi
// cổng Lỗi hoặc lỗi BRANCH_FAILED. Lời lỗi chỉ có tên nhánh, tên bước và mã lỗi do người dựng đặt, không có giá trị của lần chạy.
import { and, desc, eq } from 'drizzle-orm'
import { graphOfRun, readStepState, schema, type RunRow } from '@aris/db'
import { regionsOf, type StepErrorCode } from '@aris/contracts/workflows'
import { ENDED_RUN } from '../children.ts'
import { grantsForChildren, grantsToStore } from '../grants.ts'
import type { StepCtx, StepHandler, StepResult } from '../types.ts'
import { taintRun } from '../vars.ts'

/** Cổng nội bộ khi mọi nhánh xong: engine đi tới Gộp của vùng (không nối bằng cạnh). */
export const JOIN_PORT = '__join'
/** Đang dừng: hỏi lại việc dừng nhánh sau khoảng này (lệnh dừng sau commit có thể mất khi sập). */
const RESTOP_MS = 60_000

/** State của bước (niêm phong): `stopping` đã có nhánh lỗi, các nhánh còn lại đang bị dừng (nhánh đọc cờ này để tự dừng giữa hai bước). */
export interface ParallelState { stopping?: boolean }

type Branch = { key: string; name: string }
const alive = (k: RunRow) => !ENDED_RUN.includes(k.status)
const branchesOf = (ctx: StepCtx): Branch[] => (ctx.step.config as { branches?: Branch[] } | null)?.branches ?? []

async function stateOf(ctx: StepCtx): Promise<ParallelState> {
  try {
    const s = await readStepState<ParallelState>(ctx.tx, ctx.master, ctx.stepRun)
    return s && typeof s === 'object' && s.stopping === true ? { stopping: true } : {}
  } catch { return {} }
}

const waitWith = (ctx: StepCtx, st: ParallelState): StepResult =>
  ({ wait: { reason: 'children', dueAt: st.stopping ? new Date(ctx.now.getTime() + RESTOP_MS) : null, state: st } })

/** Lời lỗi của nhánh lỗi đầu tiên (theo thứ tự nhánh): tên nhánh, tên bước lỗi và mã của nó. */
async function branchError(ctx: StepCtx, kids: RunRow[], stopping: boolean): Promise<{ code: StepErrorCode; message: string }> {
  const names = branchesOf(ctx)
  const nameOf = (k: RunRow) => names[k.childIndex ?? 0]?.name ?? `${(k.childIndex ?? 0) + 1}`
  const bad = kids.find((k) => k.status === 'failed') ?? kids.find((k) => k.status === 'cancelled' && !stopping)
  if (!bad) return { code: 'BRANCH_FAILED', message: 'Một nhánh song song không còn' }
  if (bad.status === 'cancelled') return { code: 'BRANCH_FAILED', message: `Nhánh '${nameOf(bad)}' bị dừng giữa chừng` }
  const S = schema.workflowStepRun
  const [row] = await ctx.tx.select({ stepId: S.stepId, code: S.errorCode }).from(S).where(and(eq(S.runId, bad.id), eq(S.status, 'failed'))).orderBy(desc(S.seq)).limit(1)
  let step: string | undefined
  if (row) { try { step = (await graphOfRun(ctx.tx, bad)).steps.find((s) => s.id === row.stepId)?.name } catch { /* đồ hỏng: không có tên bước */ } }
  return { code: 'BRANCH_FAILED', message: step ? `Nhánh '${nameOf(bad)}' lỗi ở bước '${step}'${row?.code ? ` (mã ${row.code})` : ''}` : `Nhánh '${nameOf(bad)}' lỗi` }
}

/**
 * Mọi nhánh đã kết thúc. Nhánh tự nhận dữ liệu ngoài (`taint_seq > 0`, kể cả nhánh lỗi: lời lỗi đi cổng Lỗi) thì cha nhiễm từ bước Song song.
 * Tất cả xong: cổng `__join`; không thì lỗi BRANCH_FAILED (engine đi cổng Lỗi nếu đã nối).
 */
async function conclude(ctx: StepCtx, kids: RunRow[], st: ParallelState, created: number): Promise<StepResult> {
  if (kids.some((k) => k.tainted && (k.taintSeq ?? 0) > 0)) await taintRun(ctx)
  if (kids.length < created) return { error: { code: 'BRANCH_FAILED', message: 'Lần chạy của một nhánh không còn' } }
  if (kids.every((k) => k.status === 'succeeded')) return { port: JOIN_PORT, output: {} }
  return { error: await branchError(ctx, kids, st.stopping === true) }
}

/**
 * Một lượt xét các nhánh (mọi lần đánh thức). Có nhánh lỗi (hay bị dừng mà không phải do bước này dừng): ghi `stopping`, dừng các nhánh còn sống
 * (nhánh đang làm dở một bước được làm xong rồi tự dừng). Còn nhánh sống thì chờ; hết thì kết luận.
 */
async function review(ctx: StepCtx, kids: RunRow[], st0: ParallelState): Promise<StepResult> {
  const bad = kids.some((k) => k.status === 'failed' || (k.status === 'cancelled' && !st0.stopping))
  const st: ParallelState = bad || st0.stopping ? { stopping: true } : {}
  const live = kids.filter(alive)
  if (st.stopping && live.length) ctx.children.stop(live.map((k) => k.id), { drain: true })
  if (live.length) return waitWith(ctx, st)
  return conclude(ctx, kids, st, await ctx.children.created())
}

export const flowParallel: StepHandler = {
  kind: 'flow.parallel',

  async run(ctx) {
    const kids = await ctx.children.list()
    if (kids.length) {
      // Chạy lại bước: nhánh đã xong giữ nguyên; nhánh lỗi hay bị dừng được hồi sinh (lỗi: chạy lại bước lỗi; bị dừng: đi tiếp từ chỗ dở).
      const dead = kids.filter((k) => k.status === 'failed' || k.status === 'cancelled')
      if (dead.length) { ctx.children.revive(dead.map((k) => k.id)); return waitWith(ctx, {}) }
      if (kids.some(alive)) return waitWith(ctx, {})
      return conclude(ctx, kids, {}, kids.length)
    }
    const region = regionsOf(ctx.graph).regions.find((r) => r.parallelId === ctx.step.id)
    const list = (region?.branches ?? []).map((b, index) => ({ ...b, index })).filter((b) => b.entry !== null)
    if (!list.length) return { port: JOIN_PORT, output: {} }
    // Giấy phép (spec 8): thẻ của cha còn hiệu lực sau lần nhiễm cuối có hiệu lực cho mọi nhánh. Cha sạch: không cần.
    const grants = await grantsForChildren(ctx, { kind: 'branch', count: list.length })
    await ctx.children.spawn(list.map((b, i) => {
      const g = grantsToStore(grants[i]!)
      return { index: b.index, kind: 'branch' as const, input: null, entryStepId: b.entry!, stopStepId: region!.joinId, workflow: ctx.workflow, versionId: ctx.run.versionId, taintSeq: ctx.run.tainted ? 0 as const : null, ...(g ? { grants: g } : {}) }
    }))
    return waitWith(ctx, {})
  },

  async resume(ctx, ev) {
    // Sự kiện khác (hết người duyệt, bỏ qua chờ...): chờ tiếp, giữ `stopping` và hẹn hỏi lại (không để bước chờ vô hạn khi lệnh dừng bị mất).
    // Hạn cũ còn ở tương lai thì giữ nguyên, để sự kiện lạ dồn dập không lùi hạn mãi; chưa có hay đã qua thì hẹn 60 giây.
    if (ev.kind !== 'child_done' && ev.kind !== 'due') {
      const st = await stateOf(ctx)
      const due = ctx.stepRun.dueAt
      if (st.stopping && due && due.getTime() > ctx.now.getTime()) return { wait: { reason: 'children', dueAt: due, state: st } }
      return waitWith(ctx, st)
    }
    return review(ctx, await ctx.children.list(), await stateOf(ctx))
  },
}

export const flowJoin: StepHandler = {
  kind: 'flow.join',
  async run() { return { port: 'next', output: {} } },
}

/**
 * Nhánh có nên tự dừng trước khi bắt đầu bước mới không: bước Song song của cha (dòng mới nhất) đang chờ và đã ghi `stopping`.
 * Đọc dòng của cha KHÔNG khoá. Chỉ dùng cho lần chạy con `branch`.
 */
export async function branchStopping(ctx: Pick<StepCtx, 'tx' | 'master'>, run: Pick<RunRow, 'childKind' | 'parentRunId' | 'parentStepId'>): Promise<boolean> {
  if (run.childKind !== 'branch' || !run.parentRunId || !run.parentStepId) return false
  const S = schema.workflowStepRun
  const [p] = await ctx.tx.select().from(S).where(and(eq(S.runId, run.parentRunId), eq(S.stepId, run.parentStepId))).orderBy(desc(S.seq)).limit(1)
  if (!p || p.status !== 'waiting' || p.waitReason !== 'children' || p.state === null) return false
  try { return (await readStepState<ParallelState>(ctx.tx, ctx.master, p))?.stopping === true } catch { return false }
}

